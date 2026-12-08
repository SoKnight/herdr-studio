# Herdr Studio

A Catppuccin Mocha Mauve workspace layout for Herdr pairing live Claude Code and Antigravity quota/context monitoring (`studio-usage`), IDEA-style Javadoc/KDoc diff reviewing (`studio-review`), an IDEA-compatible Run Configuration runner (`studio-runner`), a JFR/thread/heap JVM profiler (`studio-profile`), and an agent MCP bridge (`studio-mcp`).

## What you see

- **Theme (`themes/catppuccin-mocha-mauve.json`):** dark `#1e1e2e` terminal/card canvas, `#181825` chrome and doc surfaces, `#313244` borders, and `#cba6f7` / `#a78bfa` mauve focus accents with `8px` default pane gaps.
- **Sidebar (`studio-side`, 268px):** collapsible `Spaces` and `Agents` lists; each measured agent row adds a sub-line showing `⛁ <pct>% (<tokens>) · cache <pct>%`.
- **Tab bar (`studio-tabs`, 46px):** standard tab strip with **`Run`**, **`Profile`**, **`Files`**, **`Review`**, and **`Usage`** buttons on the right. `Run` shows live run count, `Profile` shows active `REC` status, and `Usage` shows the lowest remaining quota percentage badge.
- **Right panel (`panel`, 368px):** stacked views for `Files`, `Review` (`studio-review`), and `Usage` (`studio-usage`).
- **Bottom drawer (`bottom-panel`, 280px):** resizable IDEA-style bottom tool window stacking `Runner` (`studio-runner`) and `Profiler` (`studio-profile`) directly under the active pane.
- **Diff tabs (`studio-review`, `role: "diff"`):** single-file and multibuffer diff view with `Working` / `vs <base>`, `Docs: IDEA ↔ Raw`, `Comments` folding, hover gutter toggles, and batch `hc send`.

## How it behaves

- Clicking **`Usage`** / **`Review`** (`Ctrl+Shift+U` / `Ctrl+Shift+G`) selects and opens the right `panel`; clicking **`Run`** / **`Profile`** (`Ctrl+Shift+R` / `Ctrl+Shift+P`) toggles `bottom-panel` / `bottom-body`.
- `studio-runner` discovers JetBrains `.run.xml` / `.idea/runConfigurations/*.xml` and native `studio-run.toml` manifests via `~/.local/bin/studio-runner`, launches processes through `hc run --bg`, attaches live consoles (`Split ↓` by default via `terminal.keep`), and inspects descendant JVM PIDs.
- `studio-profile` attaches to live JVM PIDs via `jcmd` / `jfr` (or optional `asprof`), stores `.jfr`, `summary.json`, and self-contained `flamegraph.html` snapshots under `~/.local/state/herdr-studio/profiles`, supports `A → B` diffing, and sends compact summaries to idle agents via `hc send`.
- `studio-mcp` exposes `run_*`, `profile_*`, and `jvm_inspect` over JSON-RPC 2.0 stdio for AI agents.

## Built from

- `layouts/studio.json` based on the shipped `main` layout, referencing `studio-side`, `studio-tabs`, `studio-review`, `studio-usage`, `studio-runner`, `studio-profile`, and `sheet-pane`.
- `mods/studio-{usage,review,tabs,side,runner,profile}/`.
- `bin/studio-{usage-hook,usage-collect,runner,profile,mcp}` storing local state under `~/.local/state/herdr-studio/`.

## Watch out

- `checking()` guards every `init()` path that spawns `exec`, timers, `nextCommand()`, or `watchFolder()` so `herdr-app check` stays side-effect free.
- `antigravity.svg` uses SVG `<mask>`/`<filter>` elements and must be rendered via `image()`, never `svg()`.
- Elements inside `overflow_y_scrollbar().mode("hover")` containers must carry `.flex_none()` so Taffy preserves their natural height.
- In `gpui-kit`, `.when(cond, fn)` replaces the builder with `fn`'s return value, so conditional children must return `el.child(...)`.

## Done when

`node --test tests/doc-parser.test.mjs`, `python3 tests/usage.test.py`, `python3 tests/runner.test.py`, `python3 tests/profile.test.py`, and `herdr-app check` on all six `mods/studio-*` folders exit `0`, `layouts/studio.json` switches cleanly, and both right (`Usage`, `Review`) and bottom (`Runner`, `Profiler`) panels render without `.error` files.
