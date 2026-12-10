// Review tab management (reusable preview diff and pinned file/multibuffer tabs)
import { exec, notify, panes, run, setShared, shared, spaces } from "herdr";
import { basename } from "./git.js";

export const MOD = "studio-review";
export const VIEW_KEY = "studio.review.view"; // { [spaceId]: { tab, view, at } }
const EDITOR_TABS_KEY = "studio.editor.tabs";
const EDITOR_META_KEY = "studio.editor.meta";
let lastReviewCreateAt = 0;

const tabIds = spaceId => new Set(spaces().find(s => s.id === spaceId)?.tabs.map(t => t.id) ?? []);

function findExistingEditorTab(space, fullPath, on) {
  const meta = shared(EDITOR_META_KEY) ?? {};
  const byMeta = space.tabs.find(t => {
    const m = meta[t.id];
    return m && m.path === fullPath && (m.on ?? null) === (on ?? null);
  });
  if (byMeta) return byMeta.id;

  const key = `${on ?? ""}::${fullPath}`;
  const all = shared(EDITOR_TABS_KEY) ?? {};
  const tid = all[space.id]?.[key];
  if (tid && space.tabs.some(t => t.id === tid)) return tid;
  return null;
}

function findExistingPreviewReviewTab(space, entryTabId) {
  const ids = new Set(space.tabs.map(t => t.id));
  if (entryTabId && ids.has(entryTabId)) return entryTabId;
  const reviewPaneTabs = new Set(panes().filter(p => p.mod === MOD).map(p => p.tab));
  const match = space.tabs.find(t => reviewPaneTabs.has(t.id) && t.name === "Review");
  return match?.id ?? null;
}

export function openFileInEditor(repo, relPath, line = null) {
  if (!repo?.root || !relPath) return null;
  const space = spaces().find(s => s.active);
  if (!space) return null;

  const fullPath = `${repo.root.replace(/\/+$/, "")}/${String(relPath).replace(/^\/+/, "")}`;
  const on = repo.on ?? null;
  const existingId = findExistingEditorTab(space, fullPath, on);
  if (existingId) {
    run("tab.select", { id: existingId });
    return existingId;
  }

  const key = `${on ?? ""}::${fullPath}`;
  const existing = tabIds(space.id);
  const all = { ...(shared(EDITOR_TABS_KEY) ?? {}) };
  const map = { ...(all[space.id] ?? {}) };
  for (const [k, tid] of Object.entries(map)) {
    if (!existing.has(tid)) delete map[k];
  }

  const before = tabIds(space.id);
  run("tab.new", {
    space: space.id,
    name: basename(fullPath),
    mod: "studio-editor",
    props: {
      path: fullPath,
      on,
      repo: repo.root,
      line: line ? Number(line) : null,
      space: space.id,
    },
  });
  const created = [...tabIds(space.id)].find(id => !before.has(id)) ?? null;
  if (created) {
    map[key] = created;
    all[space.id] = map;
    setShared(EDITOR_TABS_KEY, all);
  }
  return created;
}

export async function openFileInIdea(repo, relPath, line = null) {
  if (!repo?.root || !relPath) return;
  const fullPath = `${repo.root.replace(/\/+$/, "")}/${String(relPath).replace(/^\/+/, "")}`;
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
  try {
    const res = await exec("sh", ["-c", script, "open-idea", fullPath, line ? String(line) : ""], { on: repo.on ?? null, timeout: 10000 });
    if (res.code !== 0) {
      notify({ title: "Open in IDEA failed", body: (res.stderr || res.stdout || "").trim(), level: "error", timeout: 4500 });
    }
  } catch (e) {
    notify({ title: "Open in IDEA failed", body: String(e?.message ?? e), level: "error", timeout: 4500 });
  }
}

export function openReview(view, { pinned = false } = {}) {
  const space = spaces().find(s => s.active);
  if (!space) return null;

  if (pinned) {
    const label = view.mode === "all"
      ? "Review · All"
      : `Review · ${basename(view.file?.path)}`;
    run("tab.new", {
      space: space.id,
      name: label,
      mod: MOD,
      props: { role: "diff", pinned: true, space: space.id, view },
    });
    return null;
  }

  const all = { ...(shared(VIEW_KEY) ?? {}) };
  const entry = all[space.id];
  const existingTabId = findExistingPreviewReviewTab(space, entry?.tab);

  all[space.id] = { tab: existingTabId, view, at: Date.now() };
  setShared(VIEW_KEY, all);

  if (existingTabId) {
    run("tab.select", { id: existingTabId });
    return existingTabId;
  }

  // Guard against rapid clicks creating multiple Review tabs before async tab.new completes
  const now = Date.now();
  if (now - lastReviewCreateAt < 600) return null;
  lastReviewCreateAt = now;

  const before = tabIds(space.id);
  run("tab.new", {
    space: space.id,
    name: "Review",
    mod: MOD,
    props: { role: "diff", pinned: false, space: space.id },
  });
  const created = [...tabIds(space.id)].find(id => !before.has(id)) ?? null;
  if (created) {
    setShared(VIEW_KEY, { ...(shared(VIEW_KEY) ?? {}), [space.id]: { ...all[space.id], tab: created } });
  }
  return created;
}
