import { computeDiff, splitLines, buildPatch } from './diff.js';
import { normalizeHtml, htmlToText, looksLikeHtml } from './html.js';

const $ = s => document.querySelector(s);
const inA = $('#inA'), inB = $('#inB'), diffEl = $('#diff'), statsEl = $('#stats'), noteEl = $('#note');
const navPos = $('#navPos'), resBar = $('#resBar');

// ── storage (shared origin: every key is prefixed) ─────────────────────────
const P = 'diff-checker-';
const store = {
  get(k) { try { return localStorage.getItem(P + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(P + k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(P + k); } catch { /* ignore */ } },
};
const parseJson = s => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const SAVE_LIMIT = 1_000_000; // characters; keeps us well clear of the shared 5 MB quota

const DEFAULTS = { view: 'split', mode: 'words', context: '3', ws: false, case: false, blank: false, html: false, text: false };
const opts = { ...DEFAULTS, ...parseJson(store.get('opts')) };
const names = { a: '', b: '', ...parseJson(store.get('names')) };
let remember = store.get('remember') !== '0';

// ── theme ──────────────────────────────────────────────────────────────────
const themeBtn = $('#themeBtn');
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.theme || (darkMq.matches ? 'dark' : 'light')) === 'dark';
const THEME_COLOR = { light: '#f6f7f9', dark: '#0c0e13' };
function syncThemeBtn() {
  themeBtn.setAttribute('aria-label', isDark() ? 'Switch to light theme' : 'Switch to dark theme');
  // The status bar / browser chrome follows the visible theme, not just the system one.
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = isDark() ? THEME_COLOR.dark : THEME_COLOR.light;
}
themeBtn.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
  syncThemeBtn();
});
darkMq.addEventListener('change', syncThemeBtn);
syncThemeBtn();

// ── toast ──────────────────────────────────────────────────────────────────
const toastEl = $('#toast');
let toastTimer;
function toast(msg, action) {
  toastEl.textContent = '';
  const span = document.createElement('span');
  span.className = 'toast-msg';
  span.textContent = msg;
  toastEl.append(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.addEventListener('click', () => { action.run(); hideToast(); });
    toastEl.append(b);
  }
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 4000);
}
function hideToast() { clearTimeout(toastTimer); toastEl.classList.remove('show'); }

// ── inputs ─────────────────────────────────────────────────────────────────
const fmt = n => n.toLocaleString('en-US');
// Count characters as people do: an emoji is one, not two UTF-16 units.
function countChars(text) {
  let n = text.length;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) { const d = text.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdfff) { n--; i++; } }
  }
  return n;
}
function meta(text) {
  if (!text) return 'Empty';
  let lines = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++;
  if (text.endsWith('\n')) lines--;
  const chars = countChars(text);
  return `${fmt(lines)} line${lines === 1 ? '' : 's'} · ${fmt(chars)} character${chars === 1 ? '' : 's'}`;
}
function syncMeta() {
  $('#metaA').textContent = meta(inA.value);
  $('#metaB').textContent = meta(inB.value);
  $('#nameA').textContent = names.a;
  $('#nameB').textContent = names.b;
  $('#nameA').title = names.a;
  $('#nameB').title = names.b;
}

let saveTimer;
function saveInputs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!remember) return;
    if (inA.value.length + inB.value.length > SAVE_LIMIT) {
      store.del('a'); store.del('b');
      return;
    }
    store.set('a', inA.value);
    store.set('b', inB.value);
    store.set('names', JSON.stringify(names));
  }, 400);
}

function setTexts(a, b, na = '', nb = '') {
  inA.value = a;
  inB.value = b;
  names.a = na;
  names.b = nb;
  syncMeta();
  saveInputs();
  run();
}

let inputTimer;
for (const [el, side] of [[inA, 'a'], [inB, 'b']]) {
  el.addEventListener('input', () => {
    if (names[side] && !el.value) names[side] = '';
    syncMeta();
    saveInputs();
    clearTimeout(inputTimer);
    const big = inA.value.length + inB.value.length > 300_000;
    inputTimer = setTimeout(run, big ? 600 : 220);
  });
}

function snapshot() { return { a: inA.value, b: inB.value, na: names.a, nb: names.b }; }
function restore(s) { setTexts(s.a, s.b, s.na, s.nb); }

$('#swapBtn').addEventListener('click', () => {
  setTexts(inB.value, inA.value, names.b, names.a);
  toast('Swapped Original and Changed');
});
$('#clearBtn').addEventListener('click', () => {
  if (!inA.value && !inB.value) return;
  const s = snapshot();
  setTexts('', '');
  toast('Cleared both texts', { label: 'Undo', run: () => restore(s) });
});

const EXAMPLE_A = `Whey Protein Isolate
Our purest whey, filtered to remove most of the fat and lactose.
Each serving provides 25 g of protein and less than 1 g of sugar.
Mixes easily with water or milk.

Suggested use
Mix 30 g (1 scoop) with 250 ml of water.
Take after training or between meals.

Ingredients
Whey protein isolate (milk), cocoa powder, flavourings, sweetener: sucralose.
Allergens: contains milk. May contain traces of soy and egg.
`;
const EXAMPLE_B = `Whey Protein Isolate
Our purest whey, cross-flow filtered to remove almost all of the fat and lactose.
Each serving provides 27 g of protein and less than 1 g of sugar.
Mixes instantly with water, milk or plant drinks.

Suggested use
Mix 30 g (1 scoop) with 200–250 ml of water.
Take after training or between meals.

Allergens: contains milk. May contain traces of soy and egg.

Ingredients
Whey protein isolate (milk), cocoa powder, natural flavourings, sweetener: sucralose.
Store in a cool, dry place. 🧊
`;
function loadExample() {
  const s = snapshot();
  const hadText = s.a || s.b;
  if (opts.html) { opts.html = false; opts.text = false; syncControls(); saveOpts(); }
  setTexts(EXAMPLE_A, EXAMPLE_B, '', '');
  if (hadText) toast('Example loaded', { label: 'Undo', run: () => restore(s) });
}
$('#exampleBtn').addEventListener('click', loadExample);
$('#exampleBtn2').addEventListener('click', loadExample);

// Files: open buttons, and drag and drop onto either pane (two files fill both).
async function readFile(file) {
  if (file.size > 50 * 1024 * 1024) { toast(`${file.name} is too large (over 50 MB)`); return null; }
  const text = await file.text();
  if (text.slice(0, 4000).includes('\u0000')) { toast(`${file.name} doesn't look like a text file`); return null; }
  return text;
}
async function loadFiles(files, side) {
  const list = Array.from(files).slice(0, 2);
  if (!list.length) return;
  const texts = await Promise.all(list.map(readFile));
  if (list.length === 2 && texts[0] !== null && texts[1] !== null) {
    setTexts(texts[0], texts[1], list[0].name, list[1].name);
    return;
  }
  if (texts[0] === null) return;
  if (side === 'a') setTexts(texts[0], inB.value, list[0].name, names.b);
  else setTexts(inA.value, texts[0], names.a, list[0].name);
}
for (const side of ['a', 'b']) {
  const input = $(side === 'a' ? '#fileA' : '#fileB');
  input.addEventListener('change', () => { loadFiles(input.files, side); input.value = ''; });
}
const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
for (const pane of document.querySelectorAll('.pane')) {
  let depth = 0;
  pane.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; pane.classList.add('drag'); });
  pane.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  pane.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; pane.classList.remove('drag'); } });
  pane.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    pane.classList.remove('drag');
    loadFiles(e.dataTransfer.files, pane.dataset.side);
  });
}
// Dropping a file elsewhere must not navigate away from the app.
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); loadFiles(e.dataTransfer.files, 'a'); } });

// ── options ────────────────────────────────────────────────────────────────
const narrowMq = matchMedia('(max-width: 759px)');
const viewOf = () => (narrowMq.matches ? 'unified' : opts.view);
const CHECKS = { optWs: 'ws', optCase: 'case', optBlank: 'blank', optHtml: 'html', optText: 'text' };

function syncControls() {
  for (const r of document.querySelectorAll('input[name="view"]')) {
    r.checked = r.value === viewOf();
    r.disabled = narrowMq.matches && r.value === 'split';
  }
  document.querySelector('input[name="view"][value="split"]').parentElement.title =
    narrowMq.matches ? 'Side by side needs a wider screen' : '';
  for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === opts.mode;
  $('#context').value = opts.context;
  for (const [id, key] of Object.entries(CHECKS)) $('#' + id).checked = !!opts[key];
  $('#optText').disabled = !opts.html;
  $('#remember').checked = remember;
}
const saveOpts = () => store.set('opts', JSON.stringify(opts));

for (const r of document.querySelectorAll('input[name="view"]')) {
  r.addEventListener('change', () => { opts.view = r.value; saveOpts(); hideToast(); render(); });
}
for (const r of document.querySelectorAll('input[name="mode"]')) {
  r.addEventListener('change', () => { opts.mode = r.value; saveOpts(); run(); });
}
$('#context').addEventListener('change', e => { opts.context = e.target.value; saveOpts(); render(); });
for (const [id, key] of Object.entries(CHECKS)) {
  $('#' + id).addEventListener('change', e => {
    opts[key] = e.target.checked;
    syncControls();
    saveOpts();
    run();
  });
}
narrowMq.addEventListener('change', () => { syncControls(); render(); });
$('#htmlHintBtn').addEventListener('click', () => { opts.html = true; syncControls(); saveOpts(); run(); });

$('#remember').addEventListener('change', e => {
  remember = e.target.checked;
  store.set('remember', remember ? '1' : '0');
  if (remember) { saveInputs(); toast('Texts will be remembered on this device'); }
  else { forget(); toast('Texts will not be saved'); }
});
function forget() { store.del('a'); store.del('b'); store.del('names'); }
$('#forgetBtn').addEventListener('click', () => {
  const kept = ['a', 'b', 'names'].map(k => [k, store.get(k)]);
  forget();
  toast('Saved texts removed from this device', { label: 'Undo', run: () => { for (const [k, v] of kept) if (v !== null) store.set(k, v); } });
});

// ── diffing (in a worker) ──────────────────────────────────────────────────
let worker = null, busy = false, reqId = 0, req = null, model = null, busyTimer;

function startWorker() {
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = onResult;
    w.onerror = e => {
      e.preventDefault?.();
      if (worker !== w) return;
      console.warn('Diff worker failed; comparing on the main thread instead.');
      worker = false;
      busy = false;
      run();
    };
    return w;
  } catch {
    return false;
  }
}

const prepCache = { a: {}, b: {} };
function prep(side, raw) {
  if (!opts.html) return raw;
  const mk = opts.text ? 'text' : 'html';
  const c = prepCache[side];
  if (c.raw === raw && c.mk === mk) return c.out;
  const out = opts.text ? htmlToText(raw) : normalizeHtml(raw);
  prepCache[side] = { raw, mk, out };
  return out;
}

function run() {
  clearTimeout(inputTimer);
  const rawA = inA.value, rawB = inB.value;
  $('#htmlHint').hidden = opts.html || !(looksLikeHtml(rawA) && looksLikeHtml(rawB));
  if (!rawA && !rawB) { model = null; reqId++; showEmpty(); return; }
  const a = prep('a', rawA), b = prep('b', rawB);
  const o = { ignoreWhitespace: opts.ws, ignoreCase: opts.case, ignoreBlankLines: opts.blank, chars: opts.mode === 'chars' };
  const id = ++reqId;
  req = { id, a, b, rawSame: rawA === rawB, t: performance.now() };
  if (worker === null) worker = startWorker();
  if (worker) {
    if (busy) { worker.terminate(); worker = startWorker(); } // drop the stale job
  }
  if (worker) {
    busy = true;
    clearTimeout(busyTimer);
    busyTimer = setTimeout(() => diffEl.classList.add('busy'), 150);
    worker.postMessage({ id, a, b, opts: o });
  } else {
    onResult({ data: { id, res: computeDiff(a, b, o) } });
  }
}

function onResult(e) {
  const { id, res, error } = e.data;
  if (id !== reqId) return;
  busy = false;
  clearTimeout(busyTimer);
  diffEl.classList.remove('busy');
  if (error) { toast('Could not compare: ' + error); return; }
  model = { res, la: splitLines(req.a).lines, lb: splitLines(req.b).lines, rawSame: req.rawSame, ms: Math.round(performance.now() - req.t) };
  render();
}

// ── rendering ──────────────────────────────────────────────────────────────
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function codeHtml(text, segs, tag) {
  if (!segs) return esc(text);
  let h = '';
  for (let k = 0; k < segs.length; k++) {
    const t = segs[k];
    if (t) h += k & 1 ? `<${tag}>${esc(t)}</${tag}>` : esc(t);
  }
  return h;
}

function showEmpty() {
  statsEl.innerHTML = '';
  noteEl.hidden = true;
  diffEl.innerHTML = '';
  diffEl.append(emptyEl);
  changes = [];
  curIdx = -1;
  updateNav();
  setActions(false);
}
const emptyEl = $('#empty');

let changes = [];
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;

function render() {
  if (!model) { showEmpty(); return; }
  const { res, la, lb } = model;
  const s = res.stats;
  const unified = viewOf() === 'unified';

  // Stats
  const sim = s.similarity >= 1 ? '100' : (Math.floor(s.similarity * 1000) / 10).toFixed(1);
  statsEl.innerHTML = [
    `<span class="stat add" title="Lines added"><b>+${fmt(s.linesAdded)}</b> ${s.linesAdded === 1 ? 'line' : 'lines'}</span>`,
    `<span class="stat del" title="Lines removed"><b>−${fmt(s.linesRemoved)}</b> ${s.linesRemoved === 1 ? 'line' : 'lines'}</span>`,
    `<span class="stat add" title="Words added"><b>+${fmt(s.wordsAdded)}</b> ${s.wordsAdded === 1 ? 'word' : 'words'}</span>`,
    `<span class="stat del" title="Words removed"><b>−${fmt(s.wordsRemoved)}</b> ${s.wordsRemoved === 1 ? 'word' : 'words'}</span>`,
    s.moved ? `<span class="stat mov" title="Lines moved without changes"><b>${fmt(s.moved)}</b> moved</span>` : '',
    `<span class="stat" title="Share of words both texts have in common"><b>${sim}%</b> similar <span class="simbar" aria-hidden="true"><i style="width:${sim}%"></i></span></span>`,
    `<span class="stat" title="Time to compare">${plural(s.changes, 'change')} · ${fmt(model.ms)} ms</span>`,
  ].join('');

  // Note
  const notes = [];
  if (opts.html) notes.push(opts.text ? 'Comparing the visible text only (tags removed).' : 'Comparing normalized HTML: formatting, attribute order and entities are ignored.');
  if (!s.changes) {
    const ignored = !model.rawSame && (opts.ws || opts.case || opts.blank || opts.html);
    noteEl.className = 'note ok';
    noteEl.innerHTML = `<svg class="i sm"><use href="#i-check"/></svg><span><strong>No differences.</strong> ${model.rawSame ? 'The texts are identical.' : ignored ? 'The texts only differ in what the current options ignore.' : ''} ${notes.join(' ')}</span>`;
    noteEl.hidden = false;
  } else if (notes.length) {
    noteEl.className = 'note';
    noteEl.innerHTML = `<svg class="i sm"><use href="#i-code"/></svg><span>${notes.join(' ')}</span>`;
    noteEl.hidden = false;
  } else noteEl.hidden = true;

  // Table
  const digits = String(Math.max(res.nA, res.nB, 1)).length;
  const cols = unified
    ? '<col class="cn"><col class="cn"><col class="cm"><col>'
    : '<col class="cn"><col class="cm"><col><col class="cn"><col class="cm"><col>';
  const head = unified ? '' : `<thead><tr><th colspan="3">Original${names.a ? ' · ' + esc(names.a) : ''}</th><th colspan="3">Changed${names.b ? ' · ' + esc(names.b) : ''}</th></tr></thead>`;
  const ctx = opts.context === 'all' ? Infinity : Number(opts.context);
  const items = res.items;
  let h = '', n = 0;
  for (let i = 0; i < items.length;) {
    if (items[i].k === 1) { h += blockRows(items[i], n++, unified); i++; continue; }
    let j = i;
    while (j < items.length && items[j].k === 0) j++;
    const headN = i === 0 ? 0 : ctx, tailN = j === items.length ? 0 : ctx;
    if (j - i > headN + tailN + 1) {
      h += ctxRows(i, i + headN, unified) + foldRow(i + headN, j - tailN, unified) + ctxRows(j - tailN, j, unified);
    } else h += ctxRows(i, j, unified);
    i = j;
  }
  diffEl.innerHTML = `<table class="dt ${unified ? 'uni' : 'sbs'}" style="--lnw:${digits}ch"><caption class="sr-only">${unified ? 'Unified diff' : 'Side-by-side diff'}: removed lines are marked with a minus, added lines with a plus</caption><colgroup>${cols}</colgroup>${head}<tbody>${h}</tbody></table><div class="diff-end"></div>`;
  changes = Array.from(diffEl.querySelectorAll('tr[data-chg]'));
  curIdx = -1;
  updateNav();
  setActions(s.changes > 0);
}

function ctxRows(from, to, unified) {
  const { res, la, lb } = model;
  let h = '';
  for (let k = from; k < to; k++) {
    const { a, b } = res.items[k];
    const ign = a < 0 || b < 0 ? ' ign' : '';
    if (unified) {
      const text = b >= 0 ? lb[b] : la[a];
      h += `<tr class="${ign.trim()}"${a >= 0 ? ` data-a="${a}"` : ''}${b >= 0 ? ` data-b="${b}"` : ''}${ign ? ' title="Blank line ignored"' : ''}><td class="n" data-ln="${a >= 0 ? a + 1 : ''}"></td><td class="n" data-ln="${b >= 0 ? b + 1 : ''}"></td><td class="m"></td><td class="c">${esc(text)}</td></tr>`;
    } else {
      h += `<tr${a >= 0 ? ` data-a="${a}"` : ''}${b >= 0 ? ` data-b="${b}"` : ''}>${sideCells(a, la, ign.trim(), '', '')}${sideCells(b, lb, ign.trim(), '', '')}</tr>`;
    }
  }
  return h;
}

function sideCells(idx, lines, cls, mark, inner) {
  if (idx < 0) return '<td class="n e"></td><td class="m e"></td><td class="c e"></td>';
  const c = cls ? ` ${cls}` : '';
  return `<td class="n${c}" data-ln="${idx + 1}"></td><td class="m${c}" data-m="${mark}"></td><td class="c${c}">${inner || esc(lines[idx])}</td>`;
}

function foldRow(from, to, unified) {
  const n = to - from;
  return `<tr class="fold"><td colspan="${unified ? 4 : 6}"><button type="button" class="fold-btn" data-from="${from}" data-to="${to}"><svg class="i"><use href="#i-unfold"/></svg>Show ${plural(n, 'unchanged line')}</button></td></tr>`;
}

function blockRows(bl, n, unified) {
  const { res, la, lb } = model;
  const segA = new Map(), segB = new Map();
  for (const [i, j, sa, sb] of bl.pairs) { segA.set(i, sa); segB.set(j, sb); }
  const aEnd = bl.a0 + bl.an, bEnd = bl.b0 + bl.bn;

  const aSide = i => {
    if (res.ignA.has(i)) return { cls: 'ign', mark: '', html: esc(la[i]), title: 'Blank line ignored' };
    const mj = res.movedA.get(i);
    if (mj !== undefined) return { cls: 'del mov', mark: '−', html: esc(la[i]) + `<button type="button" class="mv" data-go="b${mj}" title="Jump to where this line moved">moved to ${mj + 1}</button>` };
    return { cls: 'del', mark: '−', html: segA.has(i) ? codeHtml(la[i], segA.get(i), 'del') : esc(la[i]) };
  };
  const bSide = j => {
    if (res.ignB.has(j)) return { cls: 'ign', mark: '', html: esc(lb[j]), title: 'Blank line ignored' };
    const mi = res.movedB.get(j);
    if (mi !== undefined) return { cls: 'add mov', mark: '+', html: esc(lb[j]) + `<button type="button" class="mv" data-go="a${mi}" title="Jump to where this line came from">moved from ${mi + 1}</button>` };
    return { cls: 'add', mark: '+', html: segB.has(j) ? codeHtml(lb[j], segB.get(j), 'ins') : esc(lb[j]) };
  };

  let h = '', first = true;
  const attrs = () => {
    const s = ` data-blk="${n}"${first ? ` data-chg="${n}"` : ''}`;
    first = false;
    return s;
  };
  if (unified) {
    for (let i = bl.a0; i < aEnd; i++) {
      const x = aSide(i);
      h += `<tr class="${x.cls}" data-a="${i}"${attrs()}${x.title ? ` title="${x.title}"` : ''}><td class="n" data-ln="${i + 1}"></td><td class="n"></td><td class="m" data-m="${x.mark}"></td><td class="c">${x.html}</td></tr>`;
    }
    for (let j = bl.b0; j < bEnd; j++) {
      const x = bSide(j);
      h += `<tr class="${x.cls}" data-b="${j}"${attrs()}${x.title ? ` title="${x.title}"` : ''}><td class="n"></td><td class="n" data-ln="${j + 1}"></td><td class="m" data-m="${x.mark}"></td><td class="c">${x.html}</td></tr>`;
    }
    return h;
  }
  // Side by side: paired lines share a row; the lines between pairs are zipped.
  const rows = [];
  const zip = (i0, i1, j0, j1) => {
    for (let k = 0; k < Math.max(i1 - i0, j1 - j0); k++) rows.push([i0 + k < i1 ? i0 + k : -1, j0 + k < j1 ? j0 + k : -1]);
  };
  let i = bl.a0, j = bl.b0;
  for (const [pi, pj] of bl.pairs) { zip(i, pi, j, pj); rows.push([pi, pj]); i = pi + 1; j = pj + 1; }
  zip(i, aEnd, j, bEnd);
  for (const [ri, rj] of rows) {
    const x = ri >= 0 ? aSide(ri) : null, y = rj >= 0 ? bSide(rj) : null;
    h += `<tr${ri >= 0 ? ` data-a="${ri}"` : ''}${rj >= 0 ? ` data-b="${rj}"` : ''}${attrs()}>` +
      sideCells(ri, la, x?.cls, x?.mark, x?.html) + sideCells(rj, lb, y?.cls, y?.mark, y?.html) + '</tr>';
  }
  return h;
}

diffEl.addEventListener('click', e => {
  const fold = e.target.closest('.fold-btn');
  if (fold && model) {
    const tr = fold.closest('tr');
    tr.insertAdjacentHTML('afterend', ctxRows(+fold.dataset.from, +fold.dataset.to, viewOf() === 'unified'));
    tr.remove();
    return;
  }
  const mv = e.target.closest('.mv');
  if (mv) {
    const side = mv.dataset.go[0], idx = mv.dataset.go.slice(1);
    const row = diffEl.querySelector(`tr[data-${side}="${idx}"]`);
    if (row) { scrollToRow(row); flash([row]); }
  }
});

// ── navigation between changes ─────────────────────────────────────────────
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const barH = () => resBar.getBoundingClientRect().height;
let navTargetY = -1, navLock = 0;
function scrollToRow(row) {
  const top = window.scrollY + row.getBoundingClientRect().top - barH() - 10;
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  navTargetY = Math.min(Math.max(0, top), max);
  navLock = performance.now() + 1500; // ignore the scroll events of our own smooth scroll
  window.scrollTo({ top: navTargetY, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}
function flash(rows) {
  for (const r of rows) {
    r.classList.add('hit');
    setTimeout(() => r.classList.remove('hit'), 900);
  }
}
// Index of the first change whose top is below `y` (binary search: rows are in order).
function firstBelow(y) {
  let lo = 0, hi = changes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (changes[mid].getBoundingClientRect().top > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
const line = () => barH() + 20;
// Which change is "current". It is set by the buttons (so Next keeps moving even when the page
// can't scroll any further) and only recomputed from the scroll position when the user scrolls.
let curIdx = -1;
function go(dir) {
  if (!changes.length) return;
  let target;
  if (curIdx < 0) target = dir > 0 ? Math.max(0, firstBelow(line())) : firstBelow(line()) - 1;
  else if (dir > 0) target = curIdx + 1;
  else target = changes[curIdx].getBoundingClientRect().top < barH() - 4 ? curIdx : curIdx - 1;
  if (target >= changes.length) target = 0;
  if (target < 0) target = changes.length - 1;
  curIdx = target;
  const row = changes[target];
  scrollToRow(row);
  flash(diffEl.querySelectorAll(`tr[data-blk="${row.dataset.blk}"]`));
  updateNav();
}
function markCurrent() {
  for (const r of diffEl.querySelectorAll('tr.cur')) r.classList.remove('cur');
  if (curIdx >= 0 && changes[curIdx]) for (const r of diffEl.querySelectorAll(`tr[data-blk="${changes[curIdx].dataset.blk}"]`)) r.classList.add('cur');
}
const jumpBtn = $('#jumpBtn'), resultEl = $('.result');
function updateJump() {
  const show = changes.length > 0 && narrowMq.matches && resultEl.getBoundingClientRect().top > window.innerHeight - 90;
  jumpBtn.hidden = !show;
  if (show) $('#jumpTxt').textContent = `See ${plural(changes.length, 'change')}`;
}
jumpBtn.addEventListener('click', () => {
  window.scrollTo({ top: window.scrollY + resultEl.getBoundingClientRect().top - 8, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
});
function updateNav() {
  const total = changes.length;
  $('#prevBtn').disabled = $('#nextBtn').disabled = !total;
  updateJump();
  if (!total) { navPos.textContent = model ? 'No changes' : 'Nothing to compare'; markCurrent(); return; }
  const ours = performance.now() < navLock || Math.abs(window.scrollY - navTargetY) < 2;
  if (!ours) curIdx = firstBelow(line()) - 1;
  navPos.textContent = curIdx >= 0 ? `Change ${fmt(curIdx + 1)} of ${fmt(total)}` : plural(total, 'change');
  markCurrent();
}
let navRaf = 0;
window.addEventListener('scroll', () => {
  if (navRaf) return;
  navRaf = requestAnimationFrame(() => { navRaf = 0; updateNav(); });
}, { passive: true });
window.addEventListener('resize', updateJump);
narrowMq.addEventListener('change', updateJump);
$('#prevBtn').addEventListener('click', () => go(-1));
$('#nextBtn').addEventListener('click', () => go(1));
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('textarea, input, select, [contenteditable]')) return;
  if (e.key === 'n' || e.key === 'j') { e.preventDefault(); go(1); }
  else if (e.key === 'p' || e.key === 'k') { e.preventDefault(); go(-1); }
});

// ── export ─────────────────────────────────────────────────────────────────
function setActions(on) { $('#copyBtn').disabled = $('#patchBtn').disabled = !on; }
function patchText() {
  if (!model) return '';
  const nameA = names.a || 'original.txt', nameB = names.b || 'changed.txt';
  return buildPatch(model.res, model.la, model.lb, { nameA, nameB, context: 3 });
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
$('#copyBtn').addEventListener('click', async () => {
  const p = patchText();
  if (!p) { toast('No differences to copy'); return; }
  toast((await copyText(p)) ? 'Unified diff copied' : 'Could not copy');
});
const shareBtn = $('#shareBtn');
const patchFile = p => {
  const base = (names.a || 'changes').replace(/\.[^.]+$/, '') || 'changes';
  return new File([p], `${base}.patch`, { type: 'text/plain' });
};
try { shareBtn.hidden = !(navigator.canShare && navigator.canShare({ files: [patchFile('x')] })); } catch { shareBtn.hidden = true; }
shareBtn.addEventListener('click', async () => {
  const p = patchText();
  if (!p) { toast('No differences to share'); return; }
  try { await navigator.share({ files: [patchFile(p)], title: 'Patch' }); }
  catch (e) { if (e && e.name !== 'AbortError') toast('Could not share'); }
});
$('#patchBtn').addEventListener('click', () => {
  const p = patchText();
  if (!p) { toast('No differences to export'); return; }
  const base = (names.a || 'changes').replace(/\.[^.]+$/, '') || 'changes';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([p], { type: 'text/x-diff' }));
  a.download = `${base}.patch`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ── start ──────────────────────────────────────────────────────────────────
syncControls();
if (remember) {
  inA.value = store.get('a') || '';
  inB.value = store.get('b') || '';
} else names.a = names.b = '';
syncMeta();
run();

// Ask the browser to keep this app's saved data (only when installed, to avoid a prompt on first visit).
(async () => {
  try {
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    if (installed && navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (_) {}
})();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
}
