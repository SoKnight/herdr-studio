// Open or focus a file in a studio-editor tab (avoids duplicate tabs per space)
import { run, setShared, shared, spaces } from "herdr";
import { basename } from "./io.js";

export const EDITOR_MOD = "studio-editor";
export const EDITOR_TABS_KEY = "studio.editor.tabs"; // { [spaceId]: { [fileKey]: tabId } }
const EDITOR_META_KEY = "studio.editor.meta";

const tabIds = spaceId => new Set(spaces().find(s => s.id === spaceId)?.tabs.map(t => t.id) ?? []);

export function fileTabKey(path, on = null) {
  return `${on ?? ""}::${path}`;
}

export function openFileInEditorTab({ path, on = null, repo = null, line = null }) {
  if (!path) return null;
  const space = spaces().find(s => s.active);
  if (!space) return null;

  const meta = shared(EDITOR_META_KEY) ?? {};
  const byMeta = space.tabs.find(t => {
    const m = meta[t.id];
    return m && m.path === path && (m.on ?? null) === (on ?? null);
  });
  if (byMeta) {
    run("tab.select", { id: byMeta.id });
    return byMeta.id;
  }

  const key = fileTabKey(path, on);
  const existingTabs = tabIds(space.id);
  const all = { ...(shared(EDITOR_TABS_KEY) ?? {}) };
  const map = { ...(all[space.id] ?? {}) };

  // Prune closed tabs
  for (const [k, tid] of Object.entries(map)) {
    if (!existingTabs.has(tid)) delete map[k];
  }

  if (map[key] && existingTabs.has(map[key])) {
    all[space.id] = map;
    setShared(EDITOR_TABS_KEY, all);
    run("tab.select", { id: map[key] });
    return map[key];
  }

  const before = tabIds(space.id);
  run("tab.new", {
    space: space.id,
    name: basename(path),
    mod: EDITOR_MOD,
    props: {
      path,
      on: on ?? null,
      repo: repo ?? null,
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
