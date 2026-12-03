# Diff Checker

Compare two texts and see exactly what changed. Side-by-side or unified view, word and character highlights, an HTML mode for product descriptions and templates, and `.patch` export. Vanilla HTML, CSS and JavaScript: no dependencies, no build step, works offline as an installable PWA.

**Live → [afonsobranco.github.io/diff-checker](https://afonsobranco.github.io/diff-checker/)**

## Features

- **Input**: paste, type, open a file or drop one onto either box (drop two files to fill both). Swap, clear (with undo) and a built-in example
- **Views**: side by side or unified, with line numbers, `+`/`−` markers, word-level highlights inside edited lines (or character-level), and long unchanged stretches folded behind "Show N unchanged lines"
- **Moved lines**: a line that was moved without changes is marked as moved, with a link to its other position
- **Navigation**: previous/next change buttons, a "Change 3 of 12" counter and the `n` / `p` keys
- **Options**: ignore whitespace, case or blank lines; context of 3, 10, 25 or all lines
- **HTML mode**: both sides are parsed and pretty-printed canonically (one block per line, attributes and classes sorted, whitespace and entities normalized), so only real content and attribute changes show. Non-breaking spaces stay visible as `&nbsp;`. A "visible text only" toggle strips the tags
- **Stats**: lines and words added and removed, moved lines and a % similarity (shared words)
- **Export**: copy the unified diff, or download it as a `.patch` file
- **Fast**: the diff runs in a Web Worker; 5,000-line inputs compare in milliseconds
- **Private**: everything stays in your browser. The last texts are saved in `localStorage` (keys prefixed `diff-checker-`, up to 1 M characters) and can be cleared or switched off
- Light and dark themes (follows the system, with a toggle), works at phone width (switches to the unified view), keyboard and screen-reader friendly

## How it works

`diff.js` interns every line to an integer and runs Myers' O(ND) diff in its linear-space form (middle-snake bisection). Edited lines inside each change are paired by character-bigram similarity, then diffed again token by token for the inline highlights. Tokens keep words, accented letters and whole emoji (skin tones, ZWJ sequences, flags) intact.

## Run locally

Any static server works, for example:

```bash
npx serve .
```

Tests for the diff engine:

```bash
node --test test/
```

## Files

| File | What it does |
|---|---|
| `index.html`, `styles.css` | Page and styles |
| `app.js` | UI: inputs, options, rendering, navigation, export, saving |
| `diff.js` | Diff engine (Myers, inline diffs, moved lines, stats, unified patch) |
| `worker.js` | Runs the diff off the main thread |
| `html.js` | HTML normalization and visible-text extraction |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and install |

## License

MIT
