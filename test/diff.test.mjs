// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { myers, splitLines, computeDiff, buildPatch, inlineDiff, EQ, DEL, INS } from '../diff.js';

// Apply a myers op list to rebuild b from a, to check every script is valid.
function apply(a, b, ops) {
  const out = [];
  let i = 0, j = 0;
  for (let p = 0; p < ops.length; p += 2) {
    const t = ops[p], n = ops[p + 1];
    if (t === EQ) { for (let k = 0; k < n; k++) { assert.equal(a[i + k], b[j + k]); out.push(a[i + k]); } i += n; j += n; }
    else if (t === DEL) i += n;
    else { for (let k = 0; k < n; k++) out.push(b[j + k]); j += n; }
  }
  assert.equal(i, a.length); assert.equal(j, b.length);
  return out;
}
const lcsLen = ops => { let n = 0; for (let p = 0; p < ops.length; p += 2) if (ops[p] === EQ) n += ops[p + 1]; return n; };
function lcsDP(a, b) {
  const W = b.length + 1, d = new Int32Array((a.length + 1) * W);
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i * W + j] = a[i - 1] === b[j - 1] ? d[(i - 1) * W + j - 1] + 1 : Math.max(d[(i - 1) * W + j], d[i * W + j - 1]);
  return d[a.length * W + b.length];
}

test('myers produces valid, optimal scripts on random input', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let r = 0; r < 400; r++) {
    const a = Int32Array.from({ length: rnd(40) }, () => rnd(5));
    const b = Int32Array.from({ length: rnd(40) }, () => rnd(5));
    const ops = myers(a, b);
    assert.deepEqual(apply(a, b, ops), Array.from(b));
    assert.equal(lcsLen(ops), lcsDP(a, b), `case ${r}`);
  }
});

test('splitLines handles CRLF and final newline', () => {
  assert.deepEqual(splitLines('a\r\nb\r\n'), { lines: ['a', 'b'], eol: true });
  assert.deepEqual(splitLines('a\nb'), { lines: ['a', 'b'], eol: false });
  assert.deepEqual(splitLines(''), { lines: [], eol: false });
});

test('identical texts', () => {
  const r = computeDiff('one\ntwo\n', 'one\ntwo\n');
  assert.equal(r.stats.changes, 0);
  assert.equal(r.stats.similarity, 1);
  assert.equal(buildPatch(r, ['one', 'two'], ['one', 'two']), '');
});

test('fully different texts', () => {
  const r = computeDiff('a\nb\nc', 'x\ny');
  assert.equal(r.stats.changes, 1);
  assert.equal(r.stats.linesRemoved, 3);
  assert.equal(r.stats.linesAdded, 2);
  assert.equal(r.stats.similarity < 0.01, true);
});

test('word-level edit inside a long line', () => {
  const a = 'The quick brown fox jumps over the lazy dog near the riverbank today.';
  const b = 'The quick red fox jumps over the lazy dog near the riverbank today.';
  const r = computeDiff(a, b);
  const bl = r.items.find(i => i.k === 1);
  assert.equal(bl.pairs.length, 1);
  const [, , sa, sb] = bl.pairs[0];
  assert.deepEqual(sa.filter((_, k) => k & 1), ['brown']);
  assert.deepEqual(sb.filter((_, k) => k & 1), ['red']);
  assert.equal(r.stats.wordsAdded, 1);
  assert.equal(r.stats.wordsRemoved, 1);
});

test('character mode', () => {
  const r = computeDiff('colour', 'color', { chars: true });
  const [, , sa, sb] = r.items.find(i => i.k === 1).pairs[0];
  assert.deepEqual(sa, ['colo', 'u', 'r']);
  assert.deepEqual(sb, ['color']);
});

test('moved block is detected', () => {
  const a = 'Intro line here\nAllergens: contains milk and soy.\nMiddle text stays\nEnd line';
  const b = 'Intro line here\nMiddle text stays\nAllergens: contains milk and soy.\nEnd line';
  const r = computeDiff(a, b);
  assert.equal(r.stats.moved, 1);
  assert.equal(r.stats.linesAdded, 0);
  assert.equal(r.stats.linesRemoved, 0);
});

test('whitespace, case and blank line options', () => {
  assert.equal(computeDiff('a  b\n', ' a b\n').stats.changes, 1);
  assert.equal(computeDiff('a  b\n', ' a b\n', { ignoreWhitespace: true }).stats.changes, 0);
  assert.equal(computeDiff('Hello', 'hello', { ignoreCase: true }).stats.changes, 0);
  assert.equal(computeDiff('a\n\nb', 'a\nb', { ignoreBlankLines: true }).stats.changes, 0);
  assert.equal(computeDiff('a\n\nb', 'a\nb').stats.changes, 1);
});

test('unicode and emoji tokens stay whole', () => {
  const r = inlineDiff('Olá 👍🏽 mundo 👨‍👩‍👧', 'Olá 👍🏿 mundo 👨‍👩‍👧', {}, false, Infinity);
  assert.deepEqual(r.segA.filter((_, k) => k & 1), ['👍🏽']);
  assert.deepEqual(r.segB.filter((_, k) => k & 1), ['👍🏿']);
  const c = inlineDiff('🇵🇹 ação', '🇧🇷 ação', {}, true, Infinity);
  assert.deepEqual(c.segA.filter((_, k) => k & 1), ['🇵🇹']);
});

test('patch format', () => {
  const a = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10';
  const b = 'l1\nl2\nl3\nL4\nl5\nl6\nl7\nl8\nl9\nl10\nl11';
  const r = computeDiff(a, b);
  const p = buildPatch(r, a.split('\n'), b.split('\n'));
  assert.equal(p, [
    '--- a/original.txt', '+++ b/changed.txt',
    '@@ -1,10 +1,11 @@', ' l1', ' l2', ' l3', '-l4', '+L4', ' l5', ' l6', ' l7', ' l8', ' l9',
    '-l10', '\\ No newline at end of file', '+l10', '+l11', '\\ No newline at end of file', '',
  ].join('\n'));
  // Far-apart changes make separate hunks.
  const c = Array.from({ length: 20 }, (_, i) => `x${i}`), d = c.slice();
  d[1] = 'X1'; d[18] = 'X18';
  const q = buildPatch(computeDiff(c.join('\n') + '\n', d.join('\n') + '\n'), c, d);
  assert.deepEqual(q.split('\n').filter(l => l.startsWith('@@')), ['@@ -1,5 +1,5 @@', '@@ -16,5 +16,5 @@']);
});

test('5,000-line input is fast', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `Line ${i}: lorem ipsum dolor sit amet ${i * 7919 % 1000}`);
  const b = lines.slice();
  for (let i = 0; i < 5000; i += 97) b[i] = b[i].replace('ipsum', 'IPSUM');
  b.splice(2500, 0, 'inserted line');
  let t = performance.now();
  const r = computeDiff(lines.join('\n'), b.join('\n'));
  const scattered = performance.now() - t;
  assert.equal(r.stats.linesAdded, 52 + 1);
  const other = Array.from({ length: 5000 }, (_, i) => `Completely other content number ${i}`);
  t = performance.now();
  computeDiff(lines.join('\n'), other.join('\n'));
  const different = performance.now() - t;
  console.log(`scattered ${scattered.toFixed(0)} ms, fully different ${different.toFixed(0)} ms`);
  assert.ok(scattered < 1500 && different < 3000);
});
