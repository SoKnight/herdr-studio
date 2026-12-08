# Herdr Studio

A clean Catppuccin Mocha Mauve layout and two companion mods for [Herdr](https://herdr.dev):

- **`studio-usage`** — live rate-limit windows (`5h` / `7d`, grouped by `Gemini` and `Claude/GPT` for Antigravity), burn-rate pace & run-out forecast, prompt-cache health (`hit %` + warm TTL countdown), per-session context meters in the sidebar, critical low-allowance toasts (`20% / 10% / 5%`), and optional proxy/profile badges. Works both locally and remotely over `herdr-core`.
- **`studio-review`** — minimal Git changes sidebar (`Working` vs `vs origin/main`, staging, discard, multibuffer diffs) with **IntelliJ IDEA-style Javadoc / KDoc cards**, global `Docs: IDEA ↔ Raw` and `Comments` folding toggles, per-block hover gutter switches, inline range comments, and batch delivery to agents via `hc send`.
- **`studio-usage-hook`** — lightweight local `statusLine` script printing a Catppuccin Mocha TrueColor bar (`✦ Model │ ⛁ [████░░░░] % tokens │ ⚡ cache`) while keeping quota history local with zero network calls.

## Installation (Linux & macOS)

```bash
git clone https://github.com/SoKnight/herdr-studio.git
cd herdr-studio
./install.sh
```

Then switch Herdr to the layout:

```bash
herdr-app do layout.switch '{"name":"studio"}'
```

To enable `studio-usage` for Antigravity CLI (`agy`), run inside `agy` once:

```text
/statusline ~/.local/bin/studio-usage-hook agy
```

`install.sh` automatically configures `~/.claude/settings.json` for Claude Code unless `--no-claude` is passed.

### Remote Setup (`macOS client -> Linux workstation`)

Install `herdr-studio` on both machines (or run `install.sh` on the workstation for `bin/studio-usage-{hook,collect}` and on the Mac client for the layout and mods). `studio-tabs` runs `studio-usage-collect` and `studio-review` runs `git` via `exec(..., { on: space.machine })` on the active `herdr-core` host.

## Keybindings (`layout:studio`)

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+U` | Toggle `Usage` panel |
| `Ctrl+Shift+G` | Toggle `Review` panel |
| `r` (while panel focused) | Refresh `Usage` or `Diff` |

## Optional Proxy / Isolation Badges

If you run isolated agent routing (e.g. per-profile proxy nodes), create `~/.config/herdr-studio/isolation.json` based on [docs/isolation.example.json](docs/isolation.example.json). When that file is absent, `studio-usage` omits isolation pills completely.

## Tests

```bash
node --test tests/doc-parser.test.mjs
python3 -m unittest tests/usage.test.py
```

## Credits

Inspired by [sangit0/herdr-code-review](https://github.com/sangit0/herdr-code-review) and [senna-lang/herdr-agent-usage](https://github.com/senna-lang/herdr-agent-usage).
