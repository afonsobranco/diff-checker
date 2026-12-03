// Runs the diff off the main thread so typing and scrolling never freeze.
import { computeDiff } from './diff.js';

self.onmessage = e => {
  const { id, a, b, opts } = e.data;
  try {
    self.postMessage({ id, res: computeDiff(a, b, opts) });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
