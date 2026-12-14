// Pure helpers for resolving a space's effective live folder and auto-derived name.
// When an agent runs under a wrapper (e.g. sudo) on Linux, herdr-core cannot inspect
// /proc/<fg_pid>/cwd and falls back to the terminal's initial creation cwd when syncing
// to remote clients. The usage hook captures the agent's real cwd, which lets us recover
// the true folder and unnamed space title.

export function sessionsMapFromUsage(usage) {
  const map = new Map();
  for (const s of usage?.sessions ?? []) {
    if (s?.paneId) map.set(s.paneId, s);
  }
  return map;
}

export function effectivePaneCwd(pane, sessionsByPane) {
  const sessCwd = pane?.terminal ? sessionsByPane?.get(pane.terminal)?.cwd : null;
  if (typeof sessCwd === "string" && sessCwd.trim()) return sessCwd.trim();
  return pane?.cwd || null;
}

export function folderLabel(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return "";
  const trimmed = cwd.trim().replace(/\/+$/, "") || "/";
  if (trimmed === "~" || /^\/(?:home|Users)\/[^/]+$/.test(trimmed)) return "~";
  return trimmed.split("/").pop() || trimmed;
}

export function resolveSpaceLocations(spaceList, paneList, sessionsByPane) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  const rawCwdBySpace = new Map();
  const overriddenBySpace = new Map();

  for (const s of spaceList ?? []) {
    for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  }

  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of paneList ?? []) {
    const id = spaceByTab.get(pane.tab);
    if (!id) continue;
    if (pane.cwd && !rawCwdBySpace.has(id)) rawCwdBySpace.set(id, pane.cwd);
    if (!cwdBySpace.has(id)) {
      const sessCwd = pane?.terminal ? sessionsByPane?.get(pane.terminal)?.cwd : null;
      const hasSess = typeof sessCwd === "string" && Boolean(sessCwd.trim());
      const eff = hasSess ? sessCwd.trim() : (pane.cwd || null);
      if (eff) {
        cwdBySpace.set(id, eff);
        overriddenBySpace.set(id, hasSess && eff !== (pane.cwd || null));
      }
    }
  }

  const locations = (spaceList ?? []).map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder ?? null;
    const rawCwd = rawCwdBySpace.get(s.id) ?? s.folder ?? null;
    const overridden = Boolean(overriddenBySpace.get(s.id));
    return { machine, cwd, rawCwd, overridden, key: JSON.stringify([machine, cwd]) };
  });

  return { spaceByTab, locations };
}

export function resolveSpaceName(space, location, gitInfo) {
  if (!space) return "";
  if (space.named) return space.name;
  if (location?.overridden && location.cwd) {
    if (gitInfo && !gitInfo.linked && gitInfo.name) return gitInfo.name;
    return folderLabel(location.cwd) || space.name;
  }
  return space.name;
}
