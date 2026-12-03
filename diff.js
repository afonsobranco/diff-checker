// Diff engine for Diff Checker. Pure functions with no DOM access, so the same
// module runs in the Web Worker, on the main thread as a fallback, and in Node tests.
//
// Lines are compared with Myers' O(ND) algorithm in its linear-space form (the
// "middle snake" bisection), after interning each line to an integer id. Changed
// lines are then paired up by similarity and diffed again, word by word or
// character by character, for the inline highlights.

export const EQ = 0, DEL = 1, INS = 2;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Split text into lines. `eol` says whether the text ends with a line break. */
export function splitLines(text) {
  if (!text) return { lines: [], eol: false };
  const t = text.indexOf('\r') === -1 ? text : text.replace(/\r\n?/g, '\n');
  const eol = t.endsWith('\n');
  return { lines: (eol ? t.slice(0, -1) : t).split('\n'), eol };
}

/**
 * Myers diff of two integer sequences. Returns a flat op list
 * [type, count, type, count, …] where, inside every change, deletions come
 * before insertions. Past `deadline` (a performance.now() time) the remaining
 * sub-problems are reported as plain delete + insert, so it always finishes.
 */
export function myers(a, b, deadline = Infinity) {
  const raw = [];
  const push = (t, n) => {
    if (n <= 0) return;
    const L = raw.length;
    if (L && raw[L - 2] === t) raw[L - 1] += n;
    else raw.push(t, n);
  };

  function bisect(aLo, aHi, bLo, bHi) {
    const N = aHi - aLo, M = bHi - bLo;
    const max = (N + M + 1) >> 1;
    const off = max, len = 2 * max + 2;
    const v1 = new Int32Array(len).fill(-1), v2 = new Int32Array(len).fill(-1);
    v1[off + 1] = 0;
    v2[off + 1] = 0;
    const delta = N - M, front = (delta & 1) !== 0;
    let k1s = 0, k1e = 0, k2s = 0, k2e = 0;
    for (let d = 0; d < max; d++) {
      if ((d & 15) === 15 && now() > deadline) return null;
      for (let k1 = -d + k1s; k1 <= d - k1e; k1 += 2) {
        const o1 = off + k1;
        let x1 = k1 === -d || (k1 !== d && v1[o1 - 1] < v1[o1 + 1]) ? v1[o1 + 1] : v1[o1 - 1] + 1;
        let y1 = x1 - k1;
        while (x1 < N && y1 < M && a[aLo + x1] === b[bLo + y1]) { x1++; y1++; }
        v1[o1] = x1;
        if (x1 > N) k1e += 2;
        else if (y1 > M) k1s += 2;
        else if (front) {
          const o2 = off + delta - k1;
          if (o2 >= 0 && o2 < len && v2[o2] !== -1 && x1 >= N - v2[o2]) return [x1, y1];
        }
      }
      for (let k2 = -d + k2s; k2 <= d - k2e; k2 += 2) {
        const o2 = off + k2;
        let x2 = k2 === -d || (k2 !== d && v2[o2 - 1] < v2[o2 + 1]) ? v2[o2 + 1] : v2[o2 - 1] + 1;
        let y2 = x2 - k2;
        while (x2 < N && y2 < M && a[aHi - 1 - x2] === b[bHi - 1 - y2]) { x2++; y2++; }
        v2[o2] = x2;
        if (x2 > N) k2e += 2;
        else if (y2 > M) k2s += 2;
        else if (!front) {
          const o1 = off + delta - k2;
          if (o1 >= 0 && o1 < len && v1[o1] !== -1) {
            const x1 = v1[o1], y1 = off + x1 - o1;
            if (x1 >= N - x2) return [x1, y1];
          }
        }
      }
    }
    return null;
  }

  function rec(aLo, aHi, bLo, bHi) {
    let p = 0;
    while (aLo + p < aHi && bLo + p < bHi && a[aLo + p] === b[bLo + p]) p++;
    push(EQ, p);
    aLo += p; bLo += p;
    let s = 0;
    while (aHi - s > aLo && bHi - s > bLo && a[aHi - 1 - s] === b[bHi - 1 - s]) s++;
    aHi -= s; bHi -= s;
    if (aLo === aHi) push(INS, bHi - bLo);
    else if (bLo === bHi) push(DEL, aHi - aLo);
    else {
      const mid = bisect(aLo, aHi, bLo, bHi);
      const N = aHi - aLo, M = bHi - bLo;
      if (!mid || (mid[0] <= 0 && mid[1] <= 0) || (mid[0] >= N && mid[1] >= M)) {
        push(DEL, N);
        push(INS, M);
      } else {
        rec(aLo, aLo + mid[0], bLo, bLo + mid[1]);
        rec(aLo + mid[0], aHi, bLo + mid[1], bHi);
      }
    }
    push(EQ, s);
  }

  rec(0, a.length, 0, b.length);
  return tidy(raw);
}

/** Merge runs so each change is one DEL (if any) followed by one INS (if any). */
function tidy(ops) {
  const out = [];
  let d = 0, i = 0;
  const flush = () => {
    if (d) out.push(DEL, d);
    if (i) out.push(INS, i);
    d = i = 0;
  };
  for (let p = 0; p < ops.length; p += 2) {
    const t = ops[p], n = ops[p + 1];
    if (t === EQ) {
      flush();
      const L = out.length;
      if (L && out[L - 2] === EQ) out[L - 1] += n;
      else out.push(EQ, n);
    } else if (t === DEL) d += n;
    else i += n;
  }
  flush();
  return out;
}

function intern(seq, keyOf, map) {
  const out = new Int32Array(seq.length);
  for (let i = 0; i < seq.length; i++) {
    const k = keyOf(seq[i]);
    let id = map.get(k);
    if (id === undefined) { id = map.size; map.set(k, id); }
    out[i] = id;
  }
  return out;
}

// ── tokens ──────────────────────────────────────────────────────────────────

// Words (letters, marks, digits), runs of spaces, whole emoji (with skin tones,
// ZWJ sequences and flags), and any other single code point.
const TOKEN_RE = /[\p{L}\p{M}\p{N}_]+|\s+|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|⃣|\p{Emoji_Modifier}|‍\p{Extended_Pictographic}️?)*|[\s\S]/gu;
const WORD_RE = /[\p{L}\p{M}\p{N}_]+/gu;
const IS_WORD = /^[\p{L}\p{M}\p{N}_]/u;
const IS_SPACE = /^\s+$/;
const BLANK = /^\s*$/;

export const countWords = s => {
  if (!s) return 0;
  WORD_RE.lastIndex = 0;
  let n = 0;
  while (WORD_RE.exec(s)) n++;
  return n;
};

let graphemeSeg = null;
try { graphemeSeg = new Intl.Segmenter(undefined, { granularity: 'grapheme' }); } catch { /* old engine */ }
function graphemes(s) {
  if (!graphemeSeg) return Array.from(s);
  const out = [];
  for (const g of graphemeSeg.segment(s)) out.push(g.segment);
  return out;
}

export function lineKey(line, o) {
  let k = line;
  if (o.ignoreWhitespace) k = k.replace(/\s+/g, ' ').trim();
  if (o.ignoreCase) k = k.toLowerCase();
  return k;
}

// Append text to an alternating segment list: even indexes are unchanged text,
// odd indexes are changed text.
function seg(arr, changed, text) {
  if (!text) return;
  const f = changed ? 1 : 0;
  const last = arr.length - 1;
  if (last >= 0 && (last & 1) === f) arr[last] += text;
  else {
    if (last < 0 && f === 1) arr.push('');
    arr.push(text);
  }
}

/**
 * Diff two lines inline. Returns the segments for each side plus word counts:
 * `common` words that are unchanged (used for the similarity score).
 */
export function inlineDiff(sa, sb, o, chars, deadline) {
  const ta = chars ? graphemes(sa) : sa.match(TOKEN_RE) || [];
  const tb = chars ? graphemes(sb) : sb.match(TOKEN_RE) || [];
  const keyOf = t => {
    if (o.ignoreWhitespace && IS_SPACE.test(t)) return ' ';
    return o.ignoreCase ? t.toLowerCase() : t;
  };
  const map = new Map();
  let ops = myers(intern(ta, keyOf, map), intern(tb, keyOf, map), deadline);

  // Word mode: a lone run of spaces between two changes reads better as part of
  // one bigger change than as a sliver of "unchanged" text.
  if (!chars && ops.length > 4) {
    const out = [];
    let pa = 0;
    for (let p = 0; p < ops.length; p += 2) {
      const t = ops[p], n = ops[p + 1];
      if (t === EQ && p > 0 && p + 2 < ops.length) {
        let allSpace = true;
        for (let k = pa; k < pa + n && allSpace; k++) allSpace = IS_SPACE.test(ta[k]);
        if (allSpace) { out.push(DEL, n, INS, n); pa += n; continue; }
      }
      out.push(t, n);
      if (t !== INS) pa += n;
    }
    ops = tidy(out);
  }

  const segA = [], segB = [];
  let pa = 0, pb = 0, common = 0;
  const hide = t => o.ignoreWhitespace && IS_SPACE.test(t);
  for (let p = 0; p < ops.length; p += 2) {
    const t = ops[p], n = ops[p + 1];
    if (t === EQ) {
      for (let k = 0; k < n; k++) {
        const x = ta[pa + k];
        if (!chars && IS_WORD.test(x)) common++;
        seg(segA, false, x);
        seg(segB, false, tb[pb + k]);
      }
      pa += n; pb += n;
    } else if (t === DEL) {
      for (let k = 0; k < n; k++) { const x = ta[pa + k]; seg(segA, !hide(x), x); }
      pa += n;
    } else {
      for (let k = 0; k < n; k++) { const x = tb[pb + k]; seg(segB, !hide(x), x); }
      pb += n;
    }
  }
  return { segA, segB, common };
}

// ── pairing changed lines ───────────────────────────────────────────────────

function bigrams(s) {
  s = s.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 400);
  const n = Math.max(0, s.length - 1);
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = (s.charCodeAt(i) << 16) | s.charCodeAt(i + 1);
  out.sort();
  return { s, g: out };
}

function dice(x, y) {
  if (x.s === y.s) return 1;
  const a = x.g, b = y.g;
  if (!a.length || !b.length) return 0;
  let i = 0, j = 0, c = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { c++; i++; j++; }
    else if (a[i] < b[j]) i++;
    else j++;
  }
  return (2 * c) / (a.length + b.length);
}

const PAIR_MIN = 0.4;

/** Pair deleted with inserted lines (monotonic), maximising total similarity. */
function align(ca, cb, la, lb) {
  const n = ca.length, m = cb.length;
  if (!n || !m) return [];
  const pairs = [];
  if (n * m > 40000) {
    // Big blocks: pair in order, only where lines are alike.
    for (let k = 0; k < Math.min(n, m); k++) {
      if (dice(bigrams(la[ca[k]]), bigrams(lb[cb[k]])) >= PAIR_MIN) pairs.push([ca[k], cb[k]]);
    }
    return pairs;
  }
  const ga = ca.map(i => bigrams(la[i])), gb = cb.map(j => bigrams(lb[j]));
  const W = m + 1;
  const S = new Float64Array((n + 1) * W);
  const sim = new Float64Array(n * m);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = dice(ga[i - 1], gb[j - 1]);
      sim[(i - 1) * m + (j - 1)] = s;
      let best = Math.max(S[(i - 1) * W + j], S[i * W + j - 1]);
      if (s >= PAIR_MIN) best = Math.max(best, S[(i - 1) * W + j - 1] + s);
      S[i * W + j] = best;
    }
  }
  let i = n, j = m;
  while (i > 0 && j > 0) {
    const s = sim[(i - 1) * m + (j - 1)];
    if (s >= PAIR_MIN && S[i * W + j] === S[(i - 1) * W + j - 1] + s) { pairs.push([ca[i - 1], cb[j - 1]]); i--; j--; }
    else if (S[i * W + j] === S[(i - 1) * W + j]) i--;
    else j--;
  }
  return pairs.reverse();
}

// ── main entry ──────────────────────────────────────────────────────────────

/**
 * Compare two texts. Options: ignoreWhitespace, ignoreCase, ignoreBlankLines,
 * chars (character-level inline highlights instead of words).
 *
 * Result `items`, in order:
 *   { k: 0, a, b }                    unchanged line (a or b may be -1 for an ignored blank line)
 *   { k: 1, a0, an, b0, bn, pairs }   a change: lines a0..a0+an-1 removed, b0..b0+bn-1 added;
 *                                     pairs = [[a, b, segA, segB], …] edited lines with inline segments
 */
export function computeDiff(aText, bText, o = {}) {
  const t0 = now();
  const A = splitLines(aText), B = splitLines(bText);
  const la = A.lines, lb = B.lines;
  const keyOf = l => lineKey(l, o);
  const map = new Map();
  const ka = intern(la, keyOf, map), kb = intern(lb, keyOf, map);
  const ops = myers(ka, kb, t0 + 6000);

  const isBlankA = i => o.ignoreBlankLines && BLANK.test(la[i]);
  const isBlankB = j => o.ignoreBlankLines && BLANK.test(lb[j]);
  const ignA = new Set(), ignB = new Set();
  const items = [], blocks = [];
  let pa = 0, pb = 0, eqLines = 0;

  for (let p = 0; p < ops.length; p += 2) {
    const t = ops[p], n = ops[p + 1];
    if (t === EQ) {
      for (let k = 0; k < n; k++) items.push({ k: 0, a: pa++, b: pb++ });
      eqLines += n;
      continue;
    }
    let dn = 0, inn = 0;
    if (t === DEL) {
      dn = n;
      if (ops[p + 2] === INS) { inn = ops[p + 3]; p += 2; }
    } else inn = n;
    const a0 = pa, b0 = pb;
    pa += dn; pb += inn;
    let allBlank = o.ignoreBlankLines;
    for (let i = a0; i < pa && allBlank; i++) allBlank = isBlankA(i);
    for (let j = b0; j < pb && allBlank; j++) allBlank = isBlankB(j);
    if (allBlank) {
      // Only blank lines changed here: show them as context.
      for (let k = 0; k < Math.max(dn, inn); k++) items.push({ k: 0, a: k < dn ? a0 + k : -1, b: k < inn ? b0 + k : -1 });
      continue;
    }
    for (let i = a0; i < pa; i++) if (isBlankA(i)) ignA.add(i);
    for (let j = b0; j < pb; j++) if (isBlankB(j)) ignB.add(j);
    const bl = { k: 1, a0, an: dn, b0, bn: inn, pairs: [] };
    items.push(bl);
    blocks.push(bl);
  }

  // Moved lines: a removed line that reappears, unchanged, as an added line
  // somewhere else. Short lines only count when they move together with a neighbour.
  const movedA = new Map(), movedB = new Map();
  if (blocks.length > 0) {
    const pool = new Map();
    for (const bl of blocks) {
      for (let j = bl.b0; j < bl.b0 + bl.bn; j++) {
        if (ignB.has(j)) continue;
        const q = pool.get(kb[j]);
        if (q) q.list.push(j);
        else pool.set(kb[j], { list: [j], p: 0 });
      }
    }
    const cand = new Map();
    for (const bl of blocks) {
      for (let i = bl.a0; i < bl.a0 + bl.an; i++) {
        if (ignA.has(i)) continue;
        const q = pool.get(ka[i]);
        if (q && q.p < q.list.length) cand.set(i, q.list[q.p++]);
      }
    }
    for (const [i, j] of cand) {
      if (la[i].trim().length >= 10 || cand.get(i - 1) === j - 1 || cand.get(i + 1) === j + 1) {
        movedA.set(i, j);
        movedB.set(j, i);
      }
    }
  }

  // Pair edited lines inside each change and diff them inline.
  const inlineEnd = t0 + 2500;
  let common = 0, linesAdded = 0, linesRemoved = 0;
  for (const bl of blocks) {
    const ca = [], cb = [];
    for (let i = bl.a0; i < bl.a0 + bl.an; i++) if (!ignA.has(i) && !movedA.has(i)) ca.push(i);
    for (let j = bl.b0; j < bl.b0 + bl.bn; j++) if (!ignB.has(j) && !movedB.has(j)) cb.push(j);
    linesRemoved += ca.length;
    linesAdded += cb.length;
    for (const [i, j] of align(ca, cb, la, lb)) {
      const t = now();
      if (t > inlineEnd) { bl.pairs.push([i, j, null, null]); continue; }
      const dl = Math.min(inlineEnd, t + 150);
      const w = inlineDiff(la[i], lb[j], o, false, dl);
      common += w.common;
      if (o.chars) {
        const c = inlineDiff(la[i], lb[j], o, true, dl);
        bl.pairs.push([i, j, c.segA, c.segB]);
      } else bl.pairs.push([i, j, w.segA, w.segB]);
    }
  }

  let wA = 0, wB = 0;
  for (const l of la) wA += countWords(l);
  for (const l of lb) wB += countWords(l);
  for (const it of items) if (it.k === 0 && it.a >= 0 && it.b >= 0) common += countWords(la[it.a]);
  for (const i of movedA.keys()) common += countWords(la[i]);

  const total = la.length + lb.length;
  const similarity = wA + wB > 0 ? (2 * common) / (wA + wB) : total ? (2 * eqLines) / total : 1;

  return {
    items,
    ignA, ignB, movedA, movedB,
    nA: la.length, nB: lb.length, eolA: A.eol, eolB: B.eol,
    stats: {
      changes: blocks.length,
      linesAdded, linesRemoved, moved: movedA.size,
      wordsAdded: Math.max(0, wB - common), wordsRemoved: Math.max(0, wA - common),
      similarity: blocks.length ? Math.min(similarity, 0.999) : 1,
      ms: Math.round(now() - t0),
    },
  };
}

// ── unified diff / .patch ───────────────────────────────────────────────────

/** Build a unified diff (the .patch format) from a computeDiff result. */
export function buildPatch(res, la, lb, { nameA = 'original.txt', nameB = 'changed.txt', context = 3 } = {}) {
  const ent = []; // [type, a, b, real]
  for (const it of res.items) {
    if (it.k === 0) {
      if (it.a >= 0 && it.b >= 0) ent.push([' ', it.a, it.b, false]);
      else if (it.a >= 0) ent.push(['-', it.a, -1, false]);
      else ent.push(['+', -1, it.b, false]);
    } else {
      for (let i = it.a0; i < it.a0 + it.an; i++) ent.push(['-', i, -1, true]);
      for (let j = it.b0; j < it.b0 + it.bn; j++) ent.push(['+', -1, j, true]);
    }
  }
  // A context line that is the unterminated last line on only one side differs
  // by its line break, so the patch must remove and re-add it.
  for (let k = ent.length - 1; k >= 0; k--) {
    const [t, a, b] = ent[k];
    if (t !== ' ') continue;
    const openA = a === res.nA - 1 && !res.eolA, openB = b === res.nB - 1 && !res.eolB;
    if (openA !== openB) ent.splice(k, 1, ['-', a, -1, true], ['+', -1, b, true]);
  }
  const real = [];
  ent.forEach((e, k) => e[3] && real.push(k));
  if (!real.length) return '';

  const hunks = [];
  let s = Math.max(0, real[0] - context), e = Math.min(ent.length - 1, real[0] + context);
  for (let r = 1; r < real.length; r++) {
    if (real[r] - context <= e + 1) e = Math.min(ent.length - 1, real[r] + context);
    else {
      hunks.push([s, e]);
      s = real[r] - context;
      e = Math.min(ent.length - 1, real[r] + context);
    }
  }
  hunks.push([s, e]);

  const aBefore = new Int32Array(ent.length + 1), bBefore = new Int32Array(ent.length + 1);
  ent.forEach((x, k) => {
    aBefore[k + 1] = aBefore[k] + (x[0] !== '+' ? 1 : 0);
    bBefore[k + 1] = bBefore[k] + (x[0] !== '-' ? 1 : 0);
  });
  const range = (start, n) => (n === 1 ? `${start}` : `${start},${n}`);
  const NO_EOL = '\\ No newline at end of file';

  const out = [`--- a/${nameA}`, `+++ b/${nameB}`];
  for (const [hs, he] of hunks) {
    const aN = aBefore[he + 1] - aBefore[hs], bN = bBefore[he + 1] - bBefore[hs];
    out.push(`@@ -${range(aN ? aBefore[hs] + 1 : aBefore[hs], aN)} +${range(bN ? bBefore[hs] + 1 : bBefore[hs], bN)} @@`);
    for (let k = hs; k <= he; k++) {
      const [t, a, b] = ent[k];
      out.push(t + (t === '+' ? lb[b] : la[a]));
      const lastA = a >= 0 && a === res.nA - 1 && !res.eolA;
      const lastB = b >= 0 && b === res.nB - 1 && !res.eolB;
      if (lastA || lastB) out.push(NO_EOL);
    }
  }
  return out.join('\n') + '\n';
}
