// Review tab management (reusable preview diff and pinned file/multibuffer tabs)
import { run, setShared, shared, spaces } from "herdr";
import { basename } from "./git.js";

export const MOD = "studio-review";
export const VIEW_KEY = "studio.review.view"; // { [spaceId]: { tab, view, at } }
const EDITOR_TABS_KEY = "studio.editor.tabs";

const tabIds = spaceId => new Set(spaces().find(s => s.id === spaceId)?.tabs.map(t => t.id) ?? []);

export function openFileInEditor(repo, relPath, line = null) {
  if (!repo?.root || !relPath) return null;
  const space = spaces().find(s => s.active);
  if (!space) return null;

  const fullPath = `${repo.root.replace(/\/+$/, "")}/${String(relPath).replace(/^\/+/, "")}`;
  const on = repo.on ?? null;
  const key = `${on ?? ""}::${fullPath}`;
  const existing = tabIds(space.id);
  const all = { ...(shared(EDITOR_TABS_KEY) ?? {}) };
  const map = { ...(all[space.id] ?? {}) };

  for (const [k, tid] of Object.entries(map)) {
    if (!existing.has(tid)) delete map[k];
  }

  if (map[key] && existing.has(map[key])) {
    all[space.id] = map;
    setShared(EDITOR_TABS_KEY, all);
    run("tab.select", { id: map[key] });
    return map[key];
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
  const exists = entry?.tab && tabIds(space.id).has(entry.tab);

  all[space.id] = { tab: exists ? entry.tab : null, view, at: Date.now() };
  setShared(VIEW_KEY, all);

  if (exists) {
    run("tab.select", { id: entry.tab });
    return entry.tab;
  }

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
