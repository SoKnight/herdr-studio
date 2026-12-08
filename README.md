# Herdr Studio

A Catppuccin Mocha Mauve layout and mod suite for [Herdr](https://herdr.dev) built for AI-assisted development on Linux and macOS:

- **`studio-usage`** — live rate-limit windows (`5h` / `7d`, grouped by `Gemini` and `Claude/GPT` for Antigravity), burn-rate pace & run-out forecast, prompt-cache health (`hit %` + warm TTL countdown), per-session context meters in the sidebar, critical low-allowance toasts (`20% / 10% / 5%`), and optional proxy/profile badges.
- **`studio-review`** — minimal Git changes sidebar (`Working` vs `vs origin/main`, staging, discard, multibuffer diffs) with **IntelliJ IDEA-style Javadoc / KDoc cards**, global `Docs: IDEA ↔ Raw` and `Comments` folding toggles, per-block hover gutter switches, inline range comments, and batch delivery to agents via `hc send`.
- **`studio-runner`** — IntelliJ IDEA-compatible Run Configuration bottom tool window reading both JetBrains XML (`.run/*.run.xml`, `run/*.run.xml`, `.idea/runConfigurations/*.xml`) and native TOML ([docs/studio-run.example.toml](docs/studio-run.example.toml)). Supports Gradle, JVM/Ktor (`mainClass` + module), `npm`/`pnpm`/`bun`/`yarn`, Shell, and Compound configs, SDKMAN/system JDK switching, secret-masked env inspector, and live PTY terminals via `herdr-core` (`Split ↓`, `Tab`, or `Bg`).
- **`studio-profile`** — JVM Profiler & Inspector bottom tool window wrapping JDK Flight Recorder (`jcmd` / `jfr`), optional `async-profiler` (`asprof`), thread dumps (with stack grouping & deadlock detection), and GC class heap histograms. Generates compact JSON summaries, before/after snapshot diffs (`A → B`), self-contained HTML flamegraphs, and one-click `Send to Agent` context forwarding.
- **`studio-mcp`** — local stdio MCP server (`~/.local/bin/studio-mcp`) exposing 13 tools so Antigravity CLI / Claude Code agents can launch configurations, tail logs, record JFR profiles, diff snapshots, and inspect live JVMs directly.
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

### MCP Setup (`studio-mcp`)

Register `~/.local/bin/studio-mcp` as a stdio MCP server in Claude Code or Antigravity CLI:

```bash
# Claude Code
claude mcp add herdr-studio ~/.local/bin/studio-mcp
```

Or add to MCP JSON config:

```json
{
  "mcpServers": {
    "herdr-studio": {
      "command": "/home/<user>/.local/bin/studio-mcp"
    }
  }
}
```

### Remote Setup (`macOS client -> Linux workstation`)

Install `herdr-studio` on both machines. `studio-tabs`, `studio-review`, `studio-runner`, and `studio-profile` execute their backend commands via `exec(..., { on: space.machine })` on the active `herdr-core` host.

## Keybindings (`layout:studio`)

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+U` | Toggle right `Usage` panel |
| `Ctrl+Shift+G` | Toggle right `Review` panel |
| `Ctrl+Shift+R` | Toggle bottom `Runner` drawer |
| `Ctrl+Shift+P` | Toggle bottom `Profiler` drawer |
| `r` (while panel focused) | Refresh `Usage` or `Diff` |

## Optional Proxy / Isolation Badges

If you run isolated agent routing (e.g. per-profile proxy nodes), create `~/.config/herdr-studio/isolation.json` based on [docs/isolation.example.json](docs/isolation.example.json). When that file is absent, `studio-usage` omits isolation pills completely.

## Tests

```bash
node --test tests/doc-parser.test.mjs
python3 tests/usage.test.py
python3 tests/runner.test.py
python3 tests/profile.test.py
```

## Credits

Inspired by [sangit0/herdr-code-review](https://github.com/sangit0/herdr-code-review) and [senna-lang/herdr-agent-usage](https://github.com/senna-lang/herdr-agent-usage). Tool logos via [Devicon](https://devicon.dev) (MIT).
