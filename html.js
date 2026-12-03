// HTML mode: turn markup into a canonical, pretty-printed form (or into its
// visible text) so a diff shows content and attribute changes, not formatting.
// Parsing uses an inert <template> / DOMParser document: nothing loads or runs.

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const INLINE = new Set(('a abbr b bdi bdo br cite code data del dfn em font i img ins kbd label mark q s samp ' +
  'small span strong sub sup time u var wbr').split(' '));
const BOOL = new Set(('allowfullscreen async autofocus autoplay checked controls default defer disabled ' +
  'formnovalidate hidden inert itemscope loop multiple muted nomodule novalidate open playsinline readonly ' +
  'required reversed selected').split(' '));
const NO_TEXT = new Set('script style noscript template head title meta link'.split(' '));
const WS = /[ \t\n\r\f]+/g; // ASCII whitespace only: a no-break space is content

const escText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/ /g, '&nbsp;').replace(/­/g, '&shy;').replace(/​/g, '&#8203;');
const escAttr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');
const pad = d => '  '.repeat(d);

export function looksLikeHtml(s) {
  return /<[a-z][a-z0-9-]*(\s[^>]*)?>/i.test(s) && /<\/[a-z][a-z0-9-]*\s*>/i.test(s);
}

function parse(src) {
  if (/^\s*(<!--[\s\S]*?-->\s*)*<(!doctype|html[\s>]|head[\s>]|body[\s>])/i.test(src)) {
    const doc = new DOMParser().parseFromString(src, 'text/html');
    return { doctype: !!doc.doctype, nodes: [doc.documentElement] };
  }
  const t = document.createElement('template');
  t.innerHTML = src;
  return { doctype: false, nodes: Array.from(t.content.childNodes) };
}

// Split a style attribute on semicolons that are not inside quotes or brackets
// (so data: URLs survive).
function splitDecls(v) {
  const out = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && !depth) { out.push(v.slice(start, i)); start = i + 1; }
  }
  out.push(v.slice(start));
  return out;
}

function attrValue(name, v) {
  v = v.replace(WS, ' ').trim();
  if (name === 'class') return v.split(' ').filter(Boolean).sort().join(' ');
  if (name === 'style') {
    return splitDecls(v).map(d => {
      const k = d.indexOf(':');
      return k < 0 ? d.trim() : `${d.slice(0, k).trim().toLowerCase()}: ${d.slice(k + 1).trim()}`;
    }).filter(Boolean).join('; ');
  }
  return v;
}

function openTag(el) {
  const attrs = Array.from(el.attributes).map(a => [a.name.toLowerCase(), a.value]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  let h = '<' + el.localName;
  for (const [name, value] of attrs) {
    const v = attrValue(name, value);
    h += BOOL.has(name) && (v === '' || v.toLowerCase() === name) ? ` ${name}` : ` ${name}="${escAttr(v)}"`;
  }
  return h + '>';
}

const kidsOf = el => (el.localName === 'template' ? el.content.childNodes : el.childNodes);
const inlineCache = new WeakMap();
function isInline(n) {
  if (n.nodeType === 3 || n.nodeType === 8) return true;
  if (n.nodeType !== 1) return true;
  let r = inlineCache.get(n);
  if (r === undefined) {
    r = INLINE.has(n.localName) && Array.from(n.childNodes).every(isInline);
    inlineCache.set(n, r);
  }
  return r;
}

function inlineHtml(n) {
  if (n.nodeType === 3) return escText(n.data);
  if (n.nodeType === 8) return `<!-- ${n.data.replace(WS, ' ').trim()} -->`;
  if (n.nodeType !== 1) return '';
  if (VOID.has(n.localName)) return openTag(n);
  let h = openTag(n);
  for (const c of n.childNodes) h += inlineHtml(c);
  return h + `</${n.localName}>`;
}

function emitChildren(children, depth, out) {
  let run = '';
  const flush = () => {
    const t = run.replace(WS, ' ').trim();
    if (t) out.push(pad(depth) + t);
    run = '';
  };
  for (const n of children) {
    if (n.nodeType === 8) { flush(); out.push(pad(depth) + inlineHtml(n)); }
    else if (isInline(n)) run += inlineHtml(n);
    else { flush(); emitElement(n, depth, out); }
  }
  flush();
}

function emitElement(el, depth, out) {
  const tag = el.localName, p = pad(depth), open = openTag(el), close = `</${tag}>`;
  if (VOID.has(tag)) { out.push(p + open); return; }
  if (tag === 'pre' || tag === 'textarea') { out.push(p + open + el.innerHTML + close); return; }
  if (tag === 'script' || tag === 'style') {
    const lines = el.textContent.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length <= 1) out.push(p + open + (lines[0] || '') + close);
    else { out.push(p + open); for (const l of lines) out.push(pad(depth + 1) + l); out.push(p + close); }
    return;
  }
  const kids = Array.from(kidsOf(el));
  if (kids.every(isInline)) {
    let inner = '';
    for (const k of kids) inner += inlineHtml(k);
    out.push(p + open + inner.replace(WS, ' ').trim() + close);
    return;
  }
  out.push(p + open);
  emitChildren(kids, depth + 1, out);
  out.push(p + close);
}

/** Pretty-print HTML canonically: one block per line, sorted attributes, tidy whitespace. */
export function normalizeHtml(src) {
  if (!src.trim()) return '';
  const { doctype, nodes } = parse(src);
  const out = doctype ? ['<!doctype html>'] : [];
  emitChildren(nodes, 0, out);
  return out.join('\n');
}

/** The text a reader would see: one line per block, tags and hidden content removed. */
export function htmlToText(src) {
  if (!src.trim()) return '';
  const { nodes } = parse(src);
  const lines = [];
  let cur = '';
  const flush = () => {
    const t = cur.replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
    cur = '';
  };
  const walk = n => {
    if (n.nodeType === 3) { cur += n.data; return; }
    if (n.nodeType !== 1) return;
    const tag = n.localName;
    if (NO_TEXT.has(tag)) return;
    if (tag === 'br') { flush(); return; }
    const block = !INLINE.has(tag);
    if (block) flush();
    for (const c of n.childNodes) walk(c);
    if (block) flush();
  };
  nodes.forEach(walk);
  flush();
  return lines.join('\n');
}
