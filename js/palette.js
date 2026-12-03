/*
 * Coronet palette
 * ---------------
 * Region colours are not a fixed list: for every board size the palette is
 * computed so its colours sit as far apart as possible *to the eye*.
 *
 *   • Distances are measured in OKLab, a perceptually uniform colour space,
 *     so "far apart" means "looks different", not "has different numbers".
 *   • Colours are chosen by max-min dispersion: maximise the distance between
 *     the two most similar colours in the set.
 *   • The search starts in a gentle pastel gamut and only widens it (deeper,
 *     more saturated, paler colours) when the board needs more separation
 *     than the gentle gamut can give.
 *   • An optional colour-blind-safe mode also measures every pair as seen
 *     with protanopia and deuteranopia and optimises the worst case.
 *   • Finally colours are assigned to regions so that touching regions get
 *     the most different colours, and big regions get the calmer ones.
 *   • No screen can show a hundred colours that all look different, so the
 *     biggest boards share a small palette instead, the way a map does:
 *     regions that touch never match, and regions that match are kept as
 *     far apart as the board allows.
 */
(function (root) {
  'use strict';

  // ───────────── colour science (OKLab by Björn Ottosson) ─────────────

  function oklabToLinear(L, a, b) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }

  function linearToOklab(r, g, b) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  function gammaEncode(c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  function toHex(rgb) {
    let out = '#';
    for (let i = 0; i < 3; i++) {
      const v = Math.round(Math.min(1, Math.max(0, gammaEncode(rgb[i]))) * 255);
      out += (v < 16 ? '0' : '') + v.toString(16);
    }
    return out;
  }

  // Colour-vision-deficiency simulation in linear RGB
  // (Machado, Oliveira & Fernandes 2009, severity 1.0).
  const PROTAN = [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998];
  const DEUTAN = [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881];

  function applyMatrix(m, rgb) {
    return [
      Math.max(0, m[0] * rgb[0] + m[1] * rgb[1] + m[2] * rgb[2]),
      Math.max(0, m[3] * rgb[0] + m[4] * rgb[1] + m[5] * rgb[2]),
      Math.max(0, m[6] * rgb[0] + m[7] * rgb[1] + m[8] * rgb[2]),
    ];
  }

  // ───────────── candidates ─────────────

  // From gentle to bold. [Lmin, Lmax, Cmin, Cmax]
  // Lightness never drops below 0.63 so dark marks stay readable on top.
  const GAMUTS = [
    [0.76, 0.9, 0.06, 0.125],
    [0.72, 0.92, 0.05, 0.145],
    [0.69, 0.93, 0.04, 0.165],
    [0.66, 0.94, 0.03, 0.185],
    [0.63, 0.95, 0.02, 0.21],
  ];
  // Use the gentlest gamut whose closest pair is at least this far apart
  // (OKLab units; about 0.02 is a just-noticeable difference, so 0.16 is
  // roughly eight of them). Small boards get soft pastels; big boards trade
  // softness for separation, and past ~14 colours take the widest gamut.
  const ENOUGH = 0.16;

  function buildCandidates(g) {
    const out = [];
    const EPS = 1e-4;
    for (let L = g[0]; L <= g[1] + 1e-9; L += 0.02) {
      for (let C = g[2]; C <= g[3] + 1e-9; C += 0.0175) {
        // Keep the angular step roughly constant in distance, not in degrees.
        const steps = Math.max(12, Math.round((2 * Math.PI * C) / 0.012));
        for (let k = 0; k < steps; k++) {
          const h = (2 * Math.PI * k) / steps;
          const a = C * Math.cos(h);
          const b = C * Math.sin(h);
          const rgb = oklabToLinear(L, a, b);
          if (rgb[0] < -EPS || rgb[1] < -EPS || rgb[2] < -EPS || rgb[0] > 1 + EPS || rgb[1] > 1 + EPS || rgb[2] > 1 + EPS) continue;
          const p = applyMatrix(PROTAN, rgb);
          const d = applyMatrix(DEUTAN, rgb);
          out.push({
            L: L, C: C, h: (h * 180) / Math.PI, rgb: rgb,
            lab: [L, a, b],
            labP: linearToOklab(p[0], p[1], p[2]),
            labD: linearToOklab(d[0], d[1], d[2]),
          });
        }
      }
    }
    return out;
  }

  function d3(p, q) {
    const x = p[0] - q[0];
    const y = p[1] - q[1];
    const z = p[2] - q[2];
    return Math.sqrt(x * x + y * y + z * z);
  }

  function makeMetric(cvd) {
    if (!cvd) {
      return function (p, q) {
        return d3(p.lab, q.lab);
      };
    }
    return function (p, q) {
      return Math.min(d3(p.lab, q.lab), d3(p.labP, q.labP), d3(p.labD, q.labD));
    };
  }

  // ───────────── max-min dispersion ─────────────

  function disperse(cands, n, dist) {
    const m = cands.length;
    // Anchor: a soft coral, so every palette shares a familiar first note.
    const anchor = { lab: [0.8, 0.105, 0.05], labP: [0.8, 0.105, 0.05], labD: [0.8, 0.105, 0.05] };
    let first = 0;
    let bestD = Infinity;
    for (let i = 0; i < m; i++) {
      const d = d3(cands[i].lab, anchor.lab);
      if (d < bestD) {
        bestD = d;
        first = i;
      }
    }
    const chosen = [first];
    const near = new Float64Array(m).fill(Infinity);
    while (chosen.length < n) {
      const last = cands[chosen[chosen.length - 1]];
      let best = -1;
      let bd = -1;
      for (let i = 0; i < m; i++) {
        const d = dist(cands[i], last);
        if (d < near[i]) near[i] = d;
        if (near[i] > bd) {
          bd = near[i];
          best = i;
        }
      }
      chosen.push(best);
    }
    // Local search: let each colour in turn move to wherever it is farthest
    // from all the others. Never lowers the closest-pair distance.
    for (let sweep = 0; sweep < 12; sweep++) {
      let improved = false;
      for (let k = 0; k < n; k++) {
        let cur = Infinity;
        for (let j = 0; j < n; j++) if (j !== k) cur = Math.min(cur, dist(cands[chosen[k]], cands[chosen[j]]));
        let best = -1;
        let bd = cur + 1e-9;
        for (let i = 0; i < m; i++) {
          let d = Infinity;
          for (let j = 0; j < n && d > bd; j++) if (j !== k) d = Math.min(d, dist(cands[i], cands[chosen[j]]));
          if (d > bd) {
            bd = d;
            best = i;
          }
        }
        if (best >= 0) {
          chosen[k] = best;
          improved = true;
        }
      }
      if (!improved) break;
    }
    let minD = Infinity;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) minD = Math.min(minD, dist(cands[chosen[i]], cands[chosen[j]]));
    return { colors: chosen.map((i) => cands[i]), minDist: n > 1 ? minD : 1 };
  }

  const candCache = [];
  const paletteCache = {};

  // n distinct colours. opts.cvd = true for the colour-blind-safe variant.
  function forSize(n, opts) {
    const cvd = !!(opts && opts.cvd);
    const key = n + (cvd ? 'c' : 'n');
    if (paletteCache[key]) return paletteCache[key];
    const dist = makeMetric(cvd);
    const tried = [];
    function run(g) {
      if (!tried[g]) {
        if (!candCache[g]) candCache[g] = buildCandidates(GAMUTS[g]);
        tried[g] = disperse(candCache[g], n, dist);
        tried[g].gamut = g;
      }
      return tried[g];
    }
    // Wider gamuts separate better, so binary-search for the gentlest one
    // that separates enough; if none does, take the widest.
    let lo = 0;
    let hi = GAMUTS.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (run(mid).minDist >= ENOUGH) hi = mid;
      else lo = mid + 1;
    }
    const best = run(lo);
    return remember(key, best.colors.map((c) => ({
      hex: toHex(c.rgb), L: c.L, C: c.C, h: c.h, lab: c.lab, labP: c.labP, labD: c.labD,
    })), best.minDist, best.gamut, cvd);
  }

  function remember(key, list, minDist, gamut, cvd) {
    list.minDist = minDist;
    list.gamut = gamut;
    list.cvd = cvd;
    paletteCache[key] = list;
    return list;
  }

  // Palettes are pure functions of (n, cvd), so the page may store them and
  // hand them back on the next visit instead of recomputing.
  function exportPalette(n, opts) {
    const p = forSize(n, opts);
    return { colors: p.slice(), minDist: p.minDist, gamut: p.gamut };
  }

  function importPalette(n, opts, data) {
    const cvd = !!(opts && opts.cvd);
    if (!data || !Array.isArray(data.colors) || data.colors.length !== n) return false;
    remember(n + (cvd ? 'c' : 'n'), data.colors.slice(), data.minDist, data.gamut, cvd);
    return true;
  }

  // ───────────── assignment ─────────────

  // Give each region a palette colour: touching regions should differ as
  // much as possible, and large regions should wear the quieter colours.
  // reg: region id per cell (row-major), N: board size.
  // Returns an array of palette indices, one per region.
  function assign(palette, reg, N) {
    const n = palette.length;
    const dist = makeMetric(palette.cvd);
    const border = new Float64Array(n * n);
    const area = new Float64Array(n);
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const g = reg[r * N + c];
        area[g]++;
        if (c + 1 < N) {
          const h = reg[r * N + c + 1];
          if (h !== g) {
            border[g * n + h]++;
            border[h * n + g]++;
          }
        }
        if (r + 1 < N) {
          const h = reg[(r + 1) * N + c];
          if (h !== g) {
            border[g * n + h]++;
            border[h * n + g]++;
          }
          // Corner contact counts a little too.
          if (c + 1 < N) {
            const d = reg[(r + 1) * N + c + 1];
            if (d !== g) {
              border[g * n + d] += 0.35;
              border[d * n + g] += 0.35;
            }
          }
          if (c > 0) {
            const d = reg[(r + 1) * N + c - 1];
            if (d !== g) {
              border[g * n + d] += 0.35;
              border[d * n + g] += 0.35;
            }
          }
        }
      }
    }
    const pd = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pd[i * n + j] = i === j ? 0 : dist(palette[i], palette[j]);
    // Loudness: saturated and dark colours are tiring over large areas.
    const loud = palette.map((p) => p.C * 2.2 + (0.95 - p.L));

    // Start: biggest region ↔ quietest colour.
    const regionsBySize = Array.from({ length: n }, (_, i) => i).sort((a, b) => area[b] - area[a] || a - b);
    const coloursByLoud = Array.from({ length: n }, (_, i) => i).sort((a, b) => loud[a] - loud[b] || a - b);
    const col = new Int32Array(n);
    for (let i = 0; i < n; i++) col[regionsBySize[i]] = coloursByLoud[i];

    const total = N * N;
    // Every pair in the palette is already clearly distinct, so adjacency
    // only needs to keep the *closest* pairs apart; beyond that, calm
    // colours on large areas matter more.
    const NEAR = 0.24;
    function cost() {
      let e = 0;
      for (let g = 0; g < n; g++) {
        e += 2.5 * (area[g] / total) * loud[col[g]];
        for (let h = g + 1; h < n; h++) {
          const b = border[g * n + h];
          if (b) {
            const short = NEAR - pd[col[g] * n + col[h]];
            if (short > 0) e += (b / N) * short * short * 40;
          }
        }
      }
      return e;
    }
    let cur = cost();
    for (let sweep = 0; sweep < 30; sweep++) {
      let improved = false;
      for (let g = 0; g < n; g++) {
        for (let h = g + 1; h < n; h++) {
          const t = col[g];
          col[g] = col[h];
          col[h] = t;
          const e = cost();
          if (e < cur - 1e-12) {
            cur = e;
            improved = true;
          } else {
            col[h] = col[g];
            col[g] = t;
          }
        }
      }
      if (!improved) break;
    }
    return Array.from(col);
  }

  // The same job when there are more regions than colours. Returns a palette
  // index per region. Regions are coloured biggest first, each taking the
  // colour that costs least, and then every region gets a few chances to
  // switch to something better.
  function assignShared(palette, reg, N) {
    const K = palette.length;
    const dist = makeMetric(palette.cvd);
    let R = 0;
    for (let i = 0; i < reg.length; i++) if (reg[i] >= R) R = reg[i] + 1;
    const area = new Float64Array(R);
    const top = new Int32Array(R).fill(N);
    const left = new Int32Array(R).fill(N);
    const bottom = new Int32Array(R).fill(-1);
    const right = new Int32Array(R).fill(-1);
    const border = new Float64Array(R * R);
    const close = new Uint8Array(R * R); // a cell or two apart: across a channel of another colour
    const touch = function (g, h, w) {
      if (g === h) return;
      border[g * R + h] += w;
      border[h * R + g] += w;
    };
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const g = reg[r * N + c];
        area[g]++;
        if (r < top[g]) top[g] = r;
        if (r > bottom[g]) bottom[g] = r;
        if (c < left[g]) left[g] = c;
        if (c > right[g]) right[g] = c;
        if (c + 1 < N) touch(g, reg[r * N + c + 1], 1);
        if (r + 1 < N) {
          touch(g, reg[(r + 1) * N + c], 1);
          if (c + 1 < N) touch(g, reg[(r + 1) * N + c + 1], 0.35);
          if (c > 0) touch(g, reg[(r + 1) * N + c - 1], 0.35);
        }
        for (let dr = 0; dr <= 3; dr++) {
          for (let dc = -3; dc <= 3; dc++) {
            if (Math.max(dr, Math.abs(dc)) < 2 || (dr === 0 && dc < 0)) continue;
            const rr = r + dr;
            const cc = c + dc;
            if (rr >= N || cc < 0 || cc >= N) continue;
            const h = reg[rr * N + cc];
            close[g * R + h] = 1;
            close[h * R + g] = 1;
          }
        }
      }
    }
    const pd = new Float64Array(K * K);
    for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) pd[i * K + j] = i === j ? 0 : dist(palette[i], palette[j]);
    const loud = palette.map((p) => p.C * 2.2 + (0.95 - p.L));
    const total = N * N;
    const NEAR = 0.24;
    const col = new Int32Array(R).fill(-1);

    // What it costs region g to wear colour k, given everyone coloured so far.
    function cost(g, k) {
      let e = 2.5 * (area[g] / total) * loud[k];
      for (let h = 0; h < R; h++) {
        const kh = col[h];
        if (kh < 0 || h === g) continue;
        const b = border[g * R + h];
        if (b) {
          if (kh === k) e += 1000 + b;
          else {
            const short = NEAR - pd[k * K + kh];
            if (short > 0) e += (b / N) * short * short * 40;
          }
        } else if (kh === k) {
          // Alike but apart. A channel's width apart reads as one region
          // cut in two; beyond that, the further the better.
          if (close[g * R + h]) e += 30;
          const dx = Math.max(0, left[g] - right[h], left[h] - right[g]);
          const dy = Math.max(0, top[g] - bottom[h], top[h] - bottom[g]);
          const gap = Math.max(dx, dy);
          e += 2 / (1 + gap * gap);
        }
      }
      return e;
    }

    function best(g) {
      let pick = 0;
      let low = Infinity;
      for (let k = 0; k < K; k++) {
        const e = cost(g, k);
        if (e < low - 1e-12) {
          low = e;
          pick = k;
        }
      }
      return pick;
    }

    const order = Array.from({ length: R }, (_, i) => i).sort((a, b) => area[b] - area[a] || a - b);
    for (let i = 0; i < R; i++) col[order[i]] = best(order[i]);
    for (let sweep = 0; sweep < 6; sweep++) {
      let changed = false;
      for (let i = 0; i < R; i++) {
        const g = order[i];
        const k = best(g);
        if (k !== col[g] && cost(g, k) < cost(g, col[g]) - 1e-9) {
          col[g] = k;
          changed = true;
        }
      }
      if (!changed) break;
    }
    return Array.from(col);
  }

  // Bump VERSION when the algorithm changes so stored palettes are dropped.
  const api = {
    VERSION: 3, forSize: forSize, assign: assign, assignShared: assignShared,
    exportPalette: exportPalette, importPalette: importPalette,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CoronetPalette = api;
})(typeof self !== 'undefined' ? self : this);
