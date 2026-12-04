/*
 * A stand-in for the browser, just big enough to run the page script
 * (js/app.js) under Node: an HTML parser, elements with classes, attributes,
 * styles and events, the handful of selectors the page uses, and timers left
 * to Node. It has no layout engine. The few measurements the page takes
 * (how wide is the column, where is the board, how far has the view
 * scrolled) are answered from the sizes the page itself has set, which is
 * enough to check that zooming and pointing agree with each other.
 *
 * It is not a browser, and passing here says nothing about how the page
 * looks. It catches the other kind of mistake: a wrong id, a broken handler,
 * arithmetic that puts a click on the wrong cell.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VOID = new Set(['meta', 'link', 'input', 'br', 'img', 'hr', 'use', 'path', 'rect', 'circle']);
const RAW = new Set(['script', 'style']);
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

// ───────────────────────── events ─────────────────────────

class Event {
  constructor(type, init) {
    this.type = type;
    this.bubbles = true;
    this.defaultPrevented = false;
    this.stopped = false;
    Object.assign(this, init || {});
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
}

class Target {
  constructor() {
    this.listeners = {};
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
  }
  // Runs the listeners here, then on each ancestor, then on the document
  // and the window, the way a bubbling event travels.
  dispatchEvent(e) {
    if (!e.target) e.target = this;
    for (let node = this; node; node = node.parentNode || node.above) {
      e.currentTarget = node;
      for (const fn of (node.listeners[e.type] || []).slice()) fn.call(node, e);
      if (e.stopped || !e.bubbles) break;
    }
    return !e.defaultPrevented;
  }
}

// ───────────────────────── nodes ─────────────────────────

class Text {
  constructor(data, raw) {
    this.nodeType = 3;
    this.data = data;
    this.raw = !!raw;
    this.parentNode = null;
  }
  get textContent() {
    return this.data;
  }
}

const dashed = (k) => String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// element.style: properties kept in order and mirrored to the style attribute.
function makeStyle(el) {
  const props = new Map();
  const name = (k) => (String(k).startsWith('--') ? String(k) : dashed(k));
  const put = (k, v) => {
    if (v === '' || v == null) props.delete(k);
    else props.set(k, String(v));
    if (props.size) el.attrs.style = Array.from(props, (p) => p[0] + ': ' + p[1]).join('; ') + ';';
    else delete el.attrs.style;
  };
  const api = {
    setProperty: (k, v) => put(k, v),
    removeProperty: (k) => put(k, ''),
    getPropertyValue: (k) => props.get(k) || '',
  };
  return new Proxy(api, {
    get: (t, k) => (k in t ? t[k] : props.get(name(k)) || ''),
    set: (t, k, v) => {
      if (k === 'cssText') {
        props.clear();
        String(v).split(';').forEach((d) => {
          const i = d.indexOf(':');
          if (i > 0) put(d.slice(0, i).trim(), d.slice(i + 1).trim());
        });
      } else put(name(k), v);
      return true;
    },
  });
}

class Element extends Target {
  constructor(tag, doc) {
    super();
    this.nodeType = 1;
    this.localName = tag;
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = {};
    this.style = makeStyle(this);
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.measure = null; // set by the test: () => ({ left, top, width, height })
    this.dataset = new Proxy({}, {
      get: (t, k) => this.attrs['data-' + dashed(k)],
      set: (t, k, v) => {
        this.attrs['data-' + dashed(k)] = String(v);
        return true;
      },
      deleteProperty: (t, k) => delete this.attrs['data-' + dashed(k)],
    });
    const names = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: (c) => names().includes(c),
      add: (...cs) => {
        this.className = Array.from(new Set(names().concat(cs))).join(' ');
      },
      remove: (...cs) => {
        this.className = names().filter((c) => !cs.includes(c)).join(' ');
      },
      toggle: (c, on) => {
        const want = on === undefined ? !names().includes(c) : !!on;
        if (want) this.classList.add(c);
        else this.classList.remove(c);
        return want;
      },
    };
  }

  // attributes, and the properties that mirror them
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  hasAttribute(k) {
    return k in this.attrs;
  }
  flag(k, v) {
    if (v) this.attrs[k] = '';
    else delete this.attrs[k];
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = v; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(v) { this.flag('hidden', v); }
  get disabled() { return 'disabled' in this.attrs; }
  set disabled(v) { this.flag('disabled', v); }
  get checked() { return 'checked' in this.attrs; }
  set checked(v) { this.flag('checked', v); }
  get open() { return 'open' in this.attrs; }
  get tabIndex() { return Number(this.attrs.tabindex || 0); }
  set tabIndex(v) { this.attrs.tabindex = String(v); }
  get type() { return this.attrs.type || ''; }
  set type(v) { this.attrs.type = v; }
  get title() { return this.attrs.title || ''; }
  set title(v) { this.attrs.title = v; }
  get value() { return this.attrs.value || ''; }
  set value(v) { this.attrs.value = String(v); }
  get min() { return this.attrs.min; }
  set min(v) { this.attrs.min = String(v); }
  get max() { return this.attrs.max; }
  set max(v) { this.attrs.max = String(v); }
  get isContentEditable() { return false; }

  // the tree
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get lastElementChild() {
    const c = this.children;
    return c[c.length - 1] || null;
  }
  appendChild(n) {
    if (n.parentNode) n.remove();
    n.parentNode = this;
    this.childNodes.push(n);
    return n;
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this);
    this.parentNode = null;
  }
  contains(n) {
    for (; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join('');
  }
  set textContent(v) {
    this.childNodes.forEach((n) => {
      n.parentNode = null;
    });
    this.childNodes = [];
    if (v !== '' && v != null) this.appendChild(new Text(String(v)));
  }
  set innerHTML(html) {
    this.textContent = '';
    parseInto(this, String(html), this.ownerDocument);
  }
  get innerHTML() {
    return this.childNodes.map(serialize).join('');
  }
  get outerHTML() {
    return serialize(this);
  }
  insertAdjacentHTML(where, html) {
    if (where !== 'beforeend') throw new Error('insertAdjacentHTML: only "beforeend" is supported');
    parseInto(this, String(html), this.ownerDocument);
  }

  // selectors: tag, #id, .class and [attr] in any mix, with descendant spaces
  matches(selector) {
    return selector.split(',').some((s) => matchChain(this, s.trim().split(/\s+/)));
  }
  querySelectorAll(selector) {
    const out = [];
    walk(this, (n) => {
      if (n.matches(selector)) out.push(n);
    });
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  closest(selector) {
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }

  // behaviour
  focus() {
    this.ownerDocument.activeElement = this;
  }
  select() {}
  click() {
    this.dispatchEvent(new Event('click', { button: 0 }));
  }
  setPointerCapture() {}
  showModal() {
    this.attrs.open = '';
  }
  close() {
    if (!this.open) return;
    delete this.attrs.open;
    this.dispatchEvent(new Event('close', { bubbles: false }));
  }
  getContext() {
    // A canvas that swallows whatever is drawn on it. With `record` set on
    // the element it also keeps a list of the calls, each with the fill,
    // stroke, alpha and transform in force at the time, so a test can check
    // where things were drawn without anything being drawn.
    if (!this.ctx2d) {
      const canvas = this;
      this.ctx2d = new Proxy({ calls: [], tf: [1, 0, 0, 1, 0, 0] }, {
        get: (t, k) => (k in t ? t[k] : (...args) => {
          if (k === 'setTransform') t.tf = args;
          if (canvas.record) t.calls.push({ op: k, args: args, fill: t.fillStyle, stroke: t.strokeStyle, alpha: t.globalAlpha, tf: t.tf });
        }),
      });
    }
    return this.ctx2d;
  }
  get offsetWidth() {
    return 0;
  }
  get clientWidth() {
    return this.measure ? this.measure().width : 0;
  }
  get clientHeight() {
    return this.measure ? this.measure().height : 0;
  }
  getBoundingClientRect() {
    const b = this.measure ? this.measure() : { width: 0, height: 0 };
    const left = b.left || 0;
    const top = b.top || 0;
    return { left: left, top: top, width: b.width, height: b.height, right: left + b.width, bottom: top + b.height };
  }
}

function walk(node, fn) {
  for (const c of node.childNodes) {
    if (c.nodeType !== 1) continue;
    fn(c);
    walk(c, fn);
  }
}

function matchOne(el, part) {
  const re = /([#.]?[\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
  for (let m = re.exec(part); m; m = re.exec(part)) {
    if (m[2]) {
      if (!el.hasAttribute(m[2]) || (m[3] !== undefined && el.getAttribute(m[2]) !== m[3])) return false;
    } else if (m[1][0] === '#') {
      if (el.id !== m[1].slice(1)) return false;
    } else if (m[1][0] === '.') {
      if (!el.classList.contains(m[1].slice(1))) return false;
    } else if (el.localName !== m[1]) return false;
  }
  return true;
}

function matchChain(el, parts) {
  if (!matchOne(el, parts[parts.length - 1])) return false;
  if (parts.length === 1) return true;
  for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) if (matchChain(p, parts.slice(0, -1))) return true;
  return false;
}

function serialize(n) {
  if (n.nodeType === 3) return n.raw ? n.data : escape(n.data);
  let s = '<' + n.localName;
  for (const k in n.attrs) s += n.attrs[k] === '' ? ' ' + k : ' ' + k + '="' + escape(n.attrs[k]).replace(/"/g, '&quot;') + '"';
  if (VOID.has(n.localName) && !n.childNodes.length) return s + '>';
  return s + '>' + n.childNodes.map(serialize).join('') + '</' + n.localName + '>';
}

// A forgiving little HTML parser: enough for index.html and for the SVG
// fragments the page writes.
function parseInto(root, html, doc) {
  let i = 0;
  let cur = root;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      i = html.indexOf('-->', i) + 3;
    } else if (html.startsWith('<!', i)) {
      i = html.indexOf('>', i) + 1;
    } else if (html.startsWith('</', i)) {
      const end = html.indexOf('>', i);
      const tag = html.slice(i + 2, end).trim().toLowerCase();
      for (let p = cur; p && p !== root.parentNode; p = p.parentNode) {
        if (p.localName === tag) {
          cur = p.parentNode || root;
          break;
        }
      }
      i = end + 1;
    } else if (html[i] === '<' && /[a-zA-Z]/.test(html[i + 1] || '')) {
      const tag = /^[a-zA-Z][\w-]*/.exec(html.slice(i + 1, i + 40))[0].toLowerCase();
      const el = new Element(tag, doc);
      i += 1 + tag.length;
      for (;;) {
        while (/\s/.test(html[i])) i++;
        if (html[i] === '>' || html.startsWith('/>', i)) break;
        ATTR.lastIndex = i;
        const m = ATTR.exec(html);
        if (!m) throw new Error('cannot parse attribute at: ' + html.slice(i, i + 40));
        el.attrs[m[1]] = unescape(m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] || '');
        i += m[0].length;
      }
      const closed = html.startsWith('/>', i);
      i += closed ? 2 : 1;
      cur.appendChild(el);
      if (RAW.has(tag)) {
        const end = html.indexOf('</' + tag, i);
        el.appendChild(new Text(html.slice(i, end), true));
        i = html.indexOf('>', end) + 1;
      } else if (!closed && !VOID.has(tag)) cur = el;
    } else {
      let end = html.indexOf('<', i + 1);
      if (end < 0) end = html.length;
      const text = html.slice(i, end);
      if (text.trim()) cur.appendChild(new Text(unescape(text)));
      i = end;
    }
  }
}

function createDocument(html) {
  const doc = new Target();
  doc.activeElement = null;
  doc.hidden = false;
  doc.title = '';
  doc.hasFocus = () => true;
  doc.execCommand = () => false;
  doc.createElement = (tag) => new Element(tag.toLowerCase(), doc);
  doc.createTextNode = (text) => new Text(String(text));
  const holder = new Element('#document', doc);
  parseInto(holder, html, doc);
  const root = holder.children.find((c) => c.localName === 'html');
  root.parentNode = null;
  root.above = doc; // events carry on from <html> to the document
  doc.documentElement = root;
  doc.body = root.children.find((c) => c.localName === 'body');
  doc.querySelectorAll = (selector) => (root.matches(selector) ? [root] : []).concat(root.querySelectorAll(selector));
  doc.querySelector = (selector) => doc.querySelectorAll(selector)[0] || null;
  // Looked up constantly, so found once and remembered (ids never move).
  const byId = new Map();
  doc.getElementById = (id) => {
    if (!byId.has(id)) {
      walk(root, (n) => {
        if (n.attrs.id === id && !byId.has(id)) byId.set(id, n);
      });
    }
    return byId.get(id) || null;
  };
  return doc;
}

// ───────────────────────── the page ─────────────────────────

// Load index.html and run the three scripts against it.
// opt: { width, height: the window; coarse: a touch screen; hash; storage }
function openPage(opt) {
  opt = Object.assign({ width: 1024, height: 900, coarse: false, hash: '', storage: {} }, opt);
  const doc = createDocument(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
  const win = new Target();
  doc.above = win; // …and from the document to the window
  const store = new Map(Object.entries(opt.storage));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const location = { href: 'http://localhost/' + opt.hash, hash: opt.hash, protocol: 'http:' };
  const history = {
    replaceState: (state, title, hash) => {
      location.hash = hash;
      location.href = 'http://localhost/' + hash;
    },
  };
  const wide = opt.width >= 920;
  Object.assign(win, {
    document: doc, localStorage: localStorage, location: location, history: history, navigator: {},
    crypto: globalThis.crypto, isSecureContext: false, devicePixelRatio: 1,
    innerWidth: opt.width, innerHeight: opt.height,
    matchMedia: (query) => ({
      matches: query.includes('min-width: 920px') ? wide : query.includes('pointer: coarse') ? opt.coarse : query.includes('reduced-motion'),
    }),
  });

  // Layout, such as it is. The board sits at (origin.x, origin.y) in the
  // window; its sizes are read back from the styles the page has set.
  const $ = (id) => doc.getElementById(id);
  const origin = { x: 60, y: 140 };
  const px = (el, prop) => parseFloat(el.style.getPropertyValue(prop)) || 0;
  const column = doc.querySelector('.board-col');
  const frame = $('board-frame');
  const view = $('board-view');
  const zoomBox = $('board-zoom');
  const board = $('board');
  const viewSize = () => px(column, '--board-px') - 2 * px(frame, '--bw');
  const boardSize = () => (zoomBox.style.width ? parseFloat(zoomBox.style.width) : viewSize());
  // The page's widest, as the stylesheet has it: by view size, and wider still for a big board.
  const pageMax = () => {
    const app = $('app').classList;
    const size = app.contains('view-l') ? 2 : app.contains('view-m') ? 1 : 0;
    return (app.contains('is-roomy') ? [1400, 1670, 1920] : [1080, 1260, 1430])[size];
  };
  column.measure = () => ({ width: wide ? Math.min(pageMax(), opt.width) - 56 - 330 - 36 : opt.width - 28, height: 0 });
  frame.measure = () => ({ left: origin.x - px(frame, '--bw'), top: origin.y - px(frame, '--bw'), width: px(column, '--board-px'), height: px(column, '--board-px') });
  view.measure = () => ({ left: origin.x, top: origin.y, width: viewSize(), height: viewSize() });
  $('board-canvas').measure = view.measure; // the canvas fills the same window
  // The frame with a strip of column letters above it and another below.
  $('board-wrap').measure = () => ({ left: origin.x - px(frame, '--bw'), top: origin.y - px(frame, '--bw') - 18, width: px(column, '--board-px'), height: px(column, '--board-px') + 36 });
  // The page scrolls as far as a test says there is room for (room.x, room.y),
  // and takes the board with it.
  const room = { x: 0, y: 0 };
  win.scrollX = 0;
  win.scrollY = 0;
  win.scrollBy = (dx, dy) => {
    const x = Math.max(0, Math.min(room.x, win.scrollX + dx));
    const y = Math.max(0, Math.min(room.y, win.scrollY + dy));
    origin.x -= x - win.scrollX;
    origin.y -= y - win.scrollY;
    win.scrollX = x;
    win.scrollY = y;
  };
  // The view scrolls as far as the board overhangs it, and no further.
  const scroll = { left: 0, top: 0 };
  const within = (v) => Math.max(0, Math.min(Math.max(0, boardSize() - viewSize()), Math.floor(v)));
  Object.defineProperty(view, 'scrollLeft', { get: () => (scroll.left = within(scroll.left)), set: (v) => (scroll.left = within(v)) });
  Object.defineProperty(view, 'scrollTop', { get: () => (scroll.top = within(scroll.top)), set: (v) => (scroll.top = within(v)) });
  // The board's box follows the scroll, and any stretch applied to it.
  board.measure = () => {
    const m = /scale\(([\d.]+)\)/.exec(zoomBox.style.transform);
    const k = m ? Number(m[1]) : 1;
    const o = (zoomBox.style.transformOrigin || '0px 0px').split(' ').map(parseFloat);
    return {
      left: origin.x - view.scrollLeft + o[0] * (1 - k), top: origin.y - view.scrollTop + o[1] * (1 - k),
      width: boardSize() * k, height: boardSize() * k,
    };
  };

  const names = ['self', 'window', 'document', 'localStorage', 'navigator', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'Worker'];
  const values = [win, win, doc, localStorage, win.navigator, location, history, (fn) => setTimeout(() => fn(Date.now()), 0), clearTimeout, undefined];
  for (const file of ['js/engine.js', 'js/palette.js', 'js/app.js']) {
    new Function(...names, fs.readFileSync(path.join(ROOT, file), 'utf8'))(...values);
  }

  const page = {
    doc: doc, win: win, $: $, origin: origin, room: room, store: store, view: view, zoomBox: zoomBox, board: board, frame: frame,
    get game() {
      return win.Coronet.game;
    },
    get zoom() {
      return win.Coronet.zoom;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    // Wait for the puzzle (composed on a timer, there being no worker here).
    async ready() {
      for (let waited = 0; !(page.game && $('loading').hidden); waited += 20) {
        if (waited > 120000) throw new Error('the puzzle never arrived');
        await page.sleep(20);
      }
    },
    closeDialogs() {
      doc.querySelectorAll('dialog[open]').forEach((d) => d.close());
    },
    fire(el, type, init) {
      const e = new Event(type, init);
      el.dispatchEvent(e);
      return e;
    },
    key(key, el) {
      return page.fire(el || doc.body, 'keydown', { key: key });
    },
    // Where the middle of cell (r, c) is on screen right now.
    at(r, c) {
      const b = board.getBoundingClientRect();
      const N = page.game.N;
      return { clientX: b.left + ((c + 0.5) * b.width) / N, clientY: b.top + ((r + 0.5) * b.height) / N };
    },
    // Which cell (in fractions) is under the point (x, y) of the view.
    under(x, y) {
      const b = board.getBoundingClientRect();
      const N = page.game.N;
      return { r: ((origin.y + y - b.top) / b.height) * N, c: ((origin.x + x - b.left) / b.width) * N };
    },
    pointer(type, r, c, extra) {
      return page.fire(board, type, Object.assign({ pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true }, page.at(r, c), extra));
    },
    click(r, c, extra) {
      page.pointer('pointerdown', r, c, extra);
      page.pointer('pointerup', r, c, extra);
    },
    finger(type, id, point, primary) {
      return page.fire(board, type, Object.assign({ pointerId: id, pointerType: 'touch', button: 0, isPrimary: !!primary }, point));
    },
  };
  return page;
}

module.exports = { openPage: openPage, Event: Event };
