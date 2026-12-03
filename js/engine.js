/*
 * Coronet engine
 * --------------
 * Everything that has to behave identically on every device lives here:
 * the seeded random generator, the puzzle generator, the human-style logic
 * solver that grades difficulty and produces hints, and the share-code codec.
 *
 * The whole engine is one self-contained function so the page can run it on
 * the main thread, stringify it into a Web Worker, or require() it from Node
 * for tests. It only uses integer math and exactly-rounded float operations,
 * so a puzzle code produces the same board in every browser.
 */
(function (root) {
  'use strict';

  function createEngine() {
    'use strict';

    // Bump when the generator changes in any way that alters its output:
    // codes carry the version so old links fail loudly instead of silently
    // opening a different puzzle.
    const VERSION = 1;
    const MIN_N = 4;
    const MAX_N = 100;
    // Up to this size a row of the board fits in one machine word, and the
    // original solver and generator (below) are used unchanged, so every code
    // ever shared still opens the same board. Bigger boards have their own
    // solver and generator further down.
    const SMALL_N = 20;
    const LEVELS = ['Beginner', 'Easy', 'Medium', 'Hard'];

    // ───────────────────────── bit helpers ─────────────────────────

    function ctz(m) {
      return 31 - Math.clz32(m & -m);
    }

    function popcount(m) {
      m = m - ((m >>> 1) & 0x55555555);
      m = (m & 0x33333333) + ((m >>> 2) & 0x33333333);
      return Math.imul((m + (m >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }

    // ───────────────────────── seeded PRNG ─────────────────────────

    function fmix(h) {
      h ^= h >>> 16;
      h = Math.imul(h, 0x85ebca6b);
      h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35);
      h ^= h >>> 16;
      return h | 0;
    }

    // sfc32: small, fast, and good enough to pass PractRand.
    function makeRng(s0, s1, s2, s3) {
      let a = fmix(s0 ^ 0x9e3779b9);
      let b = fmix(s1 ^ 0x243f6a88);
      let c = fmix(s2 ^ 0xb7e15162);
      let d = fmix(s3 ^ 0x6a09e667);
      function next() {
        const t = (((a + b) | 0) + d) | 0;
        d = (d + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (c << 21) | (c >>> 11);
        c = (c + t) | 0;
        return t >>> 0;
      }
      for (let i = 0; i < 16; i++) next();
      return {
        u32: next,
        // Uniform integer in [0, n). Exact in doubles for any n we use.
        int: function (n) {
          return Math.floor((next() / 4294967296) * n);
        },
      };
    }

    // ───────────────────────── solution ─────────────────────────

    // A random arrangement of N queens, one per row and column, where queens
    // in neighbouring rows are at least two columns apart (so none touch).
    function randomSolution(N, rng) {
      const cols = new Int8Array(N);
      const opts = new Int8Array(N * N);
      const cnt = new Int8Array(N);
      const idx = new Int8Array(N);
      const used = new Uint8Array(N);
      let r = 0;

      function fill(row) {
        const prev = row > 0 ? cols[row - 1] : -9;
        const off = row * N;
        let k = 0;
        for (let c = 0; c < N; c++) {
          if (!used[c] && (c - prev > 1 || prev - c > 1)) opts[off + k++] = c;
        }
        for (let i = k - 1; i > 0; i--) {
          const j = rng.int(i + 1);
          const t = opts[off + i];
          opts[off + i] = opts[off + j];
          opts[off + j] = t;
        }
        cnt[row] = k;
        idx[row] = 0;
      }

      fill(0);
      while (r < N) {
        if (idx[r] >= cnt[r]) {
          r--;
          if (r < 0) return null;
          used[cols[r]] = 0;
          continue;
        }
        const c = opts[r * N + idx[r]++];
        cols[r] = c;
        used[c] = 1;
        r++;
        if (r < N) fill(r);
      }
      return cols;
    }

    // ───────────────────────── logic solver ─────────────────────────
    //
    // The solver works the way a person does: it keeps the set of cells that
    // could still hold a queen ("candidates") and applies named deductions,
    // always reaching for the simplest one that makes progress.
    //
    //   Tier 0  single     a row, column or region has one candidate left
    //   Tier 1  confine    a region fits in one line (or a line in one region)
    //   Tier 2  wipeout    a cell would attack every candidate of a small unit
    //   Tier 3  pair       two units share two lines; or a wipeout of a big unit
    //   Tier 4  set/chain  three or more units share as many lines; or a
    //                      what-if that forces a contradiction
    //
    // Every deduction is sound, so solving a board this way also proves that
    // its solution is unique. The hardest tier a board needs is its grade.

    const KIND = ['row', 'col', 'region'];

    function Solver(N) {
      const NN = N * N;
      const full = (1 << N) - 1;
      const reg = new Int8Array(NN).fill(-1);
      const regRow = new Int32Array(NN); // [g * N + r] → columns of region g in row r
      const base = new Int32Array(N); // cells that exist (are assigned to a region)
      const cand = new Int32Array(N);
      const rowQ = new Int8Array(N);
      let colDone = 0;
      let regDone = 0;
      let placed = 0;

      const inter = new Int32Array(N);
      const ucells = new Int16Array(NN);
      const saveCand = new Int32Array(N);
      const saveRowQ = new Int8Array(N);
      const M = [0, 1, 2, 3, 4, 5].map(() => new Int32Array(N));
      // M index for ordered pair (A, B): A * 2 + (which other)
      //   rows→cols 0, rows→regions 1, cols→rows 2, cols→regions 3,
      //   regions→rows 4, regions→cols 5
      const PAIRS = [
        [0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1],
      ];
      const kMaxSets = Math.min(N >> 1, 4);

      let step = null; // filled in explain mode
      let dead = null; // unit that ran out of candidates (explain mode)
      let chainLog = null; // queens placed during a what-if (explain mode)
      const counts = [0, 0, 0, 0, 0];

      function clear() {
        reg.fill(-1);
        regRow.fill(0);
        base.fill(0);
      }

      function load(src) {
        clear();
        for (let i = 0; i < NN; i++) if (src[i] >= 0) addCell(i, src[i]);
      }

      function addCell(i, g) {
        const r = (i / N) | 0;
        const bit = 1 << (i - r * N);
        reg[i] = g;
        regRow[g * N + r] |= bit;
        base[r] |= bit;
      }

      function removeCell(i) {
        const r = (i / N) | 0;
        const bit = 1 << (i - r * N);
        regRow[reg[i] * N + r] &= ~bit;
        base[r] &= ~bit;
        reg[i] = -1;
      }

      function reset() {
        cand.set(base);
        rowQ.fill(-1);
        colDone = 0;
        regDone = 0;
        placed = 0;
      }

      function eliminate(i) {
        const r = (i / N) | 0;
        cand[r] &= ~(1 << (i - r * N));
      }

      function placeQueen(r, c) {
        const bit = 1 << c;
        const nb = ((7 << c) >>> 1) & full;
        const g = reg[r * N + c];
        const off = g * N;
        for (let i = 0; i < N; i++) cand[i] &= ~(bit | regRow[off + i]);
        if (r > 0) cand[r - 1] &= ~nb;
        if (r < N - 1) cand[r + 1] &= ~nb;
        cand[r] = bit;
        rowQ[r] = c;
        colDone |= bit;
        regDone |= 1 << g;
        placed++;
        if (chainLog) chainLog.push(r * N + c);
      }

      function cellsOf(masks) {
        const out = [];
        for (let r = 0; r < N; r++) {
          let m = masks[r];
          while (m) {
            out.push(r * N + ctz(m));
            m &= m - 1;
          }
        }
        return out;
      }

      function unitCandidates(kind, index) {
        const out = [];
        if (kind === 0) {
          let m = cand[index];
          while (m) {
            out.push(index * N + ctz(m));
            m &= m - 1;
          }
        } else if (kind === 1) {
          for (let r = 0; r < N; r++) if ((cand[r] >> index) & 1) out.push(r * N + index);
        } else {
          for (let r = 0; r < N; r++) {
            let m = cand[r] & regRow[index * N + r];
            while (m) {
              out.push(r * N + ctz(m));
              m &= m - 1;
            }
          }
        }
        return out;
      }

      // Tier 0. Returns -1 on contradiction, 0 for no progress, 1 for progress.
      function singles(explain) {
        let progress = 0;
        let again = true;
        while (again) {
          again = false;
          for (let r = 0; r < N; r++) {
            if (rowQ[r] >= 0) continue;
            const m = cand[r];
            if (m === 0) {
              if (explain || chainLog) dead = { kind: 'row', index: r };
              return -1;
            }
            if ((m & (m - 1)) === 0) {
              if (explain) {
                step = { tier: 0, type: 'single', unit: { kind: 'row', index: r }, cell: r * N + ctz(m) };
                return 1;
              }
              placeQueen(r, ctz(m));
              progress = 1;
              again = true;
            }
          }

          let once = 0;
          let twice = 0;
          for (let r = 0; r < N; r++) {
            const m = cand[r];
            twice |= once & m;
            once |= m;
          }
          if (once !== full) {
            if (explain || chainLog) dead = { kind: 'col', index: ctz(full & ~once) };
            return -1;
          }
          let s = once & ~twice & ~colDone;
          while (s) {
            const bit = s & -s;
            s ^= bit;
            let rr = -1;
            let n = 0;
            for (let r = 0; r < N; r++) {
              if (cand[r] & bit) {
                rr = r;
                n++;
              }
            }
            if (n === 0) {
              if (explain || chainLog) dead = { kind: 'col', index: ctz(bit) };
              return -1;
            }
            if (n === 1 && rowQ[rr] < 0) {
              if (explain) {
                step = { tier: 0, type: 'single', unit: { kind: 'col', index: ctz(bit) }, cell: rr * N + ctz(bit) };
                return 1;
              }
              placeQueen(rr, ctz(bit));
              progress = 1;
              again = true;
            }
          }

          for (let g = 0; g < N; g++) {
            if ((regDone >> g) & 1) continue;
            const off = g * N;
            let n = 0;
            let cell = -1;
            for (let r = 0; r < N; r++) {
              const m = cand[r] & regRow[off + r];
              if (m) {
                if (n || m & (m - 1)) {
                  n = 2;
                  break;
                }
                n = 1;
                cell = r * N + ctz(m);
              }
            }
            if (n === 0) {
              if (explain || chainLog) dead = { kind: 'region', index: g };
              return -1;
            }
            if (n === 1) {
              if (explain) {
                step = { tier: 0, type: 'single', unit: { kind: 'region', index: g }, cell: cell };
                return 1;
              }
              placeQueen((cell / N) | 0, cell % N);
              progress = 1;
              again = true;
            }
          }
        }
        return progress;
      }

      // Tier 1. A region whose candidates sit in one line owns that line's
      // queen; a line whose candidates sit in one region owns that region's.
      function confine(explain) {
        let progress = false;
        for (let g = 0; g < N; g++) {
          if ((regDone >> g) & 1) continue;
          const off = g * N;
          let rows = 0;
          let cols = 0;
          for (let r = 0; r < N; r++) {
            const m = cand[r] & regRow[off + r];
            if (m) {
              rows |= 1 << r;
              cols |= m;
            }
          }
          if (rows && (rows & (rows - 1)) === 0) {
            const r = ctz(rows);
            const e = cand[r] & ~regRow[off + r];
            if (e) {
              if (explain) {
                inter.fill(0);
                inter[r] = e;
                step = {
                  tier: 1, type: 'confine',
                  from: { kind: 'region', index: g }, into: { kind: 'row', index: r },
                  cells: cellsOf(inter),
                };
                return true;
              }
              cand[r] &= ~e;
              progress = true;
            }
          }
          if (cols && (cols & (cols - 1)) === 0) {
            let any = false;
            for (let r = 0; r < N; r++) {
              const e = cand[r] & cols & ~regRow[off + r];
              inter[r] = e;
              if (e) {
                any = true;
                if (!explain) cand[r] &= ~e;
              }
            }
            if (any) {
              if (explain) {
                step = {
                  tier: 1, type: 'confine',
                  from: { kind: 'region', index: g }, into: { kind: 'col', index: ctz(cols) },
                  cells: cellsOf(inter),
                };
                return true;
              }
              progress = true;
            }
          }
        }
        for (let r = 0; r < N; r++) {
          if (rowQ[r] >= 0) continue;
          let m = cand[r];
          let regs = 0;
          while (m) {
            regs |= 1 << reg[r * N + ctz(m)];
            m &= m - 1;
          }
          if (regs && (regs & (regs - 1)) === 0) {
            const g = ctz(regs);
            const off = g * N;
            let any = false;
            for (let rr = 0; rr < N; rr++) {
              const e = rr === r ? 0 : cand[rr] & regRow[off + rr];
              inter[rr] = e;
              if (e) {
                any = true;
                if (!explain) cand[rr] &= ~e;
              }
            }
            if (any) {
              if (explain) {
                step = {
                  tier: 1, type: 'confine',
                  from: { kind: 'row', index: r }, into: { kind: 'region', index: g },
                  cells: cellsOf(inter),
                };
                return true;
              }
              progress = true;
            }
          }
        }
        for (let c = 0; c < N; c++) {
          const bit = 1 << c;
          if (colDone & bit) continue;
          let regs = 0;
          for (let r = 0; r < N; r++) if (cand[r] & bit) regs |= 1 << reg[r * N + c];
          if (regs && (regs & (regs - 1)) === 0) {
            const g = ctz(regs);
            const off = g * N;
            let any = false;
            for (let r = 0; r < N; r++) {
              const e = cand[r] & regRow[off + r] & ~bit;
              inter[r] = e;
              if (e) {
                any = true;
                if (!explain) cand[r] &= ~e;
              }
            }
            if (any) {
              if (explain) {
                step = {
                  tier: 1, type: 'confine',
                  from: { kind: 'col', index: c }, into: { kind: 'region', index: g },
                  cells: cellsOf(inter),
                };
                return true;
              }
              progress = true;
            }
          }
        }
        return progress;
      }

      // Intersect the attack sets of ucells[0..k). Leaves the cells that
      // attack all of them (and are still candidates) in `inter`.
      function wipeUnit(k, kind, index) {
        if (kind === 0) {
          for (let r = 0; r < N; r++) inter[r] = cand[r];
          inter[index] = 0;
        } else if (kind === 1) {
          const keep = ~(1 << index);
          for (let r = 0; r < N; r++) inter[r] = cand[r] & keep;
        } else {
          const off = index * N;
          for (let r = 0; r < N; r++) inter[r] = cand[r] & ~regRow[off + r];
        }
        for (let j = 0; j < k; j++) {
          const u = ucells[j];
          const ru = (u / N) | 0;
          const cu = u - ru * N;
          const off = reg[u] * N;
          const bit = 1 << cu;
          const nb = ((7 << cu) >>> 1) & full;
          let any = 0;
          for (let r = 0; r < N; r++) {
            let a;
            if (r === ru) a = full & ~bit;
            else if (r === ru - 1 || r === ru + 1) a = regRow[off + r] | nb;
            else a = regRow[off + r] | bit;
            any |= inter[r] &= a;
          }
          if (!any) return false;
        }
        return true;
      }

      // Tiers 2 and 3. A candidate that would attack every remaining
      // candidate of some row, column or region can't hold a queen.
      function wipeout(kMin, kMax, explain) {
        let progress = false;
        for (let kind = 0; kind < 3; kind++) {
          for (let u = 0; u < N; u++) {
            let k = 0;
            if (kind === 0) {
              if (rowQ[u] >= 0) continue;
              let m = cand[u];
              k = popcount(m);
              if (k < kMin || k > kMax) continue;
              k = 0;
              while (m) {
                ucells[k++] = u * N + ctz(m);
                m &= m - 1;
              }
            } else if (kind === 1) {
              if ((colDone >> u) & 1) continue;
              for (let r = 0; r < N && k <= kMax; r++) if ((cand[r] >> u) & 1) ucells[k++] = r * N + u;
              if (k < kMin || k > kMax) continue;
            } else {
              if ((regDone >> u) & 1) continue;
              const off = u * N;
              for (let r = 0; r < N && k <= kMax; r++) {
                let m = cand[r] & regRow[off + r];
                while (m && k <= kMax) {
                  ucells[k++] = r * N + ctz(m);
                  m &= m - 1;
                }
              }
              if (k < kMin || k > kMax) continue;
            }
            if (!wipeUnit(k, kind, u)) continue;
            if (explain) {
              step = {
                tier: kMax <= 3 ? 2 : 3, type: 'wipeout',
                unit: { kind: KIND[kind], index: u },
                unitCells: Array.prototype.slice.call(ucells, 0, k),
                cells: cellsOf(inter),
              };
              return true;
            }
            for (let r = 0; r < N; r++) cand[r] &= ~inter[r];
            progress = true;
          }
        }
        return progress;
      }

      function regUnionRow(mask, r) {
        let out = 0;
        while (mask) {
          out |= regRow[ctz(mask) * N + r];
          mask &= mask - 1;
        }
        return out;
      }

      // Cells removed when the A-units in `members` are known to fill the
      // B-units in `union`: everything else inside those B-units.
      function setElims(A, B, members, union) {
        let any = 0;
        for (let r = 0; r < N; r++) {
          let inB;
          if (B === 0) inB = (union >> r) & 1 ? full : 0;
          else if (B === 1) inB = union;
          else inB = regUnionRow(union, r);
          let inA;
          if (A === 0) inA = (members >> r) & 1 ? full : 0;
          else if (A === 1) inA = members;
          else inA = regUnionRow(members, r);
          any |= inter[r] = cand[r] & inB & ~inA;
        }
        return any !== 0;
      }

      function bitsOf(mask) {
        const out = [];
        while (mask) {
          out.push(ctz(mask));
          mask &= mask - 1;
        }
        return out;
      }

      // Tiers 3 and 4. k units of one kind whose candidates fall inside
      // exactly k units of another kind use those up completely.
      function sets(kMin, kMax, explain) {
        for (let i = 0; i < 6; i++) M[i].fill(0);
        for (let r = 0; r < N; r++) {
          let m = cand[r];
          while (m) {
            const c = ctz(m);
            m &= m - 1;
            const g = reg[r * N + c];
            M[0][r] |= 1 << c;
            M[1][r] |= 1 << g;
            M[2][c] |= 1 << r;
            M[3][c] |= 1 << g;
            M[4][g] |= 1 << r;
            M[5][g] |= 1 << c;
          }
        }
        let progress = false;
        const list = new Int8Array(N);
        // Region/line sets first: they are the ones people actually look for.
        const order = [4, 5, 1, 3, 0, 2];
        for (let oi = 0; oi < 6; oi++) {
          const p = order[oi];
          const A = PAIRS[p][0];
          const B = PAIRS[p][1];
          const MA = M[p];
          let n = 0;
          for (let a = 0; a < N; a++) {
            const pc = popcount(MA[a]);
            if (pc >= 2 && pc <= kMax) list[n++] = a;
          }
          if (n < kMin) continue;
          const rec = function (start, size, union, members) {
            for (let i = start; i < n; i++) {
              const a = list[i];
              const u = union | MA[a];
              const pc = popcount(u);
              if (pc > kMax) continue;
              const sz = size + 1;
              const mem = members | (1 << a);
              if (sz >= kMin && pc === sz && setElims(A, B, mem, u)) {
                if (explain) {
                  step = {
                    tier: sz <= 2 ? 3 : 4, type: 'set',
                    aKind: KIND[A], aUnits: bitsOf(mem),
                    bKind: KIND[B], bUnits: bitsOf(u),
                    cells: cellsOf(inter),
                  };
                  return true;
                }
                for (let r = 0; r < N; r++) cand[r] &= ~inter[r];
                progress = true;
                // Candidate masks changed under us: restart from a clean scan.
                return true;
              }
              if (sz < kMax && rec(i + 1, sz, u, mem)) return true;
            }
            return false;
          };
          if (rec(0, 0, 0, 0)) return true;
        }
        return progress;
      }

      function snapshot() {
        saveCand.set(cand);
        saveRowQ.set(rowQ);
        return [colDone, regDone, placed];
      }

      function restore(s) {
        cand.set(saveCand);
        rowQ.set(saveRowQ);
        colDone = s[0];
        regDone = s[1];
        placed = s[2];
      }

      // Tier 4. Suppose a queen stood on a candidate; if the forced moves
      // that follow leave some unit empty, the candidate is impossible.
      function forcing(explain) {
        let progress = false;
        let best = null;
        for (let r = 0; r < N; r++) {
          if (rowQ[r] >= 0) continue;
          let m = cand[r];
          while (m) {
            const c = ctz(m);
            m &= m - 1;
            const s = snapshot();
            if (explain) chainLog = [];
            placeQueen(r, c);
            const res = singles(false);
            const log = chainLog;
            chainLog = null;
            restore(s);
            if (res < 0) {
              if (explain) {
                if (!best || log.length < best.forced.length + 1) {
                  best = { tier: 4, type: 'chain', cell: r * N + c, forced: log.slice(1), dead: dead };
                }
              } else {
                cand[r] &= ~(1 << c);
                progress = true;
              }
            }
          }
        }
        if (explain && best) {
          step = best;
          return true;
        }
        return progress;
      }

      // Solve from the current candidate state using deductions up to
      // maxTier. Returns the hardest tier used, -1 if stuck, -2 if broken.
      function run(maxTier) {
        let tier = 0;
        counts[0] = counts[1] = counts[2] = counts[3] = counts[4] = 0;
        for (;;) {
          const s = singles(false);
          if (s < 0) return -2;
          if (placed === N) return tier;
          if (maxTier >= 1 && confine(false)) {
            counts[1]++;
            if (tier < 1) tier = 1;
            continue;
          }
          if (maxTier >= 2 && wipeout(2, 3, false)) {
            counts[2]++;
            if (tier < 2) tier = 2;
            continue;
          }
          if (maxTier >= 3 && (sets(2, 2, false) || wipeout(4, N, false))) {
            counts[3]++;
            if (tier < 3) tier = 3;
            continue;
          }
          if (maxTier >= 4 && (sets(3, kMaxSets, false) || forcing(false))) {
            counts[4]++;
            tier = 4;
            continue;
          }
          return -1;
        }
      }

      function grade(maxTier) {
        reset();
        return run(maxTier);
      }

      // The next deduction a person could make from the current state.
      function explainNext() {
        step = null;
        const s = singles(true);
        if (s < 0) return null;
        if (s > 0) return step;
        if (placed === N) return null;
        if (confine(true)) return step;
        if (wipeout(2, 3, true)) return step;
        if (sets(2, 2, true)) return step;
        if (wipeout(4, N, true)) return step;
        if (kMaxSets >= 3 && sets(3, 3, true)) return step;
        if (forcing(true)) return step;
        for (let k = 4; k <= kMaxSets; k++) if (sets(k, k, true)) return step;
        return null;
      }

      // Exhaustive count (up to `limit`) by search, independent of tiers.
      function countSolutions(limit) {
        reset();
        let count = 0;
        const rec = function () {
          const s = singles(false);
          if (s < 0) return;
          if (placed === N) {
            count++;
            return;
          }
          let br = -1;
          let bc = 99;
          for (let r = 0; r < N; r++) {
            if (rowQ[r] >= 0) continue;
            const p = popcount(cand[r]);
            if (p < bc) {
              bc = p;
              br = r;
            }
          }
          let m = cand[br];
          while (m && count < limit) {
            const c = ctz(m);
            m &= m - 1;
            const sc = Int32Array.from(cand);
            const sq = Int8Array.from(rowQ);
            const s0 = colDone;
            const s1 = regDone;
            const s2 = placed;
            placeQueen(br, c);
            rec();
            cand.set(sc);
            rowQ.set(sq);
            colDone = s0;
            regDone = s1;
            placed = s2;
          }
        };
        rec();
        return count;
      }

      return {
        N: N, reg: reg, cand: cand, counts: counts,
        clear: clear, load: load, addCell: addCell, removeCell: removeCell,
        reset: reset, eliminate: eliminate, placeQueen: placeQueen,
        grade: grade, run: run, explainNext: explainNext,
        countSolutions: countSolutions, unitCandidates: unitCandidates,
        solvedCount: function () { return placed; },
      };
    }

    // ───────────────────────── logic solver, big boards ─────────────────────────
    //
    // Past 20×20 a row no longer fits in a machine word, and rescanning the
    // board after every deduction gets too slow to check thousands of boards
    // while composing one. This solver makes exactly the same deductions as
    // the one above, but keeps counts instead of masks: how many open cells
    // each row, column and region has left, and how many rows, columns and
    // regions each of them still reaches. Closing a cell updates a handful
    // of counters, and whichever of them drops to one goes on a work list. A
    // whole solve then costs about one visit per cell.
    //
    // Two things differ on purpose:
    //   • a what-if only starts from a row, column or region with at most
    //     three open cells and follows at most eight forced queens, which is
    //     what a person would try and keeps it affordable at this size;
    //   • every cell closed goes on a trail, so a what-if is undone by
    //     walking the trail back rather than copying the board.

    function WideSolver(N) {
      const NN = N * N;
      const N2 = 2 * N;
      const N3 = 3 * N;
      const N4 = 4 * N;

      // The board. Every cell knows its region; a region knows its cells.
      const reg = new Int8Array(NN).fill(-1);
      const nxt = new Int16Array(NN);
      const prv = new Int16Array(NN);
      const head = new Int16Array(N).fill(-1);
      // The counters of the untouched board, kept current as cells change
      // hands, so starting a solve is a copy and not a recount.
      const bAlive = new Uint8Array(NN);
      const bCnt = new Int32Array(N3);
      const bSum = new Int32Array(N3);
      const bRR = new Int16Array(NN);
      const bRC = new Int16Array(NN);
      const bSpan = new Int16Array(N4);
      const bSpanSum = new Int32Array(N4);

      // The solve in progress.
      // Units are numbered: row r → r, column c → N + c, region g → 2N + g.
      const alive = new Uint8Array(NN);
      const cnt = new Int32Array(N3); // open cells in each unit
      const sum = new Int32Array(N3); // sum of their indices: the cell itself once cnt is 1
      const rr = new Int16Array(NN); // [g * N + r] open cells of region g in row r
      const rc = new Int16Array(NN); // [g * N + c] open cells of region g in column c
      // Spans: [g] rows region g still reaches, [N + g] its columns,
      //        [2N + r] regions row r still reaches, [3N + c] regions column c reaches.
      const span = new Int16Array(N4);
      const spanSum = new Int32Array(N4); // sum of what is reached: the one line or region once span is 1
      const done = new Uint8Array(N3); // the unit has its queen
      const rowQ = new Int8Array(N).fill(-1);
      const ver = new Int32Array(N3); // goes up each time a unit loses a cell
      const wiped = new Int32Array(N3); // ver when the unit last had no wipeout to give
      let placed = 0;
      let dead = -1; // a unit that ran out of open cells

      const q0 = new Int16Array(N3); // units down to one open cell
      const in0 = new Uint8Array(N3);
      let q0n = 0;
      const q1 = new Int16Array(N4); // spans down to one
      const in1 = new Uint8Array(N4);
      let q1n = 0;
      const trail = new Int16Array(NN); // cells closed, in order
      let tp = 0;
      const qtrail = new Int16Array(N); // queens placed, in order
      let qp = 0;

      const counts = [0, 0, 0, 0, 0];
      const buf = new Int16Array(NN); // scratch: the cells a deduction closes
      const ucells = new Int16Array(NN); // scratch: the open cells of the unit in hand
      const seen = new Int32Array(NN);
      let seenStamp = 0;

      // The harder steps of a solve, written down as it goes (hist). Kept
      // from the last board that worked (leads), they are tried first on the
      // next one: boards one cell apart nearly always need the same steps,
      // which saves searching for them all over again.
      const REC = 7;
      let hist = new Int16Array(REC * 64);
      let histN = 0;
      let leads = new Int16Array(REC * 64);
      let leadN = 0;
      let leadUsed = new Uint8Array(64);
      let leadLo = 0;

      // ── editing the board ──

      function clear() {
        reg.fill(-1);
        head.fill(-1);
        bAlive.fill(0);
        bCnt.fill(0);
        bSum.fill(0);
        bRR.fill(0);
        bRC.fill(0);
        bSpan.fill(0);
        bSpanSum.fill(0);
        leadN = 0;
      }

      function addCell(i, g) {
        const r = (i / N) | 0;
        const c = i - r * N;
        const h = head[g];
        reg[i] = g;
        nxt[i] = h;
        prv[i] = -1;
        if (h >= 0) prv[h] = i;
        head[g] = i;
        bAlive[i] = 1;
        bCnt[r]++;
        bSum[r] += i;
        bCnt[N + c]++;
        bSum[N + c] += i;
        bCnt[N2 + g]++;
        bSum[N2 + g] += i;
        if (bRR[g * N + r]++ === 0) {
          bSpan[g]++;
          bSpanSum[g] += r;
          bSpan[N2 + r]++;
          bSpanSum[N2 + r] += g;
        }
        if (bRC[g * N + c]++ === 0) {
          bSpan[N + g]++;
          bSpanSum[N + g] += c;
          bSpan[N3 + c]++;
          bSpanSum[N3 + c] += g;
        }
      }

      function removeCell(i) {
        const r = (i / N) | 0;
        const c = i - r * N;
        const g = reg[i];
        const p = prv[i];
        const n = nxt[i];
        if (p >= 0) nxt[p] = n;
        else head[g] = n;
        if (n >= 0) prv[n] = p;
        reg[i] = -1;
        bAlive[i] = 0;
        bCnt[r]--;
        bSum[r] -= i;
        bCnt[N + c]--;
        bSum[N + c] -= i;
        bCnt[N2 + g]--;
        bSum[N2 + g] -= i;
        if (--bRR[g * N + r] === 0) {
          bSpan[g]--;
          bSpanSum[g] -= r;
          bSpan[N2 + r]--;
          bSpanSum[N2 + r] -= g;
        }
        if (--bRC[g * N + c] === 0) {
          bSpan[N + g]--;
          bSpanSum[N + g] -= c;
          bSpan[N3 + c]--;
          bSpanSum[N3 + c] -= g;
        }
      }

      function load(src) {
        clear();
        for (let i = 0; i < NN; i++) if (src[i] >= 0) addCell(i, src[i]);
      }

      // ── opening and closing cells ──

      function reset() {
        alive.set(bAlive);
        cnt.set(bCnt);
        sum.set(bSum);
        rr.set(bRR);
        rc.set(bRC);
        span.set(bSpan);
        spanSum.set(bSpanSum);
        done.fill(0);
        rowQ.fill(-1);
        ver.fill(0);
        wiped.fill(-1);
        in0.fill(0);
        in1.fill(0);
        q0n = 0;
        q1n = 0;
        tp = 0;
        qp = 0;
        placed = 0;
        dead = -1;
        for (let u = 0; u < N3; u++) {
          if (cnt[u] === 1) {
            in0[u] = 1;
            q0[q0n++] = u;
          } else if (cnt[u] === 0) dead = u;
        }
        for (let s = 0; s < N4; s++) {
          if (span[s] === 1) {
            in1[s] = 1;
            q1[q1n++] = s;
          }
        }
      }

      function touch(u) {
        ver[u]++;
        const k = cnt[u];
        if (k <= 1 && !done[u]) {
          if (k === 0) dead = u;
          else if (!in0[u]) {
            in0[u] = 1;
            q0[q0n++] = u;
          }
        }
      }

      function narrow(s) {
        if (span[s] === 1 && !in1[s]) {
          in1[s] = 1;
          q1[q1n++] = s;
        }
      }

      function kill(i) {
        const r = (i / N) | 0;
        const c = i - r * N;
        const g = reg[i];
        alive[i] = 0;
        trail[tp++] = i;
        cnt[r]--;
        sum[r] -= i;
        touch(r);
        cnt[N + c]--;
        sum[N + c] -= i;
        touch(N + c);
        cnt[N2 + g]--;
        sum[N2 + g] -= i;
        touch(N2 + g);
        if (--rr[g * N + r] === 0) {
          span[g]--;
          spanSum[g] -= r;
          narrow(g);
          span[N2 + r]--;
          spanSum[N2 + r] -= g;
          narrow(N2 + r);
        }
        if (--rc[g * N + c] === 0) {
          span[N + g]--;
          spanSum[N + g] -= c;
          narrow(N + g);
          span[N3 + c]--;
          spanSum[N3 + c] -= g;
          narrow(N3 + c);
        }
      }

      function revive(i) {
        const r = (i / N) | 0;
        const c = i - r * N;
        const g = reg[i];
        alive[i] = 1;
        cnt[r]++;
        sum[r] += i;
        ver[r]--;
        cnt[N + c]++;
        sum[N + c] += i;
        ver[N + c]--;
        cnt[N2 + g]++;
        sum[N2 + g] += i;
        ver[N2 + g]--;
        if (rr[g * N + r]++ === 0) {
          span[g]++;
          spanSum[g] += r;
          span[N2 + r]++;
          spanSum[N2 + r] += g;
        }
        if (rc[g * N + c]++ === 0) {
          span[N + g]++;
          spanSum[N + g] += c;
          span[N3 + c]++;
          spanSum[N3 + c] += g;
        }
      }

      // Take back everything since the marks: cells reopen in reverse order.
      function undoTo(tpMark, qpMark) {
        while (tp > tpMark) revive(trail[--tp]);
        while (qp > qpMark) {
          const i = qtrail[--qp];
          const r = (i / N) | 0;
          done[r] = 0;
          done[N + i - r * N] = 0;
          done[N2 + reg[i]] = 0;
          rowQ[r] = -1;
          placed--;
        }
        dead = -1;
        while (q0n) in0[q0[--q0n]] = 0;
        while (q1n) in1[q1[--q1n]] = 0;
      }

      function eliminate(i) {
        if (alive[i]) kill(i);
      }

      function crown(i) {
        const r = (i / N) | 0;
        const c = i - r * N;
        const g = reg[i];
        done[r] = 1;
        done[N + c] = 1;
        done[N2 + g] = 1;
        rowQ[r] = c;
        placed++;
        qtrail[qp++] = i;
        let j = r * N;
        for (let k = 0; k < N; k++, j++) if (alive[j] && j !== i) kill(j);
        j = c;
        for (let k = 0; k < N; k++, j += N) if (alive[j] && j !== i) kill(j);
        for (j = head[g]; j >= 0; j = nxt[j]) if (alive[j] && j !== i) kill(j);
        if (r > 0) {
          if (c > 0 && alive[i - N - 1]) kill(i - N - 1);
          if (c < N - 1 && alive[i - N + 1]) kill(i - N + 1);
        }
        if (r < N - 1) {
          if (c > 0 && alive[i + N - 1]) kill(i + N - 1);
          if (c < N - 1 && alive[i + N + 1]) kill(i + N + 1);
        }
      }

      function placeQueen(r, c) {
        if (alive[r * N + c]) crown(r * N + c);
      }

      function sortCells(a, n) {
        if (n > 24) {
          a.subarray(0, n).sort();
          return;
        }
        for (let i = 1; i < n; i++) {
          const v = a[i];
          let j = i - 1;
          while (j >= 0 && a[j] > v) {
            a[j + 1] = a[j];
            j--;
          }
          a[j + 1] = v;
        }
      }

      // The open cells of a unit, into `out`. Rows and columns come out in
      // reading order; a region's come out in whatever order it holds them.
      function unitAlive(u, out) {
        let n = 0;
        if (u < N) {
          let j = u * N;
          for (let k = 0; k < N; k++, j++) if (alive[j]) out[n++] = j;
        } else if (u < N2) {
          let j = u - N;
          for (let k = 0; k < N; k++, j += N) if (alive[j]) out[n++] = j;
        } else {
          for (let j = head[u - N2]; j >= 0; j = nxt[j]) if (alive[j]) out[n++] = j;
        }
        return n;
      }

      function unitCandidates(kind, index) {
        return cellList(ucells, unitAlive(kind * N + index, ucells));
      }

      function cellList(a, n) {
        sortCells(a, n);
        return Array.prototype.slice.call(a, 0, n);
      }

      function unitName(u) {
        return { kind: KIND[(u / N) | 0], index: u % N };
      }

      // ── the deductions ──

      // Tier 0. Returns -1 on contradiction, 0 for no progress, 1 for
      // progress. `limit` caps the queens placed (a what-if stops there).
      function singles(limit) {
        let progress = 0;
        while (q0n) {
          if (dead >= 0) return -1;
          const u = q0[--q0n];
          in0[u] = 0;
          if (done[u] || cnt[u] !== 1) continue;
          if (limit-- <= 0) return progress;
          crown(sum[u]);
          progress = 1;
        }
        return dead >= 0 ? -1 : progress;
      }

      // Tier 1. The cells claim `s` closes, into buf: a region that fits in
      // one line owns that line's queen, a line that fits in one region owns
      // that region's.
      function claimKills(s) {
        let n = 0;
        if (span[s] !== 1) return 0;
        if (s < N) {
          if (done[N2 + s]) return 0;
          let j = spanSum[s] * N;
          for (let k = 0; k < N; k++, j++) if (alive[j] && reg[j] !== s) buf[n++] = j;
        } else if (s < N2) {
          const g = s - N;
          if (done[N2 + g]) return 0;
          let j = spanSum[s];
          for (let k = 0; k < N; k++, j += N) if (alive[j] && reg[j] !== g) buf[n++] = j;
        } else if (s < N3) {
          const r = s - N2;
          if (done[r]) return 0;
          for (let j = head[spanSum[s]]; j >= 0; j = nxt[j]) if (alive[j] && ((j / N) | 0) !== r) buf[n++] = j;
        } else {
          const c = s - N3;
          if (done[N + c]) return 0;
          for (let j = head[spanSum[s]]; j >= 0; j = nxt[j]) if (alive[j] && j % N !== c) buf[n++] = j;
        }
        return n;
      }

      // One claim at a time, so the singles it sets off are taken first.
      function confine() {
        while (q1n) {
          const s = q1[--q1n];
          in1[s] = 0;
          const n = claimKills(s);
          if (n) {
            for (let k = 0; k < n; k++) kill(buf[k]);
            return true;
          }
        }
        return false;
      }

      function attacks(a, b) {
        const ar = (a / N) | 0;
        const br = (b / N) | 0;
        if (ar === br) return true;
        const dc = a - ar * N - (b - br * N);
        if (dc === 0 || reg[a] === reg[b]) return true;
        const dr = ar - br;
        return dr >= -1 && dr <= 1 && dc >= -1 && dc <= 1;
      }

      let wipeUnit = 0;
      let wipeK = 0;
      let wipeN = 0;

      function wipeTry(j) {
        if (!alive[j] || seen[j] === seenStamp) return;
        seen[j] = seenStamp;
        const u = wipeUnit;
        if (u < N) {
          if (((j / N) | 0) === u) return;
        } else if (u < N2) {
          if (j % N === u - N) return;
        } else if (reg[j] === u - N2) return;
        for (let q = 0; q < wipeK; q++) if (!attacks(j, ucells[q])) return;
        buf[wipeN++] = j;
      }

      // Everything that attacks cell i by line or by touch, bar the unit.
      function wipeAround(i) {
        const r = (i / N) | 0;
        const c = i - r * N;
        let j = r * N;
        if (wipeUnit !== r) for (let q = 0; q < N; q++, j++) wipeTry(j);
        j = c;
        if (wipeUnit !== N + c) for (let q = 0; q < N; q++, j += N) wipeTry(j);
        if (r > 0) {
          if (c > 0) wipeTry(i - N - 1);
          if (c < N - 1) wipeTry(i - N + 1);
        }
        if (r < N - 1) {
          if (c > 0) wipeTry(i + N - 1);
          if (c < N - 1) wipeTry(i + N + 1);
        }
      }

      // The cells outside unit u that would attack every open cell of it,
      // into buf. The unit's open cells must be in ucells[0..k).
      //
      // Such a cell attacks the first of them, by line, by touch or by
      // sharing its region. The first two are a short list. Sharing a region
      // only counts for a row or column (nothing outside a region shares
      // it), and then the cell must reach a unit cell of some other region
      // by line or touch instead, which is again a short list. If the whole
      // row or column lies in one region, the rest of that region has
      // already gone to the simpler "a line in one region" deduction.
      function wipeKills(u, k) {
        wipeUnit = u;
        wipeK = k;
        wipeN = 0;
        seenStamp++;
        wipeAround(ucells[0]);
        if (u < N2) {
          const g = reg[ucells[0]];
          for (let q = 1; q < k; q++) {
            if (reg[ucells[q]] !== g) {
              wipeAround(ucells[q]);
              break;
            }
          }
        }
        return wipeN;
      }

      // Tiers 2 and 3. A unit that had nothing to give still has nothing
      // until it loses another cell, so it is skipped until then.
      function wipeout(kMin, kMax, explain) {
        let progress = false;
        for (let u = 0; u < N3; u++) {
          if (done[u]) continue;
          const k = cnt[u];
          if (k < kMin || k > kMax) continue;
          if (!explain && wiped[u] === ver[u]) continue;
          unitAlive(u, ucells);
          const n = wipeKills(u, k);
          if (!n) {
            if (!explain) wiped[u] = ver[u];
            continue;
          }
          if (explain) {
            return {
              tier: kMax <= 3 ? 2 : 3, type: 'wipeout',
              unit: unitName(u),
              unitCells: cellList(ucells, k),
              cells: cellList(buf, n),
            };
          }
          note(1, u, 0, 0, 0, 0, 0);
          for (let q = 0; q < n; q++) kill(buf[q]);
          progress = true;
        }
        return progress;
      }

      // Sets. For a pair of kinds (A, B), an A-unit's "keys" are the B-units
      // its open cells lie in; k A-units with only k keys between them use
      // those B-units up.
      const WPAIRS = [[2, 0], [2, 1], [0, 2], [1, 2], [0, 1], [1, 0]]; // region/line sets first
      const KMAX = 4;
      const sList = new Int16Array(N);
      const sKeys = new Int16Array(N * KMAX);
      const sLen = new Int8Array(N);
      const sUnion = new Int16Array(KMAX);
      const sMem = new Int16Array(KMAX);
      let sUnionN = 0;
      let sPair = 0;
      let sA = 0;
      let sB = 0;
      let sCount = 0;
      let sKMin = 0;
      let sKMax = 0;
      let sStep = null;
      let sExplain = false;

      function keyOf(K, i) {
        return K === 0 ? (i / N) | 0 : K === 1 ? i % N : reg[i];
      }

      function keyCount(A, B, a) {
        if (A === 0) return B === 1 ? cnt[a] : span[N2 + a];
        if (A === 1) return B === 0 ? cnt[N + a] : span[N3 + a];
        return B === 0 ? span[a] : span[N + a];
      }

      // Everything in the B-units of sUnion that is not in an A-unit of sMem.
      function setKills(size) {
        let n = 0;
        for (let q = 0; q < sUnionN; q++) {
          const k = unitAlive(sB * N + sUnion[q], ucells);
          for (let p = 0; p < k; p++) {
            const i = ucells[p];
            const a = keyOf(sA, i);
            let inside = false;
            for (let m = 0; m < size; m++) if (sMem[m] === a) inside = true;
            if (!inside) buf[n++] = i;
          }
        }
        return n;
      }

      function setRec(start, size) {
        for (let i = start; i < sCount; i++) {
          const saved = sUnionN;
          const len = sLen[i];
          let fits = true;
          for (let q = 0; q < len && fits; q++) {
            const b = sKeys[i * KMAX + q];
            let have = false;
            for (let p = 0; p < sUnionN; p++) if (sUnion[p] === b) have = true;
            if (!have) {
              if (sUnionN === sKMax) fits = false;
              else sUnion[sUnionN++] = b;
            }
          }
          if (fits) {
            const sz = size + 1;
            sMem[size] = sList[i];
            if (sz >= sKMin && sUnionN === sz) {
              const n = setKills(sz);
              if (n) {
                if (sExplain) {
                  sStep = {
                    tier: sz <= 2 ? 3 : 4, type: 'set',
                    aKind: KIND[sA], aUnits: cellList(sMem, sz),
                    bKind: KIND[sB], bUnits: cellList(sUnion, sUnionN),
                    cells: cellList(buf, n),
                  };
                } else {
                  note(2, sPair, sz, sMem[0], sMem[1], sz > 2 ? sMem[2] : 0, sz > 3 ? sMem[3] : 0);
                  for (let q = 0; q < n; q++) kill(buf[q]);
                }
                return true;
              }
            }
            if (sz < sKMax && setRec(i + 1, sz)) return true;
          }
          sUnionN = saved;
        }
        return false;
      }

      // Tiers 3 and 4.
      function sets(kMin, kMax, explain) {
        sKMin = kMin;
        sKMax = kMax;
        sExplain = explain;
        sStep = null;
        for (sPair = 0; sPair < 6; sPair++) {
          sA = WPAIRS[sPair][0];
          sB = WPAIRS[sPair][1];
          sCount = 0;
          for (let a = 0; a < N; a++) {
            if (done[sA * N + a]) continue;
            const keys = keyCount(sA, sB, a);
            if (keys < 2 || keys > kMax) continue;
            const k = unitAlive(sA * N + a, ucells);
            let len = 0;
            for (let p = 0; p < k; p++) {
              const b = keyOf(sB, ucells[p]);
              let have = false;
              for (let q = 0; q < len; q++) if (sKeys[sCount * KMAX + q] === b) have = true;
              if (!have) sKeys[sCount * KMAX + len++] = b;
            }
            sLen[sCount] = len;
            sList[sCount++] = a;
          }
          if (sCount < kMin) continue;
          sUnionN = 0;
          if (setRec(0, 0)) return explain ? sStep : true;
        }
        return explain ? null : false;
      }

      // What-ifs.
      const FORCE_UNIT = 3;
      const FORCE_DEPTH = 8;
      const tried = new Int32Array(NN);
      let triedStamp = 0;
      let chainForced = null;
      let chainDead = -1;

      // Would a queen on cell i lead, by forced moves alone, to a unit with
      // nowhere left for its own?
      function trial(i, depth, keep) {
        const tpMark = tp;
        const qpMark = qp;
        crown(i);
        const broke = dead >= 0 || singles(depth) < 0;
        if (broke && keep) {
          chainForced = Array.prototype.slice.call(qtrail, qpMark + 1, qp);
          chainDead = dead;
        }
        undoTo(tpMark, qpMark);
        return broke;
      }

      // Tier 4. `everywhere` lifts the limits (a last resort for hints).
      function forcing(explain, everywhere) {
        const stamp = ++triedStamp;
        let best = null;
        for (let u = 0; u < N3; u++) {
          if (done[u]) continue;
          const k = cnt[u];
          if (k < 2 || (!everywhere && k > FORCE_UNIT)) continue;
          const cells = unitCandidates((u / N) | 0, u % N);
          for (let q = 0; q < cells.length; q++) {
            const i = cells[q];
            if (tried[i] === stamp) continue;
            tried[i] = stamp;
            if (!trial(i, everywhere ? N : FORCE_DEPTH, explain)) continue;
            if (!explain) {
              note(3, i, 0, 0, 0, 0, 0);
              kill(i);
              return true;
            }
            if (!best || chainForced.length < best.forced.length) {
              best = { tier: 4, type: 'chain', cell: i, forced: chainForced, dead: unitName(chainDead) };
            }
          }
        }
        return explain ? best : false;
      }

      // ── leads ──

      function note(type, a, b, c, d, e, f) {
        if ((histN + 1) * REC > hist.length) {
          const bigger = new Int16Array(hist.length * 2);
          bigger.set(hist);
          hist = bigger;
        }
        const o = histN++ * REC;
        hist[o] = type;
        hist[o + 1] = a;
        hist[o + 2] = b;
        hist[o + 3] = c;
        hist[o + 4] = d;
        hist[o + 5] = e;
        hist[o + 6] = f;
      }

      // Try lead k as it stands now. Returns the tier it took, or 0.
      function followLead(k, maxTier) {
        const o = k * REC;
        const type = leads[o];
        if (type === 1) {
          const u = leads[o + 1];
          if (done[u]) return 0;
          const n = cnt[u];
          const tier = n <= 3 ? 2 : 3;
          if (n < 2 || tier > maxTier || wiped[u] === ver[u]) return 0;
          unitAlive(u, ucells);
          const kills = wipeKills(u, n);
          if (!kills) {
            wiped[u] = ver[u];
            return 0;
          }
          note(1, u, 0, 0, 0, 0, 0);
          for (let q = 0; q < kills; q++) kill(buf[q]);
          return tier;
        }
        if (type === 3) {
          const i = leads[o + 1];
          if (maxTier < 4 || !alive[i]) return 0;
          const r = (i / N) | 0;
          if (cnt[r] > FORCE_UNIT && cnt[N + i - r * N] > FORCE_UNIT && cnt[N2 + reg[i]] > FORCE_UNIT) return 0;
          if (!trial(i, FORCE_DEPTH, false)) return 0;
          note(3, i, 0, 0, 0, 0, 0);
          kill(i);
          return 4;
        }
        // a set
        const sz = leads[o + 2];
        const tier = sz <= 2 ? 3 : 4;
        if (tier > maxTier) return 0;
        sPair = leads[o + 1];
        sA = WPAIRS[sPair][0];
        sB = WPAIRS[sPair][1];
        sMem[0] = leads[o + 3];
        sMem[1] = leads[o + 4];
        if (sz > 2) sMem[2] = leads[o + 5];
        if (sz > 3) sMem[3] = leads[o + 6];
        sUnionN = 0;
        for (let m = 0; m < sz; m++) {
          const u = sA * N + sMem[m];
          if (done[u]) return 0;
          const n = unitAlive(u, ucells);
          for (let p = 0; p < n; p++) {
            const b = keyOf(sB, ucells[p]);
            let have = false;
            for (let q = 0; q < sUnionN; q++) if (sUnion[q] === b) have = true;
            if (!have) {
              if (sUnionN === sz) return 0;
              sUnion[sUnionN++] = b;
            }
          }
        }
        if (sUnionN !== sz) return 0;
        const kills = setKills(sz);
        if (!kills) return 0;
        note(2, sPair, sz, sMem[0], sMem[1], sz > 2 ? sMem[2] : 0, sz > 3 ? sMem[3] : 0);
        for (let q = 0; q < kills; q++) kill(buf[q]);
        return tier;
      }

      function useLead(maxTier) {
        while (leadLo < leadN && leadUsed[leadLo]) leadLo++;
        for (let k = leadLo; k < leadN; k++) {
          if (leadUsed[k]) continue;
          const t = followLead(k, maxTier);
          if (t) {
            leadUsed[k] = 1;
            return t;
          }
        }
        return 0;
      }

      // Adopt the steps of the solve just finished as the leads for the next.
      function remember() {
        const t = leads;
        leads = hist;
        hist = t;
        leadN = histN;
        if (leadUsed.length < leadN) leadUsed = new Uint8Array(leads.length / REC);
      }

      // ── solving ──

      // Solve from the current state. Deductions up to maxTier may be used;
      // the board is only searched for new ones up to scanTier (harder ones
      // can still come from leads). Returns the hardest tier used, -1 if
      // stuck, -2 if broken.
      function run(maxTier, scanTier, guided) {
        let tier = 0;
        counts[0] = counts[1] = counts[2] = counts[3] = counts[4] = 0;
        histN = 0;
        if (guided) {
          leadUsed.fill(0, 0, leadN);
          leadLo = 0;
        }
        for (;;) {
          if (singles(N) < 0) return -2;
          if (placed === N) return tier;
          if (maxTier >= 1 && confine()) {
            counts[1]++;
            if (tier < 1) tier = 1;
            continue;
          }
          let t = guided ? useLead(maxTier) : 0;
          if (!t) {
            if (scanTier >= 2 && wipeout(2, 3, false)) t = 2;
            else if (scanTier >= 3 && (sets(2, 2, false) || wipeout(4, N, false))) t = 3;
            else if (scanTier >= 4 && (sets(3, KMAX, false) || forcing(false, false))) t = 4;
            else return -1;
          }
          counts[t]++;
          if (tier < t) tier = t;
        }
      }

      // The simplest-first solve: the tier it returns is the board's grade.
      function grade(maxTier) {
        reset();
        return run(maxTier, maxTier, false);
      }

      // The quick solve the generator leans on. It answers "can this still
      // be finished?", not "how hard is it?".
      function check(maxTier, scanTier) {
        reset();
        return run(maxTier, scanTier, true);
      }

      // The next deduction a person could make from the current state.
      function explainNext() {
        if (dead >= 0) return null;
        for (let u = 0; u < N3; u++) {
          if (!done[u] && cnt[u] === 1) return { tier: 0, type: 'single', unit: unitName(u), cell: sum[u] };
        }
        if (placed === N) return null;
        for (let g = 0; g < N; g++) {
          for (let s = g; s < N2; s += N) {
            const n = claimKills(s);
            if (n) {
              return {
                tier: 1, type: 'confine',
                from: { kind: 'region', index: g }, into: { kind: s < N ? 'row' : 'col', index: spanSum[s] },
                cells: cellList(buf, n),
              };
            }
          }
        }
        for (let s = N2; s < N4; s++) {
          const n = claimKills(s);
          if (n) {
            return {
              tier: 1, type: 'confine',
              from: { kind: s < N3 ? 'row' : 'col', index: s < N3 ? s - N2 : s - N3 }, into: { kind: 'region', index: spanSum[s] },
              cells: cellList(buf, n),
            };
          }
        }
        return wipeout(2, 3, true) || sets(2, 2, true) || wipeout(4, N, true) || sets(3, 3, true) ||
          forcing(true, false) || sets(4, KMAX, true) || forcing(true, true);
      }

      // Exhaustive count (up to `limit`) by search. Plain guessing is
      // hopeless at this size, so every guess is followed as far as the
      // deductions will take it before the next one is made. They are all
      // sound, so nothing is missed, and the guessing covers whatever they
      // cannot settle.
      function countSolutions(limit) {
        reset();
        let count = 0;
        const rec = function () {
          const res = run(4, 4, false);
          if (res === -2) return;
          if (placed === N) {
            count++;
            return;
          }
          let unit = -1;
          let fewest = NN + 1;
          for (let u = 0; u < N3; u++) {
            if (!done[u] && cnt[u] < fewest) {
              fewest = cnt[u];
              unit = u;
            }
          }
          const cells = unitCandidates((unit / N) | 0, unit % N);
          for (let q = 0; q < cells.length && count < limit; q++) {
            const tpMark = tp;
            const qpMark = qp;
            crown(cells[q]);
            rec();
            undoTo(tpMark, qpMark);
            wiped.fill(-1); // marks made down that branch mean nothing here
          }
        };
        rec();
        return count;
      }

      return {
        N: N, reg: reg, counts: counts,
        clear: clear, load: load, addCell: addCell, removeCell: removeCell,
        reset: reset, eliminate: eliminate, placeQueen: placeQueen,
        grade: grade, check: check, remember: remember, explainNext: explainNext,
        countSolutions: countSolutions, unitCandidates: unitCandidates,
        solvedCount: function () { return placed; },
      };
    }

    const solverCache = {};
    function solverFor(N) {
      return solverCache[N] || (solverCache[N] = N > SMALL_N ? WideSolver(N) : Solver(N));
    }

    // ───────────────────────── generator ─────────────────────────
    //
    // 1. Start from the answer: N queens, each a one-cell region.
    // 2. Grow: hand the remaining cells out one at a time to a neighbouring
    //    region, keeping an addition only if the logic solver (limited to the
    //    requested level's deductions) can still finish the board. Extra
    //    cells can only make a board harder, so a refusal is permanent, and
    //    a few cells usually end up boxed in with no region that will take
    //    them.
    // 3. Refine: move single border cells between regions to place those
    //    leftover cells, to fix the shapes (no free one-cell giveaways, no
    //    region swallowing the board) and to raise the difficulty to exactly
    //    the requested tier. Every change is checked by the solver, so the
    //    board never stops being uniquely solvable by logic.

    const WEIGHTS = [1, 1, 2, 2, 3, 4, 6, 9];
    // Shape bias by number of same-region neighbours (1..4):
    const SHAPES = [
      [2, 2, 2, 2], // easygoing
      [2, 2, 2, 2],
      [1, 4, 8, 8], // compact blobs
      [6, 1, 1, 1], // stringy snakes
    ];
    const DR = [-1, 1, 0, 0];
    const DC = [0, 0, -1, 1];
    const HOLE = 100000; // shape penalty for a cell with no region yet

    function shapeLimits(N, level) {
      const normal = Math.max(N + 2, Math.min(Math.round(N * 2.5), ((N * N * 26) / 100) | 0));
      return {
        maxSingles: level === 0 && N >= 6 ? 1 : 0,
        maxTiny: Math.max(1, ((N + 2) / 3) | 0), // regions of one or two cells
        capNormal: normal,
        // Most boards get one sprawling "background" region.
        capBig: Math.max(normal, ((N * N * 34) / 100) | 0),
      };
    }

    function attempt(N, level, rng, maxChecks) {
      const NN = N * N;
      const S = solverFor(N);
      const reg = S.reg;
      const target = level + 1;
      const lim = shapeLimits(N, level);
      const sol = randomSolution(N, rng);
      if (!sol) return null;

      const isQueen = new Uint8Array(NN);
      const weight = new Int32Array(N);
      const style = new Int8Array(N);
      const cap = new Int32Array(N).fill(lim.capNormal);
      const size = new Int32Array(N).fill(1);
      S.clear();
      for (let r = 0; r < N; r++) {
        S.addCell(r * N + sol[r], r);
        isQueen[r * N + sol[r]] = 1;
        weight[r] = WEIGHTS[rng.int(WEIGHTS.length)];
        style[r] = rng.int(SHAPES.length);
      }
      if (rng.int(4) !== 0) {
        const bg = rng.int(N);
        cap[bg] = lim.capBig;
        weight[bg] = 14;
        style[bg] = 0;
      }

      // ── grow ──
      const bad = new Int32Array(NN);
      const pCell = new Int16Array(NN * 4);
      const pReg = new Int8Array(NN * 4);
      const pW = new Int32Array(NN * 4);
      const nb = new Int16Array(4);
      let holes = NN - N;
      let checks = 0;

      for (;;) {
        let np = 0;
        let total = 0;
        for (let i = 0; i < NN; i++) {
          if (reg[i] >= 0) continue;
          const r = (i / N) | 0;
          const c = i - r * N;
          nb[0] = r > 0 ? reg[i - N] : -1;
          nb[1] = r < N - 1 ? reg[i + N] : -1;
          nb[2] = c > 0 ? reg[i - 1] : -1;
          nb[3] = c < N - 1 ? reg[i + 1] : -1;
          let seen = 0;
          for (let k = 0; k < 4; k++) if (nb[k] >= 0) seen |= 1 << nb[k];
          seen &= ~bad[i];
          while (seen) {
            const g = ctz(seen);
            seen &= seen - 1;
            let same = 0;
            for (let k = 0; k < 4; k++) if (nb[k] === g) same++;
            let w = weight[g] * SHAPES[style[g]][same - 1];
            const sz = size[g];
            if (sz === 1) w *= 16;
            else if (sz === 2) w *= 6;
            else if (sz === 3) w *= 2;
            else if (sz >= cap[g]) w = 1;
            pCell[np] = i;
            pReg[np] = g;
            pW[np] = w;
            total += w;
            np++;
          }
        }
        if (np === 0) break; // done, or the leftover cells are boxed in

        let pick = rng.int(total);
        let j = 0;
        while (pick >= pW[j]) pick -= pW[j++];
        const cell = pCell[j];
        const g = pReg[j];
        S.addCell(cell, g);
        checks++;
        if (S.grade(target) >= 0) {
          holes--;
          size[g]++;
        } else {
          S.removeCell(cell);
          bad[cell] |= 1 << g;
        }
      }

      // ── refine ──
      let singles = 0;
      let tiny = 0;
      let over = 0;
      for (let g = 0; g < N; g++) {
        const sz = size[g];
        if (sz === 1) singles++;
        if (sz <= 2) tiny++;
        if (sz > cap[g]) over += (sz - cap[g]) * (sz - cap[g]);
      }
      function pen(sg, ti, ov) {
        return 64 * Math.max(0, sg - lim.maxSingles) + 8 * Math.max(0, ti - lim.maxTiny) + ov;
      }
      let mSg = 0;
      let mTi = 0;
      let mOv = 0;
      function grow1(B) {
        const b = size[B];
        const cb = cap[B];
        if (b === 1) mSg--;
        if (b === 2) mTi--;
        if (b >= cb) mOv += (b + 1 - cb) * (b + 1 - cb) - (b - cb) * (b - cb);
      }
      // Shape penalty if a still-unassigned cell joined region B.
      function penFill(B) {
        mSg = singles;
        mTi = tiny;
        mOv = over;
        grow1(B);
        return pen(mSg, mTi, mOv);
      }
      // Shape penalty if one cell moved from region A to region B.
      function penMove(A, B) {
        const a = size[A];
        const ca = cap[A];
        mSg = singles;
        mTi = tiny;
        mOv = over;
        if (a === 2) mSg++;
        if (a === 3) mTi++;
        if (a > ca) mOv -= (a - ca) * (a - ca) - (a - 1 - ca) * (a - 1 - ca);
        grow1(B);
        return pen(mSg, mTi, mOv);
      }

      const stack = new Int16Array(NN);
      const mark = new Int32Array(NN);
      let stamp = 0;
      // Would region A stay in one piece without cell c?
      function staysConnected(c, A) {
        const r0 = (c / N) | 0;
        const c0 = c - r0 * N;
        let first = -1;
        let need = 0;
        for (let k = 0; k < 4; k++) {
          const r = r0 + DR[k];
          const cc = c0 + DC[k];
          if (r < 0 || cc < 0 || r >= N || cc >= N) continue;
          const j = r * N + cc;
          if (reg[j] === A) {
            if (first < 0) first = j;
            need++;
          }
        }
        if (need <= 1) return need === 1;
        stamp++;
        mark[c] = stamp;
        mark[first] = stamp;
        let sp = 0;
        stack[sp++] = first;
        let seen = 1;
        while (sp) {
          const u = stack[--sp];
          const ur = (u / N) | 0;
          const uc = u - ur * N;
          for (let k = 0; k < 4; k++) {
            const r = ur + DR[k];
            const cc = uc + DC[k];
            if (r < 0 || cc < 0 || r >= N || cc >= N) continue;
            const j = r * N + cc;
            if (reg[j] === A && mark[j] !== stamp) {
              mark[j] = stamp;
              stack[sp++] = j;
              seen++;
            }
          }
        }
        return seen === size[A] - 1;
      }

      function diffScore() {
        const k = S.counts;
        return k[1] + 8 * k[2] + 64 * k[3] + 512 * k[4];
      }

      let tier = S.grade(target);
      let diff = diffScore();
      let P = pen(singles, tiny, over) + HOLE * holes;
      let moves = 0;
      const impC = new Int16Array(NN * 4);
      const impB = new Int8Array(NN * 4);
      const sideC = new Int16Array(NN * 4);
      const sideB = new Int8Array(NN * 4);
      const sideW = new Int8Array(NN * 4);
      // Moves refused since the board last changed: don't retry them yet.
      const tabu = new Int32Array(NN);

      while (checks < maxChecks && !(P === 0 && tier === target)) {
        let nImp = 0;
        let nSide = 0;
        let sideTotal = 0;
        for (let c = 0; c < NN; c++) {
          if (isQueen[c]) continue;
          const A = reg[c];
          const r = (c / N) | 0;
          const cc = c - r * N;
          nb[0] = r > 0 ? reg[c - N] : -1;
          nb[1] = r < N - 1 ? reg[c + N] : -1;
          nb[2] = cc > 0 ? reg[c - 1] : -1;
          nb[3] = cc < N - 1 ? reg[c + 1] : -1;
          if (A < 0) {
            // Unplaced: joining any neighbouring region is an improvement.
            let seenH = tabu[c];
            for (let k = 0; k < 4; k++) {
              const B = nb[k];
              if (B < 0 || (seenH >> B) & 1) continue;
              seenH |= 1 << B;
              impC[nImp] = c;
              impB[nImp++] = B;
            }
            continue;
          }
          let seen = (1 << A) | tabu[c];
          let inA = 0;
          for (let k = 0; k < 4; k++) if (nb[k] === A) inA++;
          for (let k = 0; k < 4; k++) {
            const B = nb[k];
            if (B < 0 || (seen >> B) & 1) continue;
            seen |= 1 << B;
            const p = penMove(A, B) + HOLE * holes;
            if (p < P) {
              impC[nImp] = c;
              impB[nImp++] = B;
            } else if (p === P) {
              let inB = 0;
              for (let q = 0; q < 4; q++) if (nb[q] === B) inB++;
              // Prefer moves that leave a smoother outline.
              const w = inB > inA ? 4 : inB === inA ? 2 : 1;
              sideC[nSide] = c;
              sideB[nSide] = B;
              sideW[nSide++] = w;
              sideTotal += w;
            }
          }
        }
        let c;
        let B;
        let improving;
        if (nImp > 0) {
          const j = rng.int(nImp);
          c = impC[j];
          B = impB[j];
          improving = true;
        } else if (nSide > 0) {
          let pick = rng.int(sideTotal);
          let j = 0;
          while (pick >= sideW[j]) pick -= sideW[j++];
          c = sideC[j];
          B = sideB[j];
          improving = false;
        } else {
          break;
        }
        const A = reg[c];
        if (A >= 0 && !staysConnected(c, A)) {
          tabu[c] |= 1 << B;
          continue;
        }
        const newP = (A >= 0 ? penMove(A, B) : penFill(B)) + HOLE * (A >= 0 ? holes : holes - 1);
        const nSg = mSg;
        const nTi = mTi;
        const nOv = mOv;
        if (A >= 0) S.removeCell(c);
        S.addCell(c, B);
        checks++;
        const t = S.grade(target);
        let ok = t >= 0;
        let d = 0;
        if (ok) {
          d = diffScore();
          // A sideways step must not make the board easier.
          if (!improving) ok = tier === target ? t === target : d >= diff;
        }
        if (ok) {
          if (A >= 0) size[A]--;
          else holes--;
          size[B]++;
          singles = nSg;
          tiny = nTi;
          over = nOv;
          P = newP;
          tier = t;
          diff = d;
          moves++;
          tabu.fill(0);
        } else {
          S.removeCell(c);
          if (A >= 0) S.addCell(c, A);
          tabu[c] |= 1 << B;
        }
      }
      if (P !== 0 || tier !== target) return null;
      S.grade(target);
      return {
        sol: sol, reg: Int8Array.from(reg), tier: tier,
        counts: Array.prototype.slice.call(S.counts), checks: checks, moves: moves,
      };
    }

    // ───────────────────────── generator, big boards ─────────────────────────
    //
    // The generator above grows regions into empty space and leaves a few
    // cells that no neighbour will take; tidying those up by trial and error
    // stops working long before 100×100. So big boards never have empty
    // space. Every cell starts in one "sea" region, with each of the other
    // queens an island of one cell, which is a complete board that solves
    // itself. Islands then take cells from the sea one at a time, and a cell
    // is kept only if the solver can still finish the board. Whatever the
    // islands cannot take stays sea, so at every step there is a whole,
    // valid puzzle on the table and nothing is left over at the end.

    const SEED_SIZE = 3; // every island gets this many cells before any gets more
    // The eight cells around a cell, clockwise from north.
    const RING_R = [-1, -1, 0, 1, 1, 1, 0, -1];
    const RING_C = [0, 1, 1, 1, 0, -1, -1, -1];

    function wideLimits(N, level) {
      return {
        maxSingles: level === 0 ? 1 : 0,
        maxTiny: Math.max(1, ((N + 2) / 3) | 0),
        cap: Math.max(Math.round(N * 2.5), ((N * N * 5) / 100) | 0),
        seaMax: ((N * N * 42) / 100) | 0,
      };
    }

    function attemptWide(N, level, rng) {
      const NN = N * N;
      const S = solverFor(N);
      const reg = S.reg;
      const target = level + 1;
      // Sets of three and what-ifs are dear to search for on a board this
      // size, so routine checks search up to pairs and the hardest tier is
      // searched for on a budget (see `give` below).
      const scan = target < 3 ? target : 3;
      const lim = wideLimits(N, level);
      const sol = randomSolution(N, rng);
      if (!sol) return null;

      const sea = rng.int(N);
      const size = new Int32Array(N);
      const weight = new Int32Array(N);
      const style = new Int8Array(N);
      S.clear();
      for (let i = 0; i < NN; i++) {
        const r = (i / N) | 0;
        const g = sol[r] === i - r * N ? r : sea;
        S.addCell(i, g);
        size[g]++;
      }
      for (let g = 0; g < N; g++) {
        weight[g] = WEIGHTS[rng.int(WEIGHTS.length)];
        style[g] = rng.int(SHAPES.length);
      }
      if (S.check(target, scan) < 0) return null;
      S.remember();

      const mark = new Int32Array(NN);
      const stack = new Int16Array(NN);
      let stamp = 0;

      function isIn(r, c, g) {
        return r >= 0 && c >= 0 && r < N && c < N && reg[r * N + c] === g;
      }

      // Would region g stay in one piece without its cell x?
      function holds(x, g) {
        const r = (x / N) | 0;
        const c = x - r * N;
        let sides = 0;
        let joined = 0;
        for (let k = 0; k < 8; k += 2) {
          if (!isIn(r + RING_R[k], c + RING_C[k], g)) continue;
          sides++;
          const k2 = (k + 2) & 7;
          if (isIn(r + RING_R[k + 1], c + RING_C[k + 1], g) && isIn(r + RING_R[k2], c + RING_C[k2], g)) joined++;
        }
        if (sides <= 1) return sides === 1;
        // Neighbours on several sides that meet again around the corner are safe.
        if (sides - joined <= 1) return true;
        // Otherwise flood from one side until the others turn up (or don't).
        stamp += 2;
        mark[x] = stamp;
        let first = -1;
        let need = 0;
        for (let k = 0; k < 4; k++) {
          if (!isIn(r + DR[k], c + DC[k], g)) continue;
          const j = (r + DR[k]) * N + c + DC[k];
          if (first < 0) first = j;
          else {
            mark[j] = stamp - 1;
            need++;
          }
        }
        let sp = 0;
        stack[sp++] = first;
        mark[first] = stamp;
        while (sp) {
          const u = stack[--sp];
          const ur = (u / N) | 0;
          const uc = u - ur * N;
          for (let k = 0; k < 4; k++) {
            const rr = ur + DR[k];
            const cc = uc + DC[k];
            if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue;
            const j = rr * N + cc;
            if (reg[j] !== g || mark[j] === stamp) continue;
            if (mark[j] === stamp - 1 && --need === 0) return true;
            mark[j] = stamp;
            stack[sp++] = j;
          }
        }
        return false;
      }

      // Sides (N, S, W, E bits) from which a sea cell has already been
      // turned down. A refusal can lapse as the board changes, so these are
      // wiped for one more round once growth dries up.
      const bad = new Uint8Array(NN);
      let pc = new Int16Array(1024);
      let pg = new Int8Array(1024);
      let pw = new Int32Array(1024);
      let np = 0;
      let total = 0;
      let checks = 0;
      let moves = 0;
      let hardLeft = target === 4 ? 3 * N : 0;

      // Every (sea cell, neighbouring island) pair worth trying. Islands
      // still below the seed size go first, smallest first, and alone.
      function gather(all) {
        let cls = SEED_SIZE;
        np = 0;
        total = 0;
        for (let i = 0; i < NN; i++) {
          if (reg[i] !== sea) continue;
          const r = (i / N) | 0;
          const c = i - r * N;
          if (sol[r] === c) continue;
          for (let k = 0; k < 4; k++) {
            if (!all && (bad[i] >> k) & 1) continue;
            const rr = r + DR[k];
            const cc = c + DC[k];
            if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue;
            const g = reg[rr * N + cc];
            if (g === sea) continue;
            const sz = size[g];
            if (sz >= lim.cap) continue;
            let same = 0;
            let earlier = false;
            for (let q = 0; q < 4; q++) {
              const r2 = r + DR[q];
              const c2 = c + DC[q];
              if (r2 < 0 || c2 < 0 || r2 >= N || c2 >= N || reg[r2 * N + c2] !== g) continue;
              same++;
              if (q < k) earlier = true;
            }
            if (earlier) continue;
            const k2 = sz < SEED_SIZE ? sz : SEED_SIZE;
            if (k2 > cls) continue;
            if (k2 < cls) {
              cls = k2;
              np = 0;
              total = 0;
            }
            if (np === pc.length) {
              const c2 = new Int16Array(np * 2);
              const g2 = new Int8Array(np * 2);
              const w2 = new Int32Array(np * 2);
              c2.set(pc);
              g2.set(pg);
              w2.set(pw);
              pc = c2;
              pg = g2;
              pw = w2;
            }
            const w = weight[g] * SHAPES[style[g]][same - 1];
            pc[np] = i;
            pg[np] = g;
            pw[np++] = w;
            total += w;
          }
        }
      }

      function refuse(x, g) {
        const r = (x / N) | 0;
        const c = x - r * N;
        for (let k = 0; k < 4; k++) {
          const rr = r + DR[k];
          const cc = c + DC[k];
          if (rr >= 0 && cc >= 0 && rr < N && cc < N && reg[rr * N + cc] === g) bad[x] |= 1 << k;
        }
      }

      // Hand sea cell x to island g if the board survives it.
      function give(x, g, scanTier) {
        if (!holds(x, sea)) return false;
        S.removeCell(x);
        S.addCell(x, g);
        checks++;
        let ok = S.check(target, scanTier) >= 0;
        if (!ok && scanTier < target && hardLeft > 0 && rng.int(N) < 20) {
          // Now and then, see whether the hardest tier would rescue the
          // move. This is where a Hard board gets its hard steps.
          hardLeft--;
          checks++;
          ok = S.check(target, target) >= 0;
        }
        if (ok) {
          S.remember();
          size[g]++;
          size[sea]--;
          moves++;
          return true;
        }
        S.removeCell(x);
        S.addCell(x, sea);
        return false;
      }

      // Openers. A board has to start somewhere, and left to itself growth
      // starts it from one-cell islands: the last few can then never grow,
      // because everything else has come to lean on them. So before anything
      // else a few islands are paired up as a start that needs no free
      // queen: one takes a second cell, and the island whose queen shares a
      // line with that cell takes a second cell along the same line. The
      // second island now fits in one line, which rules the first one's
      // extra cell out and puts its queen on the board.
      function seaCell(r, c) {
        return isIn(r, c, sea) && sol[r] !== c;
      }

      function opener(a) {
        const r = a;
        const c = sol[a];
        const first = rng.int(4);
        for (let t = 0; t < 4; t++) {
          const k = (first + t) & 3;
          const xr = r + DR[k];
          const xc = c + DC[k];
          if (!seaCell(xr, xc)) continue;
          // The island whose queen is in the line crossing ours at x.
          let b = xr;
          if (k >= 2) for (b = 0; sol[b] !== xc; b++);
          if (b === sea || size[b] !== 1) continue;
          const side = rng.int(2) * 2 - 1;
          for (let u = 0; u < 2; u++) {
            const step = u ? -side : side;
            const yr = k >= 2 ? b + step : b;
            const yc = k >= 2 ? xc : sol[b] + step;
            if (!seaCell(yr, yc)) continue;
            const x = xr * N + xc;
            const y = yr * N + yc;
            if (!holds(x, sea)) continue;
            S.removeCell(x);
            S.addCell(x, a);
            if (holds(y, sea)) {
              S.removeCell(y);
              S.addCell(y, b);
              checks++;
              if (S.check(target, scan) >= 0) {
                S.remember();
                size[a]++;
                size[b]++;
                size[sea] -= 2;
                moves += 2;
                return true;
              }
              S.removeCell(y);
              S.addCell(y, sea);
            }
            S.removeCell(x);
            S.addCell(x, sea);
          }
        }
        return false;
      }

      for (let want = Math.max(2, (N / 2) | 0), tries = 4 * N; want > 0 && tries > 0; tries--) {
        const a = rng.int(N);
        if (a !== sea && size[a] === 1 && opener(a)) want--;
      }

      for (let round = 0; round < 2; round++) {
        let grew = false;
        for (;;) {
          gather(false);
          if (!np) break;
          // Draw a batch from this list before looking for new pairs: on a
          // big board the list barely changes from one move to the next.
          let batch = Math.max(4, Math.min(np >> 1, N));
          while (batch-- > 0 && total > 0) {
            let pick = rng.int(total);
            let j = 0;
            while (pick >= pw[j]) pick -= pw[j++];
            const x = pc[j];
            const g = pg[j];
            total -= pw[j];
            pw[j] = 0;
            if (reg[x] !== sea) continue;
            if (give(x, g, scan)) grew = true;
            else refuse(x, g);
          }
        }
        if (!grew) break;
        bad.fill(0);
      }

      let tier = S.grade(4);
      if (tier >= 0 && tier < target && target === 4) {
        // No hard step yet: go round the shore once more with the full
        // search, and stop at the first move that needs one.
        gather(true);
        for (let left = Math.min(np, 4 * N); left > 0 && tier < target; left--) {
          let pick = rng.int(total);
          let j = 0;
          while (pick >= pw[j]) pick -= pw[j++];
          total -= pw[j];
          pw[j] = 0;
          if (reg[pc[j]] === sea && give(pc[j], pg[j], target)) tier = S.grade(4);
        }
      }
      let singles = 0;
      let tiny = 0;
      for (let g = 0; g < N; g++) {
        if (size[g] === 1) singles++;
        if (size[g] <= 2) tiny++;
      }
      if (tier !== target) return null;
      if (singles > lim.maxSingles || tiny > lim.maxTiny || size[sea] > lim.seaMax) return null;
      return {
        sol: sol, reg: Int8Array.from(reg), tier: tier,
        counts: Array.prototype.slice.call(S.counts), checks: checks, moves: moves,
      };
    }

    // Number the regions in reading order so their ids say nothing about
    // where the queens are.
    function relabel(reg, N) {
      const map = new Int8Array(N).fill(-1);
      let next = 0;
      const out = new Int8Array(reg.length);
      for (let i = 0; i < reg.length; i++) {
        if (map[reg[i]] < 0) map[reg[i]] = next++;
        out[i] = map[reg[i]];
      }
      return out;
    }

    const ATTEMPTS_PER_LEVEL = 60;
    const WIDE_ATTEMPTS_PER_LEVEL = 20;

    // opts: { N, level, seedHi, seedLo }. Deterministic for a given input.
    // `level` is what was asked for; `tier - 1` is what the board delivers
    // (they differ only on tiny boards that can't reach the harder tiers).
    function generate(opts) {
      const N = opts.N | 0;
      const level = opts.level | 0;
      if (N < MIN_N || N > MAX_N || level < 0 || level > 3) return null;
      const wide = N > SMALL_N;
      let attempts = 0;
      for (let lvl = level; lvl >= 0; lvl--) {
        for (let a = 0; a < (wide ? WIDE_ATTEMPTS_PER_LEVEL : ATTEMPTS_PER_LEVEL); a++) {
          attempts++;
          const rng = makeRng(opts.seedLo | 0, opts.seedHi | 0, (N << 8) | lvl, a);
          const res = wide ? attemptWide(N, lvl, rng) : attempt(N, lvl, rng, 20 * N * N);
          if (!res) continue;
          return {
            N: N, level: level, tier: res.tier, version: VERSION,
            reg: relabel(res.reg, N), sol: res.sol,
            counts: res.counts, attempts: attempts, checks: res.checks, moves: res.moves,
          };
        }
      }
      return null;
    }

    // ───────────────────────── hints ─────────────────────────

    // marks: one entry per cell — 0 empty, 1 crossed out, 2 queen.
    // Returns null when there is nothing left to do, a 'mistake' report if
    // the marks contradict the solution, or the simplest next deduction.
    function hint(puzzle, marks) {
      const N = puzzle.N;
      const NN = N * N;
      const sol = puzzle.sol;
      const queens = [];
      const crosses = [];
      let right = 0;
      for (let i = 0; i < NN; i++) {
        const r = (i / N) | 0;
        const isSol = sol[r] === i - r * N;
        if (marks[i] === 2) {
          if (isSol) right++;
          else queens.push(i);
        } else if (marks[i] === 1 && isSol) {
          crosses.push(i);
        }
      }
      if (queens.length || crosses.length) return { tier: 0, type: 'mistake', queens: queens, crosses: crosses };
      if (right === N) return null;

      const S = solverFor(N);
      S.load(puzzle.reg);
      S.reset();
      for (let i = 0; i < NN; i++) if (marks[i] === 2) S.placeQueen((i / N) | 0, i % N);
      for (let i = 0; i < NN; i++) if (marks[i] === 1) S.eliminate(i);
      const step = S.explainNext();
      if (step) return step;
      // No deduction within the rule set (can't happen on generated boards):
      // fall back to simply giving a queen away.
      for (let r = 0; r < N; r++) {
        if (marks[r * N + sol[r]] !== 2) return { tier: 5, type: 'reveal', cell: r * N + sol[r] };
      }
      return null;
    }

    // ───────────────────────── share codes ─────────────────────────
    //
    // A code is 9 bytes in URL-safe base64 (12 characters):
    //   checksum, then version+level, size, and a 48-bit seed.
    // The payload is scrambled with a keystream derived from the checksum so
    // codes look random, and a mistyped code is rejected rather than quietly
    // opening some other puzzle.

    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

    function crc8(bytes, n) {
      let c = 0x5a;
      for (let i = 0; i < n; i++) {
        c ^= bytes[i];
        for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
      }
      return c;
    }

    function scramble(bytes, key) {
      let k = key;
      for (let i = 0; i < 8; i++) {
        k = (k * 73 + 41) & 0xff;
        bytes[i] ^= k;
      }
    }

    function encode(p) {
      const b = new Uint8Array(8);
      b[0] = (VERSION << 4) | (p.level & 15);
      b[1] = p.N & 255;
      b[2] = (p.seedHi >>> 8) & 255;
      b[3] = p.seedHi & 255;
      b[4] = (p.seedLo >>> 24) & 255;
      b[5] = (p.seedLo >>> 16) & 255;
      b[6] = (p.seedLo >>> 8) & 255;
      b[7] = p.seedLo & 255;
      const c = crc8(b, 8);
      scramble(b, c);
      const all = [c, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]];
      let out = '';
      for (let i = 0; i < 9; i += 3) {
        const v = (all[i] << 16) | (all[i + 1] << 8) | all[i + 2];
        out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
      }
      return out;
    }

    // Returns { N, level, seedHi, seedLo } or { error: 'format' | 'checksum'
    // | 'version' | 'range' }.
    function decode(text) {
      const str = String(text || '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (str.length !== 12) return { error: 'format' };
      const all = [];
      for (let i = 0; i < 12; i += 4) {
        let v = 0;
        for (let k = 0; k < 4; k++) {
          const d = B64.indexOf(str[i + k]);
          if (d < 0) return { error: 'format' };
          v = (v << 6) | d;
        }
        all.push((v >> 16) & 255, (v >> 8) & 255, v & 255);
      }
      const c = all[0];
      const b = new Uint8Array(all.slice(1));
      scramble(b, c);
      if (crc8(b, 8) !== c) return { error: 'checksum' };
      if (b[0] >> 4 !== VERSION) return { error: 'version' };
      const level = b[0] & 15;
      const N = b[1];
      if (level > 3 || N < MIN_N || N > MAX_N) return { error: 'range' };
      return {
        N: N, level: level,
        seedHi: (b[2] << 8) | b[3],
        seedLo: ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0,
      };
    }

    // The seed for a calendar day (dateInt like 20261203).
    function dailySeed(dateInt) {
      return {
        seedHi: fmix(Math.imul(dateInt, 0x9e3779b1) ^ 0xda11) & 0xffff,
        seedLo: fmix(dateInt ^ 0x51ed270b) >>> 0,
      };
    }

    function countSolutions(reg, N, limit) {
      const S = solverFor(N);
      S.load(reg);
      return S.countSolutions(limit);
    }

    // Hardest deduction tier (0-4) a full board needs, or -1 if it can't be
    // solved by the rule set at all.
    function gradeBoard(reg, N) {
      const S = solverFor(N);
      S.load(reg);
      return S.grade(4);
    }

    return {
      VERSION: VERSION, MIN_N: MIN_N, MAX_N: MAX_N, LEVELS: LEVELS,
      generate: generate, hint: hint, encode: encode, decode: decode, dailySeed: dailySeed,
      countSolutions: countSolutions, gradeBoard: gradeBoard,
      // exposed for tests
      SMALL_N: SMALL_N, makeRng: makeRng, randomSolution: randomSolution, solverFor: solverFor,
      Solver: Solver, WideSolver: WideSolver, attempt: attempt, attemptWide: attemptWide,
    };
  }

  if (typeof module === 'object' && module.exports) module.exports = createEngine;
  else root.createCoronetEngine = createEngine;
})(typeof self !== 'undefined' ? self : this);
