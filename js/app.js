/*
 * Coronet — interface
 * The engine (engine.js) owns the puzzle logic; this file owns the page:
 * drawing the board, input, the clock, hints, dialogs, saving and sharing.
 */
(function () {
  'use strict';

  const Engine = window.createCoronetEngine();
  const Palette = window.CoronetPalette;
  const LEVELS = Engine.LEVELS;
  const LEVEL_DESC = [
    'Rows, columns and regions only. A gentle start.',
    'Adds small shapes that box each other in.',
    'Pairs of regions, and cells that would block a whole region.',
    'Triples and short what-if chains. Still never a guess.',
  ];
  const PRESET_SIZES = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  // Past this size a board has more regions than there are colours to tell
  // apart and more cells than are worth drawing in full, so it shares a
  // small palette and sheds what it can.
  const BIG_N = Engine.SMALL_N;
  const SHARED_COLOURS = 16;
  // Cell sizes, in pixels.
  const MIN_PLAY = 12; // below this a cell is for looking at, not for pressing
  const EASY_CELL = 24; // at this size and up nobody needs to zoom
  const MAX_CELL = 48; // as far as zooming in goes
  // How much bigger than "small" the board may be drawn. Small fits the
  // board and its controls in the window together; the others let the board
  // outgrow that, and the page scrolls if it has to.
  const VIEW_SCALE = { s: 1, m: 1.25, l: 1.5 };
  const AXIS_H = 18; // a strip of column letters: one above the board, one below
  const HISTORY_MAX = 400; // moves remembered
  const HISTORY_SAVED = 4000; // cell changes kept with a saved game
  // Daily puzzles grow through the week, the way daily queens puzzles
  // usually do: Monday is the gentlest and Sunday the biggest. Index 0 is
  // Sunday; each entry is [size, level].
  const DAILY_PLAN = [[11, 3], [7, 1], [8, 1], [8, 2], [9, 2], [9, 3], [10, 3]];
  const DAILY_EPOCH = 20000101; // as far back as the calendar goes
  const DAILY_KEEP = 800; // results remembered
  const DAILY_SAVES = 30; // unfinished dailies remembered

  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ───────────────────────── storage ─────────────────────────

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem('coronet.' + key);
        return v == null ? fallback : JSON.parse(v);
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem('coronet.' + key, JSON.stringify(value));
      } catch (e) {
        /* private mode or full: play on without saving */
      }
    },
    del(key) {
      try {
        localStorage.removeItem('coronet.' + key);
      } catch (e) {
        /* ignore */
      }
    },
  };

  const DEFAULTS = {
    autoX: true, conflicts: true, firstClick: 'x', holdQueen: true,
    showTimer: true, autoPause: true, theme: 'system', cvd: false, letters: false,
    viewSize: 's', dirLock: true,
    N: 7, level: 1, customN: 15, seenHelp: false,
    rev: 2, // which set of defaults these settings were last brought up to
  };
  const savedSettings = store.get('settings', {}) || {};
  const settings = Object.assign({}, DEFAULTS, savedSettings);
  // Auto ✕ and the direction lock used to start out off. Settings are saved
  // whole, so a saved "off" cannot be told from never having chosen: both
  // are switched on once for everybody, and after that a choice is kept.
  if (!(savedSettings.rev >= 2)) settings.autoX = settings.dirLock = true;
  settings.rev = DEFAULTS.rev;
  let stats = store.get('stats', {});
  // done: day → { t: time, h: hints and checks, a: used auto ✕ } (or, from
  // older versions, just the time). saves: day → a board left half done.
  let daily = Object.assign({ last: 0, streak: 0, best: 0, done: {} }, store.get('daily', {}));
  let dailySaves = store.get('dailySaves', {});

  function saveSettings() {
    store.set('settings', settings);
  }

  // ───────────────────────── elements ─────────────────────────

  const boardCol = document.querySelector('.board-col');
  const wrapEl = $('board-wrap');
  const colRuns = [$('axis-cols-run'), $('axis-cols-far-run')]; // column letters: above the board, and below
  const rowRuns = [$('axis-rows-run'), $('axis-rows-far-run')]; // row numbers: to its left, and to its right
  const frame = $('board-frame');
  const boardEl = $('board');
  const viewEl = $('board-view');
  const zoomEl = $('board-zoom');
  const linesEl = $('board-lines');
  const marksEl = $('board-marks');
  const canvasEl = $('board-canvas');
  const zoomBar = $('zoombar');
  const zoomRange = $('zoom-range');
  const veil = $('veil');
  const loadingEl = $('loading');
  const noteEl = $('note');
  const noteBody = $('note-body');
  const noteActions = $('note-actions');
  const toastEl = $('toast');
  const dialogs = {
    new: $('dlg-new'), daily: $('dlg-daily'), help: $('dlg-help'), settings: $('dlg-settings'), stats: $('dlg-stats'), win: $('dlg-win'),
  };

  // ───────────────────────── state ─────────────────────────

  let game = null;
  let cells = [];
  let shown = [];
  let deco = [];
  let auto = new Uint8Array(0);
  let bad = new Uint8Array(0);
  let queenCount = 0;
  let cursor = 0;
  let hint = null; // the hint currently on screen
  let noteTimer = 0;
  let loading = false;
  const paused = { user: false, auto: false, modal: 0 };
  let ticking = false;
  let lastTick = 0;
  let saveTimer = 0;
  // Pixels per cell: with the whole board showing, now, and at most.
  const zoom = { fit: 0, cell: 0, max: 0 };
  // A big board has no element per cell: it is drawn on a canvas the size
  // of the view, and only the part of it in view is drawn.
  let useCanvas = false;
  let cursorShown = false; // the keyboard cursor, on a canvas board

  // ───────────────────────── helpers ─────────────────────────

  function formatTime(ms) {
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = (s < 10 ? '0' : '') + s;
    if (h) return h + ':' + (m < 10 ? '0' : '') + m + ':' + ss;
    return m + ':' + ss;
  }

  function todayInt(date) {
    const d = date || new Date();
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }

  function dateFromInt(n) {
    return new Date(Math.floor(n / 10000), (Math.floor(n / 100) % 100) - 1, n % 100);
  }

  function formatDate(n, brief) {
    try {
      return dateFromInt(n).toLocaleDateString(undefined, brief ? { day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric', month: 'short' });
    } catch (e) {
      return String(n);
    }
  }

  function randomSeed() {
    const a = new Uint32Array(2);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else {
      a[0] = (Math.random() * 4294967296) >>> 0;
      a[1] = (Math.random() * 4294967296) >>> 0;
    }
    return { seedHi: a[0] & 0xffff, seedLo: a[1] >>> 0 };
  }

  // A, B, … Z, then AA, AB, … the way spreadsheets name columns.
  function regionName(g) {
    return g < 26 ? LETTERS[g] : LETTERS[((g / 26) | 0) - 1] + LETTERS[g % 26];
  }

  // Cells are named the way a spreadsheet names them: the column's letters,
  // then the row's number. C4 is the third cell of the fourth row.
  function cellName(i) {
    const N = game.N;
    return regionName(i % N) + (((i / N) | 0) + 1);
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function setIcon(svgEl, name) {
    svgEl.firstElementChild.setAttribute('href', '#' + name);
  }

  let toastTimer = 0;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    // restart the entrance animation
    toastEl.style.animation = 'none';
    void toastEl.offsetWidth;
    toastEl.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    try {
      const ta = el('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function puzzleUrl(code) {
    return location.href.split('#')[0] + '#p=' + code;
  }

  // ───────────────────────── generation (worker) ─────────────────────────

  let worker = null;
  let job = null;
  let jobSeq = 0;

  function makeWorker() {
    try {
      const src =
        'var E=(' + window.createCoronetEngine.toString() + ')();' +
        'onmessage=function(e){var p=null;try{p=E.generate(e.data.opts);}catch(x){}postMessage({id:e.data.id,puzzle:p});};';
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const w = new Worker(url);
      w.onmessage = (e) => {
        if (job && e.data.id === job.id) {
          const done = job;
          job = null;
          done.resolve(e.data.puzzle);
        }
      };
      w.onerror = () => {
        // Workers unavailable here (some file:// setups): compose on this thread.
        worker = false;
        if (job) {
          const failed = job;
          job = null;
          failed.resolve(Engine.generate(failed.opts));
        }
      };
      return w;
    } catch (e) {
      return false;
    }
  }

  function generateAsync(opts) {
    cancelGeneration();
    return new Promise((resolve) => {
      if (worker === null) worker = makeWorker();
      if (!worker) {
        // Let the "composing" card paint before blocking the thread.
        setTimeout(() => resolve(Engine.generate(opts)), 40);
        return;
      }
      job = { id: ++jobSeq, opts: opts, resolve: resolve };
      worker.postMessage({ id: job.id, opts: opts });
    });
  }

  function cancelGeneration() {
    if (job) {
      job = null;
      if (worker) {
        worker.terminate();
        worker = null;
      }
    }
  }

  // ───────────────────────── starting a puzzle ─────────────────────────

  let cancelTimer = 0;
  let startToken = 0;

  // opts: { N, level, seedHi, seedLo, daily?, resume?, view? }
  // resume: carry on a daily left half done. view: show a solved daily.
  function startPuzzle(opts) {
    const token = ++startToken;
    const code = Engine.encode(opts);
    if (opts.daily === undefined) opts.daily = dailyForSeed(opts);
    stashDaily();
    clearHint();
    setLoading(true, opts.N);
    return generateAsync({ N: opts.N, level: opts.level, seedHi: opts.seedHi, seedLo: opts.seedLo }).then((p) => {
      if (token !== startToken) return;
      setLoading(false);
      if (!p) {
        toast('Couldn’t compose that puzzle. Try another.');
        if (!game) openNew();
        return;
      }
      // Stop the clock on the board being left, so none of its time lands
      // on the new one.
      if (ticking) {
        tick();
        ticking = false;
      }
      game = {
        code: code, N: p.N, level: p.level, tier: p.tier,
        seedHi: opts.seedHi, seedLo: opts.seedLo, daily: opts.daily || 0,
        reg: p.reg, sol: p.sol,
        marks: new Uint8Array(p.N * p.N), tent: new Uint8Array(p.N * p.N),
        elapsed: 0, hints: 0, checks: 0, usedAutoX: settings.autoX, solved: false,
        undo: [], redo: [], dropped: 0, whatIf: null, replay: false,
      };
      lastResult = null;
      const kept = game.daily ? dailySaves[game.daily] : null;
      const rec = game.daily ? doneRecord(game.daily) : null;
      if (opts.view && rec) {
        // A solved daily, as it was left: every queen in place.
        for (let r = 0; r < p.N; r++) game.marks[r * p.N + p.sol[r]] = 2;
        game.solved = true;
        game.elapsed = rec.t;
        game.hints = rec.h;
        game.usedAutoX = rec.a;
      } else {
        // A second go at a daily is for fun: the board is known by then, so
        // it sets no records and leaves the first result alone.
        game.replay = !!rec;
      }
      if (!game.solved && opts.resume && kept && kept.code === code) {
        game.marks = digits(kept.marks || '', p.N * p.N);
        game.tent = digits(kept.tent || '', p.N * p.N);
        game.elapsed = kept.elapsed || 0;
        game.hints = kept.hints || 0;
        game.checks = kept.checks || 0;
        game.usedAutoX = !!kept.usedAutoX || settings.autoX;
        if (kept.whatIf) game.whatIf = { marks: digits(kept.whatIf.marks, p.N * p.N), tent: digits(kept.whatIf.tent, p.N * p.N) };
      }
      if (game.daily && dailySaves[game.daily]) {
        // The board is on the table again: its saved copy has done its job.
        delete dailySaves[game.daily];
        store.set('dailySaves', dailySaves);
      }
      // A daily doesn't change what "New puzzle" makes next.
      if (!game.daily) {
        settings.N = p.N;
        settings.level = p.level;
        saveSettings();
      }
      paused.user = false;
      mountGame();
      saveGame();
      history.replaceState(null, '', '#p=' + code);
    });
  }

  function setLoading(on, N) {
    loading = on;
    clearTimeout(cancelTimer);
    $('btn-cancel-gen').hidden = true;
    loadingEl.hidden = !on;
    frame.classList.toggle('is-loading', on);
    if (on) {
      $('loading-text').textContent = N >= 15 ? 'Composing a ' + N + '×' + N + '. Big boards take a moment…' : 'Composing a puzzle…';
      cancelTimer = setTimeout(() => {
        $('btn-cancel-gen').hidden = false;
      }, 2500);
    }
    syncClock();
  }

  function newRandom(N, level) {
    const seed = randomSeed();
    return startPuzzle({ N: N, level: level, seedHi: seed.seedHi, seedLo: seed.seedLo });
  }

  function dailyOptions(dateInt) {
    const plan = DAILY_PLAN[dateFromInt(dateInt).getDay()];
    const seed = Engine.dailySeed(dateInt);
    return { N: plan[0], level: plan[1], seedHi: seed.seedHi, seedLo: seed.seedLo, daily: dateInt };
  }

  // Which day's daily a board is, or 0. A seed doesn't say, so the day is
  // looked for, ten years back.
  function dailyForSeed(o) {
    const d = new Date();
    for (let k = 0; k < 3660; k++) {
      const day = todayInt(d);
      if (day < DAILY_EPOCH) break;
      const plan = DAILY_PLAN[d.getDay()];
      if (plan[0] === o.N && plan[1] === o.level) {
        const seed = Engine.dailySeed(day);
        if (seed.seedHi === o.seedHi && seed.seedLo === o.seedLo) return day;
      }
      d.setDate(d.getDate() - 1);
    }
    return 0;
  }

  function doneRecord(day) {
    const v = daily.done[day];
    if (v == null) return null;
    return typeof v === 'number' ? { t: v, h: 0, a: false } : { t: v.t || 0, h: v.h || 0, a: !!v.a };
  }

  function hasProgress(g) {
    if (g.elapsed > 1500) return true;
    for (let i = 0; i < g.marks.length; i++) if (g.marks[i]) return true;
    return false;
  }

  // 'solved', 'started' or '' for a day's daily.
  function dailyState(day) {
    if (daily.done[day] != null) return 'solved';
    if (dailySaves[day]) return 'started';
    if (game && game.daily === day && !game.solved && hasProgress(game)) return 'started';
    return '';
  }

  // Put an unfinished daily away before another board takes its place, so
  // the calendar can bring it back.
  function stashDaily() {
    if (!game || !game.daily || game.solved || !hasProgress(game)) return;
    if (ticking) tick();
    dailySaves[game.daily] = {
      code: game.code, marks: Array.from(game.marks).join(''), tent: Array.from(game.tent).join(''),
      elapsed: Math.round(game.elapsed), hints: game.hints, checks: game.checks, usedAutoX: game.usedAutoX,
      whatIf: game.whatIf ? { marks: Array.from(game.whatIf.marks).join(''), tent: Array.from(game.whatIf.tent).join('') } : null,
    };
    const days = Object.keys(dailySaves).sort();
    while (days.length > DAILY_SAVES) delete dailySaves[days.shift()];
    store.set('dailySaves', dailySaves);
  }

  // how: 'resume' (carry on if it was started), 'fresh' or 'view'.
  function playDaily(day, how) {
    day = day || todayInt();
    const opts = dailyOptions(day);
    const here = !!game && game.daily === day && game.code === Engine.encode(opts);
    if (how === 'view') {
      if (here && game.solved) return showWin();
      opts.view = true;
    } else if (how !== 'fresh') {
      if (here && game.solved) return showWin();
      if (here) return toast(day === todayInt() ? 'You’re already on today’s daily.' : 'You’re already on that one.');
      opts.resume = true;
    } else if (here && !game.solved) {
      // Starting over on the board in hand: nothing to keep.
      game.marks.fill(0);
      game.elapsed = 0;
    }
    return startPuzzle(opts);
  }

  // ───────────────────────── persistence ─────────────────────────

  function saveGame() {
    if (!game) return;
    store.set('game', {
      v: Engine.VERSION, code: game.code, N: game.N, level: game.level, tier: game.tier,
      seedHi: game.seedHi, seedLo: game.seedLo, daily: game.daily,
      reg: Array.from(game.reg), sol: Array.from(game.sol),
      marks: Array.from(game.marks).join(''), tent: Array.from(game.tent).join(''),
      elapsed: Math.round(game.elapsed), hints: game.hints, checks: game.checks,
      usedAutoX: game.usedAutoX, solved: game.solved, replay: game.replay,
      whatIf: game.whatIf ? { marks: Array.from(game.whatIf.marks).join(''), tent: Array.from(game.whatIf.tent).join('') } : null,
      hist: game.solved ? null : packHistory(),
    });
  }

  // The history as it is saved: each move a flat list, its tag first and
  // then five numbers a cell. Only the moves nearest the present are kept,
  // up to a budget, so a long game on a big board still saves quickly.
  function packHistory() {
    let room = HISTORY_SAVED;
    const pack = (list) => {
      const out = [];
      for (let k = list.length - 1; k >= 0; k--) {
        const entry = list[k];
        room -= entry.length;
        if (room < 0) break;
        const flat = [entry.tag || ''];
        for (const e of entry) flat.push(e[0], e[1], e[2], e[3], e[4]);
        out.push(flat);
      }
      return out.reverse();
    };
    const u = pack(game.undo);
    const r = pack(game.redo);
    return { u: u, r: r, d: game.dropped + game.undo.length - u.length };
  }

  // Anything odd in a saved history and the whole of it is let go: the
  // board is what matters, and it is saved separately.
  function unpackHistory(h, NN) {
    const none = { undo: [], redo: [], dropped: 0 };
    if (!h || !Array.isArray(h.u) || !Array.isArray(h.r)) return none;
    const mark = (v) => v === 0 || v === 1 || v === 2;
    const flag = (v) => v === 0 || v === 1;
    const unpack = (list) => list.map((flat) => {
      if (!Array.isArray(flat) || flat.length < 6 || flat.length % 5 !== 1) throw new Error('history');
      const entry = [];
      for (let k = 1; k < flat.length; k += 5) {
        const i = flat[k];
        if (!Number.isInteger(i) || i < 0 || i >= NN || !mark(flat[k + 1]) || !flag(flat[k + 2]) || !mark(flat[k + 3]) || !flag(flat[k + 4])) throw new Error('history');
        entry.push([i, flat[k + 1], flat[k + 2], flat[k + 3], flat[k + 4]]);
      }
      if (typeof flat[0] === 'string' && flat[0]) entry.tag = flat[0];
      return entry;
    });
    try {
      return { undo: unpack(h.u), redo: unpack(h.r), dropped: Math.max(0, h.d | 0) };
    } catch (e) {
      return none;
    }
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveGame, 400);
  }

  function digits(str, n) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n && i < str.length; i++) out[i] = str.charCodeAt(i) - 48;
    return out;
  }

  function restoreGame(s) {
    const NN = s.N * s.N;
    if (s.v !== Engine.VERSION || !s.reg || s.reg.length !== NN) return false;
    game = {
      code: s.code, N: s.N, level: s.level, tier: s.tier,
      seedHi: s.seedHi, seedLo: s.seedLo, daily: s.daily || 0,
      reg: Int8Array.from(s.reg), sol: Int8Array.from(s.sol),
      marks: digits(s.marks || '', NN), tent: digits(s.tent || '', NN),
      elapsed: s.elapsed || 0, hints: s.hints || 0, checks: s.checks || 0,
      usedAutoX: !!s.usedAutoX, solved: !!s.solved, replay: !!s.replay,
      undo: [], redo: [], dropped: 0,
      whatIf: s.whatIf ? { marks: digits(s.whatIf.marks, NN), tent: digits(s.whatIf.tent, NN) } : null,
    };
    if (!game.solved) Object.assign(game, unpackHistory(s.hist, NN));
    // Come back to a board in progress with the clock stopped.
    paused.user = !game.solved && game.elapsed > 1500;
    lastResult = null;
    mountGame();
    history.replaceState(null, '', '#p=' + game.code);
    return true;
  }

  // ───────────────────────── board ─────────────────────────

  function mountGame() {
    const N = game.N;
    const NN = N * N;
    auto = new Uint8Array(NN);
    bad = new Uint8Array(NN);
    shown = new Array(NN).fill('');
    deco = new Array(NN).fill('');
    cursor = Math.min(cursor, NN - 1);
    hint = null;

    settle();
    zoom.cell = 0;
    viewEl.scrollLeft = 0;
    viewEl.scrollTop = 0;
    useCanvas = N > BIG_N;
    cursorShown = false;
    winAt = 0;
    outlines = [];
    boardEl.textContent = '';
    boardEl.style.setProperty('--n', N);
    boardEl.classList.remove('won', 'hinting');
    boardEl.classList.toggle('is-big', useCanvas);
    frame.classList.toggle('is-canvas', useCanvas);
    canvasEl.hidden = !useCanvas;
    $('app').classList.toggle('is-roomy', N > BIG_N);
    boardEl.classList.toggle('show-letters', settings.letters);
    boardEl.setAttribute('aria-rowcount', N);
    boardEl.setAttribute('aria-colcount', N);
    if (useCanvas) {
      // One focusable board that speaks for the cell under the cursor.
      boardEl.setAttribute('role', 'application');
      boardEl.setAttribute('aria-roledescription', 'puzzle board');
      boardEl.tabIndex = 0;
    } else {
      boardEl.setAttribute('role', 'grid');
      boardEl.removeAttribute('aria-roledescription');
      boardEl.removeAttribute('tabindex');
      boardEl.setAttribute('aria-label', 'Puzzle board');
    }
    cells = useCanvas ? [] : new Array(NN);
    for (let r = 0; r < N && !useCanvas; r++) {
      const row = el('div', 'board-row');
      row.setAttribute('role', 'row');
      for (let c = 0; c < N; c++) {
        const i = r * N + c;
        const cell = el('div', 'cell');
        cell.setAttribute('role', 'gridcell');
        cell.tabIndex = i === cursor ? 0 : -1;
        cell.dataset.i = i;
        cell.dataset.l = regionName(game.reg[i]);
        cell.appendChild(el('i', 'm'));
        row.appendChild(cell);
        cells[i] = cell;
      }
      boardEl.appendChild(row);
    }
    regionNames = [];
    for (let g = 0; g < N; g++) regionNames.push(regionName(g));
    buildAxes();
    applyColours();
    drawLines();
    layout();
    derive();
    paint();
    updateHud();
    updateTools();
    renderHistory();
    setNote();
    syncClock();
    boardEl.classList.toggle('is-live', !game.solved);
    if (game.solved) boardEl.classList.add('won');
  }

  // Palettes take a moment to compute for big boards, so keep them.
  function paletteFor(n) {
    const opts = { cvd: settings.cvd };
    const key = 'palette.' + Palette.VERSION + '.' + n + (settings.cvd ? 'c' : 'n');
    const saved = store.get(key, null);
    if (saved && Palette.importPalette(n, opts, saved)) return Palette.forSize(n, opts);
    const palette = Palette.forSize(n, opts);
    store.set(key, Palette.exportPalette(n, opts));
    return palette;
  }

  function applyColours() {
    const big = game.N > BIG_N;
    const palette = paletteFor(big ? SHARED_COLOURS : game.N);
    const pick = big ? Palette.assignShared(palette, game.reg, game.N) : Palette.assign(palette, game.reg, game.N);
    game.colours = pick.map((k) => palette[k].hex);
    for (let i = 0; i < cells.length; i++) cells[i].style.setProperty('--c', game.colours[game.reg[i]]);
    if (useCanvas) requestDraw();
  }

  function drawLines() {
    const N = game.N;
    const reg = game.reg;
    if (useCanvas) {
      // The canvas draws its own lines, and only those in view.
      linesEl.textContent = '';
      marksEl.textContent = '';
      return;
    }
    // Thin lines run edge to edge underneath; region borders go over them,
    // one stroke for each straight run.
    let thin = '';
    for (let k = 1; k < N; k++) thin += 'M' + k + ' 0V' + N + 'M0 ' + k + 'H' + N;
    let thick = '';
    for (let c = 1; c < N; c++) {
      for (let r = 0; r < N; r++) {
        if (reg[r * N + c - 1] === reg[r * N + c]) continue;
        const from = r;
        while (r + 1 < N && reg[(r + 1) * N + c - 1] !== reg[(r + 1) * N + c]) r++;
        thick += 'M' + c + ' ' + from + 'V' + (r + 1);
      }
    }
    for (let r = 1; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (reg[(r - 1) * N + c] === reg[r * N + c]) continue;
        const from = c;
        while (c + 1 < N && reg[(r - 1) * N + c + 1] !== reg[r * N + c + 1]) c++;
        thick += 'M' + from + ' ' + r + 'H' + (c + 1);
      }
    }
    [linesEl, marksEl].forEach((svg) => {
      svg.setAttribute('viewBox', '0 0 ' + N + ' ' + N);
      svg.setAttribute('preserveAspectRatio', 'none');
    });
    linesEl.innerHTML = '<path class="ln-thin" d="' + thin + '"/><path class="ln-thick" d="' + thick + '"/>';
    marksEl.textContent = '';
  }

  // Outline of a set of cells, as closed SVG loops.
  function outlinePath(flags) {
    const N = game.N;
    const out = new Map();
    const add = (x1, y1, x2, y2) => {
      const k = x1 + ',' + y1;
      if (!out.has(k)) out.set(k, []);
      out.get(k).push([x2, y2]);
    };
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (!flags[r * N + c]) continue;
        if (r === 0 || !flags[(r - 1) * N + c]) add(c, r, c + 1, r);
        if (c === N - 1 || !flags[r * N + c + 1]) add(c + 1, r, c + 1, r + 1);
        if (r === N - 1 || !flags[(r + 1) * N + c]) add(c + 1, r + 1, c, r + 1);
        if (c === 0 || !flags[r * N + c - 1]) add(c, r + 1, c, r);
      }
    }
    let d = '';
    out.forEach((ends, key) => {
      while (ends.length) {
        const start = key.split(',').map(Number);
        let x = start[0];
        let y = start[1];
        d += 'M' + x + ' ' + y;
        for (;;) {
          const list = out.get(x + ',' + y);
          if (!list || !list.length) break;
          const next = list.pop();
          x = next[0];
          y = next[1];
          if (x === start[0] && y === start[1]) {
            d += 'Z';
            break;
          }
          d += 'L' + x + ' ' + y;
        }
      }
    });
    return d;
  }

  function layout() {
    if (!game) return;
    const N = game.N;
    const wide = window.matchMedia('(min-width: 920px)').matches;
    const scale = VIEW_SCALE[settings.viewSize] || 1;
    // Row numbers stand in a gutter on either side of the board, as wide as
    // the longest of them; column letters in a strip above it and one below.
    const axisW = N >= 100 ? 27 : N >= 10 ? 21 : 15;
    boardCol.style.setProperty('--axis-w', axisW + 'px');
    const colW = boardCol.clientWidth - 2 * axisW;
    const vh = window.innerHeight;
    const bw = N <= 6 ? 4 : N <= 10 ? 3 : N <= 15 ? 2.5 : 2;
    const least = N > BIG_N ? 2 : 12;
    let fit = 0;
    let zooms = false;
    // The zoom bar sits in a row of its own under the board, so the board
    // is sized once without it and, if it turns out to be needed, again.
    for (;;) {
      const bar = zooms ? 44 : 0;
      const tall = wide ? vh - 72 - 52 - 96 - 2 * AXIS_H - bar : Math.max(250, vh - 58 - 52 - 86 - 2 * AXIS_H - bar);
      let avail = Math.min(colW, tall * scale);
      avail = Math.max(200, Math.min(avail, (N > BIG_N ? 1000 : 720) * scale));
      fit = Math.max(least, Math.floor((avail - 2 * bw) / N));
      if (zooms || fit >= EASY_CELL) break;
      zooms = true;
    }
    const px = fit * N + 2 * bw;
    boardCol.style.setProperty('--board-px', px + 'px');
    frame.style.setProperty('--cell', fit + 'px');
    frame.style.setProperty('--bw', bw + 'px');
    wrapEl.style.setProperty('--bw', bw + 'px');
    zoom.fit = fit;
    zoom.max = zooms ? MAX_CELL : fit;
    zoomBar.hidden = !zooms;
    setZoom(Math.max(fit, Math.min(zoom.max, zoom.cell)));
  }

  function applyViewSize() {
    const app = $('app');
    app.classList.toggle('view-m', settings.viewSize === 'm');
    app.classList.toggle('view-l', settings.viewSize === 'l');
  }

  // ───────────────────────── row and column labels ─────────────────────────
  //
  // Letters run along the top and the bottom and numbers down both sides,
  // one to a cell, so a cell can be read off whichever edge is nearest. Each
  // strip is a window onto a run as long as the board. The runs are moved
  // and sized to match the board, so the labels stay beside their cells
  // however it is zoomed or scrolled. Where cells are too small for a label
  // each, only every second, fifth or tenth is written.

  const axes = { n: 0, cols: 0, rows: 0, size: 0 };
  const AXIS_STEPS = [1, 2, 5, 10, 20, 50];

  function buildAxes() {
    const N = game.N;
    for (const run of colRuns.concat(rowRuns)) {
      run.textContent = '';
      for (let k = 0; k < N; k++) run.appendChild(el('span'));
    }
    axes.n = N;
    axes.cols = axes.rows = 0; // written out by the first syncAxes
  }

  function axisStep(cell, room) {
    for (const s of AXIS_STEPS) if (s * cell >= room) return s;
    return 100;
  }

  function syncAxes() {
    if (!game || axes.n !== game.N) return;
    const N = game.N;
    // A board of elements is stretched while a pinch is under way, and only
    // laid out again when it settles: the labels stretch with it.
    let k = 1;
    let ox = 0;
    let oy = 0;
    if (pinch && !useCanvas && zoom.cell) {
      k = pinch.target / zoom.cell;
      ox = pinch.ox;
      oy = pinch.oy;
    }
    const cell = zoom.cell * k;
    const size = Math.max(9, Math.min(12, Math.round(cell * 0.42)));
    const cols = axisStep(cell, N > 26 ? size * 1.9 : size * 1.2);
    const rows = axisStep(cell, size * 1.15);
    if (cols !== axes.cols) {
      axes.cols = cols;
      for (const run of colRuns) {
        const spans = run.children;
        for (let c = 0; c < N; c++) spans[c].textContent = (c + 1) % cols ? '' : regionName(c);
      }
    }
    if (rows !== axes.rows) {
      axes.rows = rows;
      for (const run of rowRuns) {
        const spans = run.children;
        for (let r = 0; r < N; r++) spans[r].textContent = (r + 1) % rows ? '' : String(r + 1);
      }
    }
    if (size !== axes.size) {
      axes.size = size;
      wrapEl.style.setProperty('--axis-fs', size + 'px');
    }
    for (const run of colRuns) {
      run.style.width = cell * N + 'px';
      run.style.transform = 'translateX(' + (ox * (1 - k) - viewEl.scrollLeft) + 'px)';
    }
    for (const run of rowRuns) {
      run.style.height = cell * N + 'px';
      run.style.transform = 'translateY(' + (oy * (1 - k) - viewEl.scrollTop) + 'px)';
    }
  }

  // ───────────────────────── canvas board ─────────────────────────
  //
  // Ten thousand elements are slow to lay out and slower to scroll, on a
  // phone above all. So a big board is one canvas, the size of the frame's
  // window and fixed behind the view, and each frame draws just the cells
  // in view: a few hundred when zoomed in, plain coloured squares when
  // zoomed out. The view still scrolls natively over an empty box the size
  // of the board, so the wheel and the scrollbars behave as they do
  // anywhere else.

  const QUEEN_D = 'M12 2.6a1.9 1.9 0 0 1 1 3.5l2.9 4.7 3.4-2.6a1.8 1.8 0 1 1 1.5.9l-1.7 6.6H4.9L3.2 9.1a1.8 1.8 0 1 1 1.5-.9l3.4 2.6L11 6.1a1.9 1.9 0 0 1 1-3.5zM5.3 17.3h13.4a1 1 0 0 1 1 1v1.4a1 1 0 0 1-1 1H5.3a1 1 0 0 1-1-1v-1.4a1 1 0 0 1 1-1z';
  let ctx = null;
  let queenPath = null;
  let drawRaf = 0;
  let outlines = []; // what a hint has ringed, as paths in cell units
  let winAt = 0; // when the board was solved, for the lap of honour
  let regionNames = [];
  let edgeX = new Int32Array(0);
  let edgeY = new Int32Array(0);
  const viewport = { w: 0, h: 0, dpr: 1, drawn: 0, frames: 0 };
  let ink = { board: '#1d1a16', danger: '#d23c2c', dim: 'rgba(246, 241, 231, 0.66)' };

  // The colours the stylesheet uses, which change with the theme.
  function readInk() {
    if (!window.getComputedStyle) return;
    const cs = window.getComputedStyle(frame);
    const v = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
    ink = { board: v('--board-ink', ink.board), danger: v('--danger', ink.danger), dim: v('--dim', ink.dim) };
  }

  // The canvas is as big as the frame's window, which the stylesheet fixes;
  // this only matches its pixels to that.
  function sizeCanvas() {
    const w = canvasEl.clientWidth;
    const h = canvasEl.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (w === viewport.w && h === viewport.h && dpr === viewport.dpr) return;
    viewport.w = w;
    viewport.h = h;
    viewport.dpr = dpr;
    canvasEl.width = Math.max(1, Math.round(w * dpr));
    canvasEl.height = Math.max(1, Math.round(h * dpr));
  }

  function requestDraw() {
    if (!drawRaf) drawRaf = requestAnimationFrame(draw);
  }

  function draw() {
    drawRaf = 0;
    if (!useCanvas || !game) return;
    if (!ctx) {
      ctx = canvasEl.getContext('2d');
      if (!ctx) return;
      queenPath = typeof Path2D === 'function' ? new Path2D(QUEEN_D) : null;
      readInk();
    }
    const now = performance.now();
    const still = reduceMotion.matches;
    const N = game.N;
    const reg = game.reg;
    const marks = game.marks;
    const tent = game.tent;
    const colours = game.colours;
    const dpr = viewport.dpr;
    const cell = zoom.cell; // CSS pixels, and not always a whole number
    const cpx = cell * dpr; // canvas pixels
    const W = canvasEl.width;
    const H = canvasEl.height;
    const sx = viewEl.scrollLeft;
    const sy = viewEl.scrollTop;
    const c0 = Math.max(0, Math.min(N - 1, Math.floor(sx / cell)));
    const c1 = Math.max(c0, Math.min(N - 1, Math.floor((sx + viewport.w) / cell)));
    const r0 = Math.max(0, Math.min(N - 1, Math.floor(sy / cell)));
    const r1 = Math.max(r0, Math.min(N - 1, Math.floor((sy + viewport.h) / cell)));
    // Cell edges land on whole canvas pixels, so neighbours meet exactly.
    if (edgeX.length < N + 1) {
      edgeX = new Int32Array(N + 1);
      edgeY = new Int32Array(N + 1);
    }
    for (let c = c0; c <= c1 + 1; c++) edgeX[c] = Math.round((c * cell - sx) * dpr);
    for (let r = r0; r <= r1 + 1; r++) edgeY[r] = Math.round((r * cell - sy) * dpr);
    const left = edgeX[c0];
    const top = edgeY[r0];
    const right = edgeX[c1 + 1];
    const bottom = edgeY[r1 + 1];
    const tiny = cell < MIN_PLAY;
    let moving = false;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);

    // Regions: runs of one colour go down as one rectangle.
    for (let r = r0; r <= r1; r++) {
      const row = r * N;
      const y = edgeY[r];
      const h = edgeY[r + 1] - y;
      let c = c0;
      while (c <= c1) {
        const colour = colours[reg[row + c]];
        let e = c + 1;
        while (e <= c1 && colours[reg[row + e]] === colour) e++;
        ctx.fillStyle = colour;
        ctx.fillRect(edgeX[c], y, edgeX[e] - edgeX[c], h);
        c = e;
      }
    }

    // The faint grid.
    if (!tiny) {
      const t = Math.max(1, Math.round(dpr));
      ctx.fillStyle = 'rgba(29, 26, 22, 0.2)';
      for (let c = Math.max(1, c0); c <= c1 + 1 && c < N; c++) ctx.fillRect(edgeX[c] - (t >> 1), top, t, bottom - top);
      for (let r = Math.max(1, r0); r <= r1 + 1 && r < N; r++) ctx.fillRect(left, edgeY[r] - (t >> 1), right - left, t);
    }

    // A hint dims every cell it hasn't picked out.
    if (boardEl.classList.contains('hinting')) {
      ctx.fillStyle = ink.dim;
      for (let r = r0; r <= r1; r++) {
        const row = r * N;
        let c = c0;
        while (c <= c1) {
          if (deco[row + c]) {
            c++;
            continue;
          }
          let e = c + 1;
          while (e <= c1 && !deco[row + e]) e++;
          ctx.fillRect(edgeX[c], edgeY[r], edgeX[e] - edgeX[c], edgeY[r + 1] - edgeY[r]);
          c = e;
        }
      }
    }

    // Region borders, one rectangle for each straight run.
    const lw = cell < 6 ? 1 : tiny ? 1.5 : 2;
    {
      const t = Math.max(1, Math.round(lw * dpr));
      const half = t >> 1;
      ctx.fillStyle = ink.board;
      for (let c = Math.max(1, c0); c <= c1 + 1 && c < N; c++) {
        for (let r = r0; r <= r1; r++) {
          if (reg[r * N + c - 1] === reg[r * N + c]) continue;
          const from = r;
          while (r + 1 <= r1 && reg[(r + 1) * N + c - 1] !== reg[(r + 1) * N + c]) r++;
          ctx.fillRect(edgeX[c] - half, edgeY[from] - half, t, edgeY[r + 1] - edgeY[from] + t);
        }
      }
      for (let r = Math.max(1, r0); r <= r1 + 1 && r < N; r++) {
        for (let c = c0; c <= c1; c++) {
          if (reg[(r - 1) * N + c] === reg[r * N + c]) continue;
          const from = c;
          while (c + 1 <= c1 && reg[(r - 1) * N + c + 1] !== reg[r * N + c + 1]) c++;
          ctx.fillRect(edgeX[from] - half, edgeY[r] - half, edgeX[c + 1] - edgeX[from] + t, t);
        }
      }
    }

    // Region letters, once there is room to read them.
    if (settings.letters && cell >= 16) {
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = ink.board;
      ctx.font = '700 ' + Math.max(6.5, cell * 0.21) * dpr + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) ctx.fillText(regionNames[reg[r * N + c]], edgeX[c] + 0.08 * cpx, edgeY[r] + 0.07 * cpx);
      }
      ctx.globalAlpha = 1;
    }

    // Crosses: the player's, then the fainter automatic ones. Too small to
    // be crosses, they are dots.
    const ghostly = (i) => !!deco[i] && deco[i].indexOf('ghost') >= 0;
    const crosses = (automatic) => {
      const half = (automatic ? 0.085 : 0.105) * cpx;
      const dot = Math.max(1, Math.round(cpx * 0.3));
      ctx.beginPath();
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * N + c;
          if (automatic ? marks[i] !== 0 || !auto[i] : marks[i] !== 1) continue;
          if (ghostly(i)) continue;
          const cx = (edgeX[c] + edgeX[c + 1]) / 2;
          const cy = (edgeY[r] + edgeY[r + 1]) / 2;
          if (cpx < 9) ctx.rect(Math.round(cx - dot / 2), Math.round(cy - dot / 2), dot, dot);
          else {
            ctx.moveTo(cx - half, cy - half);
            ctx.lineTo(cx + half, cy + half);
            ctx.moveTo(cx + half, cy - half);
            ctx.lineTo(cx - half, cy + half);
          }
        }
      }
      ctx.globalAlpha = automatic ? 0.36 : 0.68;
      if (cpx < 9) {
        ctx.fillStyle = ink.board;
        ctx.fill();
      } else {
        ctx.strokeStyle = ink.board;
        ctx.lineWidth = Math.max(1.1 * dpr, 0.055 * cpx);
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    if (!game.solved) {
      crosses(false);
      crosses(true);
    }

    const queen = (cx, cy, size, colour, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colour;
      if (queenPath && size >= 7) {
        const k = size / 24;
        ctx.setTransform(k, 0, 0, k, cx - size / 2, cy - size / 2);
        ctx.fill(queenPath);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else {
        const d = Math.max(2, Math.round(size * 0.8));
        ctx.fillRect(Math.round(cx - d / 2), Math.round(cy - d / 2), d, d);
      }
      ctx.globalAlpha = 1;
    };
    const disc = (cx, cy, radius, fill, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = ink.board;
      ctx.lineWidth = Math.max(1.5 * dpr, 0.04 * cpx);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    // What a hint proposes breathes in and out.
    const breath = still ? 1 : 0.5 - 0.5 * Math.cos((now / 950) * Math.PI);
    // Solved: the queens hop in row order.
    const pace = Math.min(1, 28 / N);
    const hopping = !still && winAt && now < winAt + (N - 1) * pace * 70 + 700;
    if (hopping) moving = true;

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * N + c;
        const m = marks[i];
        const d = deco[i];
        if (!m && !d) continue;
        const cx = (edgeX[c] + edgeX[c + 1]) / 2;
        let cy = (edgeY[r] + edgeY[r + 1]) / 2;
        const ghost = d && d.indexOf('ghost') >= 0;
        if (m === 2 && !ghost) {
          let size = 0.66;
          if (hopping) {
            const t = (now - winAt - r * pace * 70) / 700;
            if (t > 0 && t < 1) {
              const up = Math.sin(t * Math.PI);
              size *= 1 + 0.28 * up;
              cy -= 0.18 * cpx * up;
            }
          }
          if (bad[i] && settings.conflicts) {
            disc(cx, cy, 0.42 * cpx, ink.danger, 1);
            queen(cx, cy, 0.52 * cpx, '#fff', 1);
          } else queen(cx, cy, size * cpx, ink.board, 1);
        }
        if (m && tent[i] && cpx >= 10 && !ghost) {
          // a what-if mark sits in a dashed ring
          ctx.globalAlpha = m === 1 ? 0.45 : 0.6;
          ctx.beginPath();
          ctx.arc(cx, cy, (m === 1 ? 0.28 : 0.39) * cpx, 0, Math.PI * 2);
          ctx.strokeStyle = ink.board;
          ctx.lineWidth = Math.max(1.5 * dpr, 0.045 * cpx);
          ctx.setLineDash([0.12 * cpx, 0.09 * cpx]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
        if (!d) continue;
        if (d.indexOf('wrong') >= 0) {
          const t = Math.max(2 * dpr, 0.09 * cpx);
          ctx.strokeStyle = ink.danger;
          ctx.lineWidth = t;
          ctx.strokeRect(edgeX[c] + t / 2, edgeY[r] + t / 2, edgeX[c + 1] - edgeX[c] - t, edgeY[r + 1] - edgeY[r] - t);
        }
        if (d.indexOf('ghost-x') >= 0 || d.indexOf('ghost-q') >= 0) {
          const isQueen = d.indexOf('ghost-q') >= 0;
          const alpha = 0.45 + 0.55 * breath;
          const scale = 0.86 + 0.14 * breath;
          if (!still) moving = true;
          disc(cx, cy, (isQueen ? 0.41 : 0.33) * cpx * scale, '#fff', alpha);
          if (isQueen) queen(cx, cy, 0.52 * cpx * scale, ink.board, alpha);
          else {
            const half = 0.09 * cpx * scale;
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.moveTo(cx - half, cy - half);
            ctx.lineTo(cx + half, cy + half);
            ctx.moveTo(cx + half, cy - half);
            ctx.lineTo(cx - half, cy + half);
            ctx.strokeStyle = ink.board;
            ctx.lineWidth = Math.max(1.1 * dpr, 0.055 * cpx);
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        } else if (d.indexOf('ghost-f') >= 0) queen(cx, cy, 0.54 * cpx, ink.board, 0.42);
      }
    }

    // The outline a hint draws: a white halo under marching dashes.
    if (outlines.length) {
      ctx.setTransform(cpx, 0, 0, cpx, -sx * dpr, -sy * dpr);
      ctx.lineJoin = 'round';
      for (const o of outlines) {
        if (!o.path) continue;
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = '#fff';
        ctx.lineCap = 'round';
        ctx.lineWidth = ((lw + 5) * dpr) / cpx;
        ctx.stroke(o.path);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = ink.board;
        ctx.lineCap = 'butt';
        ctx.lineWidth = ((lw + 0.5) * dpr) / cpx;
        ctx.setLineDash([(7 * dpr) / cpx, (5 * dpr) / cpx]);
        ctx.lineDashOffset = still ? 0 : (-((now % 900) / 900) * 24 * dpr) / cpx;
        ctx.stroke(o.path);
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!still) moving = true;
    }

    // The keyboard cursor.
    if (cursorShown && !tiny && document.activeElement === boardEl) {
      const r = (cursor / N) | 0;
      const c = cursor % N;
      if (r >= r0 && r <= r1 && c >= c0 && c <= c1) {
        const w = edgeX[c + 1] - edgeX[c];
        const h = edgeY[r + 1] - edgeY[r];
        const a = 0.07 * cpx;
        const b = 0.04 * cpx;
        ctx.lineWidth = b;
        ctx.strokeStyle = '#fff';
        ctx.strokeRect(edgeX[c] + a + b / 2, edgeY[r] + a + b / 2, w - 2 * a - b, h - 2 * a - b);
        ctx.lineWidth = a;
        ctx.strokeStyle = ink.board;
        ctx.strokeRect(edgeX[c] + a / 2, edgeY[r] + a / 2, w - a, h - a);
      }
    }

    viewport.drawn = (r1 - r0 + 1) * (c1 - c0 + 1);
    viewport.frames++;
    if (moving) requestDraw();
  }

  viewEl.addEventListener('scroll', () => {
    syncAxes();
    if (useCanvas) requestDraw();
  }, { passive: true });
  boardEl.addEventListener('focus', () => {
    if (useCanvas) requestDraw();
  });
  boardEl.addEventListener('blur', () => {
    if (useCanvas) requestDraw();
  });

  // ───────────────────────── zoom & pan ─────────────────────────
  //
  // The board is laid out at zoom.cell pixels a cell inside a view that
  // scrolls, so moving around is ordinary scrolling and the browser does
  // it. Zooming means laying the board out again, and with ten thousand
  // cells that is too slow to do on every frame of a pinch. So while a
  // gesture is under way the board is only stretched (a transform, which
  // costs next to nothing), and it is laid out afresh once the gesture
  // settles.

  let pinch = null; // the stretch in progress
  let pinchTimer = 0;

  function clampCell(cell) {
    return Math.max(zoom.fit, Math.min(zoom.max, cell));
  }

  function canZoom() {
    return !!game && zoom.max > zoom.fit;
  }

  // Lay the board out at `cell` pixels a cell.
  function setZoom(cell) {
    const zoomed = cell !== zoom.fit;
    const tiny = cell < MIN_PLAY;
    const wasTiny = zoomEl.classList.contains('is-tiny');
    // Hairlines for a board drawn a few pixels to the cell.
    const lw = cell < 6 ? 1 : tiny ? 1.5 : 0;
    zoom.cell = cell;
    zoomEl.style.width = zoomEl.style.height = zoomed ? cell * game.N + 'px' : '';
    zoomEl.style.setProperty('--cell', cell + 'px');
    if (lw) zoomEl.style.setProperty('--lw', lw + 'px');
    else zoomEl.style.removeProperty('--lw');
    zoomEl.classList.toggle('is-tiny', tiny);
    frame.classList.toggle('is-zoomed', zoomed);
    zoomRange.min = zoom.fit;
    zoomRange.max = zoom.max;
    zoomRange.value = cell;
    $('btn-zoom-out').disabled = cell <= zoom.fit;
    $('btn-zoom-in').disabled = cell >= zoom.max;
    $('btn-zoom-fit').disabled = !zoomed;
    if (useCanvas) {
      sizeCanvas();
      requestDraw();
    }
    syncAxes();
    if (tiny !== wasTiny && !hint && !noteEl.classList.contains('is-active')) setNote();
  }

  // Zoom so that the point of the board now at (fx, fy) in the view stays
  // there. Without a point, the middle of the view stays put.
  function zoomTo(cell, fx, fy) {
    if (!game) return;
    cell = clampCell(Math.round(cell));
    if (fx == null) {
      fx = viewEl.clientWidth / 2;
      fy = viewEl.clientHeight / 2;
    }
    const k = cell / zoom.cell;
    const x = (viewEl.scrollLeft + fx) * k - fx;
    const y = (viewEl.scrollTop + fy) * k - fy;
    if (cell !== zoom.cell) setZoom(cell);
    viewEl.scrollLeft = x;
    viewEl.scrollTop = y;
    syncAxes();
  }

  // Stretch the board towards `target` pixels a cell about the point under
  // (fx, fy). With `follow`, that point is then carried along to wherever
  // (fx, fy) moves, which is how two fingers drag the board as they pinch.
  //
  // A canvas board has nothing to lay out, so it skips the stretch: it is
  // simply drawn at the new size, between whole pixels if need be, and
  // settling only rounds the size off.
  function stretchTo(target, fx, fy, follow) {
    if (!pinch) pinch = { ox: viewEl.scrollLeft + fx, oy: viewEl.scrollTop + fy, fx: fx, fy: fy, target: zoom.cell, base: zoom.cell };
    pinch.target = clampCell(target);
    if (follow) {
      pinch.fx = fx;
      pinch.fy = fy;
    }
    if (useCanvas) {
      const k = pinch.target / pinch.base;
      if (pinch.target !== zoom.cell) setZoom(pinch.target);
      viewEl.scrollLeft = pinch.ox * k - pinch.fx;
      viewEl.scrollTop = pinch.oy * k - pinch.fy;
    } else {
      if (follow) {
        viewEl.scrollLeft = pinch.ox - fx;
        viewEl.scrollTop = pinch.oy - fy;
      }
      zoomEl.style.transformOrigin = pinch.ox + 'px ' + pinch.oy + 'px';
      zoomEl.style.transform = 'scale(' + pinch.target / zoom.cell + ')';
    }
    syncAxes();
    clearTimeout(pinchTimer);
    pinchTimer = setTimeout(settle, 160);
  }

  // Turn the stretch into a real layout.
  function settle() {
    clearTimeout(pinchTimer);
    if (!pinch) return;
    const p = pinch;
    pinch = null;
    zoomEl.style.transform = '';
    zoomEl.style.transformOrigin = '';
    if (!game) return;
    const cell = clampCell(Math.round(p.target));
    const k = cell / p.base;
    if (cell !== zoom.cell) setZoom(cell);
    viewEl.scrollLeft = p.ox * k - p.fx;
    viewEl.scrollTop = p.oy * k - p.fy;
    syncAxes();
  }

  function zoomStep(dir) {
    if (!canZoom()) return;
    settle();
    const c = zoom.cell;
    zoomTo(dir > 0 ? Math.max(c + 1, c * 1.3) : Math.min(c - 1, c / 1.3));
  }

  function zoomOut() {
    if (!canZoom()) return;
    settle();
    zoomTo(zoom.fit);
  }

  // A size that is comfortable to play at with the pointer in hand.
  function playSize() {
    return clampCell(window.matchMedia('(pointer: coarse)').matches ? 36 : 28);
  }

  // Scroll just far enough to show cell i, with some margin where there is room.
  function reveal(i) {
    if (zoom.cell === zoom.fit) return;
    const N = game.N;
    const c = zoom.cell;
    const x = (i % N) * c;
    const y = ((i / N) | 0) * c;
    const w = viewEl.clientWidth;
    const h = viewEl.clientHeight;
    const pad = Math.min(c, w / 4, h / 4);
    if (x - pad < viewEl.scrollLeft) viewEl.scrollLeft = x - pad;
    else if (x + c + pad > viewEl.scrollLeft + w) viewEl.scrollLeft = x + c + pad - w;
    if (y - pad < viewEl.scrollTop) viewEl.scrollTop = y - pad;
    else if (y + c + pad > viewEl.scrollTop + h) viewEl.scrollTop = y + c + pad - h;
    syncAxes();
  }

  // Make sure cell i can be seen well enough to act on: zoom in if the
  // board is too small to read, and bring the cell to the middle if it is
  // out of sight.
  function focusOn(i) {
    if (!canZoom()) return;
    settle();
    if (zoom.cell < MIN_PLAY) zoomTo(playSize());
    if (zoom.cell === zoom.fit) return;
    const N = game.N;
    const c = zoom.cell;
    const x = (i % N) * c;
    const y = ((i / N) | 0) * c;
    const w = viewEl.clientWidth;
    const h = viewEl.clientHeight;
    if (x < viewEl.scrollLeft || y < viewEl.scrollTop || x + c > viewEl.scrollLeft + w || y + c > viewEl.scrollTop + h) {
      viewEl.scrollLeft = x + c / 2 - w / 2;
      viewEl.scrollTop = y + c / 2 - h / 2;
      syncAxes();
    }
  }

  // Ctrl + wheel, which is also what a trackpad pinch arrives as.
  viewEl.addEventListener('wheel', (e) => {
    if (!canZoom() || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const rect = viewEl.getBoundingClientRect();
    const step = Math.max(-24, Math.min(24, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
    stretchTo((pinch ? pinch.target : zoom.cell) * Math.exp(-step / 100), e.clientX - rect.left, e.clientY - rect.top, false);
  }, { passive: false });

  // Safari reports a trackpad pinch its own way.
  let gestureFrom = 0;
  viewEl.addEventListener('gesturestart', (e) => {
    if (touches.size || !canZoom()) return;
    e.preventDefault();
    gestureFrom = pinch ? pinch.target : zoom.cell;
  });
  viewEl.addEventListener('gesturechange', (e) => {
    if (touches.size || !canZoom() || !gestureFrom) return;
    e.preventDefault();
    const rect = viewEl.getBoundingClientRect();
    stretchTo(gestureFrom * e.scale, e.clientX - rect.left, e.clientY - rect.top, false);
  });
  viewEl.addEventListener('gestureend', (e) => {
    if (touches.size || !gestureFrom) return;
    e.preventDefault();
    gestureFrom = 0;
    settle();
  });

  $('btn-zoom-in').addEventListener('click', () => zoomStep(1));
  $('btn-zoom-out').addEventListener('click', () => zoomStep(-1));
  $('btn-zoom-fit').addEventListener('click', zoomOut);
  zoomRange.addEventListener('input', () => {
    if (canZoom()) stretchTo(Number(zoomRange.value), viewEl.clientWidth / 2, viewEl.clientHeight / 2, false);
  });

  function unitCells(kind, index) {
    const N = game.N;
    const out = [];
    if (kind === 'row') for (let c = 0; c < N; c++) out.push(index * N + c);
    else if (kind === 'col') for (let r = 0; r < N; r++) out.push(r * N + index);
    else for (let i = 0; i < N * N; i++) if (game.reg[i] === index) out.push(i);
    return out;
  }

  function attacks(a, b) {
    const N = game.N;
    const ar = (a / N) | 0;
    const ac = a % N;
    const br = (b / N) | 0;
    const bc = b % N;
    return ar === br || ac === bc || game.reg[a] === game.reg[b] || (Math.abs(ar - br) <= 1 && Math.abs(ac - bc) <= 1);
  }

  // Recompute everything that follows from the marks.
  function derive() {
    const N = game.N;
    const NN = N * N;
    const marks = game.marks;
    const reg = game.reg;
    auto.fill(0);
    bad.fill(0);
    // How many queens each row, column and region holds.
    const rows = new Uint16Array(N);
    const cols = new Uint16Array(N);
    const regs = new Uint16Array(N);
    const queens = [];
    for (let i = 0; i < NN; i++) {
      if (marks[i] !== 2) continue;
      queens.push(i);
      rows[(i / N) | 0]++;
      cols[i % N]++;
      regs[reg[i]]++;
    }
    const corner = (i, dr, dc) => {
      const r = ((i / N) | 0) + dr;
      const c = (i % N) + dc;
      return r < 0 || c < 0 || r >= N || c >= N ? -1 : r * N + c;
    };
    const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (const q of queens) {
      if (rows[(q / N) | 0] > 1 || cols[q % N] > 1 || regs[reg[q]] > 1) bad[q] = 1;
      for (const d of corners) {
        const j = corner(q, d[0], d[1]);
        if (j >= 0 && marks[j] === 2) bad[q] = 1;
      }
    }
    // While a hint is on screen the ruled-out cells are always shown, so
    // "open cells" in its wording match what the player sees.
    if ((settings.autoX || hint) && queens.length) {
      for (let i = 0; i < NN; i++) {
        if (marks[i] === 0 && (rows[(i / N) | 0] || cols[i % N] || regs[reg[i]])) auto[i] = 1;
      }
      for (const q of queens) {
        for (const d of corners) {
          const j = corner(q, d[0], d[1]);
          if (j >= 0 && marks[j] === 0) auto[j] = 1;
        }
      }
    }
    queenCount = queens.length;
  }

  function cellLabel(i) {
    const N = game.N;
    const m = game.marks[i];
    let text = 'Row ' + (((i / N) | 0) + 1) + ', column ' + regionName(i % N) + ', region ' + regionName(game.reg[i]) + ': ';
    text += m === 2 ? 'queen' : m === 1 ? 'crossed out' : auto[i] ? 'ruled out' : 'empty';
    if (m === 2 && bad[i]) text += ', breaks a rule';
    if (m && game.tent[i]) text += ', what-if';
    return text;
  }

  // How cell i should look, as a list of class names. Small boards wear
  // these as classes; the canvas reads the same state directly.
  function cellClass(i) {
    const m = game.marks[i];
    let cls = 'cell';
    if (m === 2) {
      cls += ' q';
      if (bad[i] && settings.conflicts) cls += ' bad';
    } else if (m === 1) cls += ' x';
    else if (auto[i]) cls += ' ax';
    if (m && game.tent[i]) cls += ' tent';
    if (deco[i]) cls += ' ' + deco[i];
    return cls;
  }

  function paint() {
    if (useCanvas) {
      boardEl.setAttribute('aria-label', 'Puzzle board. ' + cellLabel(cursor));
      requestDraw();
      return;
    }
    const NN = game.N * game.N;
    for (let i = 0; i < NN; i++) {
      const cls = cellClass(i);
      if (cls !== shown[i]) {
        shown[i] = cls;
        cells[i].className = cls;
        cells[i].setAttribute('aria-label', cellLabel(i));
      }
    }
  }

  function updateHud() {
    const tierLevel = game.tier - 1;
    $('hud-size').textContent = game.N + '×' + game.N;
    $('hud-level').textContent = LEVELS[tierLevel];
    $('hud-tag').hidden = !game.daily;
    // Today's is "Daily"; an earlier day's wears its date.
    $('hud-tag').textContent = !game.daily || game.daily === todayInt() ? 'Daily' : formatDate(game.daily, true);
    $('hud-tag').title = game.daily ? 'The daily for ' + formatDate(game.daily) : '';
    $('queen-count-text').textContent = queenCount + '/' + game.N;
    $('code-text').textContent = game.code;
    $('daily-dot').hidden = daily.done[todayInt()] != null;
    document.title = 'Coronet — ' + game.N + '×' + game.N + ' ' + LEVELS[tierLevel];
  }

  function updateTools() {
    const live = !!game && !game.solved;
    $('btn-undo').disabled = !live || !game.undo.length;
    $('btn-redo').disabled = !live || !game.redo.length;
    $('btn-restart').disabled = !live;
    $('btn-hint').disabled = !live;
    $('btn-check').disabled = !live;
    $('btn-whatif').disabled = !live;
    setMode($('btn-autox'), settings.autoX);
    setMode($('btn-whatif'), !!(game && game.whatIf));
    setMode($('btn-dirlock'), settings.dirLock);
    $('btn-pause').disabled = !live;
  }

  function setMode(button, on) {
    button.setAttribute('aria-pressed', String(on));
    button.querySelector('.mode-state').textContent = on ? 'On' : 'Off';
  }

  // ───────────────────────── changing marks ─────────────────────────

  let batch = null;

  function beginBatch() {
    if (!batch) batch = new Map();
  }

  function setCell(i, mark) {
    const tent = mark && game.whatIf ? 1 : 0;
    const bm = game.marks[i];
    const bt = game.tent[i];
    if (bm === mark && bt === tent) return;
    if (batch && !batch.has(i)) batch.set(i, [bm, bt]);
    game.marks[i] = mark;
    game.tent[i] = tent;
  }

  // Put a cell back as it was before the move in progress touched it.
  function unsetCell(i) {
    const was = batch && batch.get(i);
    if (!was) return;
    game.marks[i] = was[0];
    game.tent[i] = was[1];
  }

  // tag: what made the move, where that is worth saying in the history
  // ('hint', 'check', 'clear', 'keep', 'discard').
  function commitBatch(tag) {
    const b = batch;
    batch = null;
    if (!b) return false;
    const entry = [];
    b.forEach((before, i) => {
      if (before[0] !== game.marks[i] || before[1] !== game.tent[i]) entry.push([i, before[0], before[1], game.marks[i], game.tent[i]]);
    });
    if (!entry.length) return false;
    if (tag) entry.tag = tag;
    game.undo.push(entry);
    if (game.undo.length > HISTORY_MAX) {
      game.undo.shift();
      game.dropped++;
    }
    game.redo.length = 0;
    if (settings.autoX) game.usedAutoX = true;
    afterChange();
    return true;
  }

  function afterChange(keepHint) {
    if (!keepHint) clearHint(true);
    derive();
    paint();
    updateHud();
    updateTools();
    renderHistory();
    saveSoon();
    if (!game.solved && queenCount === game.N && isSolution()) solved();
  }

  function isSolution() {
    const N = game.N;
    for (let r = 0; r < N; r++) if (game.marks[r * N + game.sol[r]] !== 2) return false;
    return true;
  }

  // Take the board to where it stood after `count` of the moves on record:
  // back through the ones made since, or forward again through ones undone.
  function historyGo(count) {
    if (!game || game.solved) return;
    count = Math.max(0, Math.min(game.undo.length + game.redo.length, count));
    if (count === game.undo.length) return;
    while (game.undo.length > count) {
      const entry = game.undo.pop();
      for (const e of entry) {
        game.marks[e[0]] = e[1];
        game.tent[e[0]] = e[2];
      }
      game.redo.push(entry);
    }
    while (game.undo.length < count) {
      const entry = game.redo.pop();
      for (const e of entry) {
        game.marks[e[0]] = e[3];
        game.tent[e[0]] = e[4];
      }
      game.undo.push(entry);
    }
    afterChange();
  }

  function undo() {
    if (game) historyGo(game.undo.length - 1);
  }

  function redo() {
    if (game) historyGo(game.undo.length + 1);
  }

  // ───────────────────────── history ─────────────────────────
  //
  // The undo and redo stacks, written out: one line a move, oldest first,
  // each named by the cells it touched. The line the board stands at is
  // marked; the ones after it are moves that have been undone and can still
  // be gone forward to, until a new move takes their place.

  // A handful of cells as a few words: "C4", "C4–C9" for an unbroken run
  // along a row or column, or just how many.
  function cellRun(list) {
    const N = game.N;
    const n = list.length;
    if (n === 1) return cellName(list[0]);
    list = list.slice().sort((a, b) => a - b);
    const first = list[0];
    const last = list[n - 1];
    const row = ((first / N) | 0) === ((last / N) | 0) && last - first === n - 1;
    const col = last - first === (n - 1) * N && list.every((v, k) => v === first + k * N);
    if (row || col) return cellName(first) + '–' + cellName(last);
    if (n <= 3) return list.map(cellName).join(' ');
    return n + ' cells';
  }

  // What a move did, in a line (and, for the tooltip, in full).
  function describeEntry(entry) {
    if (entry.label) return entry;
    const by = [[], [], []];
    let tentative = false;
    for (const e of entry) {
      if (e[1] !== e[3]) by[e[3]].push(e[0]);
      if (e[3] && e[4]) tentative = true;
    }
    const line = (name) => {
      const parts = [];
      if (by[2].length) parts.push('♛ ' + name(by[2]));
      if (by[1].length) parts.push('✕ ' + name(by[1]));
      if (by[0].length) parts.push('Clear ' + name(by[0]));
      return parts.join(', ');
    };
    const all = (list) => {
      const names = list.slice().sort((a, b) => a - b).slice(0, 40).map(cellName).join(' ');
      return list.length > 40 ? names + ' and ' + (list.length - 40) + ' more' : names;
    };
    let label = line(cellRun) || 'Marks changed';
    let tip = line(all);
    if (entry.tag === 'clear') label = 'Board cleared';
    else if (entry.tag === 'keep') label = 'What-if kept: ' + plural(entry.length, 'mark');
    else if (entry.tag === 'discard') label = 'What-if discarded';
    else if (entry.tag === 'hint') label = 'Hint: ' + label;
    else if (entry.tag === 'check') label = 'Check: ' + label;
    else if (tentative) label += ' (what-if)';
    entry.label = label;
    entry.tip = tip && tip !== label ? tip : '';
    return entry;
  }

  function renderHistory() {
    const list = $('history-list');
    list.textContent = '';
    if (!game) return;
    const live = !game.solved;
    const at = game.undo.length;
    const total = at + game.redo.length;
    let current = null;
    const add = (k, number, label, tip) => {
      const li = el('li');
      const b = el('button', 'history-item' + (k === at ? ' is-now' : k > at ? ' is-undone' : ''));
      b.type = 'button';
      b.dataset.k = k;
      b.disabled = !live;
      b.appendChild(el('span', 'history-n', number));
      b.appendChild(el('span', 'history-text', label));
      if (k === at) {
        b.setAttribute('aria-current', 'step');
        current = b;
      }
      b.title = k === at ? (tip || 'The board as it stands') : (tip ? tip + '. ' : '') + (k < at ? 'Go back to here' : 'Go forward to here');
      li.appendChild(b);
      list.appendChild(li);
    };
    add(0, '', game.dropped ? 'Earlier moves' : 'Start', '');
    for (let k = 1; k <= total; k++) {
      // Undone moves are kept nearest-first, so they read backwards.
      const entry = describeEntry(k <= at ? game.undo[k - 1] : game.redo[total - k]);
      add(k, String(game.dropped + k), entry.label, entry.tip);
    }
    $('history-count').textContent = !total ? '' : at < total ? at + ' of ' + plural(total, 'move') : plural(total, 'move');
    $('history-hint').hidden = total > 0 || !live;
    $('history').classList.toggle('is-over', !live);
    // Keep the line the board stands at in sight, without moving the page.
    if (current && current.offsetTop != null) {
      const top = current.offsetTop;
      const bottom = top + current.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
  }

  $('history-list').addEventListener('click', (e) => {
    const b = e.target.closest ? e.target.closest('.history-item') : null;
    if (b && !b.disabled) historyGo(Number(b.dataset.k));
  });

  function clearBoard() {
    if (!game || game.solved) return;
    let any = false;
    for (let i = 0; i < game.marks.length; i++) if (game.marks[i]) any = true;
    if (!any) return;
    const wasWhatIf = !!game.whatIf;
    game.whatIf = null;
    beginBatch();
    for (let i = 0; i < game.marks.length; i++) setCell(i, 0);
    commitBatch('clear');
    setNote();
    toast(wasWhatIf ? 'Board cleared, what-if ended. Undo brings it back.' : 'Board cleared. Undo brings it back.');
  }

  // ───────────────────────── pointer input ─────────────────────────

  let drag = null;
  let holdTimer = 0;
  const touches = new Map(); // fingers on the board
  let gesture = null; // two of them: moving and zooming, not marking
  let pan = null; // a mouse button dragging the board about: the middle one, or the right
  let menuOff = 0; // until when the browser's own menu is kept away after that
  const PAN_SLOP = 5; // how far the right button goes before it is dragging, not clicking
  const EDGE = 40; // how near the edge of what can be seen a stroke starts the board moving
  const EDGE_DEAD = 6; // and how far it must first have gone towards that edge
  const EDGE_SPEED = 8; // cells a second with the pointer at the edge itself, up to twice that beyond it
  const EDGE_MAX = 300; // but at the edge never more than this many pixels a second, however big the cells
  const EDGE_EASE = 180; // ms it takes to pick up speed

  function playable() {
    return !!game && !game.solved && !loading && !paused.user && !paused.auto && !paused.modal;
  }

  function cellAt(e) {
    const rect = boardEl.getBoundingClientRect();
    const N = game.N;
    const c = Math.floor(((e.clientX - rect.left) / rect.width) * N);
    const r = Math.floor(((e.clientY - rect.top) / rect.height) * N);
    if (r < 0 || c < 0 || r >= N || c >= N) return -1;
    return r * N + c;
  }

  function moveCursor(i, focus) {
    if (i === cursor && !focus) return;
    if (useCanvas) {
      cursor = i;
      if (focus) boardEl.focus({ preventScroll: true });
      boardEl.setAttribute('aria-label', 'Puzzle board. ' + cellLabel(i));
      requestDraw();
      return;
    }
    if (cells[cursor]) cells[cursor].tabIndex = -1;
    cursor = i;
    cells[i].tabIndex = 0;
    if (focus) cells[i].focus({ preventScroll: true });
  }

  function toggleQueen(i) {
    beginBatch();
    setCell(i, game.marks[i] === 2 ? 0 : 2);
    commitBatch();
  }

  boardEl.addEventListener('contextmenu', (e) => e.preventDefault());
  // Where the menu comes up as the right button is let go, not as it goes
  // down, it would come up at the end of a drag, wherever on the page the
  // pointer had got to by then.
  document.addEventListener('contextmenu', (e) => {
    if (pan || Date.now() < menuOff) e.preventDefault();
  }, true);

  function capture(e) {
    try {
      boardEl.setPointerCapture(e.pointerId);
    } catch (err) {
      /* not fatal */
    }
  }

  // The two fingers, as seen from the view: where their midpoint is and
  // how far apart they are.
  function twoFingers() {
    const rect = viewEl.getBoundingClientRect();
    const it = touches.values();
    const a = it.next().value;
    const b = it.next().value;
    return { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  }

  // Take back whatever the press in progress has done so far.
  function dropDrag() {
    clearTimeout(holdTimer);
    if (!drag) return;
    drag = null;
    if (batch) {
      for (const i of Array.from(batch.keys())) unsetCell(i);
      batch = null;
    }
    liveRepaint();
  }

  boardEl.addEventListener('pointerdown', (e) => {
    if (!game || loading) return;
    if (e.pointerType === 'touch') {
      if (e.isPrimary) touches.clear();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2 && canZoom()) {
        // A second finger: this is a move or a pinch, not a mark.
        e.preventDefault();
        capture(e);
        dropDrag();
        gesture = twoFingers();
        return;
      }
      if (touches.size > 1) return;
    }
    if (drag || gesture || pan) return;
    const second = e.button === 2 || (e.button === 0 && e.ctrlKey); // a right click, or a Mac's way of making one
    if (e.button === 1 || second) {
      settle();
      if (zoom.cell !== zoom.fit) {
        // There is somewhere to drag the board to. The middle button takes
        // hold of it at once. The right one waits to see: dragged, it moves
        // the board; let go where it went down, it is the right click it
        // always was (see endPointer).
        e.preventDefault();
        capture(e);
        const left = viewEl.scrollLeft;
        const top = viewEl.scrollTop;
        pan = { id: e.pointerId, x: e.clientX, y: e.clientY, left: left, top: top, seenLeft: left, seenTop: top, moved: !second };
        if (pan.moved) viewEl.classList.add('is-panning');
        return;
      }
      if (!second) return;
    }
    press(e, second);
  });

  // What a press on the board does. That is as the button goes down, except
  // for a right click on a board that can be dragged about, which is not
  // known to be a click until the button comes up again.
  function press(e, second) {
    if (zoom.cell < MIN_PLAY) {
      // Too small to play on: a press means "take me closer", right here.
      e.preventDefault();
      const rect = viewEl.getBoundingClientRect();
      settle();
      zoomTo(playSize(), e.clientX - rect.left, e.clientY - rect.top);
      return;
    }
    if (!playable()) return;
    const i = cellAt(e);
    if (i < 0) return;
    // Focus follows the pointer so the arrow keys carry on from here.
    cursorShown = false;
    moveCursor(i, true);
    if (second) {
      e.preventDefault();
      toggleQueen(i);
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    capture(e);
    const before = game.marks[i];
    const queenFirst = settings.firstClick === 'q';
    drag = {
      id: e.pointerId, start: i, last: i, before: before, mode: 'none', pending: -1, moved: false,
      x: e.clientX, y: e.clientY, axis: '', // where it went down, and the line a locked stroke keeps to
      reach: 0, // how many cells along that line it runs from where it began, either way
      px: e.clientX, py: e.clientY, // where the pointer is now
      frame: 0, at: 0, pull: { x: 0, y: 0 }, rest: { x: 0, y: 0 }, // the board being drawn along under a stroke at the edge
    };
    beginBatch();
    if (!queenFirst) {
      if (before === 0 && !auto[i]) {
        setCell(i, 1);
        drag.mode = 'paint';
      } else if (before === 0) {
        // shows an automatic ✕ already: next stop is a queen
        setCell(i, 2);
        drag.mode = 'paint';
        drag.pending = 0;
      } else if (before === 1) {
        setCell(i, 2);
        drag.mode = 'erase';
        drag.pending = 0;
      } else {
        setCell(i, 0);
      }
    } else if (before === 0) {
      setCell(i, 2);
      drag.mode = 'paint';
      drag.pending = 1;
    } else if (before === 2) {
      setCell(i, 1);
      drag.mode = 'paint';
    } else {
      setCell(i, 0);
      drag.mode = 'erase';
    }
    liveRepaint();
    clearTimeout(holdTimer);
    if (settings.holdQueen && e.pointerType !== 'mouse' && before !== 2) {
      holdTimer = setTimeout(() => {
        if (!drag || drag.moved) return;
        setCell(drag.start, 2);
        drag.mode = 'none';
        drag.pending = -1;
        liveRepaint();
        if (navigator.vibrate) navigator.vibrate(8);
      }, 430);
    }
  }

  // Repaint during a gesture without touching history or hints.
  function liveRepaint() {
    derive();
    paint();
    $('queen-count-text').textContent = queenCount + '/' + game.N;
  }

  function dragInto(i) {
    if (!drag.moved) {
      drag.moved = true;
      clearTimeout(holdTimer);
      // The press turned out to be the start of a stroke, not a click:
      // take back the click's effect on the first cell.
      if (drag.pending >= 0) {
        setCell(drag.start, drag.pending);
        drag.pending = -1;
      }
    }
    if (drag.mode === 'paint') {
      if (game.marks[i] === 0) setCell(i, 1);
    } else if (drag.mode === 'erase') {
      if (game.marks[i] === 1) setCell(i, 0);
    }
  }

  // With the direction lock on, a stroke keeps to a line: the row or the
  // column of the cell it started on, whichever the pointer has travelled
  // further along by the time it first leaves that cell. From then on only
  // its place along that line counts, even off the edge of the board.
  function lockedCellAt(e) {
    const rect = boardEl.getBoundingClientRect();
    const N = game.N;
    const within = (v) => Math.max(0, Math.min(N - 1, v));
    let c = Math.floor(((e.clientX - rect.left) / rect.width) * N);
    let r = Math.floor(((e.clientY - rect.top) / rect.height) * N);
    const sr = (drag.start / N) | 0;
    const sc = drag.start % N;
    if (!drag.axis) {
      if (r === sr && c === sc) return drag.start;
      // Judged by where the pointer really is, which may be out of sight.
      drag.axis = Math.abs(drag.px - drag.x) >= Math.abs(drag.py - drag.y) ? 'row' : 'col';
    }
    if (drag.axis === 'row') {
      r = sr;
      c = within(c);
    } else {
      c = sc;
      r = within(r);
    }
    return r * N + c;
  }

  // A stroke held to a line is the run of cells from the one it began on to
  // the one the pointer has reached, and none of it is settled until the
  // pointer is let go. Drawn back, it gives up the cells it has left, which
  // go back to what they were; it can be taken on out the other way too.
  function lineTo(i) {
    const step = drag.axis === 'row' ? 1 : game.N;
    const to = Math.round((i - drag.start) / step); // whole cells: the loops below count their way to it
    let k = drag.reach;
    while (k && (k * to <= 0 || Math.abs(k) > Math.abs(to))) {
      unsetCell(drag.start + k * step);
      k -= Math.sign(k);
    }
    while (k !== to) {
      k += Math.sign(to);
      dragInto(drag.start + k * step);
    }
    drag.reach = to;
  }

  function toggleDirLock() {
    settings.dirLock = !settings.dirLock;
    saveSettings();
    syncSettingsUI();
    toast(settings.dirLock ? 'Direction lock on: drags keep to a row or column' : 'Direction lock off');
  }

  // What can be seen of the board: no more than the browser window shows,
  // and on a board that is scrolled about, no more than its own window.
  function inSight() {
    const root = document.documentElement;
    const s = { left: 0, top: 0, right: root.clientWidth || window.innerWidth, bottom: root.clientHeight || window.innerHeight };
    if (zoom.cell !== zoom.fit) {
      const rect = viewEl.getBoundingClientRect();
      const left = rect.left + (viewEl.clientLeft || 0);
      const top = rect.top + (viewEl.clientTop || 0);
      s.left = Math.max(s.left, left);
      s.top = Math.max(s.top, top);
      s.right = Math.min(s.right, left + viewEl.clientWidth);
      s.bottom = Math.min(s.bottom, top + viewEl.clientHeight);
    }
    return s;
  }

  // Take the stroke on to the cell the pointer is over now. A pointer that
  // has gone out of sight counts as being at the nearest place still in it,
  // so nothing is ever marked that cannot be seen.
  function strokeTo() {
    const s = inSight();
    const at = {
      clientX: Math.max(s.left, Math.min(s.right - 1, drag.px)),
      clientY: Math.max(s.top, Math.min(s.bottom - 1, drag.py)),
    };
    const i = settings.dirLock ? lockedCellAt(at) : cellAt(at);
    if (i < 0 || i === drag.last) return;
    if (settings.dirLock) {
      lineTo(i);
    } else {
      // Free to wander, a stroke marks as it goes. Visit every cell between
      // the last one and this one, so a fast swipe doesn't skip any.
      const N = game.N;
      let r = (drag.last / N) | 0;
      let c = drag.last % N;
      const tr = (i / N) | 0;
      const tc = i % N;
      let guard = 0;
      while ((r !== tr || c !== tc) && guard++ < 64) {
        const dr = tr - r;
        const dc = tc - c;
        if (Math.abs(dr) > Math.abs(dc)) r += Math.sign(dr);
        else if (Math.abs(dc) > Math.abs(dr)) c += Math.sign(dc);
        else {
          r += Math.sign(dr);
          c += Math.sign(dc);
        }
        dragInto(r * N + c);
      }
    }
    drag.last = i;
    moveCursor(i, false);
    liveRepaint();
  }

  // A stroke that reaches the edge of what can be seen draws the board
  // along under it, gently, so that it can carry on.
  //
  // How hard the pointer at p pulls along one axis: not at all in the
  // middle, 1 at the edge, up to 2 beyond it. `from` is where the stroke
  // began: it has to have set off towards an edge to pull at all, so that
  // one begun beside an edge, or running along it, does not take the board
  // away with it.
  function edgePull(p, from, lo, hi) {
    const zone = Math.min(EDGE, (hi - lo) / 4);
    if (!(zone > 0)) return 0;
    const out = p - Math.max(hi - zone, from + EDGE_DEAD);
    const back = Math.min(lo + zone, from - EDGE_DEAD) - p;
    return out > 0 ? Math.min(2, out / zone) : back > 0 ? -Math.min(2, back / zone) : 0;
  }

  // Both axes at once. A stroke held to a line pulls only along that line.
  function edgePulls(d) {
    if (!d.moved || d.mode === 'none') return { x: 0, y: 0 };
    const s = inSight();
    const line = settings.dirLock ? d.axis : '';
    return {
      x: line === 'col' ? 0 : edgePull(d.px, d.x, s.left, s.right),
      y: line === 'row' ? 0 : edgePull(d.py, d.y, s.top, s.bottom),
    };
  }

  // Move `by` pixels along one axis, a whole pixel at a time with the rest
  // carried over. It is the page that moves while the browser window is
  // what cuts the board off on that side, and after that the board inside
  // its own window. False when there is no pull, or nowhere further to go.
  function edgeMove(d, axis, by) {
    if (!d.pull[axis]) {
      d.rest[axis] = 0;
      return false;
    }
    by += d.rest[axis];
    const n = Math.trunc(by);
    d.rest[axis] = by - n;
    if (!n) return true;
    const x = axis === 'x';
    const root = document.documentElement;
    const box = wrapEl.getBoundingClientRect();
    const far = x ? root.clientWidth || window.innerWidth : root.clientHeight || window.innerHeight;
    const cut = Math.floor(n > 0 ? (x ? box.right : box.bottom) + 8 - far : 8 - (x ? box.left : box.top));
    if (cut >= 1 && window.scrollBy) {
      const was = x ? window.scrollX : window.scrollY;
      const step = Math.sign(n) * Math.min(Math.abs(n), cut);
      window.scrollBy(x ? step : 0, x ? 0 : step);
      if ((x ? window.scrollX : window.scrollY) !== was) return true;
    }
    // A board shown whole is never scrolled inside its window, though for a
    // moment it could be: a mark that bounces past the edge makes room.
    if (zoom.cell !== zoom.fit) {
      const prop = x ? 'scrollLeft' : 'scrollTop';
      const was = viewEl[prop];
      viewEl[prop] = was + n;
      if (viewEl[prop] !== was) return true;
    }
    d.rest[axis] = 0;
    return false;
  }

  function edgeStep(d, now) {
    d.frame = 0;
    if (drag !== d) return;
    const ms = d.at ? Math.min(64, now - d.at) : 16;
    d.at = now;
    const want = edgePulls(d);
    for (const axis of ['x', 'y']) {
      // Speed is picked up gently, and lost at once: a stroke that draws
      // back from the edge means to stop where it is.
      const has = want[axis] * d.pull[axis] > 0 ? d.pull[axis] : 0;
      d.pull[axis] = Math.abs(want[axis]) < Math.abs(has) ? want[axis] : has + (want[axis] - has) * Math.min(1, ms / EDGE_EASE);
    }
    const px = Math.min(EDGE_MAX, EDGE_SPEED * zoom.cell) * ms / 1000; // this frame, at a pull of 1
    if (pinch) settle();
    const x = edgeMove(d, 'x', d.pull.x * px);
    const y = edgeMove(d, 'y', d.pull.y * px);
    if (!x && !y) {
      d.at = d.pull.x = d.pull.y = 0;
      return;
    }
    syncAxes();
    strokeTo();
    if (drag === d) d.frame = requestAnimationFrame((t) => edgeStep(d, t));
  }

  // Set the board moving if the stroke is at an edge and it is not already.
  function edgePan() {
    const d = drag;
    if (d.frame) return;
    const pull = edgePulls(d);
    if (pull.x || pull.y) d.frame = requestAnimationFrame((t) => edgeStep(d, t));
  }

  // Drag the board along with the pointer, so that the spot taken hold of
  // stays under it.
  function panTo(e) {
    if (!pan.moved) {
      if (Math.hypot(e.clientX - pan.x, e.clientY - pan.y) < PAN_SLOP) return;
      pan.moved = true;
      viewEl.classList.add('is-panning');
    }
    if (pinch) settle();
    if (viewEl.scrollLeft !== pan.seenLeft || viewEl.scrollTop !== pan.seenTop) {
      // Something else has moved the board since (the wheel, a zoom):
      // take hold of it again where it is now.
      pan.x = e.clientX;
      pan.y = e.clientY;
      pan.left = viewEl.scrollLeft;
      pan.top = viewEl.scrollTop;
    }
    viewEl.scrollLeft = pan.left - (e.clientX - pan.x);
    viewEl.scrollTop = pan.top - (e.clientY - pan.y);
    pan.seenLeft = viewEl.scrollLeft;
    pan.seenTop = viewEl.scrollTop;
    syncAxes();
  }

  boardEl.addEventListener('pointermove', (e) => {
    const finger = touches.get(e.pointerId);
    if (finger) {
      finger.x = e.clientX;
      finger.y = e.clientY;
    }
    if (gesture) {
      if (finger && touches.size >= 2) {
        const p = twoFingers();
        if (!pinch) {
          // Starting out, or the board has just been laid out afresh under
          // the fingers: take hold of it where they were a moment ago.
          gesture.cell = zoom.cell;
          gesture.from = gesture.d;
          stretchTo(zoom.cell, gesture.x, gesture.y, true);
        }
        stretchTo((gesture.cell * p.d) / gesture.from, p.x, p.y, true);
        gesture.x = p.x;
        gesture.y = p.y;
        gesture.d = p.d;
      }
      return;
    }
    if (pan) {
      if (e.pointerId === pan.id) panTo(e);
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    drag.px = e.clientX;
    drag.py = e.clientY;
    strokeTo();
    edgePan();
  });

  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    clearTimeout(holdTimer);
    drag = null;
    if (!commitBatch()) {
      derive();
      paint();
    }
  }

  function endPointer(e) {
    touches.delete(e.pointerId);
    if (gesture) {
      if (touches.size < 2) {
        gesture = null;
        settle();
      }
      return;
    }
    if (pan) {
      if (e.pointerId === pan.id) {
        const click = !pan.moved;
        pan = null;
        viewEl.classList.remove('is-panning');
        menuOff = Date.now() + 300;
        // The right button, let go where it went down: a right click after
        // all. Only a real release counts, not a press that was called off.
        if (click && e.type === 'pointerup' && game && !loading) press(e, true);
      }
      return;
    }
    endDrag(e);
  }

  boardEl.addEventListener('pointerup', endPointer);
  boardEl.addEventListener('pointercancel', endPointer);
  // A finger is first captured by the cell it lands on; when the board takes
  // it over, the cell reports losing it. Only the board losing it is an end.
  boardEl.addEventListener('lostpointercapture', (e) => {
    if (e.target === boardEl) endPointer(e);
  });

  // ───────────────────────── keyboard ─────────────────────────

  function cycle(i) {
    const m = game.marks[i];
    const shownX = m === 1 || (m === 0 && auto[i]);
    let next;
    if (settings.firstClick === 'q') next = m === 0 ? 2 : m === 2 ? 1 : 0;
    else next = m === 2 ? 0 : shownX ? 2 : 1;
    beginBatch();
    setCell(i, next);
    commitBatch();
  }

  boardEl.addEventListener('keydown', (e) => {
    if (!game || e.metaKey || e.ctrlKey || e.altKey) return;
    const N = game.N;
    let r = (cursor / N) | 0;
    let c = cursor % N;
    let handled = true;
    switch (e.key) {
      case 'ArrowUp': r = Math.max(0, r - 1); break;
      case 'ArrowDown': r = Math.min(N - 1, r + 1); break;
      case 'ArrowLeft': c = Math.max(0, c - 1); break;
      case 'ArrowRight': c = Math.min(N - 1, c + 1); break;
      case 'Home': c = 0; break;
      case 'End': c = N - 1; break;
      case ' ':
      case 'Enter':
        if (playable()) cycle(cursor);
        break;
      case 'x':
      case 'X':
        if (playable()) {
          beginBatch();
          setCell(cursor, game.marks[cursor] === 1 ? 0 : 1);
          commitBatch();
        }
        break;
      case 'q':
      case 'Q':
        if (playable()) toggleQueen(cursor);
        break;
      case 'Backspace':
      case 'Delete':
        if (playable()) {
          beginBatch();
          setCell(cursor, 0);
          commitBatch();
        }
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      cursorShown = true;
      moveCursor(r * N + c, true);
      // Keep the cursor where it can be seen (and seen properly).
      if (zoom.cell < MIN_PLAY) focusOn(cursor);
      else reveal(cursor);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod) {
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === 'y') {
        e.preventDefault();
        redo();
      }
      return;
    }
    if (e.altKey) return;
    switch (k) {
      case 'z': undo(); break;
      case 'y': redo(); break;
      case 'h': showHint(); break;
      case 'c': checkMarks(); break;
      case 'a': toggleAutoX(); break;
      case 'w': toggleWhatIf(); break;
      case 'l': toggleDirLock(); break;
      case 'p': togglePause(); break;
      case 't': toggleTimer(); break;
      case 'n': openNew(); break;
      case 'd': openCalendar(); break;
      case 'r': clearBoard(); break;
      case '?': openDialog(dialogs.help); break;
      case '+':
      case '=': zoomStep(1); break;
      case '-':
      case '_': zoomStep(-1); break;
      case '0': zoomOut(); break;
      case 'escape':
        if (hint) clearHint();
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  // ───────────────────────── clock & pausing ─────────────────────────

  function running() {
    return !!game && !game.solved && !loading && !paused.user && !paused.auto && !paused.modal;
  }

  function tick() {
    const now = performance.now();
    game.elapsed += now - lastTick;
    lastTick = now;
  }

  function renderClock() {
    const face = $('clock');
    face.classList.toggle('is-hidden', !settings.showTimer);
    $('clock-time').textContent = settings.showTimer ? formatTime(game ? game.elapsed : 0) : '–:––';
    setIcon($('clock-eye'), settings.showTimer ? 'i-eye' : 'i-eye-off');
    $('btn-clock').setAttribute('aria-label', settings.showTimer ? 'Hide timer' : 'Show timer');
  }

  // Bring the clock, the veil and the pause button in line with the state.
  function syncClock() {
    const run = running();
    if (run && !ticking) {
      lastTick = performance.now();
      ticking = true;
    } else if (!run && ticking) {
      tick();
      ticking = false;
      saveGame();
    }
    const hide = !!game && !game.solved && !loading && (paused.user || paused.auto || paused.modal > 0);
    veil.hidden = !hide;
    frame.classList.toggle('is-veiled', hide);
    if (hide) {
      const fresh = game.elapsed < 1500;
      $('veil-title').textContent = paused.user ? (fresh ? 'Ready?' : 'Paused') : 'Paused';
      $('veil-sub').textContent = paused.user
        ? 'The board stays hidden while the clock is stopped.'
        : paused.modal > 0 ? 'The clock is stopped.' : 'Come back to this window to carry on.';
      $('btn-resume').hidden = !paused.user;
    }
    setIcon($('pause-icon'), paused.user ? 'i-play' : 'i-pause');
    $('btn-pause').setAttribute('aria-label', paused.user ? 'Resume' : 'Pause');
    boardEl.classList.toggle('is-live', run);
    renderClock();
  }

  setInterval(() => {
    if (ticking) {
      tick();
      renderClock();
    }
  }, 250);

  function togglePause() {
    if (!game || game.solved) return;
    paused.user = !paused.user;
    if (paused.user) clearHint();
    syncClock();
  }

  function toggleTimer() {
    settings.showTimer = !settings.showTimer;
    saveSettings();
    syncSettingsUI();
    renderClock();
  }

  window.addEventListener('blur', () => {
    touches.clear();
    gesture = null;
    if (pan) {
      pan = null;
      viewEl.classList.remove('is-panning');
    }
    settle();
    if (settings.autoPause) {
      paused.auto = true;
      if (drag) endDrag();
      syncClock();
    }
  });
  window.addEventListener('focus', () => {
    paused.auto = !!document.hidden;
    syncClock();
  });
  // Whether the game should be waiting for its player. Out of sight (another
  // tab, a minimised window) it always is: nobody can play a board they
  // cannot see. Merely out of focus, only if the setting asks for it.
  function away() {
    return !!document.hidden || (settings.autoPause && !document.hasFocus());
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused.auto = true;
      if (drag) endDrag();
    } else {
      paused.auto = away();
    }
    syncClock();
    if (document.hidden) saveGame();
  });
  window.addEventListener('pagehide', () => {
    if (ticking) tick();
    saveGame();
  });

  // ───────────────────────── notes, hints, checking ─────────────────────────

  function setNote(kind, kicker, text, actions) {
    clearTimeout(noteTimer);
    noteEl.className = 'note' + (kind ? ' is-active' + (kind === 'good' ? ' is-good' : kind === 'bad' ? ' is-bad' : '') : '');
    noteBody.textContent = '';
    noteActions.textContent = '';
    if (!kind) {
      if (game && game.whatIf && !game.solved) {
        noteEl.className = 'note is-active';
        noteBody.appendChild(el('span', 'note-kicker', 'What-if mode'));
        noteBody.appendChild(document.createTextNode('New marks are drawn in a dashed ring. Keep them if the idea works, or discard them all.'));
        addAction('Keep', 'btn-primary', () => endWhatIf(true));
        addAction('Discard', 'btn-secondary', () => endWhatIf(false));
      } else if (game && game.solved) {
        noteBody.textContent = 'Solved in ' + formatTime(game.elapsed) + '.';
        addAction('See result', 'btn-secondary', showWin);
      } else if (canZoom() && zoom.cell < MIN_PLAY) {
        noteBody.textContent = window.matchMedia('(pointer: coarse)').matches
          ? 'Tap the board to zoom in. Pinch to zoom, and use two fingers to move around.'
          : 'Click the board to zoom in. Ctrl + scroll zooms; scroll or right-drag to move around.';
      } else {
        const press = window.matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click';
        noteBody.textContent = settings.firstClick === 'q'
          ? press + ' for a queen, again for ✕. Drag to cross out a run of cells.'
          : press + ' for ✕, again for a queen. Drag to cross out a run of cells.';
      }
      return;
    }
    if (kicker) noteBody.appendChild(el('span', 'note-kicker', kicker));
    noteBody.appendChild(document.createTextNode(text));
    (actions || []).forEach((a) => addAction(a[0], a[1], a[2]));
  }

  function addAction(label, cls, fn) {
    const b = el('button', 'btn btn-sm ' + cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    noteActions.appendChild(b);
  }

  function clearDeco() {
    for (let i = 0; i < deco.length; i++) deco[i] = '';
    boardEl.classList.remove('hinting');
    marksEl.textContent = '';
    outlines = [];
  }

  // Draw attention to what a hint has picked out: every other cell is
  // dimmed (by the stylesheet, or by the canvas as it draws), and a board
  // that zooms goes to the spot.
  function spotlight(target) {
    focusOn(target);
  }

  // quiet: the board is about to be repainted by the caller.
  function clearHint(quiet) {
    if (!hint && !boardEl.classList.contains('hinting') && !noteEl.classList.contains('is-active')) return;
    const had = !!hint;
    hint = null;
    clearDeco();
    setNote();
    if (!quiet && game) {
      if (had) derive();
      paint();
    }
  }

  function outline(cellList) {
    const flags = new Uint8Array(game.N * game.N);
    cellList.forEach((i) => {
      flags[i] = 1;
    });
    const d = outlinePath(flags);
    if (useCanvas) {
      outlines.push({ d: d, path: typeof Path2D === 'function' ? new Path2D(d) : null });
      return;
    }
    marksEl.insertAdjacentHTML('beforeend', '<path class="ln-hl-halo" d="' + d + '"/><path class="ln-hl" d="' + d + '"/>');
  }

  function mark(cellList, cls) {
    cellList.forEach((i) => {
      deco[i] = deco[i] ? deco[i] + ' ' + cls : cls;
    });
  }

  const UNIT_NAME = { row: 'row', col: 'column', region: 'region' };

  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function showHint() {
    if (!game || game.solved || !playable()) return;
    clearHint(true);
    const h = Engine.hint(game, game.marks);
    if (!h) return;
    game.hints++;
    hint = h;
    derive(); // now includes the ruled-out cells
    boardEl.classList.add('hinting');
    let kicker = 'Hint';
    let text = '';
    let actions = [];
    const applyX = () => applyHint(h.cells || [h.cell], 1);

    if (h.type === 'mistake') {
      const wrong = h.queens.concat(h.crosses);
      mark(wrong, 'hl wrong');
      kicker = 'Something’s off';
      const parts = [];
      if (h.queens.length) parts.push(plural(h.queens.length, 'queen') + ' can’t stay where ' + (h.queens.length === 1 ? 'it is' : 'they are'));
      if (h.crosses.length) parts.push(plural(h.crosses.length, 'crossed-out cell') + ' actually ' + (h.crosses.length === 1 ? 'holds' : 'hold') + ' a queen');
      text = parts.join(', and ') + '. Fix that before going further.';
      actions = [['Remove them', 'btn-primary', () => applyHint(wrong, 0)]];
      setNote('bad', kicker, text, actions.concat([['Dismiss', 'btn-secondary', () => clearHint()]]));
      spotlight(wrong[0]);
      paint();
      saveSoon();
      return;
    }

    if (h.type === 'single') {
      const u = unitCells(h.unit.kind, h.unit.index);
      mark(u, 'hl');
      outline(u);
      mark([h.cell], 'hl-t ghost-q');
      kicker = 'Only one place left';
      text = 'This ' + UNIT_NAME[h.unit.kind] + ' has a single open cell, so its queen goes there.';
      actions = [['Place the queen', 'btn-primary', () => applyHint([h.cell], 2)]];
    } else if (h.type === 'confine') {
      const from = unitCells(h.from.kind, h.from.index);
      const into = unitCells(h.into.kind, h.into.index);
      mark(from, 'hl');
      mark(into, 'hl');
      outline(from);
      mark(h.cells, 'hl-t ghost-x');
      const a = UNIT_NAME[h.from.kind];
      const b = UNIT_NAME[h.into.kind];
      kicker = h.from.kind === 'region' ? 'A region in one line' : 'A line in one region';
      text = 'Every open cell of the outlined ' + a + ' lies in the same ' + b + ', so that ' + b + '’s queen must be one of them. The rest of the ' + b + ' can be crossed out.';
      actions = [['Cross them out', 'btn-primary', applyX]];
    } else if (h.type === 'wipeout') {
      const u = unitCells(h.unit.kind, h.unit.index);
      mark(h.unitCells, 'hl');
      outline(u);
      mark(h.cells, 'hl-t ghost-x');
      kicker = 'Blocked ' + UNIT_NAME[h.unit.kind];
      text = (h.cells.length === 1 ? 'A queen on the flashing cell' : 'A queen on any flashing cell') +
        ' would attack every open cell of the outlined ' + UNIT_NAME[h.unit.kind] + ', leaving it with nowhere for its own queen.';
      actions = [[h.cells.length === 1 ? 'Cross it out' : 'Cross them out', 'btn-primary', applyX]];
    } else if (h.type === 'set') {
      const k = h.aUnits.length;
      let aAll = [];
      h.aUnits.forEach((idx) => {
        aAll = aAll.concat(unitCells(h.aKind, idx));
      });
      let bAll = [];
      h.bUnits.forEach((idx) => {
        bAll = bAll.concat(unitCells(h.bKind, idx));
      });
      mark(aAll, 'hl');
      mark(bAll, 'hl');
      outline(aAll);
      mark(h.cells, 'hl-t ghost-x');
      const a = UNIT_NAME[h.aKind] + 's';
      const b = UNIT_NAME[h.bKind] + 's';
      kicker = k === 2 ? 'A pair' : 'A set of ' + k;
      text = 'The ' + k + ' outlined ' + a + ' only have open cells in the same ' + k + ' ' + b + '. Their ' + k + ' queens will use up those ' + b +
        ', so every other cell of those ' + b + ' can be crossed out.';
      actions = [['Cross them out', 'btn-primary', applyX]];
    } else if (h.type === 'chain') {
      const deadCells = unitCells(h.dead.kind, h.dead.index);
      mark(deadCells, 'hl');
      outline(deadCells);
      mark(h.forced, 'hl ghost-f');
      mark([h.cell], 'hl-t ghost-x');
      kicker = 'What if?';
      text = 'Suppose a queen stood on the flashing cell. ' +
        (h.forced.length ? 'That forces the ' + (h.forced.length === 1 ? 'faint queen' : plural(h.forced.length, 'faint queen')) + ', and then ' : 'Then ') +
        'the outlined ' + UNIT_NAME[h.dead.kind] + ' has no open cell left. So that cell can’t hold a queen.';
      actions = [['Cross it out', 'btn-primary', () => applyHint([h.cell], 1)]];
    } else {
      mark([h.cell], 'hl-t ghost-q');
      kicker = 'A queen for you';
      text = 'This one is hard to explain in a sentence, so here is a queen.';
      actions = [['Place the queen', 'btn-primary', () => applyHint([h.cell], 2)]];
    }
    setNote('hint', kicker, text, actions.concat([['Got it', 'btn-secondary', () => clearHint()]]));
    spotlight(h.cells ? h.cells[0] : h.cell);
    paint();
    saveSoon();
  }

  function applyHint(cellList, value, tag) {
    hint = null;
    clearDeco();
    beginBatch();
    cellList.forEach((i) => setCell(i, value));
    if (!commitBatch(tag || 'hint')) {
      setNote();
      derive();
      paint();
    }
  }

  function checkMarks() {
    if (!game || game.solved || !playable()) return;
    clearHint(true);
    game.checks++;
    const N = game.N;
    const wrong = [];
    let any = false;
    for (let i = 0; i < N * N; i++) {
      const m = game.marks[i];
      if (!m) continue;
      any = true;
      const isSol = game.sol[(i / N) | 0] === i % N;
      if ((m === 2 && !isSol) || (m === 1 && isSol)) wrong.push(i);
    }
    derive();
    if (wrong.length) {
      mark(wrong, 'wrong');
      focusOn(wrong[0]);
      setNote('bad', 'Check', plural(wrong.length, 'mark') + ' ' + (wrong.length === 1 ? 'doesn’t' : 'don’t') + ' fit the solution.', [
        ['Remove ' + (wrong.length === 1 ? 'it' : 'them'), 'btn-primary', () => applyHint(wrong, 0, 'check')],
        ['Leave ' + (wrong.length === 1 ? 'it' : 'them'), 'btn-secondary', () => clearHint()],
      ]);
    } else {
      setNote('good', 'Check', any ? 'No mistakes so far.' : 'Nothing to check yet.');
      noteTimer = setTimeout(() => clearHint(), 2600);
    }
    paint();
    saveSoon();
  }

  // ───────────────────────── what-if ─────────────────────────

  function toggleWhatIf() {
    if (!game || game.solved) return;
    if (game.whatIf) endWhatIf(false);
    else {
      clearHint(true);
      game.whatIf = { marks: Uint8Array.from(game.marks), tent: Uint8Array.from(game.tent) };
      updateTools();
      setNote();
      paint();
      saveSoon();
    }
  }

  function endWhatIf(keep) {
    if (!game || !game.whatIf) return;
    const snap = game.whatIf;
    game.whatIf = null;
    beginBatch();
    for (let i = 0; i < game.marks.length; i++) {
      if (keep) {
        if (game.tent[i]) setCell(i, game.marks[i]);
      } else {
        const bm = game.marks[i];
        const bt = game.tent[i];
        if (bm !== snap.marks[i] || bt !== snap.tent[i]) {
          if (!batch.has(i)) batch.set(i, [bm, bt]);
          game.marks[i] = snap.marks[i];
          game.tent[i] = snap.tent[i];
        }
      }
    }
    if (!commitBatch(keep ? 'keep' : 'discard')) {
      updateTools();
      setNote();
      paint();
      saveSoon();
    }
  }

  function toggleAutoX() {
    settings.autoX = !settings.autoX;
    if (settings.autoX && game && !game.solved) game.usedAutoX = true;
    saveSettings();
    syncSettingsUI();
    if (game) {
      derive();
      paint();
      updateTools();
    }
    toast(settings.autoX ? 'Auto ✕ on' : 'Auto ✕ off');
  }

  // ───────────────────────── solved ─────────────────────────

  function statKey(g) {
    return g.N + '-' + (g.tier - 1);
  }

  let lastResult = null;

  function solved() {
    if (ticking) tick();
    ticking = false;
    game.solved = true;
    game.whatIf = null;
    game.tent.fill(0);
    const time = Math.round(game.elapsed);
    const clean = game.hints === 0 && game.checks === 0;

    const key = statKey(game);
    const s = stats[key] || { solved: 0, total: 0, best: 0, bestClean: false, clean: 0 };
    const counts = !game.replay; // a daily played a second time sets no records
    const isBest = counts && (!s.best || time < s.best);
    if (counts) {
      s.solved++;
      s.total += time;
      if (clean) s.clean = (s.clean || 0) + 1;
      if (isBest) {
        s.best = time;
        s.bestClean = clean;
      }
      stats[key] = s;
      store.set('stats', stats);
    }

    let streakNow = 0;
    if (game.daily && daily.done[game.daily] == null) {
      // The first solve of a day's board is the one that is kept. Only
      // today's, solved today, moves the streak: catching up on an earlier
      // day fills in the calendar and nothing else.
      if (game.daily === todayInt()) {
        const prev = dateFromInt(game.daily);
        prev.setDate(prev.getDate() - 1);
        daily.streak = daily.last === todayInt(prev) ? daily.streak + 1 : 1;
        daily.last = game.daily;
        daily.best = Math.max(daily.best, daily.streak);
        streakNow = daily.streak;
      }
      daily.done[game.daily] = { t: time, h: game.hints + game.checks, a: !!game.usedAutoX };
      const keys = Object.keys(daily.done).sort();
      while (keys.length > DAILY_KEEP) delete daily.done[keys.shift()];
      store.set('daily', daily);
    }
    if (game.daily && dailySaves[game.daily]) {
      delete dailySaves[game.daily];
      store.set('dailySaves', dailySaves);
    }
    lastResult = { time: time, isBest: isBest && s.solved > 1, first: counts && s.solved === 1, clean: clean, streak: streakNow, count: s.solved, best: s.best || time, replay: !counts };

    clearDeco();
    derive();
    paint();
    updateHud();
    updateTools();
    renderHistory();
    syncClock();
    saveGame();
    celebrate();
  }

  function celebrate() {
    const N = game.N;
    // Step back to take in the whole board.
    zoomOut();
    // Queens bounce in row order; a sheen sweeps corner to corner. A big
    // board runs the same lap in the time a 28×28 would take, and skips the
    // sheen (the canvas hops its queens itself).
    const pace = Math.min(1, 28 / N);
    const step = (k) => String(Math.round(k * pace * 100) / 100);
    for (let r = 0; r < N && !useCanvas; r++) {
      cells[r * N + game.sol[r]].style.setProperty('--i', step(r));
      for (let c = 0; c < N; c++) cells[r * N + c].style.setProperty('--d', step(r + c));
    }
    if (useCanvas) {
      winAt = performance.now();
      requestDraw();
    }
    boardEl.classList.add('won');
    setNote();
    const quiet = reduceMotion.matches;
    if (!quiet) confetti();
    setTimeout(showWin, quiet ? 250 : 1150 + Math.min(N, 28) * 45);
  }

  function showWin() {
    if (!game || !game.solved) return;
    const r = lastResult || { time: game.elapsed, clean: game.hints === 0 && game.checks === 0, count: (stats[statKey(game)] || {}).solved || 1, best: (stats[statKey(game)] || {}).best || game.elapsed };
    const lvl = game.tier - 1;
    $('win-sub').textContent = (game.daily ? 'Daily · ' + formatDate(game.daily) + ' · ' : '') + game.N + '×' + game.N + ' · ' + LEVELS[lvl];
    $('win-time').textContent = formatTime(r.time);
    const badges = $('win-badges');
    badges.textContent = '';
    const badge = (text, cls) => badges.appendChild(el('li', cls || '', text));
    if (r.isBest) badge('New best', 'gold');
    if (r.replay) badge('Played again');
    if (r.streak > 1) badge(r.streak + '-day streak', 'gold');
    if (r.clean) badge('No hints', 'teal');
    if (!game.usedAutoX) badge('No auto ✕', 'teal');
    const dl = $('win-stats');
    dl.textContent = '';
    const stat = (label, value) => {
      const d = el('div');
      d.appendChild(el('dt', '', label));
      d.appendChild(el('dd', '', value));
      dl.appendChild(d);
    };
    stat('Best', formatTime(r.best));
    stat('Solved', String(r.count));
    stat('Hints', String(game.hints + game.checks));
    const harder = lvl < 3 ? LEVELS[lvl + 1] : game.N < Engine.MAX_N ? (game.N + 1) + '×' + (game.N + 1) : '';
    $('btn-win-harder').hidden = !harder;
    $('win-harder-text').textContent = lvl < 3 ? 'Step up to ' + harder : 'Go bigger: ' + harder;
    openDialog(dialogs.win);
  }

  function shareText() {
    const lvl = LEVELS[game.tier - 1];
    const flags = [];
    flags.push(game.hints + game.checks === 0 ? 'no hints' : plural(game.hints + game.checks, 'hint'));
    if (!game.usedAutoX) flags.push('no auto ✕');
    const head = game.daily ? 'Coronet Daily · ' + formatDate(game.daily) + ' · ' : 'Coronet · ';
    return head + game.N + '×' + game.N + ' ' + lvl + '\n♛ ' + formatTime(game.elapsed) + ' · ' + flags.join(' · ') + '\n' + puzzleUrl(game.code);
  }

  function shareResult() {
    const text = shareText();
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      navigator.share({ text: text }).catch(() => {});
      return;
    }
    copyText(text).then((ok) => toast(ok ? 'Result copied' : 'Couldn’t copy. Select it from the address bar instead.'));
  }

  // A burst of board-coloured paper from the middle of the board.
  function confetti() {
    const canvas = $('fx');
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rect = frame.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const colours = game.colours.concat(['#ffffff', '#1d1a16']);
    const parts = [];
    for (let i = 0; i < 150; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 4 + Math.random() * 11;
      parts.push({
        x: cx + (Math.random() - 0.5) * rect.width * 0.5, y: cy + (Math.random() - 0.5) * rect.height * 0.3,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 7,
        w: 6 + Math.random() * 7, h: 4 + Math.random() * 5,
        rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.5,
        colour: colours[i % colours.length], life: 0, ttl: 90 + Math.random() * 60,
      });
    }
    let last = performance.now();
    function step(now) {
      const dt = Math.min(3, (now - last) / 16.7);
      last = now;
      ctx.clearRect(0, 0, W, H);
      let alive = 0;
      for (const p of parts) {
        p.life += dt;
        if (p.life > p.ttl) continue;
        alive++;
        p.vy += 0.33 * dt;
        p.vx *= 0.985;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        ctx.save();
        ctx.globalAlpha = Math.min(1, (p.ttl - p.life) / 25);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.life * 0.18));
        ctx.fillStyle = p.colour;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (alive) requestAnimationFrame(step);
      else ctx.clearRect(0, 0, W, H);
    }
    requestAnimationFrame(step);
  }

  // ───────────────────────── dialogs ─────────────────────────

  function openDialog(dlg) {
    if (dlg.open) return;
    Object.keys(dialogs).forEach((k) => {
      if (dialogs[k].open) dialogs[k].close();
    });
    paused.modal++;
    dlg.showModal();
    syncClock();
  }

  Object.keys(dialogs).forEach((k) => {
    const dlg = dialogs[k];
    dlg.addEventListener('close', () => {
      paused.modal = Math.max(0, paused.modal - 1);
      syncClock();
    });
    // click on the dimmed backdrop closes
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // New puzzle sheet
  let pickN = settings.N;
  let pickLevel = settings.level;
  let pickCustom = PRESET_SIZES.indexOf(settings.N) < 0;

  function buildNewSheet() {
    const chips = $('size-chips');
    PRESET_SIZES.forEach((n) => {
      const b = el('button', 'chip', String(n));
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.n = n;
      b.setAttribute('aria-label', n + ' by ' + n);
      b.addEventListener('click', () => {
        pickCustom = false;
        pickN = n;
        syncNewSheet();
      });
      chips.appendChild(b);
    });
    const custom = el('button', 'chip chip-custom', 'Custom');
    custom.type = 'button';
    custom.setAttribute('role', 'radio');
    custom.id = 'chip-custom';
    custom.addEventListener('click', () => {
      pickCustom = true;
      pickN = settings.customN;
      syncNewSheet();
      $('size-input').focus();
      $('size-input').select();
    });
    chips.appendChild(custom);

    const list = $('level-list');
    LEVELS.forEach((name, i) => {
      const b = el('button', 'level');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.level = i;
      const head = el('span', 'level-name', name);
      const pips = el('span', 'level-pips');
      for (let k = 0; k < 4; k++) pips.appendChild(el('i', k <= i ? 'on' : ''));
      head.appendChild(pips);
      b.appendChild(head);
      b.appendChild(el('span', 'level-desc', LEVEL_DESC[i]));
      b.addEventListener('click', () => {
        pickLevel = i;
        syncNewSheet();
      });
      list.appendChild(b);
    });

    const help = $('help-levels');
    LEVELS.forEach((name, i) => {
      const li = el('li');
      li.appendChild(el('strong', '', name));
      li.appendChild(el('span', '', LEVEL_DESC[i]));
      help.appendChild(li);
    });

    const input = $('size-input');
    input.min = Engine.MIN_N;
    input.max = Engine.MAX_N;
    const setCustom = (n) => {
      n = Math.max(Engine.MIN_N, Math.min(Engine.MAX_N, n | 0));
      settings.customN = n;
      pickN = n;
      saveSettings();
      syncNewSheet();
    };
    input.addEventListener('input', () => {
      const n = parseInt(input.value, 10);
      if (n >= Engine.MIN_N && n <= Engine.MAX_N) {
        settings.customN = n;
        pickN = n;
        saveSettings();
        syncNewSheet(true);
      }
    });
    input.addEventListener('blur', () => setCustom(parseInt(input.value, 10) || settings.customN));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        setCustom(parseInt(input.value, 10) || settings.customN);
        $('btn-play').click();
      }
    });
    $('size-minus').addEventListener('click', () => setCustom(settings.customN - 1));
    $('size-plus').addEventListener('click', () => setCustom(settings.customN + 1));

    $('btn-play').addEventListener('click', () => {
      dialogs.new.close();
      newRandom(pickN, pickLevel);
    });
    $('btn-play-daily').addEventListener('click', () => {
      dialogs.new.close();
      playDaily();
    });
    $('btn-open-cal').addEventListener('click', () => openCalendar());
    const codeInput = $('code-input');
    const load = () => {
      const res = parseCode(codeInput.value);
      const msg = $('code-msg');
      if (res.error) {
        msg.textContent = res.error;
        msg.classList.add('is-bad');
        return;
      }
      msg.textContent = '';
      codeInput.value = '';
      dialogs.new.close();
      startPuzzle(res);
    };
    $('btn-load-code').addEventListener('click', load);
    codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        load();
      }
    });
    codeInput.addEventListener('input', () => {
      $('code-msg').textContent = '';
      $('code-msg').classList.remove('is-bad');
    });
  }

  const CODE_ERRORS = {
    format: 'That doesn’t look like a puzzle code. Codes are 12 letters and digits.',
    checksum: 'That code has a typo somewhere. Check it and try again.',
    version: 'That code was made by a different version of Coronet.',
    range: 'That code asks for a board this version can’t make.',
  };

  // Accepts a bare code or any link that contains one.
  function parseCode(text) {
    const raw = String(text || '').trim();
    if (!raw) return { error: 'Paste a puzzle code or link first.' };
    const m = /[#&?]p=([A-Za-z0-9_-]{12})(?![A-Za-z0-9_-])/.exec(raw);
    const code = m ? m[1] : raw;
    const d = Engine.decode(code);
    if (d.error) return { error: CODE_ERRORS[d.error] };
    return d;
  }

  function syncNewSheet(typing) {
    document.querySelectorAll('#size-chips .chip').forEach((b) => {
      const on = b.id === 'chip-custom' ? pickCustom : !pickCustom && Number(b.dataset.n) === pickN;
      b.setAttribute('aria-checked', String(on));
    });
    $('custom-size').hidden = !pickCustom;
    if (!typing) $('size-input').value = settings.customN;
    $('size-echo').textContent = settings.customN;
    $('size-hint').textContent = !pickCustom ? ''
      : pickN > 40 ? 'A long sit. It opens zoomed out: press the board, pinch or Ctrl + scroll to get closer.'
      : pickN > BIG_N ? 'Wants a big screen. On a small one it opens zoomed out: press the board to get closer.'
      : pickN >= 15 ? 'Boards this large take a few seconds to compose and want a big screen.'
      : pickN === 4 ? 'A 4×4 can’t be made harder than Medium.' : 'Any size from ' + Engine.MIN_N + ' to ' + Engine.MAX_N + '.';
    document.querySelectorAll('#level-list .level').forEach((b) => {
      b.setAttribute('aria-checked', String(Number(b.dataset.level) === pickLevel));
    });
    $('play-desc').textContent = pickN + '×' + pickN + ' ' + LEVELS[pickLevel];
    const d = dailyOptions(todayInt());
    const done = doneRecord(d.daily);
    $('daily-desc').textContent = formatDate(d.daily) + ' · ' + d.N + '×' + d.N + ' ' + LEVELS[d.level] + (done ? ' · solved in ' + formatTime(done.t) : '');
    $('btn-play-daily').textContent = done ? 'Replay' : dailyState(d.daily) === 'started' ? 'Continue' : 'Play';
  }

  // What "another one like this" means: after a daily, like the last
  // board the player chose for themselves.
  function nextSpec() {
    return game && !game.daily ? { N: game.N, level: game.level } : { N: settings.N, level: settings.level };
  }

  function openNew() {
    if (game) {
      const next = nextSpec();
      pickN = next.N;
      pickLevel = next.level;
      pickCustom = PRESET_SIZES.indexOf(pickN) < 0;
      if (pickCustom) settings.customN = pickN;
    }
    $('code-msg').textContent = '';
    syncNewSheet();
    openDialog(dialogs.new);
  }

  // ───────────────────────── daily calendar ─────────────────────────

  const cal = { y: 0, m: 0, sel: 0, start: -1 };

  // The day the week starts on here: 0 for Sunday, 1 for Monday.
  function weekStart() {
    const lang = navigator.language || 'en';
    try {
      const loc = new Intl.Locale(lang);
      const info = loc.getWeekInfo ? loc.getWeekInfo() : loc.weekInfo;
      if (info && info.firstDay) return info.firstDay % 7;
    } catch (e) {
      /* fall through */
    }
    return /-(US|CA|MX|BR|JP|IL|PH)$/i.test(lang) ? 0 : 1;
  }

  function dayInt(y, m, d) {
    return todayInt(new Date(y, m, d));
  }

  function liveStreak() {
    const y = new Date();
    y.setDate(y.getDate() - 1);
    return daily.last === todayInt() || daily.last === todayInt(y) ? daily.streak : 0;
  }

  // Opens on the day asked for; failing that on the daily on the board, if
  // it is one, so the days either side of it are a step away; else on today.
  function openCalendar(day) {
    const t = Math.max(DAILY_EPOCH, Math.min(todayInt(), day || (game && game.daily) || todayInt()));
    cal.sel = t;
    cal.y = Math.floor(t / 10000);
    cal.m = (Math.floor(t / 100) % 100) - 1;
    renderCalendar();
    openDialog(dialogs.daily);
    const b = $('cal-days').querySelector('[aria-pressed="true"]');
    if (b && b.focus) b.focus();
  }

  function calSelect(day, focus) {
    day = Math.max(DAILY_EPOCH, Math.min(todayInt(), day));
    cal.sel = day;
    cal.y = Math.floor(day / 10000);
    cal.m = (Math.floor(day / 100) % 100) - 1;
    renderCalendar();
    if (focus) {
      const b = $('cal-days').querySelector('[aria-pressed="true"]');
      if (b && b.focus) b.focus();
    }
  }

  // Step to another month, keeping the day of the month where it exists.
  function calMonth(step) {
    const d = dateFromInt(cal.sel);
    const dom = d.getDate();
    const target = new Date(cal.y, cal.m + step, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    const day = dayInt(target.getFullYear(), target.getMonth(), Math.min(dom, last));
    const first = dayInt(target.getFullYear(), target.getMonth(), 1);
    if (first > todayInt() || dayInt(target.getFullYear(), target.getMonth(), last) < DAILY_EPOCH) return;
    calSelect(day, false);
  }

  function renderCalendar() {
    const today = todayInt();
    const first = new Date(cal.y, cal.m, 1);
    const count = new Date(cal.y, cal.m + 1, 0).getDate();
    let monthName = cal.y + '-' + (cal.m + 1);
    try {
      monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    } catch (e) {
      /* keep the plain one */
    }
    $('cal-month').textContent = monthName;
    $('cal-prev').disabled = dayInt(cal.y, cal.m, 1) <= DAILY_EPOCH;
    const thisMonth = Math.floor(today / 100) === cal.y * 100 + cal.m + 1;
    $('cal-next').disabled = thisMonth;
    $('cal-today').disabled = cal.sel === today;

    const streak = liveStreak();
    const solvedCount = Object.keys(daily.done).length;
    $('cal-streak').textContent = solvedCount
      ? (streak ? plural(streak, 'day') + ' in a row' : 'No streak running') + ' · longest ' + daily.best + ' · ' + solvedCount + (solvedCount === 1 ? ' daily' : ' dailies') + ' solved'
      : 'Solve today’s board to start a streak.';

    if (cal.start < 0) {
      cal.start = weekStart();
      const head = $('cal-dow');
      head.textContent = '';
      for (let k = 0; k < 7; k++) {
        // 4 January 2026 was a Sunday.
        const d = new Date(2026, 0, 4 + ((cal.start + k) % 7));
        let name = 'SMTWTFS'[d.getDay()];
        try {
          name = d.toLocaleDateString(undefined, { weekday: 'short' });
        } catch (e) {
          /* keep the letter */
        }
        head.appendChild(el('span', '', name));
      }
    }

    const days = $('cal-days');
    days.textContent = '';
    const lead = (first.getDay() - cal.start + 7) % 7;
    for (let k = 0; k < lead; k++) days.appendChild(el('span', 'cal-blank'));
    for (let d = 1; d <= count; d++) {
      const day = dayInt(cal.y, cal.m, d);
      const o = dailyOptions(day);
      const state = dailyState(day);
      const out = day > today || day < DAILY_EPOCH;
      const b = el('button', 'cal-day' + (state ? ' is-' + state : '') + (day === today ? ' is-today' : ''));
      b.type = 'button';
      b.dataset.day = day;
      b.disabled = out;
      b.setAttribute('aria-pressed', String(day === cal.sel));
      b.tabIndex = day === cal.sel ? 0 : -1;
      b.appendChild(el('span', 'cal-num', String(d)));
      const mark = el('span', 'cal-mark');
      if (state === 'solved') mark.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-crown"/></svg>';
      b.appendChild(mark);
      let label = formatDate(day) + ', ' + o.N + ' by ' + o.N + ' ' + LEVELS[o.level];
      if (out) label += day > today ? ', not out yet' : '';
      else if (state === 'solved') label += ', solved in ' + formatTime(doneRecord(day).t);
      else if (state === 'started') label += ', in progress';
      else label += ', not played';
      if (day === today) label = 'Today, ' + label;
      b.setAttribute('aria-label', label);
      days.appendChild(b);
    }
    renderCalendarDetail();
  }

  function renderCalendarDetail() {
    const day = cal.sel;
    const today = todayInt();
    const o = dailyOptions(day);
    const state = dailyState(day);
    const here = !!game && game.daily === day;
    let when = String(day);
    try {
      const opts = { weekday: 'long', day: 'numeric', month: 'long' };
      if (Math.floor(day / 10000) !== Math.floor(today / 10000)) opts.year = 'numeric';
      when = dateFromInt(day).toLocaleDateString(undefined, opts);
    } catch (e) {
      /* keep the number */
    }
    $('cal-detail-date').textContent = (day === today ? 'Today · ' : '') + when;
    let desc = o.N + '×' + o.N + ' ' + LEVELS[o.level];
    const rec = doneRecord(day);
    if (rec) desc += ' · solved in ' + formatTime(rec.t) + (rec.h ? ' with ' + plural(rec.h, 'hint') : ', no hints');
    else if (state === 'started') {
      const ms = here ? game.elapsed : (dailySaves[day] || {}).elapsed || 0;
      desc += ' · in progress, ' + formatTime(ms) + ' on the clock';
    } else desc += day === today ? ' · waiting for you' : ' · not played';
    $('cal-detail-desc').textContent = desc;

    const box = $('cal-detail-actions');
    box.textContent = '';
    const act = (label, cls, how) => {
      const b = el('button', 'btn ' + cls, label);
      b.type = 'button';
      b.addEventListener('click', () => {
        dialogs.daily.close();
        if (how === 'back') return;
        playDaily(day, how);
      });
      box.appendChild(b);
    };
    if (rec) {
      act(here && game.solved ? 'See result' : 'View board', 'btn-primary', 'view');
      act('Play again', 'btn-secondary', 'fresh');
    } else if (state === 'started') {
      act(here ? 'Back to it' : 'Continue', 'btn-primary', here ? 'back' : 'resume');
      act('Start over', 'btn-secondary', 'fresh');
    } else {
      act(here ? 'Back to it' : day === today ? 'Play today’s' : 'Play', 'btn-primary', here ? 'back' : 'resume');
    }
  }

  $('cal-days').addEventListener('click', (e) => {
    const b = e.target.closest ? e.target.closest('.cal-day') : null;
    if (b && !b.disabled) calSelect(Number(b.dataset.day), true);
  });
  $('cal-days').addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) {
      const d = dateFromInt(cal.sel);
      d.setDate(d.getDate() + step);
      calSelect(todayInt(d), true);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      calMonth(e.key === 'PageUp' ? -1 : 1);
      const b = $('cal-days').querySelector('[aria-pressed="true"]');
      if (b && b.focus) b.focus();
    } else if (e.key === 'Home') calSelect(dayInt(cal.y, cal.m, 1), true);
    else if (e.key === 'End') calSelect(dayInt(cal.y, cal.m + 1, 0), true);
    else return;
    e.preventDefault();
  });
  $('cal-prev').addEventListener('click', () => calMonth(-1));
  $('cal-next').addEventListener('click', () => calMonth(1));
  $('cal-today').addEventListener('click', () => calSelect(todayInt(), true));

  // Settings sheet
  function syncSettingsUI() {
    document.querySelectorAll('[data-setting]').forEach((input) => {
      input.checked = !!settings[input.dataset.setting];
    });
    document.querySelectorAll('[data-setting-radio]').forEach((input) => {
      input.checked = settings[input.dataset.settingRadio] === input.value;
    });
    setMode($('btn-autox'), settings.autoX);
    setMode($('btn-dirlock'), settings.dirLock);
  }

  function applyTheme() {
    if (settings.theme === 'light' || settings.theme === 'dark') document.documentElement.dataset.theme = settings.theme;
    else delete document.documentElement.dataset.theme;
    if (ctx) {
      readInk();
      requestDraw();
    }
  }
  const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
  if (darkScheme.addEventListener) {
    darkScheme.addEventListener('change', () => {
      if (ctx) {
        readInk();
        requestDraw();
      }
    });
  }

  function settingChanged(name) {
    saveSettings();
    if (name === 'theme') applyTheme();
    if (name === 'viewSize') {
      applyViewSize();
      layout();
    }
    if (name === 'showTimer') renderClock();
    if (name === 'autoPause') {
      paused.auto = away();
      syncClock();
    }
    if (!game) return;
    if (name === 'cvd') applyColours();
    if (name === 'letters') {
      boardEl.classList.toggle('show-letters', settings.letters);
      if (useCanvas) requestDraw();
    }
    if (name === 'autoX' && settings.autoX && !game.solved) game.usedAutoX = true;
    if (name === 'autoX' || name === 'conflicts' || name === 'cvd') {
      derive();
      shown.fill('');
      paint();
    }
    if (name === 'firstClick') setNote();
    updateTools();
  }

  document.querySelectorAll('[data-setting]').forEach((input) => {
    input.addEventListener('change', () => {
      settings[input.dataset.setting] = input.checked;
      settingChanged(input.dataset.setting);
    });
  });
  document.querySelectorAll('[data-setting-radio]').forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      settings[input.dataset.settingRadio] = input.value;
      settingChanged(input.dataset.settingRadio);
    });
  });

  let resetArmed = 0;
  $('btn-reset-stats').addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (Date.now() - resetArmed < 4000) {
      stats = {};
      daily = { last: 0, streak: 0, best: 0, done: {} };
      store.del('stats');
      store.del('daily');
      b.textContent = 'Reset';
      resetArmed = 0;
      if (game) updateHud();
      toast('Statistics cleared');
    } else {
      resetArmed = Date.now();
      b.textContent = 'Really reset?';
      setTimeout(() => {
        if (resetArmed && Date.now() - resetArmed >= 3900) {
          b.textContent = 'Reset';
          resetArmed = 0;
        }
      }, 4000);
    }
  });

  // Statistics sheet
  function openStats() {
    const tiles = $('stat-tiles');
    tiles.textContent = '';
    let total = 0;
    let clean = 0;
    Object.keys(stats).forEach((k) => {
      total += stats[k].solved;
      clean += stats[k].clean || 0;
    });
    const live = liveStreak();
    const tile = (value, label) => {
      const t = el('div', 'stat-tile');
      t.appendChild(el('b', '', String(value)));
      t.appendChild(el('span', '', label));
      tiles.appendChild(t);
    };
    tile(total, 'Puzzles solved');
    tile(clean, 'Without hints');
    tile(live, 'Daily streak');
    tile(daily.best, 'Longest streak');

    const wrap = $('stat-table');
    wrap.textContent = '';
    const sizes = Array.from(new Set(Object.keys(stats).map((k) => Number(k.split('-')[0])))).sort((a, b) => a - b);
    if (!sizes.length) {
      wrap.appendChild(el('p', 'stat-empty', 'Solve a puzzle and your best times will collect here.'));
    } else {
      const table = el('table', 'stat-table');
      const thead = el('thead');
      const hr = el('tr');
      hr.appendChild(el('th', '', 'Size'));
      LEVELS.forEach((n) => hr.appendChild(el('th', '', n)));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tb = el('tbody');
      sizes.forEach((n) => {
        const tr = el('tr');
        tr.appendChild(el('td', '', n + '×' + n));
        for (let l = 0; l < 4; l++) {
          const s = stats[n + '-' + l];
          const td = el('td', s ? '' : 'nil', s ? formatTime(s.best) : '—');
          if (s && s.bestClean) td.appendChild(el('span', 'star', ' ★'));
          if (s) td.title = plural(s.solved, 'solve') + ', average ' + formatTime(s.total / s.solved);
          tr.appendChild(td);
        }
        tb.appendChild(tr);
      });
      table.appendChild(tb);
      wrap.appendChild(table);
    }
    openDialog(dialogs.stats);
  }

  // A tiny solved board for the rules illustration.
  function buildHelpDemo() {
    const N = 5;
    const reg = [0, 0, 1, 1, 1, 0, 2, 2, 1, 3, 0, 2, 4, 3, 3, 0, 4, 4, 4, 3, 0, 0, 4, 3, 3];
    const sol = [2, 4, 1, 3, 0];
    const palette = paletteFor(N);
    const pick = Palette.assign(palette, reg, N);
    const host = $('help-demo');
    host.textContent = '';
    const clip = el('div', 'board-clip');
    const b = el('div', 'board');
    b.style.setProperty('--n', N);
    for (let i = 0; i < N * N; i++) {
      const cell = el('div', 'cell' + (sol[(i / N) | 0] === i % N ? ' q' : ''));
      cell.style.setProperty('--c', palette[pick[reg[i]]].hex);
      cell.appendChild(el('i', 'm'));
      b.appendChild(cell);
    }
    clip.appendChild(b);
    let thin = '';
    let thick = '';
    for (let r = 0; r < N; r++) {
      for (let c = 1; c < N; c++) {
        const seg = 'M' + c + ' ' + r + 'V' + (r + 1);
        if (reg[r * N + c - 1] === reg[r * N + c]) thin += seg;
        else thick += seg;
      }
    }
    for (let r = 1; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const seg = 'M' + c + ' ' + r + 'H' + (c + 1);
        if (reg[(r - 1) * N + c] === reg[r * N + c]) thin += seg;
        else thick += seg;
      }
    }
    clip.insertAdjacentHTML('beforeend',
      '<svg class="board-lines" viewBox="0 0 5 5" preserveAspectRatio="none"><path class="ln-thin" d="' + thin + '"/><path class="ln-thick" d="' + thick + '"/></svg>');
    host.appendChild(clip);
  }

  // ───────────────────────── wiring ─────────────────────────

  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('btn-restart').addEventListener('click', clearBoard);
  $('btn-hint').addEventListener('click', showHint);
  $('btn-check').addEventListener('click', checkMarks);
  $('btn-autox').addEventListener('click', toggleAutoX);
  $('btn-whatif').addEventListener('click', toggleWhatIf);
  $('btn-dirlock').addEventListener('click', toggleDirLock);
  $('btn-pause').addEventListener('click', togglePause);
  function resume() {
    paused.user = false;
    paused.auto = false;
    syncClock();
    if (useCanvas) boardEl.focus({ preventScroll: true });
    else if (cells[cursor]) cells[cursor].focus({ preventScroll: true });
  }
  $('btn-resume').addEventListener('click', (e) => {
    e.stopPropagation();
    resume();
  });
  // The whole veil is a resume button, not just the pill in the middle.
  veil.addEventListener('click', () => {
    if (!paused.modal) resume();
  });
  // If the browser never told us focus came back, a press on the page does.
  document.addEventListener('pointerdown', () => {
    if (paused.auto && !document.hidden) {
      paused.auto = false;
      syncClock();
    }
  }, true);
  $('btn-clock').addEventListener('click', toggleTimer);
  $('btn-puzzle').addEventListener('click', openNew);
  // "New puzzle" asks once before throwing away a board in progress.
  let newArmed = 0;
  function disarmNew() {
    clearTimeout(newArmed);
    newArmed = 0;
    $('btn-new').lastElementChild.textContent = 'New puzzle';
  }
  $('btn-new').addEventListener('click', () => {
    if (!game) return openNew();
    let inProgress = false;
    if (!game.solved) for (let i = 0; i < game.marks.length; i++) if (game.marks[i]) inProgress = true;
    if (inProgress && !newArmed) {
      $('btn-new').lastElementChild.textContent = 'Leave this one? Press again';
      newArmed = setTimeout(disarmNew, 3500);
      return undefined;
    }
    disarmNew();
    const next = nextSpec();
    return newRandom(next.N, next.level);
  });
  $('btn-daily').addEventListener('click', () => openCalendar());
  $('btn-help').addEventListener('click', () => openDialog(dialogs.help));
  $('btn-settings').addEventListener('click', () => {
    syncSettingsUI();
    openDialog(dialogs.settings);
  });
  $('btn-stats').addEventListener('click', openStats);
  $('btn-cancel-gen').addEventListener('click', () => {
    startToken++;
    cancelGeneration();
    setLoading(false);
    if (!game) openNew();
    else toast('Cancelled. Your board is still here.');
  });
  $('btn-copy-code').addEventListener('click', () => {
    if (game) copyText(game.code).then((ok) => toast(ok ? 'Puzzle code copied' : 'Couldn’t copy the code'));
  });
  $('btn-copy-link').addEventListener('click', () => {
    if (game) copyText(puzzleUrl(game.code)).then((ok) => toast(ok ? 'Link copied' : 'Couldn’t copy the link'));
  });
  $('btn-win-next').addEventListener('click', () => {
    dialogs.win.close();
    const next = nextSpec();
    newRandom(next.N, next.level);
  });
  $('btn-win-share').addEventListener('click', shareResult);
  $('btn-win-harder').addEventListener('click', () => {
    dialogs.win.close();
    const lvl = game.tier - 1;
    if (lvl < 3) newRandom(game.N, lvl + 1);
    else newRandom(Math.min(Engine.MAX_N, game.N + 1), 3);
  });

  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(layout);
  });

  window.addEventListener('hashchange', () => {
    const m = /[#&]p=([A-Za-z0-9_-]{12})/.exec(location.hash);
    if (!m || (game && game.code === m[1])) return;
    const d = Engine.decode(m[1]);
    if (d.error) {
      toast(CODE_ERRORS[d.error]);
      if (game) history.replaceState(null, '', '#p=' + game.code);
      return;
    }
    startPuzzle(d);
  });

  // ───────────────────────── boot ─────────────────────────

  function boot() {
    applyTheme();
    applyViewSize();
    buildNewSheet();
    buildHelpDemo();
    syncSettingsUI();
    renderClock();
    paused.auto = away();

    const saved = store.get('game', null);
    const m = /[#&]p=([A-Za-z0-9_-]{12})/.exec(location.hash);
    let started = false;
    if (m) {
      const d = Engine.decode(m[1]);
      if (d.error) {
        toast(CODE_ERRORS[d.error]);
      } else if (saved && saved.code === m[1] && restoreGame(saved)) {
        started = true;
      } else {
        startPuzzle(d);
        started = true;
      }
    }
    if (!started && saved && restoreGame(saved)) started = true;
    if (!started) newRandom(settings.N, settings.level);

    if (!settings.seenHelp) {
      settings.seenHelp = true;
      saveSettings();
      openDialog(dialogs.help);
    }
  }

  boot();

  // Offline play once the site has been visited (only where service workers
  // are allowed: https, i.e. the hosted site, not a file opened from disk).
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  // A small handle for tests and the curious.
  window.Coronet = {
    engine: Engine,
    get game() {
      return game;
    },
    start: startPuzzle,
    zoom: zoom,
    zoomTo: zoomTo,
    viewport: viewport,
    redraw: requestDraw,
    cellClass: (i) => cellClass(i),
    regionName: regionName,
    cellName: (i) => cellName(i),
    historyGo: historyGo,
    get cursor() {
      return cursor;
    },
    playDaily: playDaily,
    openCalendar: (day) => openCalendar(day),
    dailyOptions: dailyOptions,
    get daily() {
      return daily;
    },
  };
})();
