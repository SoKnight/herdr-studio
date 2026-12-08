# Herdr Studio

A Catppuccin Mocha Mauve workspace layout for Herdr pairing live Claude Code and Antigravity quota/context monitoring (`studio-usage`), IDEA-style Javadoc/KDoc diff reviewing (`studio-review`), and a sidebar with inline context and cache-hit metrics (`studio-side`).

## What you see

- **Theme (`themes/catppuccin-mocha-mauve.json`):** dark `#1e1e2e` terminal/card canvas, `#181825` chrome and doc surfaces, `#313244` borders, and `#cba6f7` / `#a78bfa` mauve focus accents with `8px` default pane gaps.
- **Sidebar (`studio-side`, 268px):** collapsible `Spaces` and `Agents` lists; each measured agent row adds a sub-line showing `⛁ <pct>% (<tokens>) · cache <pct>%`.
- **Tab bar (`studio-tabs`, 46px):** standard tab strip with **`Files`**, **`Review`**, and **`Usage`** panel buttons on the right, where **`Usage`** displays the lowest remaining quota percentage badge.
- **Right panel (`panel`, 368px):** stacked views for `Files`, `Review` (`studio-review`), and `Usage` (`studio-usage`).
- **Diff tabs (`studio-review`, `role: "diff"`):** reusable or pinned single-file and multibuffer diff view with `Working` / `vs <base>` switcher, `Docs: IDEA ↔ Raw`, `Comments` folding, hover gutter toggles, and inline comment composer sending batches via `hc send`.

## How it behaves

- Clicking **`Usage`** / **`Review`** (or pressing `Ctrl+Shift+U` / `Ctrl+Shift+G`) selects and opens the corresponding child of `panel-body`.
- `studio-tabs` polls `~/.local/bin/studio-usage-collect` via `exec(..., { on: space.machine })` every 15s while `Usage` is open (45s when closed), shares the result via `shared("studio.usage")`, and posts `notify()` alerts at remaining quota thresholds `20%`, `10%`, and `5%`.
- `studio-review` renders context and newly added Javadoc/KDoc blocks as structured IDEA cards while keeping modified (`edited`) doc blocks in `Raw` by default.

## Built from

- `layouts/studio.json` based on the shipped `main` layout, referencing `studio-side`, `studio-tabs`, `studio-review`, `studio-usage`, and `sheet-pane`.
- `mods/studio-usage/` (`main.js`, `model.js`), `mods/studio-review/` (`main.js`, `panel.js`, `diff-view.js`, `doc-parser.js`, `git.js`, `comments.js`, `tabs.js`), `mods/studio-tabs/`, `mods/studio-side/`.
- `bin/studio-usage-hook` and `bin/studio-usage-collect` storing local state under `~/.local/state/herdr-studio/usage`.

## Watch out

- `checking()` guards every `init()` path that spawns `exec`, timers, `nextCommand()`, or `watchFolder()` so `herdr-app check` stays side-effect free.
- `antigravity.svg` uses SVG `<mask>`/`<filter>` elements and must be rendered via `image()`, never `svg()`.
- In `gpui-kit`, `.when(cond, fn)` replaces the builder with `fn`'s return value, so conditional children must return `el.child(...)`.

## Done when

`node --test tests/doc-parser.test.mjs`, `python3 -m unittest tests/usage.test.py`, and `herdr-app check` on all four `mods/studio-*` folders exit `0`, `layouts/studio.json` switches cleanly, and both `Usage` and `Review` panels render without `.error` files.
