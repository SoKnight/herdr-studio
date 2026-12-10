// Lightweight per-file Git diff loader for studio-editor (local & remote via exec).
import { exec } from "herdr";
import { dirname } from "./io.js";

const GIT_SAFE = ["--no-optional-locks", "-c", "core.fsmonitor=false"];

/**
 * Parse a single-file unified diff into hunk/context/add/del rows with line numbers.
 */
export function parseUnifiedDiff(diffText) {
  const rows = [];
  let add = 0;
  let del = 0;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const line of String(diffText ?? "").split("\n")) {
    if (line.startsWith("@@")) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
        inHunk = true;
        rows.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
      }
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\ No newline")) continue;
    if (line.startsWith("+")) {
      add += 1;
      rows.push({ kind: "+", oldLine: null, newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      del += 1;
      rows.push({ kind: "-", oldLine: oldLine++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: " ", oldLine: oldLine++, newLine: newLine++, text: line.slice(1) });
    }
  }
  return { add, del, rows };
}

/**
 * Load working-tree Git diff against HEAD for a single file (works locally and over remote `on`).
 */
export async function loadFileGitDiff(fullPath, on = null) {
  if (!fullPath) return null;
  const dir = dirname(fullPath);
  if (!dir) return null;

  const top = await exec("git", [...GIT_SAFE, "rev-parse", "--show-toplevel"], { cwd: dir, on }).catch(() => null);
  if (!top || top.code !== 0) return null;
  const root = top.stdout.trim();
  if (!root) return null;

  const prefix = root.endsWith("/") ? root : root + "/";
  if (!fullPath.startsWith(prefix)) return null;
  const rel = fullPath.slice(prefix.length);
  if (!rel) return null;

  // Check porcelain status first to detect untracked files
  const st = await exec("git", [...GIT_SAFE, "status", "--porcelain=v1", "--", rel], { cwd: root, on }).catch(() => null);
  const statusLine = (st?.stdout ?? "").split("\n").find(Boolean) ?? "";
  const xy = statusLine.slice(0, 2);

  if (xy === "??") {
    return { inRepo: true, status: "untracked", add: 0, del: 0, rows: [] };
  }
  if (!xy.trim()) {
    return { inRepo: true, status: "clean", add: 0, del: 0, rows: [] };
  }

  // Diff working tree against HEAD (falls back to plain `git diff` if repo has no commits yet)
  let res = await exec("git", [...GIT_SAFE, "diff", "--no-color", "--unified=3", "HEAD", "--", rel], { cwd: root, on }).catch(() => null);
  if (!res || res.code !== 0) {
    res = await exec("git", [...GIT_SAFE, "diff", "--no-color", "--unified=3", "--", rel], { cwd: root, on }).catch(() => null);
  }
  const parsed = parseUnifiedDiff(res?.stdout ?? "");
  return {
    inRepo: true,
    status: xy.includes("A") ? "added" : xy.includes("D") ? "deleted" : "modified",
    add: parsed.add,
    del: parsed.del,
    rows: parsed.rows,
  };
}
