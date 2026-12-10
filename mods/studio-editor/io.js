// File read/write helpers for studio-editor (local atomic writeTextFile + remote herdr-core fallback)
import { exec, readTextFile, writeTextFile } from "herdr";

export const basename = p => String(p ?? "").split(/[\\/]/).pop() || String(p ?? "");

export function dirname(p) {
  const s = String(p ?? "");
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx > 0 ? s.slice(0, idx) : "";
}

// Compute UTF-16 offset for 1-based line number (for jumping to a line in EditorState)
export function offsetForLine(text, lineNum) {
  const target = Math.max(1, Number(lineNum) || 1);
  if (target === 1 || !text) return 0;
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      if (line === target) return i + 1;
    }
  }
  return text.length;
}

// Compute 1-based { line, col } from UTF-16 offset
export function lineColAt(text, offset) {
  const s = String(text ?? "");
  const pos = Math.max(0, Math.min(s.length, Number(offset) || 0));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < pos; i++) {
    if (s.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, col: pos - lastNl };
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function loadFileText(path, on = null) {
  return readTextFile(path, { on: on ?? null });
}

export async function saveFileText(path, text, expected, on = null) {
  if (!on) {
    await writeTextFile(path, text, expected);
    return;
  }
  // Remote atomic write via python3 on the target herdr-core host
  const b64 = toBase64Utf8(text);
  const py = [
    "import base64, os, pathlib, sys, tempfile",
    "p = pathlib.Path(sys.argv[1])",
    "data = base64.b64decode(sys.argv[2])",
    "p.parent.mkdir(parents=True, exist_ok=True)",
    "fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix='.herdr-edit-')",
    "try:",
    "    with os.fdopen(fd, 'wb') as f:",
    "        f.write(data)",
    "    if p.exists():",
    "        os.chmod(tmp, p.stat().st_mode & 0o777)",
    "    os.replace(tmp, p)",
    "except Exception:",
    "    try: os.unlink(tmp)",
    "    except OSError: pass",
    "    raise",
  ].join("\n");
  const res = await exec("python3", ["-c", py, path, b64], { on, timeout: 15000 });
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "Remote write failed").trim());
  }
}

export async function openInIdea(fullPath, line = null, on = null) {
  if (!fullPath) return;
  const script = [
    'BIN=""',
    'for cand in \\',
    '  "$(command -v idea 2>/dev/null)" \\',
    '  "$HOME/.local/share/JetBrains/Toolbox/scripts/idea" \\',
    '  "$HOME/.local/share/JetBrains/Toolbox/apps/intellij-idea/bin/idea" \\',
    '  "$HOME/.local/share/JetBrains/Toolbox/apps/intellij-idea-ultimate/bin/idea" \\',
    '  "/Applications/IntelliJ IDEA.app/Contents/MacOS/idea" \\',
    '  "$HOME/Applications/IntelliJ IDEA.app/Contents/MacOS/idea" \\',
    '  "$HOME/Applications/IntelliJ IDEA Ultimate.app/Contents/MacOS/idea"; do',
    '  if [ -n "$cand" ] && [ -x "$cand" ]; then BIN="$cand"; break; fi',
    'done',
    'if [ -z "$BIN" ]; then echo "IntelliJ IDEA CLI not found" >&2; exit 1; fi',
    'if [ -n "$2" ]; then nohup "$BIN" --line "$2" "$1" >/dev/null 2>&1 &',
    'else nohup "$BIN" "$1" >/dev/null 2>&1 & fi',
  ].join("\n");
  const res = await exec("sh", ["-c", script, "open-idea", fullPath, line ? String(line) : ""], { on, timeout: 10000 });
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "Failed to launch IntelliJ IDEA").trim());
  }
}
