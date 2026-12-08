// Review tab management (reusable preview diff and pinned file/multibuffer tabs)
import { run, setShared, shared, spaces } from "herdr";
import { basename } from "./git.js";

export const MOD = "studio-review";
export const VIEW_KEY = "studio.review.view"; // { [spaceId]: { tab, view, at } }

const tabIds = spaceId => new Set(spaces().find(s => s.id === spaceId)?.tabs.map(t => t.id) ?? []);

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
