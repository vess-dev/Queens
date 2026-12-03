/*
 * Engine self-test. Run with:  node tests/engine.test.js [--full]
 *
 * After a deliberate change to the generator (and a VERSION bump in
 * js/engine.js), refresh the stored fingerprints with:
 *   node tests/engine.test.js --update-golden
 *
 * Checks, for a spread of sizes and difficulties, that every generated
 * board is deterministic, has exactly one solution (verified by separate
 * counters that share no code with the engine), needs exactly the
 * advertised deduction tier, has well-formed regions, and can be walked
 * from empty to solved using nothing but the hint engine.
 *
 * Boards past 20×20 come from a second solver and generator. Those two
 * solvers are also run against each other on small boards, where both work.
 */
'use strict';

const path = require('path');
const createEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
const E = createEngine();
const full = process.argv.includes('--full');

let failures = 0;
function check(cond, msg) {
  if (!cond) {
    failures++;
    console.error('  FAIL: ' + msg);
  }
}

// Plain row-by-row backtracking; deliberately naive and independent.
function countNaive(reg, N, limit) {
  let count = 0;
  const usedC = new Uint8Array(N);
  const usedG = new Uint8Array(N);
  (function rec(r, prev) {
    if (count >= limit) return;
    if (r === N) {
      count++;
      return;
    }
    for (let c = 0; c < N; c++) {
      if (usedC[c] || Math.abs(c - prev) <= 1) continue;
      const g = reg[r * N + c];
      if (usedG[g]) continue;
      usedC[c] = usedG[g] = 1;
      rec(r + 1, c);
      usedC[c] = usedG[g] = 0;
    }
  })(0, -9);
  return count;
}

function regionsOk(p) {
  const N = p.N;
  const NN = N * N;
  const size = new Array(N).fill(0);
  for (let i = 0; i < NN; i++) {
    if (p.reg[i] < 0 || p.reg[i] >= N) return 'region id out of range';
    size[p.reg[i]]++;
  }
  if (size.some((s) => s === 0)) return 'empty region';
  // reading-order labels
  let next = 0;
  for (let i = 0; i < NN; i++) {
    if (p.reg[i] > next) return 'labels not in reading order';
    if (p.reg[i] === next) next++;
  }
  // contiguity
  for (let g = 0; g < N; g++) {
    const start = p.reg.indexOf(g);
    const seen = new Set([start]);
    const stack = [start];
    while (stack.length) {
      const u = stack.pop();
      const r = Math.floor(u / N);
      const c = u % N;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue;
        const j = rr * N + cc;
        if (p.reg[j] === g && !seen.has(j)) {
          seen.add(j);
          stack.push(j);
        }
      }
    }
    if (seen.size !== size[g]) return 'region ' + g + ' is not contiguous';
  }
  return null;
}

function solutionOk(p) {
  const N = p.N;
  const cols = new Set();
  const regs = new Set();
  for (let r = 0; r < N; r++) {
    const c = p.sol[r];
    if (cols.has(c)) return 'column reused';
    cols.add(c);
    const g = p.reg[r * N + c];
    if (regs.has(g)) return 'region reused';
    regs.add(g);
    if (r > 0 && Math.abs(p.sol[r - 1] - c) <= 1) return 'queens touch';
  }
  return null;
}

// Solve using only hints; returns the hardest tier a hint needed.
//
// Every hint is also checked here, against the rules of the game and with
// none of the engine's code: a queen is only accepted where its row, column
// or region really has one open cell left, and a cell is only crossed out
// when the stated reason really rules it out. A walk that passes and ends
// with every queen placed is therefore a proof that the board has exactly
// one solution, whatever its size.
function hintWalk(p, tag) {
  const N = p.N;
  const NN = N * N;
  const marks = new Uint8Array(NN);
  const open = new Uint8Array(NN).fill(1); // not crossed out, not attacked by a queen on the board
  const queen = new Uint8Array(NN);
  const KINDS = { row: 0, col: 1, region: 2 };
  const key = (kind, i) => (kind === 'row' ? Math.floor(i / N) : kind === 'col' ? i % N : p.reg[i]);
  const unitOpen = (kind, index) => {
    const out = [];
    for (let i = 0; i < NN; i++) if (open[i] && key(kind, i) === index) out.push(i);
    return out;
  };
  const attacks = (a, b) => {
    const ar = Math.floor(a / N);
    const br = Math.floor(b / N);
    const ac = a % N;
    const bc = b % N;
    return ar === br || ac === bc || p.reg[a] === p.reg[b] || (Math.abs(ar - br) <= 1 && Math.abs(ac - bc) <= 1);
  };
  const crown = (state, q) => {
    state.queen[q] = 1;
    for (let j = 0; j < NN; j++) if (j !== q && state.open[j] && attacks(q, j)) state.open[j] = 0;
  };
  // Does a queen on `cell` leave, after the forced queens that follow, a
  // row, column or region with no open cell?
  const deadEnd = (cell) => {
    const st = { open: Uint8Array.from(open), queen: Uint8Array.from(queen) };
    crown(st, cell);
    for (let again = true; again; ) {
      again = false;
      for (const kind of ['row', 'col', 'region']) {
        for (let u = 0; u < N; u++) {
          let n = 0;
          let last = -1;
          for (let i = 0; i < NN; i++) {
            if (st.open[i] && key(kind, i) === u) {
              n++;
              last = i;
            }
          }
          if (n === 0) return true;
          if (n === 1 && !st.queen[last]) {
            crown(st, last);
            again = true;
          }
        }
      }
    }
    return false;
  };
  const bad = (h, why) => {
    check(false, `${tag}: unsound ${h.type} hint (${why})`);
    return -4;
  };

  let maxTier = 0;
  let placed = 0;
  for (let guard = 0; guard < NN * 4; guard++) {
    const h = E.hint(p, marks);
    if (!h) {
      if (placed !== N) return -5;
      for (let r = 0; r < N; r++) if (!queen[r * N + p.sol[r]]) return -5;
      return maxTier;
    }
    if (h.type === 'mistake' || h.type === 'reveal') return -1;
    if (h.tier > maxTier) maxTier = h.tier;
    if (h.type === 'single') {
      const cells = unitOpen(h.unit.kind, h.unit.index);
      if (cells.length !== 1 || cells[0] !== h.cell || queen[h.cell]) return bad(h, 'not the only open cell');
      marks[h.cell] = 2;
      crown({ open, queen }, h.cell);
      placed++;
      continue;
    }
    const out = h.type === 'chain' ? [h.cell] : h.cells;
    if (!out.length) return -2;
    for (const c of out) if (!open[c] || queen[c]) return bad(h, 'crosses out a cell that is not open');
    if (h.type === 'confine') {
      const from = unitOpen(h.from.kind, h.from.index);
      if (!from.length || h.from.kind === h.into.kind) return bad(h, 'no such unit');
      for (const i of from) if (key(h.into.kind, i) !== h.into.index) return bad(h, 'unit is not confined');
      for (const c of out) {
        if (key(h.into.kind, c) !== h.into.index || key(h.from.kind, c) === h.from.index) return bad(h, 'cell outside the claim');
      }
    } else if (h.type === 'wipeout') {
      const unit = unitOpen(h.unit.kind, h.unit.index);
      if (!unit.length) return bad(h, 'no such unit');
      for (const c of out) {
        if (key(h.unit.kind, c) === h.unit.index) return bad(h, 'cell inside the unit');
        for (const u of unit) if (!attacks(c, u)) return bad(h, 'cell does not attack the whole unit');
      }
    } else if (h.type === 'set') {
      const k = h.aUnits.length;
      if (k < 2 || h.bUnits.length !== k || h.aKind === h.bKind || !(h.aKind in KINDS) || !(h.bKind in KINDS)) return bad(h, 'malformed');
      if (new Set(h.aUnits).size !== k || new Set(h.bUnits).size !== k) return bad(h, 'repeated unit');
      // k units whose queens must all fall in the same k lines fill them.
      for (const a of h.aUnits) {
        const cells = unitOpen(h.aKind, a);
        if (!cells.length) return bad(h, 'no such unit');
        for (const i of cells) if (!h.bUnits.includes(key(h.bKind, i))) return bad(h, 'units are not confined');
      }
      for (const c of out) {
        if (!h.bUnits.includes(key(h.bKind, c)) || h.aUnits.includes(key(h.aKind, c))) return bad(h, 'cell outside the set');
      }
    } else if (h.type === 'chain') {
      if (!deadEnd(h.cell)) return bad(h, 'the what-if does not dead-end');
    } else {
      return bad(h, 'unknown kind');
    }
    for (const c of out) {
      marks[c] = 1;
      open[c] = 0;
    }
  }
  return -3;
}

function fingerprint(p) {
  let h = 2166136261;
  for (let i = 0; i < p.reg.length; i++) h = Math.imul(h ^ p.reg[i], 16777619);
  for (let i = 0; i < p.sol.length; i++) h = Math.imul(h ^ p.sol[i], 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ── codes ──
console.log('share codes');
for (let i = 0; i < 2000; i++) {
  const p = { N: E.MIN_N + (i % (E.MAX_N - E.MIN_N + 1)), level: i % 4, seedHi: (i * 40503) & 0xffff, seedLo: (Math.imul(i, 2654435761) >>> 0) };
  const code = E.encode(p);
  const d = E.decode(code);
  check(/^[A-Za-z0-9_-]{12}$/.test(code), 'code format ' + code);
  check(d.N === p.N && d.level === p.level && d.seedHi === p.seedHi && d.seedLo === p.seedLo, 'round trip ' + code);
  // any single-character change must be caught
  const pos = i % 12;
  const alt = code[pos] === 'A' ? 'B' : 'A';
  const broken = code.slice(0, pos) + alt + code.slice(pos + 1);
  check(E.decode(broken).error !== undefined, 'typo not caught: ' + code + ' -> ' + broken);
}
check(E.decode('').error === 'format', 'empty code');
check(E.decode('not a code!!').error === 'format', 'junk code');
check(E.decode(E.encode({ N: E.MAX_N + 1, level: 0, seedHi: 1, seedLo: 2 })).error === 'range', 'oversized board accepted');
check(E.generate({ N: E.MAX_N + 1, level: 0, seedHi: 1, seedLo: 2 }) === null, 'oversized board generated');

// ── the two solvers must agree wherever both can run ──
// Take finished small boards, knock them about (move cells, punch holes) so
// most stop being solvable, and grade every one with both solvers.
console.log('solver agreement');
{
  let boards = 0;
  let bigOnly = 0;
  for (const N of full ? [5, 6, 7, 8, 9, 10, 12, 14, 16, 20] : [5, 6, 8, 10, 14, 20]) {
    const small = E.Solver(N);
    const big = E.WideSolver(N);
    const rng = E.makeRng(42, N, 7, 1);
    for (let b = 0; b < (full ? 24 : 8); b++) {
      const p = E.generate({ N, level: b % 4, seedHi: b + 1, seedLo: N * 1000 + b });
      const reg = Int8Array.from(p.reg);
      for (let step = 0; step < 40; step++) {
        if (step > 0) {
          const i = rng.int(N * N);
          const r = Math.floor(i / N);
          const c = i % N;
          if (p.sol[r] === c) continue;
          if (rng.int(4) === 0) reg[i] = -1;
          else {
            const near = [r > 0 ? i - N : -1, r < N - 1 ? i + N : -1, c > 0 ? i - 1 : -1, c < N - 1 ? i + 1 : -1].filter((j) => j >= 0 && reg[j] >= 0);
            if (!near.length) continue;
            reg[i] = reg[near[rng.int(near.length)]];
          }
        }
        boards++;
        small.load(reg);
        big.load(reg);
        // Up to pairs the two make the same deductions, so the same grade.
        for (let maxTier = 0; maxTier <= 3; maxTier++) {
          const a = small.grade(maxTier);
          const w = big.grade(maxTier);
          check(a === w, `${N}x${N} board ${b}.${step} up to tier ${maxTier}: small solver ${a}, big solver ${w}`);
        }
        // The big one tries fewer what-ifs, so it may give up where the
        // small one gets through, but never the other way round.
        const a4 = small.grade(4);
        const w4 = big.grade(4);
        if (w4 >= 0) check(a4 === w4, `${N}x${N} board ${b}.${step}: small solver ${a4}, big solver ${w4}`);
        else if (a4 >= 0) bigOnly++;
      }
    }
  }
  console.log(`  ${boards} boards graded alike (${bigOnly} where only the small solver's longer what-ifs got through)`);
}

// ── fixed fingerprints: these must never change without bumping VERSION ──
console.log('golden boards (generator v' + E.VERSION + ')');
const GOLDEN = require('./golden.json');
if (process.argv.includes('--update-golden')) {
  const fresh = GOLDEN.map((g) => {
    const opts = { N: g.N, level: g.level, seedHi: g.seedHi, seedLo: g.seedLo };
    return Object.assign(opts, { fp: fingerprint(E.generate(opts)) });
  });
  require('fs').writeFileSync(path.join(__dirname, 'golden.json'), JSON.stringify(fresh, null, 2) + '\n');
  console.log('golden.json rewritten for generator v' + E.VERSION);
  process.exit(0);
}
for (const g of GOLDEN) {
  const p = E.generate(g);
  check(p && fingerprint(p) === g.fp, `golden ${g.N}x${g.N} L${g.level} expected ${g.fp} got ${p && fingerprint(p)}`);
}

// ── boards ──
const sizes = full
  ? [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21, 22, 25, 32, 40, 50, 64, 75, 100]
  : [4, 5, 6, 7, 8, 9, 10, 12, 14, 21, 24, 32, 50];
console.log('size level |  avg ms  max ms | attempts | tier ok | hint walk');
for (const N of sizes) {
  const perCell = N > 64 ? 2 : N > E.SMALL_N ? (full ? 10 : 4) : full ? 25 : 8;
  for (let level = 0; level < 4; level++) {
    let tot = 0;
    let max = 0;
    let att = 0;
    let tierOk = 0;
    let walkOk = 0;
    for (let s = 0; s < perCell; s++) {
      const opts = { N, level, seedHi: (s * 7 + N) & 0xffff, seedLo: (Math.imul(s + 1, 0x9e3779b1) ^ (N * 131 + level)) >>> 0 };
      const t0 = process.hrtime.bigint();
      const p = E.generate(opts);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      tot += ms;
      if (ms > max) max = ms;
      const tag = `${N}x${N} L${level} #${s}`;
      check(!!p, tag + ': no board');
      if (!p) continue;
      att += p.attempts;
      const again = E.generate(opts);
      check(fingerprint(again) === fingerprint(p), tag + ': not deterministic');
      const rErr = regionsOk(p);
      check(!rErr, tag + ': ' + rErr);
      const sErr = solutionOk(p);
      check(!sErr, tag + ': ' + sErr);
      if (N <= 12) check(countNaive(p.reg, N, 2) === 1, tag + ': not unique (brute force)');
      check(E.countSolutions(p.reg, N, 2) === 1, tag + ': not unique (engine search)');
      const tier = E.gradeBoard(p.reg, N);
      check(tier === p.tier, tag + `: grade ${tier} != reported ${p.tier}`);
      if (p.tier === level + 1) tierOk++;
      else check(N <= 5, tag + `: wanted tier ${level + 1}, got ${p.tier}`);
      const walk = hintWalk(p, tag);
      check(walk === p.tier, tag + `: hint walk reached tier ${walk}, board is tier ${p.tier}`);
      if (walk === p.tier) walkOk++;
      const sizesByRegion = new Array(N).fill(0);
      for (const g of p.reg) sizesByRegion[g]++;
      const singles = sizesByRegion.filter((x) => x === 1).length;
      check(singles <= (level === 0 && N >= 6 ? 1 : 0), tag + ': too many one-cell regions');
      if (N > E.SMALL_N) check(Math.max(...sizesByRegion) <= 0.42 * N * N, tag + ': one region swallows the board');
    }
    console.log(
      `${String(N).padStart(3)}x${String(N).padEnd(3)} ${E.LEVELS[level].padEnd(8)} | ${(tot / perCell).toFixed(1).padStart(7)} ${max.toFixed(0).padStart(7)} | ${(att / perCell).toFixed(1).padStart(8)} | ${String(tierOk).padStart(4)}/${perCell} | ${String(walkOk).padStart(4)}/${perCell}`
    );
  }
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll engine checks passed.');
process.exit(failures ? 1 : 0);
