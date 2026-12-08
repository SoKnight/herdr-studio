#!/usr/bin/env bash
# Idempotent installer for Herdr Studio (Linux and macOS).
# Installs the Catppuccin Mocha Mauve theme, studio layout, 4 studio-* mods,
# local usage CLI helpers, optional keybindings, and Claude Code statusLine.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERDR_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
BIN_DIR="${HERDR_STUDIO_BIN_DIR:-$HOME/.local/bin}"
INSTALL_CLAUDE=1
INSTALL_KEYS=1

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Options:
  --dir <path>    Target herdr-app config directory (default: $HERDR_APP_HOME or ~/.config/herdr-app)
  --no-claude     Do not update ~/.claude/settings.json
  --no-keys       Do not merge layout:studio bindings into keys.json
  -h, --help      Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      HERDR_DIR="$2"
      shift 2
      ;;
    --no-claude)
      INSTALL_CLAUDE=0
      shift
      ;;
    --no-keys)
      INSTALL_KEYS=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

echo "==> Installing Herdr Studio into $HERDR_DIR"
mkdir -p "$HERDR_DIR/themes" "$HERDR_DIR/layouts" "$HERDR_DIR/mods" "$BIN_DIR"

cp "$SCRIPT_DIR/themes/catppuccin-mocha-mauve.json" "$HERDR_DIR/themes/"
cp "$SCRIPT_DIR/layouts/studio.json" "$SCRIPT_DIR/layouts/studio.svg" "$HERDR_DIR/layouts/"

for mod_name in studio-usage studio-review studio-tabs studio-side studio-runner studio-profile; do
  rm -rf "$HERDR_DIR/mods/$mod_name"
  cp -R "$SCRIPT_DIR/mods/$mod_name" "$HERDR_DIR/mods/$mod_name"
done

install -m 0755 "$SCRIPT_DIR/bin/studio-usage-hook" "$BIN_DIR/studio-usage-hook"
install -m 0755 "$SCRIPT_DIR/bin/studio-usage-collect" "$BIN_DIR/studio-usage-collect"
install -m 0755 "$SCRIPT_DIR/bin/studio-runner" "$BIN_DIR/studio-runner"
install -m 0755 "$SCRIPT_DIR/bin/studio-profile" "$BIN_DIR/studio-profile"
install -m 0755 "$SCRIPT_DIR/bin/studio-mcp" "$BIN_DIR/studio-mcp"

if [[ "$INSTALL_KEYS" -eq 1 ]]; then
  python3 - "$HERDR_DIR/keys.json" "$SCRIPT_DIR/keys.json" <<'PY'
import json, sys
from pathlib import Path

dst_path = Path(sys.argv[1])
src_path = Path(sys.argv[2])
src = json.loads(src_path.read_text(encoding="utf-8"))
dst = {}
if dst_path.is_file():
    dst = json.loads(dst_path.read_text(encoding="utf-8"))
if not isinstance(dst, dict):
    dst = {}

layout_keys = dst.get("layout:studio")
if not isinstance(layout_keys, dict):
    layout_keys = {}
for k, v in (src.get("layout:studio") or {}).items():
    layout_keys.setdefault(k, v)
dst["layout:studio"] = layout_keys
dst_path.write_text(json.dumps(dst, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
  echo "    merged layout:studio bindings into $HERDR_DIR/keys.json"
fi

if [[ "$INSTALL_CLAUDE" -eq 1 ]]; then
  python3 - "$HOME/.claude/settings.json" "$BIN_DIR/studio-usage-hook" <<'PY'
import json, sys
from pathlib import Path

cfg_path = Path(sys.argv[1])
hook_bin = sys.argv[2]
cfg_path.parent.mkdir(parents=True, exist_ok=True)
cfg = {}
if cfg_path.is_file():
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception:
        cfg = {}
if not isinstance(cfg, dict):
    cfg = {}

existing = cfg.get("statusLine")
cmd = existing.get("command", "") if isinstance(existing, dict) else ""
if not existing or "studio-usage-hook" in cmd:
    cfg["statusLine"] = {"type": "command", "command": f"{hook_bin} claude", "padding": 0}
    cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"    configured Claude Code statusLine -> {hook_bin} claude")
else:
    print(f"    kept existing Claude Code statusLine ({cmd})")
PY
fi

if command -v herdr-app >/dev/null 2>&1; then
  echo "==> Running herdr-app check"
  for mod_name in studio-usage studio-review studio-tabs studio-side studio-runner studio-profile; do
    HERDR_APP_HOME="$HERDR_DIR" herdr-app check "$HERDR_DIR/mods/$mod_name"
  done
fi

cat <<EOF

Done! Next steps:
  1. Switch to the layout:
     herdr-app do layout.switch '{"name":"studio"}'
  2. In Antigravity CLI (agy), enable the statusLine hook once:
     /statusline $BIN_DIR/studio-usage-hook agy
  3. Optional MCP server for Runner + Profiler (Claude Code / Antigravity):
     Register $BIN_DIR/studio-mcp as an MCP stdio server ("herdr-studio")
  4. Optional proxy/profile badges: see docs/isolation.example.json
     (save to ~/.config/herdr-studio/isolation.json)
EOF
