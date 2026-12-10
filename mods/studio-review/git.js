// Git and file operations via herdr-core (supports both local and remote hosts)
import { exec, readTextFile, writeTextFile } from "herdr";

// Read-only commands avoid index.lock and fsmonitor cookies so watchFolder never loops
const READ_FLAGS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master"];
const MAX_DIFF_ROWS = 600;
const MAX_UNTRACKED_LINES = 1000;

export const LOCK_PATTERNS = [
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|gradle\.lockfile|go\.sum|composer\.lock|poetry\.lock|Gemfile\.lock)$/,
  /\.(min\.js|min\.css|map)$/,
];

export const isAutoCollapsedFile = path => LOCK_PATTERNS.some(re => re.test(path ?? ""));
export const basename = path => (path ?? "").split("/").pop() || path || "";
export const dirname = path => {
  const parts = (path ?? "").split("/");
  parts.pop();
  return parts.join("/");
};

const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

async function runGitRead(root, on, args) {
  return exec("git", [...READ_FLAGS, ...args], { cwd: root, on });
}

export async function resolveRepo(cwd, on) {
  if (!cwd) return null;
  const top = await runGitRead(cwd, on, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return null;
  const root = top.stdout.trim();
  if (!root) return null;

  let branch = "";
  const br = await runGitRead(root, on, ["branch", "--show-current"]);
  if (br.code === 0 && br.stdout.trim()) branch = br.stdout.trim();
  else {
    const hd = await runGitRead(root, on, ["rev-parse", "--short", "HEAD"]);
    branch = hd.code === 0 ? `detached:${hd.stdout.trim()}` : "HEAD";
  }

  let baseRef = null;
  for (const ref of BASE_CANDIDATES) {
    const check = await runGitRead(root, on, ["rev-parse", "--verify", "--quiet", ref]);
    if (check.code === 0) {
      baseRef = ref;
      break;
    }
  }

  let hasHead = false;
  const headCheck = await runGitRead(root, on, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (headCheck.code === 0) hasHead = true;

  return { root, on: on ?? null, branch, baseRef, hasHead };
}

function parseNumstatZ(stdout) {
  const stats = new Map();
  const tokens = (stdout ?? "").split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    const parts = rec.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : parseInt(parts[0], 10) || 0;
    const del = parts[1] === "-" ? 0 : parseInt(parts[1], 10) || 0;
    const binary = parts[0] === "-" && parts[1] === "-";
    let path = parts[2];
    if (path === "") {
      // With -z renames emit two extra NUL-separated paths (old\0new)
      const oldP = tokens[i + 1] ?? "";
      const newP = tokens[i + 2] ?? "";
      i += 2;
      path = newP || oldP;
    }
    if (path) stats.set(path, { add, del, binary });
  }
  return stats;
}

const CONFLICT_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export async function listChanges(repo, sourceMode = "working") {
  if (!repo?.root) return { sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };

  if (sourceMode === "branch") {
    if (!repo.baseRef || !repo.hasHead) {
      return { sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0, note: "Base branch (origin/main or main) not found" };
    }
    const mb = await runGitRead(repo.root, repo.on, ["merge-base", repo.baseRef, "HEAD"]);
    if (mb.code !== 0 || !mb.stdout.trim()) {
      return { sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0, note: `No merge base with ${repo.baseRef}` };
    }
    const mergeBase = mb.stdout.trim();
    const [nsRes, numRes, cntRes] = await Promise.all([
      runGitRead(repo.root, repo.on, ["diff", "--name-status", "-z", mergeBase]),
      runGitRead(repo.root, repo.on, ["diff", "--numstat", "-z", mergeBase]),
      runGitRead(repo.root, repo.on, ["rev-list", "--count", `${mergeBase}..HEAD`]),
    ]);
    const stats = parseNumstatZ(numRes.stdout);
    const aheadCount = parseInt((cntRes.stdout ?? "0").trim(), 10) || 0;
    const tokens = (nsRes.stdout ?? "").split("\0");
    const branchFiles = [];
    for (let i = 0; i < tokens.length; i++) {
      const code = tokens[i];
      if (!code) continue;
      const st = code[0];
      let path = tokens[++i] ?? "";
      let oldPath = null;
      if (st === "R" || st === "C") {
        oldPath = path;
        path = tokens[++i] ?? path;
      }
      if (!path) continue;
      const s = stats.get(path) ?? { add: 0, del: 0, binary: false };
      branchFiles.push({ path, oldPath, status: st, group: "branch", add: s.add, del: s.del, binary: s.binary, isLock: isAutoCollapsedFile(path) });
    }
    branchFiles.sort((a, b) => a.path.localeCompare(b.path));
    const add = branchFiles.reduce((n, f) => n + f.add, 0);
    const del = branchFiles.reduce((n, f) => n + f.del, 0);
    return {
      sourceMode,
      mergeBase,
      aheadCount,
      files: branchFiles,
      groups: branchFiles.length ? [{ id: "branch", label: `VS ${repo.baseRef}`, items: branchFiles }] : [],
      add,
      del,
    };
  }

  // Working tree mode
  const [stRes, unstagedNumRes, stagedNumRes] = await Promise.all([
    runGitRead(repo.root, repo.on, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    runGitRead(repo.root, repo.on, ["diff", "--numstat", "-z"]),
    runGitRead(repo.root, repo.on, ["diff", "--cached", "--numstat", "-z"]),
  ]);
  const unstagedStats = parseNumstatZ(unstagedNumRes.stdout);
  const stagedStats = parseNumstatZ(stagedNumRes.stdout);

  const conflicts = [], staged = [], unstaged = [], untracked = [];
  const entries = (stRes.stdout ?? "").split("\0");
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i];
    if (!line || line.length < 4) continue;
    const xy = line.slice(0, 2);
    const x = xy[0], y = xy[1];
    const path = line.slice(3);
    let oldPath = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") oldPath = entries[++i] ?? null;

    if (CONFLICT_CODES.has(xy)) {
      const s = unstagedStats.get(path) ?? { add: 0, del: 0, binary: false };
      conflicts.push({ path, oldPath, status: "!", group: "conflicts", add: s.add, del: s.del, binary: s.binary, isLock: isAutoCollapsedFile(path) });
      continue;
    }
    if (xy === "??") {
      untracked.push({ path, oldPath: null, status: "?", group: "untracked", add: 0, del: 0, binary: false, isLock: isAutoCollapsedFile(path) });
      continue;
    }
    if (x !== " " && x !== "?") {
      const s = stagedStats.get(path) ?? { add: 0, del: 0, binary: false };
      staged.push({ path, oldPath, status: x, group: "staged", add: s.add, del: s.del, binary: s.binary, isLock: isAutoCollapsedFile(path) });
    }
    if (y !== " " && y !== "?") {
      const s = unstagedStats.get(path) ?? { add: 0, del: 0, binary: false };
      unstaged.push({ path, oldPath, status: y, group: "unstaged", add: s.add, del: s.del, binary: s.binary, isLock: isAutoCollapsedFile(path) });
    }
  }

  for (const arr of [conflicts, staged, unstaged, untracked]) arr.sort((a, b) => a.path.localeCompare(b.path));
  const files = [...conflicts, ...staged, ...unstaged, ...untracked];
  const groups = [
    conflicts.length && { id: "conflicts", label: "CONFLICTS", items: conflicts },
    staged.length && { id: "staged", label: "STAGED", items: staged },
    unstaged.length && { id: "unstaged", label: "UNSTAGED", items: unstaged },
    untracked.length && { id: "untracked", label: "UNTRACKED", items: untracked },
  ].filter(Boolean);
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  return { sourceMode, mergeBase: null, aheadCount: 0, files, groups, add, del };
}

export function parseUnifiedDiff(stdout) {
  const lines = (stdout ?? "").split("\n");
  const rows = [];
  let binary = false;
  let inHunk = false;
  let oldLn = 0, newLn = 0;

  for (const raw of lines) {
    if (raw.startsWith("Binary files ") && raw.endsWith(" differ")) {
      binary = true;
      continue;
    }
    if (raw === "GIT binary patch") {
      binary = true;
      continue;
    }
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hm) {
      inHunk = true;
      oldLn = parseInt(hm[1], 10);
      newLn = parseInt(hm[2], 10);
      rows.push({ kind: "hunk", text: raw, oldLine: oldLn, newLine: newLn });
      continue;
    }
    if (!inHunk) continue;
    if (raw === "\\ No newline at end of file") continue;

    const tag = raw[0];
    if (tag === "+") rows.push({ kind: "+", oldLine: null, newLine: newLn++, text: untab(raw.slice(1)) });
    else if (tag === "-") rows.push({ kind: "-", oldLine: oldLn++, newLine: null, text: untab(raw.slice(1)) });
    else if (tag === " ") rows.push({ kind: " ", oldLine: oldLn++, newLine: newLn++, text: untab(raw.slice(1)) });
  }

  return { rows, binary };
}

export async function loadFileDiff(repo, file, sourceMode = "working", mergeBase = null) {
  const isLock = isAutoCollapsedFile(file.path);
  if (file.binary) {
    return { ...file, rows: [], binary: true, isLock, tooLarge: false, truncated: false };
  }

  if (sourceMode === "branch" && mergeBase) {
    const res = await runGitRead(repo.root, repo.on, ["diff", "-U5", "--no-color", mergeBase, "--", file.path]);
    const { rows, binary } = parseUnifiedDiff(res.stdout);
    return { ...file, rows, binary, isLock, tooLarge: rows.length > MAX_DIFF_ROWS, truncated: false };
  }

  if (file.group === "untracked") {
    const fullPath = `${repo.root.replace(/\/+$/, "")}/${file.path}`;
    let content = null;
    try { content = await readTextFile(fullPath, { on: repo.on }); } catch { content = null; }
    if (content === null || content.includes("\0")) {
      return { ...file, rows: [], binary: true, isLock, tooLarge: false, truncated: false };
    }
    const allLines = content.split("\n");
    if (allLines.length && allLines.at(-1) === "") allLines.pop();
    const truncated = allLines.length > MAX_UNTRACKED_LINES;
    const shown = truncated ? allLines.slice(0, MAX_UNTRACKED_LINES) : allLines;
    const rows = [
      { kind: "hunk", text: `@@ -0,0 +1,${shown.length} @@ (new file)`, oldLine: 0, newLine: 1 },
      ...shown.map((line, i) => ({ kind: "+", oldLine: null, newLine: i + 1, text: untab(line) })),
    ];
    return { ...file, rows, binary: false, isLock, tooLarge: rows.length > MAX_DIFF_ROWS, truncated };
  }

  const args = file.group === "staged"
    ? ["diff", "-U5", "--no-color", "--cached", "--", file.path]
    : ["diff", "-U5", "--no-color", "--", file.path];
  const res = await runGitRead(repo.root, repo.on, args);
  const { rows, binary } = parseUnifiedDiff(res.stdout);
  return { ...file, rows, binary, isLock, tooLarge: rows.length > MAX_DIFF_ROWS, truncated: false };
}

export const stageFile = (repo, path) => exec("git", ["add", "--", path], { cwd: repo.root, on: repo.on });

export async function stagePaths(repo, paths) {
  const unique = [...new Set((paths ?? []).filter(Boolean))];
  if (!unique.length) return { code: 0, stdout: "", stderr: "" };
  return exec("git", ["add", "--", ...unique], { cwd: repo.root, on: repo.on });
}

export async function unstageFile(repo, path) {
  if (!repo.hasHead) return exec("git", ["rm", "--cached", "-q", "--", path], { cwd: repo.root, on: repo.on });
  return exec("git", ["reset", "-q", "HEAD", "--", path], { cwd: repo.root, on: repo.on });
}

export async function unstagePaths(repo, paths) {
  const unique = [...new Set((paths ?? []).filter(Boolean))];
  if (!unique.length) return { code: 0, stdout: "", stderr: "" };
  if (!repo.hasHead) return exec("git", ["rm", "--cached", "-q", "--", ...unique], { cwd: repo.root, on: repo.on });
  return exec("git", ["reset", "-q", "HEAD", "--", ...unique], { cwd: repo.root, on: repo.on });
}

export async function discardFile(repo, file) {
  if (file.group === "untracked") return exec("git", ["clean", "-fd", "--", file.path], { cwd: repo.root, on: repo.on });
  return exec("git", ["checkout", "--", file.path], { cwd: repo.root, on: repo.on });
}

export const stageAll = repo => exec("git", ["add", "-A"], { cwd: repo.root, on: repo.on });

export async function unstageAll(repo) {
  if (!repo.hasHead) return exec("git", ["rm", "-r", "--cached", "-q", "."], { cwd: repo.root, on: repo.on });
  return exec("git", ["reset", "-q", "HEAD"], { cwd: repo.root, on: repo.on });
}

export function fullRepoPath(repo, relPath) {
  if (!repo?.root) return relPath;
  return `${repo.root.replace(/\/+$/, "")}/${String(relPath ?? "").replace(/^\/+/, "")}`;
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

export async function readRepoFile(repo, relPath) {
  return readTextFile(fullRepoPath(repo, relPath), { on: repo?.on ?? null });
}

export async function saveRepoFile(repo, relPath, text, expected) {
  const fullPath = fullRepoPath(repo, relPath);
  if (!repo?.on) {
    await writeTextFile(fullPath, text, expected);
    return;
  }
  const b64 = toBase64Utf8(text);
  const py = [
    "import base64, os, pathlib, sys, tempfile",
    "p = pathlib.Path(sys.argv[1])",
    "data = base64.b64decode(sys.argv[2])",
    "p.parent.mkdir(parents=True, exist_ok=True)",
    "fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix='.herdr-rev-')",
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
  const res = await exec("python3", ["-c", py, fullPath, b64], { on: repo.on, timeout: 15000 });
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "Remote save failed").trim());
  }
}
