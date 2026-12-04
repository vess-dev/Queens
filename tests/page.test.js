/*
 * Page self-test. Run with:  node tests/page.test.js
 *
 * Runs the real page script against a stand-in for the browser (see
 * dom-stub.js) and plays with it: clicks, drags, keys, hints, dialogs, and
 * above all the zooming and moving about that big boards need. It checks
 * behaviour, not looks. For looks, open index.html.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { openPage } = require(path.join(__dirname, 'dom-stub.js'));

// The page asks whether there is a Path2D before using one; this is enough
// of one for the stand-in canvas, which only notes what it is handed.
globalThis.Path2D = class Path2D {
  constructor(d) {
    this.d = d;
  }
};

let failures = 0;
function check(cond, msg) {
  if (!cond) {
    failures++;
    console.error('  FAIL: ' + msg);
  }
}
const close = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
// A player who has been here before and has switched auto ✕ and the direction
// lock off: most of what follows is about marks made by hand, on strokes that
// go where the pointer goes. What a new player starts with is tested by itself.
const returning = { 'coronet.settings': JSON.stringify({ seenHelp: true, autoX: false, dirLock: false, rev: 2 }) };

// Ask for hints and take them until the board is solved.
function solveByHints(page, limit) {
  const kinds = new Set();
  for (let k = 0; k < limit && !page.game.solved; k++) {
    page.key('h');
    const kicker = page.doc.querySelector('.note-kicker');
    const button = page.$('note-actions').querySelector('.btn-primary');
    if (!kicker || !button) return null;
    kinds.add(kicker.textContent);
    button.click();
  }
  return page.game.solved ? kinds : null;
}

async function smallBoard() {
  console.log('a 7×7 in a desktop window');
  const page = openPage({ storage: returning });
  await page.ready();
  const g = page.game;
  const N = g.N;
  check(N === 7 && page.$('zoombar').hidden && page.zoom.max === page.zoom.fit, 'a small board should not offer zooming');
  check(!page.board.classList.contains('is-big'), 'a small board is drawn the ordinary way');
  page.click(0, 0);
  check(g.marks[0] === 1, 'a click crosses a cell out');
  page.click(0, 0);
  check(g.marks[0] === 2, 'a second click makes it a queen');
  page.click(0, 0);
  check(g.marks[0] === 0, 'a third clears it');
  page.pointer('pointerdown', 2, 1);
  page.pointer('pointermove', 2, 5);
  page.pointer('pointerup', 2, 5);
  check([1, 2, 3, 4, 5].every((c) => g.marks[2 * N + c] === 1), 'a drag crosses out the run, including cells a fast swipe jumps');
  page.click(4, 0, { button: 2 });
  page.click(4, 3, { button: 2 });
  check(page.board.querySelectorAll('.cell.q.bad').length === 2, 'two queens in a row are flagged');
  page.key('a');
  check(page.board.querySelectorAll('.cell.ax').length > 10, 'auto ✕ rules out what the queens attack');
  page.key('a');
  // A second finger means nothing on a board that cannot zoom.
  page.finger('pointerdown', 5, page.at(6, 6), true);
  page.finger('pointerdown', 6, page.at(6, 5));
  page.finger('pointerup', 6, page.at(6, 5));
  page.finger('pointerup', 5, page.at(6, 6));
  check(g.marks[6 * N + 6] === 1 && g.marks[6 * N + 5] === 0, 'a second finger is ignored where there is no zooming');
  page.key('r');
  check(g.marks.every((m) => m === 0), 'R clears the board');
  const wrong = g.sol[0] === 0 ? 1 : 0;
  page.click(0, wrong, { button: 2 });
  page.key('c');
  check(/doesn’t fit/.test(page.$('note-body').textContent), 'check finds a wrong queen');
  page.$('note-actions').querySelector('.btn-primary').click();
  check(g.marks[wrong] === 0, 'and offers to remove it');
  check(solveByHints(page, 400), 'hints alone solve the board');
  await page.sleep(400);
  check(page.$('dlg-win').open && /7×7/.test(page.$('win-sub').textContent), 'the result sheet opens');
  page.closeDialogs();

  console.log('the new-puzzle sheet');
  page.$('btn-puzzle').click();
  page.$('chip-custom').click();
  const input = page.$('size-input');
  check(input.min === '4' && input.max === '100', 'custom sizes run from 4 to 100');
  input.value = '100';
  page.fire(input, 'input');
  check(/100×100/.test(page.$('play-desc').textContent) && /zoomed out/.test(page.$('size-hint').textContent), 'a 100×100 can be asked for, with a word of warning');
  input.value = '250';
  page.fire(input, 'blur', { bubbles: false });
  check(input.value === '100', 'a size out of range snaps back into it');
  return page;
}

async function midBoard(page) {
  console.log('a 30×30 Hard');
  const input = page.$('size-input');
  input.value = '30';
  page.fire(input, 'input');
  page.doc.querySelectorAll('#level-list .level')[3].click();
  page.$('btn-play').click();
  await page.sleep(100);
  await page.ready();
  const g = page.game;
  check(g.N === 30 && g.tier === 4, 'composed at the tier asked for');
  check(page.board.classList.contains('is-big') && page.$('app').classList.contains('is-roomy'), 'drawn as a big board');
  check(page.frame.classList.contains('is-canvas') && !page.$('board-canvas').hidden && page.board.querySelectorAll('.cell').length === 0, 'on a canvas, with no element per cell');
  check(!page.$('zoombar').hidden && page.zoom.cell === page.zoom.fit && !page.zoomBox.classList.contains('is-tiny'), 'zooming is offered, and the board is playable as it opens');
  page.$('btn-settings').click();
  const letters = page.doc.querySelector('[data-setting="letters"]');
  letters.checked = true;
  page.fire(letters, 'change');
  page.closeDialogs();
  const names = new Set(Array.from(g.reg, (r) => page.win.Coronet.regionName(r)));
  check(names.size === 30 && names.has('Z') && names.has('AA') && names.has('AD'), 'regions are named A to Z, then AA onwards');
  const colours = new Set(Array.from(g.reg, (r) => g.colours[r]));
  check(colours.size >= 8 && colours.size <= 16, 'thirty regions share at most sixteen colours');
  page.click(2, 2, { button: 2 });
  page.click(2, 9, { button: 2 });
  check(/ q bad/.test(page.win.Coronet.cellClass(2 * 30 + 2)) && /queen, breaks a rule/.test(page.board.getAttribute('aria-label')), 'a canvas board still knows a bad queen, and says so');
  page.key('r');
  const kinds = solveByHints(page, 4000);
  check(kinds && kinds.size >= 5, 'hints alone solve it, of several kinds');
  check(page.zoom.cell === page.zoom.fit, 'the finished board is shown whole');
}

async function hugeBoard() {
  console.log('a 100×100: looking around');
  const start = openPage({ storage: returning });
  await start.ready();
  const code = start.win.Coronet.engine.encode({ N: 100, level: 1, seedHi: 77, seedLo: 123456 });
  const page = openPage({ hash: '#p=' + code, storage: returning });
  await page.ready();
  const g = page.game;
  const z = page.zoom;
  const view = page.view;
  const N = 100;
  const marked = () => g.marks.reduce((n, m) => n + (m ? 1 : 0), 0);
  // One frame of the canvas, as the list of calls that drew it.
  const canvas = page.$('board-canvas');
  const frame = async () => {
    const ctx = canvas.getContext('2d');
    await page.sleep(20); // let a frame already asked for go by
    ctx.calls.length = 0;
    canvas.record = true;
    page.win.Coronet.redraw();
    await page.sleep(20);
    canvas.record = false;
    return ctx.calls.slice();
  };
  // Where the middle of cell (r, c) is on the canvas.
  const onCanvas = (r, c) => {
    const p = page.at(r, c);
    return { x: p.clientX - page.origin.x, y: p.clientY - page.origin.y };
  };
  // How much of the canvas a frame's region colours cover.
  const covered = (calls) => {
    const paint = new Set(g.colours);
    let area = 0;
    for (const k of calls) {
      if (k.op !== 'fillRect' || !paint.has(k.fill)) continue;
      const x0 = Math.max(0, k.args[0]);
      const y0 = Math.max(0, k.args[1]);
      const x1 = Math.min(canvas.width, k.args[0] + k.args[2]);
      const y1 = Math.min(canvas.height, k.args[1] + k.args[3]);
      if (x1 > x0 && y1 > y0) area += (x1 - x0) * (y1 - y0);
    }
    return area;
  };
  const press = (x, y, extra) => {
    const point = Object.assign({ pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, clientX: page.origin.x + x, clientY: page.origin.y + y }, extra);
    page.fire(page.board, 'pointerdown', point);
    page.fire(page.board, 'pointerup', point);
  };
  await page.sleep(30);
  const port = page.win.Coronet.viewport;
  check(g.N === N && page.board.querySelectorAll('.cell').length === 0 && port.drawn === N * N, 'ten thousand cells, drawn and not built');
  const whole = await frame();
  check(canvas.width === view.clientWidth && canvas.height === view.clientHeight && covered(whole) === canvas.width * canvas.height, 'the overview colours every pixel of the canvas, once');
  check(whole.filter((k) => k.op === 'fillRect').length < 3 * N * N && !whole.some((k) => k.op === 'fillText'), 'in runs, and without lettering too small to read');
  check(z.cell === z.fit && z.fit < 12 && page.zoomBox.classList.contains('is-tiny'), 'it opens zoomed out, too small to play');
  check(/zoom in/.test(page.$('note-body').textContent), 'and says how to get closer');

  // A press on the overview zooms in right there, and marks nothing.
  let before = page.under(300, 200);
  press(300, 200);
  let after = page.under(300, 200);
  check(z.cell === 28 && marked() === 0, 'a press on the overview zooms in instead of marking');
  check(close(before.r, after.r, 0.2) && close(before.c, after.c, 0.2), 'and the spot pressed stays under the pointer');
  check(page.zoomBox.style.width === '2800px' && page.frame.classList.contains('is-zoomed'), 'the board is laid out at the new size');
  await page.sleep(30);
  check(port.drawn > 0 && port.drawn < 1200 && port.w === view.clientWidth, 'and only the cells in view are drawn');
  check(/queen/.test(page.$('note-body').textContent), 'the note goes back to how to play');

  // Zoomed in, pointing still lands on the right cell.
  const r0 = Math.floor(after.r) + 2;
  const c0 = Math.floor(after.c) + 3;
  page.click(r0, c0);
  check(g.marks[r0 * N + c0] === 1 && marked() === 1, 'a click marks the cell under it');
  page.key('z');

  // The keyboard cursor pulls the view along.
  check(page.doc.activeElement === page.board, 'the board itself holds the focus');
  for (let k = 0; k < 30; k++) page.key('ArrowRight', page.doc.activeElement);
  const cur = page.win.Coronet.cursor;
  const x = (cur % N) * z.cell;
  check(cur === r0 * N + Math.min(N - 1, c0 + 30), 'arrow keys move the cursor');
  check(x >= view.scrollLeft && x + z.cell <= view.scrollLeft + view.clientWidth, 'and the view follows it');

  // Ctrl + wheel: drawn at the new size at once, rounded off when it settles.
  before = page.under(150, 320);
  for (let k = 0; k < 4; k++) page.fire(view, 'wheel', { ctrlKey: true, deltaY: -10, deltaMode: 0, clientX: page.origin.x + 150, clientY: page.origin.y + 320 });
  check(close(z.cell, 28 * Math.exp(0.4), 0.01) && page.zoomBox.style.transform === '', 'ctrl + wheel zooms the board straight away, with no stretching');
  after = page.under(150, 320);
  check(close(before.r, after.r, 0.05) && close(before.c, after.c, 0.05), 'about the point under the pointer');
  await page.sleep(260);
  after = page.under(150, 320);
  check(z.cell === 42, 'then settles on a whole number of pixels');
  check(close(before.r, after.r, 0.15) && close(before.c, after.c, 0.15), 'with that point still in place');
  check(!page.fire(view, 'wheel', { deltaY: 40 }).defaultPrevented, 'a plain wheel is left alone, to scroll');

  // What reaches the canvas when zoomed in and scrolled to no particular
  // cell: no gaps, and each mark drawn where the press that made it landed.
  const kept = [view.scrollLeft, view.scrollTop];
  view.scrollLeft += 13;
  view.scrollTop += 7;
  const vr = Math.floor(view.scrollTop / z.cell) + 3;
  const vc = Math.floor(view.scrollLeft / z.cell) + 4;
  page.click(vr, vc);
  page.click(vr + 2, vc + 1, { button: 2 });
  check(g.marks[vr * N + vc] === 1 && g.marks[(vr + 2) * N + vc + 1] === 2, 'a cross and a queen go down');
  const shot = await frame();
  check(covered(shot) === canvas.width * canvas.height, 'zoomed in, the canvas is still covered edge to edge');
  check(port.drawn < 600 && shot.filter((k) => k.op === 'fillRect').length < 2500, 'by the few hundred cells in view and no more');
  const strokes = shot.filter((k) => k.op === 'moveTo' || k.op === 'lineTo');
  const cross = onCanvas(vr, vc);
  check(strokes.length === 4 && close((strokes[0].args[0] + strokes[1].args[0]) / 2, cross.x, 1) && close((strokes[0].args[1] + strokes[1].args[1]) / 2, cross.y, 1), 'the cross is drawn in the cell that was pressed');
  const crowns = shot.filter((k) => k.op === 'fill' && k.args[0] instanceof Path2D);
  const crown = onCanvas(vr + 2, vc + 1);
  check(crowns.length === 1 && close(crowns[0].tf[4] + 12 * crowns[0].tf[0], crown.x, 1) && close(crowns[0].tf[5] + 12 * crowns[0].tf[3], crown.y, 1) && close(24 * crowns[0].tf[0], 0.66 * z.cell, 0.5), 'and the queen in hers, at two thirds of a cell');
  // A border between two regions is drawn on the edge the cells share.
  let edge = null;
  for (let r = vr; r < vr + 8 && !edge; r++) for (let c = vc; c < vc + 8 && !edge; c++) if (g.reg[r * N + c] !== g.reg[r * N + c + 1]) edge = [r, c];
  const mid = edge ? onCanvas(edge[0], edge[1]) : null;
  check(edge && shot.some((k) => k.op === 'fillRect' && k.fill === '#1d1a16' && k.args[2] <= 3 && close(k.args[0] + k.args[2] / 2, mid.x + z.cell / 2, 1.5) && k.args[1] <= mid.y && k.args[1] + k.args[3] >= mid.y), 'region borders sit on the edges between regions');
  page.key('z');
  page.key('z');
  view.scrollLeft = kept[0];
  view.scrollTop = kept[1];
  check(marked() === 0, 'and both marks undo');

  console.log('a 100×100: two fingers');
  let a = page.at(Math.round(after.r) + 1, Math.round(after.c) + 1);
  let b = { clientX: a.clientX + 120, clientY: a.clientY };
  const from = [view.scrollLeft, view.scrollTop];
  page.finger('pointerdown', 11, a, true);
  check(marked() === 1, 'one finger starts a mark');
  page.finger('pointerdown', 12, b);
  check(marked() === 0, 'a second finger takes it back');
  page.finger('pointermove', 11, { clientX: a.clientX - 90, clientY: a.clientY - 40 });
  page.finger('pointermove', 12, { clientX: b.clientX - 90, clientY: b.clientY - 40 });
  check(close(view.scrollLeft - from[0], 90, 1) && close(view.scrollTop - from[1], 40, 1), 'two fingers drag the board with them');
  page.finger('pointermove', 12, { clientX: b.clientX - 150, clientY: b.clientY - 40 });
  page.finger('pointerup', 12, {});
  page.finger('pointerup', 11, {});
  check(z.cell === 21, 'closing them to half the spread halves the zoom');
  check(marked() === 0 && g.undo.length === 0, 'and none of it left a mark or an undo step');
  const tr = Math.floor(view.scrollTop / z.cell) + 4;
  const tc = Math.floor(view.scrollLeft / z.cell) + 4;
  page.finger('pointerdown', 13, page.at(tr, tc), true);
  page.finger('pointerup', 13, page.at(tr, tc));
  check(g.marks[tr * N + tc] === 1 && marked() === 1, 'one finger marks as before');
  // A pinch that pauses half way: the board is laid out, and the pinch carries on.
  a = page.at(tr + 2, tc + 2);
  b = { clientX: a.clientX + 100, clientY: a.clientY };
  page.finger('pointerdown', 21, a, true);
  page.finger('pointerdown', 22, b);
  page.finger('pointermove', 22, { clientX: b.clientX + 50, clientY: b.clientY });
  await page.sleep(260);
  check(z.cell === 32, 'a pause in a pinch settles the board');
  page.finger('pointermove', 22, { clientX: b.clientX + 100, clientY: b.clientY });
  page.finger('pointerup', 22, {});
  page.finger('pointerup', 21, {});
  check(z.cell === 43 && marked() === 1, 'and the pinch carries on from there');
  // The middle mouse button drags the board.
  const grab = page.at(Math.floor(view.scrollTop / z.cell) + 5, Math.floor(view.scrollLeft / z.cell) + 5);
  const held = [view.scrollLeft, view.scrollTop];
  page.fire(page.board, 'pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', button: 1, isPrimary: true }, grab));
  page.fire(page.board, 'pointermove', { pointerId: 1, pointerType: 'mouse', clientX: grab.clientX - 70, clientY: grab.clientY + 30 });
  page.fire(page.board, 'pointerup', { pointerId: 1, pointerType: 'mouse', button: 1 });
  check(view.scrollLeft - held[0] === 70 && view.scrollTop - held[1] === -30 && marked() === 1, 'a middle-button drag moves the view');
  page.key('z');

  console.log('a 100×100: keys, slider, hints');
  page.key('0');
  check(z.cell === z.fit && page.zoomBox.style.width === '' && view.scrollLeft === 0, '0 shows the whole board');
  page.key('+');
  check(z.cell > z.fit, '+ zooms in a step');
  page.$('zoom-range').value = 30;
  page.fire(page.$('zoom-range'), 'input');
  await page.sleep(260);
  check(z.cell === 30, 'the slider sets the zoom');
  page.$('btn-zoom-fit').click();
  check(z.cell === z.fit && page.$('btn-zoom-fit').disabled && page.$('btn-zoom-out').disabled && !page.$('btn-zoom-in').disabled, 'the buttons know where the ends are');
  // A hint asked for from the overview goes to its target.
  page.key('h');
  const classes = () => Array.from({ length: N * N }, (_, i) => page.win.Coronet.cellClass(i));
  const target = classes().findIndex((cls) => / hl-t/.test(cls));
  const tx = (target % N) * z.cell;
  const ty = Math.floor(target / N) * z.cell;
  check(z.cell === 28, 'a hint zooms in far enough to read');
  check(tx >= view.scrollLeft && tx + z.cell <= view.scrollLeft + view.clientWidth && ty >= view.scrollTop && ty + z.cell <= view.scrollTop + view.clientHeight, 'with its target in view');
  check(target >= 0 && page.board.classList.contains('hinting'), 'and picks its cells out');
  const lit = await frame();
  const spot = onCanvas(Math.floor(target / N), target % N);
  const dims = lit.filter((k) => k.op === 'fillRect' && /^rgba\(246/.test(k.fill));
  const within = (k) => spot.x > k.args[0] && spot.x < k.args[0] + k.args[2] && spot.y > k.args[1] && spot.y < k.args[1] + k.args[3];
  check(dims.length > 0 && !dims.some(within), 'the canvas dims the rest and leaves the hint’s cells bright');
  check(lit.some((k) => k.op === 'arc' && close(k.args[0], spot.x, 1) && close(k.args[1], spot.y, 1)), 'with the proposed mark on a disc in its cell');
  const rings = lit.filter((k) => k.op === 'stroke' && k.args[0] instanceof Path2D);
  check(rings.length >= 2 && rings.every((k) => k.tf[0] === z.cell && k.tf[4] === -view.scrollLeft && k.tf[5] === -view.scrollTop), 'and the outline drawn in step with the scroll');
  page.key('Escape');
  check(!page.board.classList.contains('hinting') && classes().every((cls) => !/ hl/.test(cls)), 'which goes when the hint does');
}

async function phone() {
  console.log('a 20×20 on a phone');
  const start = openPage({ storage: returning });
  await start.ready();
  const code = start.win.Coronet.engine.encode({ N: 20, level: 1, seedHi: 5, seedLo: 99 });
  const page = openPage({ width: 390, height: 780, coarse: true, hash: '#p=' + code, storage: returning });
  await page.ready();
  const g = page.game;
  check(!page.board.classList.contains('is-big'), 'a 20×20 is still an ordinary board');
  check(page.zoom.fit === 15 && page.zoom.max === 48 && !page.$('zoombar').hidden, 'but on a small screen it may be zoomed');
  const column = page.doc.querySelector('.board-col');
  const set = (name) => parseFloat(column.style.getPropertyValue(name));
  check(set('--axis-w') === 21 && set('--board-px') + 2 * set('--axis-w') <= column.clientWidth, 'and it leaves room for the row numbers on both sides of it');
  page.finger('pointerdown', 1, page.at(3, 3), true);
  page.finger('pointerup', 1, page.at(3, 3));
  check(g.marks[3 * 20 + 3] === 1, 'and is playable without zooming');
  page.$('btn-zoom-in').click();
  check(page.zoom.cell === 20 && page.view.clientWidth === 300, 'zooming in makes the board bigger than its frame');
  page.key('h');
  check(page.board.classList.contains('hinting') && page.board.querySelectorAll('.cell.hl-t').length > 0 && page.$('board-canvas').hidden, 'ordinary boards keep their cell-by-cell hint dimming');
  page.key('Escape');
  check(solveByHints(page, 2000) && page.zoom.cell === page.zoom.fit, 'solved by hints, and shown whole at the end');

  console.log('coming back to a saved game');
  const again = openPage({ storage: Object.fromEntries(page.store) });
  await again.ready();
  check(again.game.N === 20 && again.game.solved && again.game.code === g.code, 'the same board comes back, solved');
}

// The stand-in has no layout engine, so it cannot see a frame change shape.
// These read the page and stylesheet for the things that keep the frame the
// same size when the board inside it is zoomed: a height that is pinned, and
// a canvas that sits outside the part that scrolls.
function frameIsPinned() {
  console.log('the frame keeps its size');
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const rule = (selector) => {
    const m = new RegExp('(?:^|})\\s*' + selector.replace(/[.]/g, '\\.') + '\\s*{([^}]*)}', 'm').exec(css);
    return m ? m[1].replace(/\/\*[\s\S]*?\*\//g, '') : '';
  };
  const frame = rule('.board-frame');
  check(/[\s;]height:\s*var\(--board-px\)/.test(frame) && /min-height:\s*0/.test(frame), 'the frame’s height is pinned, like its width, and content cannot stretch it');
  const canvas = rule('.board-canvas');
  check(/position:\s*absolute/.test(canvas) && !/sticky/.test(canvas), 'the canvas is laid over the window, not in the flow of the board');
  const at = (text) => html.indexOf(text);
  check(at('id="board-canvas"') > at('class="board-clip"') && at('id="board-canvas"') < at('id="board-view"'), 'and sits outside the view that scrolls');
  // The labels: letters above the frame and below it, numbers on both sides.
  const order = ['id="axis-cols"', 'id="axis-rows"', 'id="board-frame"', 'id="axis-rows-far"', 'id="axis-cols-far"'].map(at);
  check(order.every((v, k) => v > 0 && (!k || v > order[k - 1])), 'the frame has a strip of letters before it on the page and another after it');
  const far = rule('.axis-rows.axis-far');
  check(/right:\s*100%/.test(rule('.axis-rows')) && /left:\s*100%/.test(far) && /right:\s*auto/.test(far), 'and numbers hung on its left and on its right');
  check(/bottom:\s*calc\(18px/.test(rule('.axis-rows')), 'which stop short of the letters underneath');
  check(/padding:\s*0\s+var\(--axis-w/.test(rule('.board-col')), 'with room kept for them on both sides');
  check(/position:\s*relative/.test(rule('.axis-cols.axis-far')), 'the letters underneath are painted after the frame, clear of its shadow');
}

// The daily calendar: today's board, earlier days, boards left half done.
async function dailies() {
  console.log('the daily calendar');
  const page = openPage({ storage: returning });
  await page.ready();
  const C = page.win.Coronet;
  const asInt = (d) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const now = new Date();
  const today = asInt(now);
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  const yesterday = asInt(before);
  const dayButton = (day) => page.$('cal-days').querySelectorAll('.cal-day').find((b) => Number(b.dataset.day) === day);
  const action = (label) => page.$('cal-detail-actions').querySelectorAll('.btn').find((b) => label.test(b.textContent));
  const settle = async () => {
    await page.sleep(60);
    await page.ready();
  };
  const own = [page.game.N, page.game.level];

  check(!page.$('daily-dot').hidden, 'a dot says today’s daily is waiting');
  page.$('btn-daily').click();
  const days = page.$('cal-days').querySelectorAll('.cal-day');
  const inMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  check(page.$('dlg-daily').open && days.length === inMonth && page.$('cal-dow').querySelectorAll('span').length === 7, 'the Daily button opens a month of days');
  check(dayButton(today).getAttribute('aria-pressed') === 'true' && dayButton(today).classList.contains('is-today'), 'with today picked out');
  check(days.filter((b) => Number(b.dataset.day) > today).every((b) => b.disabled), 'and the days to come out of reach');
  check(page.$('cal-next').disabled && !page.$('cal-prev').disabled, 'it goes back, not forward');
  const plan = C.dailyOptions(today);
  check(new RegExp(plan.N + '×' + plan.N).test(page.$('cal-detail-desc').textContent) && action(/Play/), 'the day’s board is described, with a way in');
  // Seven days running, the boards never shrink from Monday to Sunday.
  const week = [20261130, 20261201, 20261202, 20261203, 20261204, 20261205, 20261206].map((d) => C.dailyOptions(d));
  check(week.every((o, k) => !k || (o.N >= week[k - 1].N && o.level >= week[k - 1].level)) && week[0].N < week[6].N, 'the week grows from Monday to Sunday');

  // Yesterday's, from the calendar.
  page.key('ArrowLeft', dayButton(today));
  check(dayButton(yesterday) && dayButton(yesterday).getAttribute('aria-pressed') === 'true', 'the arrow keys walk the days');
  action(/Play/).click();
  await settle();
  let g = page.game;
  check(!page.$('dlg-daily').open && g.daily === yesterday && !page.$('hud-tag').hidden && page.$('hud-tag').textContent !== 'Daily', 'an earlier day can be played, and is labelled');
  page.click(0, 0);
  page.click(1, 1);
  const left = Array.from(g.marks).join('');

  // Off to today's: yesterday's is put away, not thrown away.
  page.key('d');
  check(dayButton(yesterday).getAttribute('aria-pressed') === 'true' && dayButton(yesterday).classList.contains('is-started'), 'the calendar opens on the board in hand, shown as started');
  check(action(/Back to it/) && action(/Start over/), 'with a way back to it, or to begin it again');
  page.$('cal-today').click();
  check(dayButton(today).getAttribute('aria-pressed') === 'true' && page.$('cal-today').disabled, 'Today jumps to today');
  action(/Play today/).click();
  await settle();
  g = page.game;
  check(g.daily === today && page.$('hud-tag').textContent === 'Daily' && g.marks.every((m) => m === 0), 'today’s daily starts clean');
  check(solveByHints(page, 600), 'and can be solved');
  await page.sleep(700);
  check(C.daily.done[today] && C.daily.done[today].t >= 0 && C.daily.streak === 1 && page.$('daily-dot').hidden, 'solving it starts a streak and clears the dot');
  page.closeDialogs();

  // Back to yesterday's, as it was left.
  page.key('d');
  check(dayButton(today).classList.contains('is-solved') && /solved in/.test(page.$('cal-detail-desc').textContent), 'the calendar shows today solved');
  page.key('ArrowLeft', dayButton(today));
  check(/in progress/.test(page.$('cal-detail-desc').textContent), 'and yesterday in progress');
  dayButton(yesterday).click();
  check(dayButton(yesterday).getAttribute('aria-pressed') === 'true', 'a press picks a day too');
  action(/Continue/).click();
  await settle();
  g = page.game;
  check(g.daily === yesterday && Array.from(g.marks).join('') === left, 'continuing brings the marks back');
  page.key('r');
  check(solveByHints(page, 600), 'it can be finished');
  await page.sleep(700);
  check(C.daily.done[yesterday] && C.daily.streak === 1 && C.daily.last === today, 'catching up fills the calendar but leaves the streak alone');
  page.closeDialogs();

  // A new puzzle after a daily is one of the player's own kind again.
  page.$('btn-new').click();
  await settle();
  check(page.game.daily === 0 && page.game.N === own[0] && page.game.level === own[1], 'New puzzle goes back to the player’s own size');

  // Looking at a solved day.
  page.key('d');
  action(/View board/).click();
  await settle();
  g = page.game;
  check(g.daily === today && g.solved && g.marks.reduce((n, m) => n + (m === 2 ? 1 : 0), 0) === g.N && g.elapsed === C.daily.done[today].t, 'a solved day can be looked at again');
  page.closeDialogs();
  page.key('d');
  action(/Play again/).click();
  await settle();
  const first = C.daily.done[today].t;
  const tally = page.store.get('coronet.stats');
  check(page.game.daily === today && !page.game.solved && page.game.replay && solveByHints(page, 600), 'or played again');
  await page.sleep(700);
  check(C.daily.done[today].t === first && C.daily.streak === 1 && page.store.get('coronet.stats') === tally, 'without rewriting the first result or setting a record');
  page.closeDialogs();

  // A link to a daily is recognised as one.
  const linked = openPage({ hash: '#p=' + C.engine.encode(C.dailyOptions(yesterday)), storage: returning });
  await linked.ready();
  check(linked.game.daily === yesterday, 'a link to an earlier daily knows which day it is');
}

// Labels, the history, direction lock and view size.
async function labelsAndHistory() {
  console.log('labels and history');
  const code = openPage({ storage: returning }).win.Coronet.engine.encode({ N: 8, level: 1, seedHi: 3, seedLo: 41 });
  const page = openPage({ hash: '#p=' + code, storage: returning });
  await page.ready();
  const g = page.game;
  const N = g.N;
  const C = page.win.Coronet;
  const $ = page.$;
  const colLabels = () => $('axis-cols-run').children.map((x) => x.textContent);
  const rowLabels = () => $('axis-rows-run').children.map((x) => x.textContent);
  const items = () => $('history-list').querySelectorAll('.history-item');
  const texts = () => items().map((b) => b.querySelector('.history-text').textContent);
  const now = () => items().findIndex((b) => b.classList.contains('is-now'));
  const snapshot = () => Array.from(g.marks).join('');

  check(colLabels().join('') === 'ABCDEFGH' && rowLabels().join(',') === '1,2,3,4,5,6,7,8', 'columns are lettered and rows numbered');
  const below = $('axis-cols-far-run');
  const right = $('axis-rows-far-run');
  check(below.children.map((x) => x.textContent).join('') === 'ABCDEFGH' && right.children.map((x) => x.textContent).join(',') === '1,2,3,4,5,6,7,8', 'the letters again under the board, and the numbers again on its right');
  check(below.style.width === $('axis-cols-run').style.width && right.style.height === $('axis-rows-run').style.height && parseFloat(right.style.height) === page.zoom.fit * N, 'each as long as the board');
  check(C.cellName(0) === 'A1' && C.cellName(3 * N + 2) === 'C4' && C.regionName(26) === 'AA' && C.regionName(27) === 'AB' && C.regionName(52) === 'BA', 'cells are named column then row, and letters run on past Z');
  check(parseFloat($('axis-cols-run').style.width) === page.zoom.fit * N && /translateX\(0px\)/.test($('axis-cols-run').style.transform), 'the letters span the board, a cell each');
  check(/column C,/.test(page.board.querySelectorAll('.cell')[3 * N + 2].getAttribute('aria-label')), 'and a cell is read out by its letter');

  check(texts().join('|') === 'Start' && !$('history-hint').hidden, 'the history starts empty, and says what it is for');
  page.click(3, 2);
  check(texts()[1] === '✕ C4' && now() === 1 && $('history-hint').hidden, 'a cross is listed by its cell: ' + texts()[1]);
  page.click(3, 2);
  check(texts()[2] === '♛ C4', 'then the queen: ' + texts()[2]);
  page.pointer('pointerdown', 5, 1);
  page.pointer('pointermove', 5, 6);
  page.pointer('pointerup', 5, 6);
  check(texts()[3] === '✕ B6–G6', 'a stroke is one line, named by its ends: ' + texts()[3]);
  page.click(0, 7, { button: 2 });
  page.click(0, 7, { button: 2 });
  check(texts()[4] === '♛ H1' && texts()[5] === 'Clear H1', 'placing and lifting a queen: ' + texts().slice(4).join(' | '));
  check(/^5 moves$/.test($('history-count').textContent), 'the moves are counted: ' + $('history-count').textContent);
  const full = snapshot();

  items()[2].click();
  check(g.marks[3 * N + 2] === 2 && g.marks[5 * N + 3] === 0 && g.undo.length === 2 && g.redo.length === 3, 'pressing a line takes the board back to it');
  check(now() === 2 && items()[3].classList.contains('is-undone') && items()[5].classList.contains('is-undone') && /^2 of 5 moves$/.test($('history-count').textContent), 'the later moves stay listed, as undone');
  check(texts().join('|') === 'Start|✕ C4|♛ C4|✕ B6–G6|♛ H1|Clear H1', 'in the order they were made: ' + texts().join('|'));
  items()[5].click();
  check(snapshot() === full && g.redo.length === 0 && now() === 5, 'and pressing the last goes forward to it again');
  items()[0].click();
  check(g.marks.every((m) => m === 0) && now() === 0 && g.redo.length === 5, 'Start empties the board');
  page.key('y');
  check(now() === 1 && g.marks[3 * N + 2] === 1, 'redo steps along the same list');
  page.click(7, 7);
  check(texts().join('|') === 'Start|✕ C4|✕ H8' && g.redo.length === 0, 'a new move takes the place of the undone ones: ' + texts().join('|'));
  page.key('z');
  page.key('z');
  check(now() === 0 && g.marks.every((m) => m === 0), 'undo steps back along it');
  items()[2].click();

  // hints, checks, what-if and clearing say what they were
  page.key('h');
  $('note-actions').querySelector('.btn-primary').click();
  check(/^Hint: /.test(texts()[3]), 'a hint taken is marked as one: ' + texts()[3]);
  const was = g.marks[6 * N];
  page.key('w');
  page.click(6, 0);
  check(/\(what-if\)$/.test(texts()[4]), 'a what-if mark says so: ' + texts()[4]);
  page.key('w');
  check(texts()[5] === 'What-if discarded' && g.marks[6 * N] === was, 'and so does throwing it away: ' + texts().join(' | '));
  page.key('r');
  check(texts()[6] === 'Board cleared', 'clearing the board is one line');
  items()[5].click();
  check(g.marks[3 * N + 2] === 1 && g.marks[7 * N + 7] === 1, 'and can be gone back past');

  console.log('the history is saved with the game');
  const before = snapshot();
  const lines = texts().join('|');
  await page.sleep(500);
  const back = openPage({ storage: Object.fromEntries(page.store) });
  await back.ready();
  const list = back.$('history-list').querySelectorAll('.history-item');
  check(Array.from(back.game.marks).join('') === before && back.game.undo.length === 5 && back.game.redo.length === 1, 'the board comes back with its moves');
  check(list.map((b) => b.querySelector('.history-text').textContent).join('|') === lines, 'worded as they were');
  list[1].click();
  check(back.game.marks[3 * N + 2] === 1 && back.game.marks[7 * N + 7] === 0, 'and they still undo');
  const junk = Object.fromEntries(page.store);
  const saved = JSON.parse(junk['coronet.game']);
  saved.hist.u[0][1] = 9999;
  junk['coronet.game'] = JSON.stringify(saved);
  const odd = openPage({ storage: junk });
  await odd.ready();
  check(Array.from(odd.game.marks).join('') === before && odd.game.undo.length === 0, 'a history that makes no sense is dropped, and the board kept');

  console.log('direction lock');
  page.key('r');
  check($('btn-dirlock').getAttribute('aria-pressed') === 'false', 'direction lock starts off');
  page.pointer('pointerdown', 1, 1);
  page.pointer('pointermove', 2, 4);
  page.pointer('pointerup', 2, 4);
  check(g.marks[1 * N + 1] === 1 && g.marks[2 * N + 4] === 1, 'without it a stroke goes where the pointer goes');
  page.key('r');
  page.key('l');
  check($('btn-dirlock').getAttribute('aria-pressed') === 'true' && JSON.parse(page.store.get('coronet.settings')).dirLock === true, 'L turns it on, and it is remembered');
  page.pointer('pointerdown', 1, 1);
  page.pointer('pointermove', 1, 3);
  page.pointer('pointermove', 2, 4);
  page.pointer('pointermove', 4, 6);
  page.pointer('pointerup', 4, 6);
  const rowOnly = [1, 2, 3, 4, 5, 6].every((c) => g.marks[1 * N + c] === 1) && g.marks.reduce((a, m) => a + m, 0) === 6;
  check(rowOnly, 'a stroke that sets off along a row stays in it, however the pointer strays');
  check(texts()[texts().length - 1] === '✕ B2–G2', 'and is listed as that line: ' + texts()[texts().length - 1]);
  page.key('r');
  page.pointer('pointerdown', 2, 5);
  page.pointer('pointermove', 5, 6);
  page.pointer('pointermove', 7, 0);
  page.pointer('pointerup', 7, 0);
  const colOnly = [2, 3, 4, 5, 6, 7].every((r) => g.marks[r * N + 5] === 1) && g.marks.reduce((a, m) => a + m, 0) === 6;
  check(colOnly, 'one that sets off down a column stays in the column');
  page.key('r');
  // off the edge of the board the stroke carries on to the end of its line
  const edge = page.at(3, N - 1);
  page.pointer('pointerdown', 3, 4);
  page.pointer('pointermove', 3, 5);
  page.fire(page.board, 'pointermove', { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, clientX: edge.clientX + 300, clientY: edge.clientY + 200 });
  page.pointer('pointerup', 3, 5);
  check([4, 5, 6, 7].every((c) => g.marks[3 * N + c] === 1) && g.marks.reduce((a, m) => a + m, 0) === 4, 'and runs to the edge when the pointer leaves the board');
  page.click(0, 0);
  check(g.marks[0] === 1, 'a plain click is unchanged');
  $('btn-dirlock').click();
  check($('btn-dirlock').getAttribute('aria-pressed') === 'false', 'the button turns it off again');

  console.log('view size');
  const big = openPage({ width: 1800, height: 1300, hash: '#p=' + code, storage: returning });
  await big.ready();
  const px = () => parseFloat(big.doc.querySelector('.board-col').style.getPropertyValue('--board-px'));
  const small = px();
  const radio = (v) => big.doc.querySelectorAll('[data-setting-radio]').find((r) => r.getAttribute('name') === 'viewSize' && r.value === v);
  const choose = (v) => {
    big.doc.querySelectorAll('[data-setting-radio]').forEach((r) => {
      if (r.getAttribute('name') === 'viewSize') r.checked = r.value === v;
    });
    big.fire(radio(v), 'change');
  };
  check(!!radio('s') && !!radio('m') && !!radio('l'), 'settings offer three view sizes');
  check(!big.$('app').classList.contains('view-m') && !big.$('app').classList.contains('view-l'), 'small is the default');
  choose('m');
  const medium = px();
  choose('l');
  const large = px();
  check(small < medium && medium < large, 'each is bigger than the last: ' + [small, medium, large].join(' < '));
  check(large <= 720 * 1.5 && big.$('app').classList.contains('view-l') && JSON.parse(big.store.get('coronet.settings')).viewSize === 'l', 'within its limit, and remembered');
  check(parseFloat(big.$('axis-cols-run').style.width) === big.zoom.fit * N, 'the labels follow the board to its new size');
  big.click(2, 2);
  check(big.game.marks[2 * N + 2] === 1, 'and a click still lands on its cell');
  const kept = openPage({ width: 1800, height: 1300, storage: Object.fromEntries(big.store) });
  await kept.ready();
  check(parseFloat(kept.doc.querySelector('.board-col').style.getPropertyValue('--board-px')) === large, 'the size is there on the next visit');
  choose('s');
  check(px() === small, 'and small is as it was');
}

// A board that zooms: the labels keep to their cells.
async function labelsZoomed() {
  console.log('labels on a board that zooms');
  const start = openPage({ storage: returning });
  await start.ready();
  const code = start.win.Coronet.engine.encode({ N: 40, level: 0, seedHi: 2, seedLo: 7 });
  const page = openPage({ hash: '#p=' + code, storage: returning });
  await page.ready();
  const cols = page.$('axis-cols-run');
  const rows = page.$('axis-rows-run');
  const shift = (el) => parseFloat(/translate[XY]\((-?[\d.]+)px\)/.exec(el.style.transform)[1]);
  const written = (el) => el.children.map((x) => x.textContent).filter(Boolean);
  // The letters under the board and the numbers on its right say what the
  // ones above it and on its left say, and are where they are.
  const all = (el) => el.children.map((x) => x.textContent).join(',');
  const twin = (near, far, length) => all(far) === all(near) && far.children.length === 40 && far.style[length] === near.style[length] && far.style.transform === near.style.transform;
  const twins = () => twin(cols, page.$('axis-cols-far-run'), 'width') && twin(rows, page.$('axis-rows-far-run'), 'height');
  check(cols.children.length === 40 && rows.children.length === 40, 'forty columns and forty rows');
  const step = 40 / written(rows).length;
  check(page.zoom.cell * step >= 10 && written(rows)[0] === String(step) && (step === 1 || written(cols).length < 40), 'where cells are small only every few are labelled: every ' + step + ' at ' + page.zoom.cell + 'px');
  check(twins(), 'the same few on the far sides of the board');
  page.win.Coronet.zoomTo(40, 0, 0);
  check(written(cols).length === 40 && written(cols)[26] === 'AA' && written(cols)[39] === 'AN' && written(rows)[39] === '40', 'zoomed in, every row and column has its label, past Z too');
  check(parseFloat(cols.style.width) === 40 * 40 && parseFloat(rows.style.height) === 40 * 40, 'the runs are as long as the board');
  check(twins(), 'on all four sides of it');
  page.view.scrollLeft = 333;
  page.view.scrollTop = 120;
  page.fire(page.view, 'scroll', { bubbles: false });
  check(shift(cols) === -page.view.scrollLeft && shift(rows) === -page.view.scrollTop && page.view.scrollLeft > 0, 'and move with it as it scrolls');
  check(twins(), 'the ones below and on the right along with the rest');
  // the label over a cell is where the cell is
  const at = page.at(12, 20);
  const labelX = page.origin.x + shift(cols) + 20.5 * 40;
  const labelY = page.origin.y + shift(rows) + 12.5 * 40;
  check(close(at.clientX, labelX, 0.01) && close(at.clientY, labelY, 0.01), 'a label sits over its own column and beside its own row');
}

// The right mouse button. On a board zoomed in far enough to be moved about,
// a drag moves it and a click is still a queen. Shown whole, nothing changes.
async function rightButton() {
  console.log('the right button: a click for a queen, a drag to move the board');
  const start = openPage({ storage: returning });
  await start.ready();
  const E = start.win.Coronet.engine;
  const open = async (N) => {
    const page = openPage({ width: 390, height: 780, hash: '#p=' + E.encode({ N: N, level: 1, seedHi: 9, seedLo: 300 + N }), storage: returning });
    await page.ready();
    return page;
  };
  const by = (p, dx, dy) => ({ clientX: p.clientX + dx, clientY: p.clientY + dy });
  const tools = (page) => ({
    marked: () => page.game.marks.reduce((n, m) => n + (m ? 1 : 0), 0),
    mouse: (type, point, extra) => page.fire(page.board, type, Object.assign({ pointerId: 1, pointerType: 'mouse', button: 2, isPrimary: true }, point, extra)),
    panning: () => page.view.classList.contains('is-panning'),
    menu: () => !page.fire(page.doc.body, 'contextmenu').defaultPrevented,
  });

  // Zoomed in to 30 pixels a cell and scrolled to (100, 120): the same checks
  // for a board of elements and for one drawn on a canvas.
  const zoomedIn = async (page, kind) => {
    const { marked, mouse, panning, menu } = tools(page);
    const g = page.game;
    const N = g.N;
    const view = page.view;
    const C = page.win.Coronet;
    C.zoomTo(30);
    view.scrollLeft = 100;
    view.scrollTop = 120;
    page.fire(view, 'scroll', { bubbles: false });
    const was = marked();
    const steps = g.undo.length;
    check(page.zoom.cell === 30 && view.scrollLeft === 100 && view.scrollTop === 120, kind + ': zoomed in, with room to move every way');

    // A click.
    let p = page.at(7, 6);
    const down = mouse('pointerdown', p);
    check(down.defaultPrevented && marked() === was && !panning(), 'the right button waits to see whether it is a click or a drag');
    mouse('pointermove', by(p, 3, -2));
    check(view.scrollLeft === 100 && view.scrollTop === 120 && !panning(), 'a hand that is not quite still is not a drag');
    mouse('pointerup', by(p, 3, -2));
    check(g.marks[7 * N + 6] === 2 && marked() === was + 1 && g.undo.length === steps + 1 && C.cursor === 7 * N + 6, 'let go where it went down, it is a right click: a queen');
    check(/♛ G8/.test(page.$('history-list').lastElementChild.textContent), 'which the history has by name');

    // A drag.
    const held = page.under(p.clientX - page.origin.x, p.clientY - page.origin.y);
    mouse('pointerdown', p);
    mouse('pointermove', by(p, -60, 25));
    check(panning() && view.scrollLeft === 160 && view.scrollTop === 95, 'dragged, it moves the board instead');
    const now = page.under(p.clientX - 60 - page.origin.x, p.clientY + 25 - page.origin.y);
    check(close(held.r, now.r, 0.01) && close(held.c, now.c, 0.01), 'with the spot it took hold of still under the pointer');
    check(page.$('axis-cols-run').style.transform === 'translateX(-160px)' && page.$('axis-rows-run').style.transform === 'translateY(-95px)', 'and the letters and numbers going with it');
    check(page.$('axis-cols-far-run').style.transform === 'translateX(-160px)' && page.$('axis-rows-far-run').style.transform === 'translateY(-95px)', 'on every side');
    check(!menu(), 'the browser’s own menu is kept away meanwhile');
    mouse('pointermove', by(p, -70, 25));
    mouse('pointerup', by(p, -70, 25));
    check(!panning() && view.scrollLeft === 170 && view.scrollTop === 95, 'letting go leaves the board where it was put');
    check(g.marks[7 * N + 6] === 2 && marked() === was + 1 && g.undo.length === steps + 1, 'with no mark made or unmade, and nothing for undo');
    check(!menu(), 'the menu stays away as the button comes up');

    // Something else moves the board in the middle of a drag.
    p = page.at(6, 9);
    mouse('pointerdown', p);
    mouse('pointermove', by(p, -40, 0));
    view.scrollTop += 50; // as the wheel would
    mouse('pointermove', by(p, -55, 0));
    check(view.scrollLeft === 210 && view.scrollTop === 145, 'the wheel can move the board during a drag without being undone');
    mouse('pointermove', by(p, -65, 10));
    check(view.scrollLeft === 220 && view.scrollTop === 135, 'and the drag carries on from where that left it');
    mouse('pointerup', by(p, -65, 10));

    // A press that is called off.
    p = page.at(8, 11);
    mouse('pointerdown', p);
    mouse('pointercancel', p);
    check(marked() === was + 1 && g.undo.length === steps + 1 && !panning(), 'a press that is called off is no click');
    page.click(8, 11);
    check(g.marks[8 * N + 11] === 1 && marked() === was + 2, 'and the left button is its ordinary self afterwards');

    // Ctrl with the left button, which is how a Mac spells a right click.
    p = page.at(9, 10);
    mouse('pointerdown', p, { button: 0, ctrlKey: true });
    check(marked() === was + 2, 'Ctrl + click waits in the same way');
    mouse('pointerup', p, { button: 0 });
    check(g.marks[9 * N + 10] === 2 && marked() === was + 3, 'and is a queen when let go, with Ctrl still down or not');
    mouse('pointerdown', p, { button: 0, ctrlKey: true });
    mouse('pointermove', by(p, 20, 20), { button: 0, ctrlKey: true });
    mouse('pointerup', by(p, 20, 20), { button: 0, ctrlKey: true });
    check(view.scrollLeft === 200 && view.scrollTop === 115 && marked() === was + 3 && g.undo.length === steps + 3, 'Ctrl + drag moves the board, and paints nothing');

    // The middle button has no click to wait for.
    mouse('pointerdown', p, { button: 1 });
    check(panning(), 'the middle button takes hold at once');
    mouse('pointermove', by(p, -2, 0), { button: 1 });
    mouse('pointerup', by(p, -2, 0), { button: 1 });
    check(view.scrollLeft === 202 && !panning(), 'and moves the board by the least movement');
    await page.sleep(340);
    check(menu(), 'a moment after a drag, the menu is the page’s again');
  };

  // A board of elements, small enough to show whole.
  let page = await open(20);
  let { marked, mouse, panning, menu } = tools(page);
  let g = page.game;
  check(!page.frame.classList.contains('is-canvas') && page.zoom.cell === page.zoom.fit && page.zoom.max > page.zoom.fit, 'a 20×20 of elements, shown whole');
  check(menu(), 'the page’s own menu is left alone');
  let p = page.at(1, 1);
  mouse('pointerdown', p);
  check(g.marks[21] === 2, 'shown whole, a right click is a queen as the button goes down');
  mouse('pointermove', by(p, 40, 0));
  mouse('pointerup', by(p, 40, 0));
  check(marked() === 1 && !panning() && page.view.scrollLeft === 0, 'and dragging it does nothing more: there is nowhere to go');
  page.key('z');
  await zoomedIn(page, 'elements');
  // A finished board can still be looked around, and is not marked.
  check(solveByHints(page, 2000), 'solved by hints');
  page.win.Coronet.zoomTo(30);
  page.view.scrollLeft = 100;
  const queens = marked();
  p = page.at(5, 6);
  mouse('pointerdown', p);
  mouse('pointermove', by(p, -30, 0));
  mouse('pointerup', by(p, -30, 0));
  mouse('pointerdown', p);
  mouse('pointerup', p);
  check(page.view.scrollLeft === 130 && marked() === queens, 'a solved board can be dragged about, and a right click on it does nothing');

  // A canvas board, which at this width opens too small to play.
  page = await open(40);
  ({ marked, mouse, panning, menu } = tools(page));
  g = page.game;
  const z = page.zoom;
  check(page.frame.classList.contains('is-canvas') && z.cell === z.fit && z.fit < 12, 'a 40×40 on a canvas, too small to play as it opens');
  page.win.Coronet.zoomTo(10);
  page.view.scrollLeft = 40;
  page.view.scrollTop = 40;
  p = { clientX: page.origin.x + 150, clientY: page.origin.y + 150 };
  mouse('pointerdown', p);
  mouse('pointermove', by(p, -20, -10));
  mouse('pointerup', by(p, -20, -10));
  check(z.cell === 10 && page.view.scrollLeft === 60 && page.view.scrollTop === 50 && marked() === 0, 'still too small to play, a right drag moves it and zooms nothing');
  const spot = page.under(150, 150);
  mouse('pointerdown', p);
  check(z.cell === 10, 'a right click there waits too');
  mouse('pointerup', p);
  const there = page.under(150, 150);
  check(z.cell === 28 && marked() === 0 && close(spot.r, there.r, 0.3) && close(spot.c, there.c, 0.3), 'and zooms in on the spot when let go, as any press does');
  await zoomedIn(page, 'canvas');
}

// A stroke that reaches the edge of what can be seen draws the board along
// under it. How far it gets depends on the clock, so these wait for things
// to happen and check what must be true whenever they are looked at.
async function strokeAtTheEdge() {
  console.log('a stroke at the edge moves the board');
  const start = openPage({ storage: returning });
  await start.ready();
  const code = start.win.Coronet.engine.encode({ N: 20, level: 1, seedHi: 9, seedLo: 320 });
  const N = 20;
  // 412 wide: with row numbers on both sides of it, that is the window in
  // which a 20×20 is 16 pixels a cell, which the numbers below are built on.
  let page = openPage({ width: 412, height: 780, hash: '#p=' + code, storage: returning });
  await page.ready();
  let g = page.game;
  let view = page.view;
  const mouse = (type, x, y) => page.fire(page.board, type, { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, clientX: x, clientY: y });
  const marked = () => g.marks.reduce((n, m) => n + (m ? 1 : 0), 0);
  const row = (r) => Array.from({ length: N }, (_, c) => g.marks[r * N + c]).join('');
  const col = (c) => Array.from({ length: N }, (_, r) => g.marks[r * N + c]).join('');
  const run = (from, to) => '0'.repeat(from) + '1'.repeat(to - from + 1) + '0'.repeat(N - 1 - to);
  const until = async (done, limit) => {
    for (let waited = 0; waited < limit && !done(); waited += 25) await page.sleep(25);
    return done();
  };
  // Zoomed to 30 pixels a cell and scrolled to (100, 120), the view shows
  // x 60 to 380 and y 140 to 460 of the window; cell (r, c) is here.
  const X = (c) => page.origin.x - view.scrollLeft + (c + 0.5) * 30;
  const Y = (r) => page.origin.y - view.scrollTop + (r + 0.5) * 30;
  const place = () => {
    page.win.Coronet.zoomTo(30);
    view.scrollLeft = 100;
    view.scrollTop = 120;
    page.fire(view, 'scroll', { bubbles: false });
  };
  place();
  check(page.zoom.cell === 30 && view.clientWidth === 320 && X(6) === 155 && Y(7) === 245, 'a 20×20 zoomed in, with more board on every side');

  // Along a row to just inside the right-hand edge.
  mouse('pointerdown', X(6), Y(7));
  mouse('pointermove', 370, 245);
  check(row(7) === run(6, 13) && view.scrollLeft === 100, 'the stroke reaches the cell under the pointer, near the edge');
  // Three quarters of the way into the edge's 40 pixels: 180 pixels a second
  // at the most, and less while it is still picking up speed.
  const t0 = Date.now();
  await page.sleep(130);
  const t1 = Date.now();
  const early = view.scrollLeft - 100;
  await page.sleep(200);
  const t2 = Date.now();
  const far = view.scrollLeft - 100;
  let under = Math.floor((370 - page.origin.x + view.scrollLeft) / 30);
  check(far > 5 && far <= (180 * (t2 - t0 + 20)) / 1000 + 1, 'held there, the board is drawn along: ' + far + 'px in ' + (t2 - t0) + 'ms');
  check((far - early) / (t2 - t1) > (1.3 * early) / (t1 - t0), 'gently, picking up speed as it goes: ' + early + 'px in the first ' + (t1 - t0) + 'ms');
  check(view.scrollTop === 120, 'along the row and no other way');
  check(under > 13 && row(7) === run(6, under) && marked() === under - 5, 'the stroke carries on over the cells that come under the pointer');
  check(page.$('axis-cols-run').style.transform === 'translateX(' + -view.scrollLeft + 'px)', 'and the column letters keep up');
  mouse('pointermove', 250, 245);
  let hold = view.scrollLeft;
  await page.sleep(120);
  check(view.scrollLeft === hold, 'drawing back from the edge stops it at once');
  // Out past the edge: on to the end of the board, marking only what shows.
  mouse('pointermove', 440, 245);
  await page.sleep(200);
  const edge = Math.floor((379 - page.origin.x + view.scrollLeft) / 30);
  check(view.scrollLeft > hold && row(7) === run(6, edge), 'out past the edge it goes on, and marks no further than the last cell in sight');
  check(await until(() => view.scrollLeft === 280, 4000) && row(7) === run(6, 19), 'as far as the end of the board, where it stops');
  mouse('pointerup', 440, 245);
  check(g.undo.length === 1 && /✕ G8–T8/.test(page.$('history-list').lastElementChild.textContent), 'all of it one stroke, and one line of the history');
  page.key('z');

  // With the pointer on the edge itself, and once it has picked up speed:
  // eight cells a second.
  page.win.Coronet.zoomTo(30);
  view.scrollLeft = 0;
  view.scrollTop = 120;
  mouse('pointerdown', X(1), Y(7));
  mouse('pointermove', 380, 245);
  await page.sleep(700);
  const s1 = [view.scrollLeft, Date.now()];
  await page.sleep(300);
  const speed = ((view.scrollLeft - s1[0]) * 1000) / (Date.now() - s1[1]);
  check(speed > 192 && speed < 288 && view.scrollLeft < 280, 'at the edge itself the board settles to eight cells a second: ' + Math.round(speed) + 'px a second at 30px a cell');
  mouse('pointerup', 380, 245);
  page.key('z');

  // Running along an edge is not heading for it.
  place();
  mouse('pointerdown', X(5), 150);
  mouse('pointermove', 300, 147);
  mouse('pointermove', 310, 152);
  await page.sleep(150);
  check(view.scrollTop === 120 && view.scrollLeft === 100 && row(4) === run(5, 11), 'a stroke that runs along an edge does not take the board with it');
  mouse('pointermove', 310, 135);
  check(await until(() => view.scrollTop < 115, 3000) && view.scrollLeft === 100, 'until it turns towards that edge');
  check(g.marks[3 * N + 11] === 1, 'when the row that comes into view is marked in its turn');
  mouse('pointerup', 310, 135);
  page.key('z');

  // A press that goes nowhere, and a drag that paints nothing.
  place();
  mouse('pointerdown', 352, 245);
  mouse('pointermove', 372, 246);
  await page.sleep(220);
  mouse('pointerup', 372, 246);
  check(view.scrollLeft === 100 && marked() === 1, 'a press that wanders towards the edge inside its own cell is only a click');
  page.key('z');
  page.click(7, 6, { button: 2 });
  mouse('pointerdown', X(6), Y(7));
  mouse('pointermove', 372, 245);
  await page.sleep(150);
  mouse('pointerup', 372, 245);
  check(view.scrollLeft === 100 && marked() === 0, 'and a drag that starts on a queen, which paints nothing, moves nothing');
  page.key('z');
  page.key('z');

  // Held to a line, a stroke pulls only along it.
  page.key('l');
  place();
  mouse('pointerdown', X(6), Y(7));
  mouse('pointermove', 372, 452);
  check(await until(() => view.scrollLeft > 110, 3000) && view.scrollTop === 120, 'with the direction lock on, a stroke along a row moves the board along the row only');
  under = Math.floor((372 - page.origin.x + view.scrollLeft) / 30);
  check(row(7) === run(6, under) && marked() === under - 5, 'however far down the pointer has strayed');
  // Drawn back, it gives up the cells it has left; drawn back to the other
  // edge, the board comes back with it and the stroke runs out that way.
  hold = view.scrollLeft;
  mouse('pointermove', 250, 452);
  under = Math.floor((250 - page.origin.x + view.scrollLeft) / 30);
  check(under > 6 && row(7) === run(6, under) && marked() === under - 5 && view.scrollLeft === hold, 'drawn back from the edge, it gives up the cells beyond the pointer, the ones out of sight too');
  mouse('pointermove', 70, 452);
  check(await until(() => view.scrollLeft === 0, 5000) && row(7) === run(0, 6) && marked() === 7, 'and drawn to the other edge it brings the board back, and runs out the other way');
  check(g.undo.length === 0, 'none of it a move until it is let go');
  mouse('pointerup', 70, 452);
  check(g.undo.length === 1 && /✕ A8–G8/.test(page.$('history-list').lastElementChild.textContent), 'and then one move, for the cells it ended on');
  page.key('z');
  place();
  mouse('pointerdown', X(6), Y(7));
  mouse('pointermove', 365, 470);
  check(await until(() => view.scrollTop > 130, 3000) && view.scrollLeft === 100, 'and one down a column, down the column only');
  under = Math.floor((459 - page.origin.y + view.scrollTop) / 30);
  check(col(6) === run(7, under) && marked() === under - 6, 'marking as far as the bottom of what shows');
  mouse('pointerup', 365, 470);
  page.key('z');
  page.key('l');

  // Where it is the browser window that cuts the board off, the page moves.
  console.log('a stroke at the edge of the window moves the page');
  const large = { 'coronet.settings': JSON.stringify(Object.assign(JSON.parse(returning['coronet.settings']), { viewSize: 'l' })) };
  page = openPage({ width: 412, height: 400, hash: '#p=' + code, storage: large });
  await page.ready();
  g = page.game;
  view = page.view;
  page.room.y = 200;
  // The frame, with the strip of column letters above it.
  const box = () => page.$('board-wrap').getBoundingClientRect();
  check(page.zoom.cell === 16 && page.zoom.cell === page.zoom.fit && box().bottom > 400 + 50, 'a board drawn large in a short window: shown whole, but with its foot below the fold');
  mouse('pointerdown', 116, 228);
  mouse('pointermove', 116, 390);
  check(col(3) === run(5, 15) && page.win.scrollY === 0, 'a stroke down a column to the foot of the window');
  check(await until(() => box().bottom === 392, 5000) && page.win.scrollY > 50, 'draws the page up until the whole board is in the window, with a little to spare');
  const settled = page.win.scrollY;
  await page.sleep(120);
  check(page.win.scrollY === settled && view.scrollLeft === 0 && view.scrollTop === 0, 'and no further, the board itself never moving in its frame');
  check(col(3) === run(5, 19) && marked() === 15, 'the stroke goes on down the column as it comes');
  mouse('pointerup', 116, 390);
  // And back up again.
  page.win.scrollBy(0, 100);
  check(box().top < -40, 'further down the page, it is the top of the board that is cut off');
  const from = Math.floor((200 - page.origin.y) / 16); // the row under the pointer as it goes down
  mouse('pointerdown', 196, 200);
  mouse('pointermove', 196, 10);
  check(await until(() => box().top === 8, 5000) && from > 10 && col(8) === run(0, from), 'and a stroke up to the head of the window brings the page back down, far enough to show the column letters');
  mouse('pointerup', 196, 10);
  // Zoomed in as well: first the page, then the board in its frame.
  page.win.scrollBy(0, -1000);
  page.win.Coronet.zoomTo(30);
  view.scrollLeft = 100;
  view.scrollTop = 60;
  check(page.win.scrollY === 0 && box().bottom > 450 && view.scrollTop === 60, 'zoomed in, and still cut off by the window');
  mouse('pointerdown', 155, 200);
  mouse('pointermove', 155, 392);
  check(await until(() => view.scrollTop > 70, 6000) && box().bottom === 392 && page.win.scrollY === settled, 'the page moves first, and then the board inside its frame');
  mouse('pointerup', 155, 392);
}

// With the direction lock on a stroke is not settled until it is let go: it
// is the run of cells from where it began to where the pointer is, and drawn
// back it gives up the cells it has left.
async function drawingBack() {
  console.log('a stroke held to a line can be drawn back');
  const locked = { 'coronet.settings': JSON.stringify({ seenHelp: true, autoX: false, dirLock: true, rev: 2 }) };
  const E = openPage({ storage: returning }).win.Coronet.engine;
  let page = openPage({ hash: '#p=' + E.encode({ N: 8, level: 1, seedHi: 3, seedLo: 41 }), storage: locked });
  await page.ready();
  let g = page.game;
  let N = g.N;
  const row = (r) => Array.from({ length: N }, (_, c) => g.marks[r * N + c]).join('');
  const col = (c) => Array.from({ length: N }, (_, r) => g.marks[r * N + c]).join('');
  const total = () => g.marks.reduce((n, m) => n + m, 0);
  const lines = () => page.$('history-list').querySelectorAll('.history-item').map((b) => b.querySelector('.history-text').textContent);
  const last = () => lines()[lines().length - 1];
  const shown = (r, c) => page.board.querySelectorAll('.cell')[r * N + c].className;

  page.pointer('pointerdown', 1, 1);
  page.pointer('pointermove', 1, 6);
  check(row(1) === '01111110' && / x/.test(shown(1, 6)), 'a stroke shows as it is drawn');
  check(g.undo.length === 0 && lines().join('|') === 'Start', 'but it is not a move yet');
  page.pointer('pointermove', 1, 3);
  check(row(1) === '01110000' && total() === 3 && shown(1, 6) === 'cell', 'drawn back, it gives up the cells it has left');
  page.pointer('pointermove', 1, 5);
  check(row(1) === '01111100', 'and takes them again if it goes back out');
  page.pointer('pointermove', 1, 2);
  check(g.undo.length === 0, 'still without being a move');
  page.pointer('pointerup', 1, 2);
  check(row(1) === '01100000' && total() === 2 && g.undo.length === 1 && last() === '✕ B2–C2', 'let go, it is the cells it covered then, and one move: ' + last());
  page.key('z');
  check(total() === 0, 'which undo takes back whole');

  page.pointer('pointerdown', 3, 4);
  page.pointer('pointermove', 3, 7);
  page.pointer('pointermove', 3, 1);
  check(row(3) === '01111000' && total() === 4, 'drawn back past where it began, it runs out the other way instead');
  page.pointer('pointermove', 5, 4);
  check(row(3) === '00001000' && total() === 1, 'and back in line with where it began, it is that one cell, however the pointer has strayed');
  page.pointer('pointerup', 5, 4);
  check(last() === '✕ E4' && g.undo.length === 1, 'which is what is kept: ' + last());
  page.key('z');

  page.pointer('pointerdown', 1, 2);
  page.pointer('pointermove', 6, 2);
  page.pointer('pointermove', 4, 5);
  check(col(2) === '01111000' && total() === 4, 'the same down a column');
  page.pointer('pointermove', 0, 2);
  check(col(2) === '11000000' && total() === 2, 'and up it');
  page.pointer('pointerup', 0, 2);
  check(last() === '✕ C1–C2', 'named by where it ended: ' + last());
  page.key('z');

  // What was on the board before the stroke is still there after it.
  page.click(6, 4);
  page.click(6, 2, { button: 2 });
  page.pointer('pointerdown', 6, 0);
  page.pointer('pointermove', 6, 7);
  check(row(6) === '11211111', 'a stroke passes over a queen and over a cross that is there already');
  page.pointer('pointermove', 6, 1);
  check(row(6) === '11201000', 'and drawn back leaves both as they were');
  page.pointer('pointerup', 6, 1);
  check(last() === '✕ A7–B7' && g.undo.length === 3, 'only its own cells are the move: ' + last());

  // Rubbing out works the same way round.
  page.key('r');
  page.pointer('pointerdown', 0, 0);
  page.pointer('pointermove', 0, 7);
  page.pointer('pointerup', 0, 7);
  page.pointer('pointerdown', 0, 1);
  page.pointer('pointermove', 0, 6);
  check(row(0) === '10000001', 'a stroke begun on a cross rubs crosses out');
  page.pointer('pointermove', 0, 3);
  check(row(0) === '10001111', 'and drawn back, puts back the ones it has left');
  page.pointer('pointerup', 0, 3);
  check(last() === 'Clear B1–D1', 'so that only the rest are cleared: ' + last());

  // Cells an automatic ✕ has ruled out are 0 underneath, and go back to it.
  page.key('r');
  page.key('a');
  page.click(6, 2, { button: 2 });
  const moves = g.undo.length;
  check(/ ax/.test(shown(6, 7)), 'with auto ✕ on, a queen rules out its row');
  page.pointer('pointerdown', 6, 4);
  page.pointer('pointermove', 6, 7);
  check(row(6) === '00200111' && / x/.test(shown(6, 7)), 'a stroke over ruled-out cells makes real crosses of them');
  page.pointer('pointermove', 6, 4);
  check(row(6) === '00200000' && / ax/.test(shown(6, 7)), 'and drawn all the way back, leaves them ruled out as before');
  page.pointer('pointerup', 6, 4);
  check(g.undo.length === moves && total() === 2, 'which is no move at all');
  page.key('a');

  // In a what-if the marks are provisional ones, and are given up the same.
  page.key('r');
  page.key('w');
  page.pointer('pointerdown', 2, 1);
  page.pointer('pointermove', 2, 5);
  check(g.tent[2 * N + 5] === 1 && / tent/.test(shown(2, 5)), 'in a what-if a stroke makes what-if marks');
  page.pointer('pointermove', 2, 2);
  page.pointer('pointerup', 2, 2);
  check(row(2) === '01100000' && g.tent[2 * N + 2] === 1 && [3, 4, 5].every((c) => g.tent[2 * N + c] === 0) && shown(2, 5) === 'cell', 'and drawn back, gives them up without a trace');
  page.key('w');
  check(total() === 0, 'the what-if thrown away, the board is empty again');

  // Free of the lock a stroke marks as it goes, and keeps what it has marked.
  page.key('l');
  page.pointer('pointerdown', 4, 1);
  page.pointer('pointermove', 4, 6);
  page.pointer('pointermove', 4, 3);
  page.pointer('pointerup', 4, 3);
  check(row(4) === '01111110', 'with the lock off a stroke still marks as it goes, and drawing back unmarks nothing');

  // A board drawn on a canvas.
  page = openPage({ hash: '#p=' + E.encode({ N: 24, level: 0, seedHi: 4, seedLo: 24 }), storage: locked });
  await page.ready();
  g = page.game;
  N = g.N;
  check(page.frame.classList.contains('is-canvas') && page.zoom.cell >= 12, 'a 24×24 is drawn on a canvas, big enough to play as it opens');
  page.pointer('pointerdown', 2, 3);
  page.pointer('pointermove', 2, 12);
  page.pointer('pointermove', 5, 6);
  check(row(2) === '000111100000000000000000' && total() === 4 && g.undo.length === 0, 'there too a stroke can be drawn back before it is let go');
  page.pointer('pointerup', 5, 6);
  check(g.undo.length === 1 && /✕ D3–G3/.test(page.$('history-list').lastElementChild.textContent), 'and is one move when it is');
}

// What a player starts with: auto ✕ and the direction lock both on.
async function startingOut() {
  console.log('starting out: auto ✕ and the direction lock are on');
  const pressed = (page, id) => page.$(id).getAttribute('aria-pressed') === 'true';
  const saved = (page) => JSON.parse(page.store.get('coronet.settings') || '{}');
  const settings = (o) => ({ 'coronet.settings': JSON.stringify(o) });
  const open = async (storage) => {
    const page = openPage({ storage: storage });
    await page.ready();
    page.closeDialogs();
    return page;
  };

  let page = await open({});
  let g = page.game;
  let N = g.N;
  check(pressed(page, 'btn-autox') && pressed(page, 'btn-dirlock'), 'a new player has both switched on');
  page.$('btn-settings').click();
  check(page.doc.querySelector('[data-setting="autoX"]').checked && page.doc.querySelector('[data-setting="dirLock"]').checked, 'and the settings sheet agrees');
  page.closeDialogs();
  page.click(3, 3, { button: 2 });
  check(page.board.querySelectorAll('.cell.ax').length > 10 && g.usedAutoX, 'a queen crosses out what it attacks, and the game knows it was helped');
  page.key('z');
  page.pointer('pointerdown', 1, 1);
  page.pointer('pointermove', 2, 4);
  page.pointer('pointerup', 2, 4);
  check([1, 2, 3, 4].every((c) => g.marks[N + c] === 1) && g.marks.reduce((n, m) => n + (m ? 1 : 0), 0) === 4, 'and a stroke that wanders keeps to its row');

  // Someone who was here before either was on by default. Settings were
  // saved whole, so "off" is what theirs say, chosen or not.
  page = await open(settings({ seenHelp: true, autoX: false, dirLock: false, theme: 'dark' }));
  check(pressed(page, 'btn-autox') && pressed(page, 'btn-dirlock') && page.doc.documentElement.dataset.theme === 'dark', 'a player from before gets both switched on, once, and keeps everything else');
  page.key('a');
  check(!pressed(page, 'btn-autox') && saved(page).autoX === false && saved(page).dirLock === true && saved(page).rev === 2, 'switching one off again is saved as a choice');
  page = await open(Object.fromEntries(page.store));
  check(!pressed(page, 'btn-autox') && pressed(page, 'btn-dirlock'), 'and is still their choice the next time');
  page = await open({ 'coronet.settings': 'null' });
  check(pressed(page, 'btn-autox') && pressed(page, 'btn-dirlock'), 'settings that cannot be read fall back to the same start');
}

// The clock stops when its player looks away: always in a tab that cannot
// be seen, and in a window that is merely out of focus if the setting says so.
async function lookingAway() {
  console.log('looking away');
  const page = openPage({ storage: returning });
  await page.ready();
  const g = page.game;
  const veiled = () => !page.$('veil').hidden && page.frame.classList.contains('is-veiled');
  // The clock moves on four times a second, so this is long enough to tell.
  const stopped = async () => {
    const t = g.elapsed;
    await page.sleep(330);
    return g.elapsed === t;
  };
  const hide = (hidden) => {
    page.doc.hidden = hidden;
    page.fire(page.doc, 'visibilitychange');
  };
  check(!veiled() && !(await stopped()), 'the clock runs as the board opens');
  page.fire(page.win, 'blur');
  check(veiled() && (await stopped()) && /Come back/.test(page.$('veil-sub').textContent), 'clicking away to another window hides the board and stops the clock');
  page.fire(page.win, 'focus');
  check(!veiled() && !(await stopped()), 'coming back starts it again');

  hide(true);
  check(veiled() && (await stopped()), 'switching to another tab stops it too');
  check(JSON.parse(page.store.get('coronet.game')).code === g.code, 'with the game saved');
  page.fire(page.win, 'focus');
  check(veiled(), 'and nothing starts it while the tab is out of sight');
  page.doc.hasFocus = () => false;
  hide(false);
  check(veiled() && (await stopped()), 'back in sight but in a window that is not in front, it goes on waiting');
  page.doc.hasFocus = () => true;
  page.fire(page.win, 'focus');
  check(!veiled() && !(await stopped()), 'until the window is');

  // With "Pause when I look away" switched off.
  page.$('btn-settings').click();
  const sw = page.doc.querySelector('[data-setting="autoPause"]');
  sw.checked = false;
  page.fire(sw, 'change');
  page.closeDialogs();
  page.fire(page.win, 'blur');
  check(!veiled() && !(await stopped()), 'with the setting off, clicking away stops nothing');
  hide(true);
  check(veiled() && (await stopped()), 'but a tab that cannot be seen still stops the clock');
  page.doc.hasFocus = () => false;
  hide(false);
  check(!veiled() && !(await stopped()), 'and starts again as soon as it can be, in front or not');
  page.doc.hasFocus = () => true;
}

(async () => {
  const page = await smallBoard();
  await midBoard(page);
  await hugeBoard();
  await phone();
  await rightButton();
  await strokeAtTheEdge();
  await drawingBack();
  await startingOut();
  await lookingAway();
  await labelsAndHistory();
  await labelsZoomed();
  frameIsPinned();
  await dailies();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll page checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
