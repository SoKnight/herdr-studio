import test from "node:test";
import assert from "node:assert/strict";
import {
  folderLabel,
  resolveSpaceLocations,
  resolveSpaceName,
  sessionsMapFromUsage,
} from "../mods/studio-side/resolve.js";

test("resolveSpaceLocations and resolveSpaceName recover true space cwd/name when remote pane cwd is stale", () => {
  const spaceList = [
    {
      id: "workstation/sp-platform",
      name: "universe-desk",
      named: false,
      folder: "/home/soknight",
      machine: "workstation",
      tabs: [{ id: "workstation/tb-1" }, { id: "workstation/tb-2" }],
    },
    {
      id: "workstation/sp-desk",
      name: "universe-gate",
      named: false,
      folder: "/home/soknight/Development/starmc/universe-gate",
      machine: "workstation",
      tabs: [{ id: "workstation/tb-3" }],
    },
    {
      id: "workstation/sp-home",
      name: "infrastructure",
      named: false,
      folder: "/home/soknight/Development/starmc/infrastructure",
      machine: "workstation",
      tabs: [{ id: "workstation/tb-4" }],
    },
    {
      id: "workstation/sp-custom",
      name: "My Custom Space",
      named: true,
      folder: "/home/soknight/Development/starmc/universe-desk",
      machine: "workstation",
      tabs: [{ id: "workstation/tb-5" }],
    },
  ];

  const paneList = [
    { pane: "p1", tab: "workstation/tb-1", terminal: "workstation/t2x", cwd: "/home/soknight/Development/starmc/universe-desk" },
    { pane: "p2", tab: "workstation/tb-2", terminal: "workstation/t3p", cwd: "/home/soknight/Development/starmc/universe-platform" },
    { pane: "p3", tab: "workstation/tb-3", terminal: "workstation/t3z", cwd: "/home/soknight/Development/starmc/universe-gate" },
    { pane: "p4", tab: "workstation/tb-4", terminal: "workstation/t3w", cwd: "/home/soknight/Development/starmc/infrastructure" },
    { pane: "p5", tab: "workstation/tb-5", terminal: "workstation/t99", cwd: "/home/soknight/Development/starmc/universe-desk" },
  ];

  const sessions = sessionsMapFromUsage({
    sessions: [
      { paneId: "workstation/t2x", cwd: "/home/soknight/Development/starmc/universe-platform" },
      { paneId: "workstation/t3z", cwd: "/home/soknight/Development/starmc/universe-desk" },
      { paneId: "workstation/t3w", cwd: "/home/soknight" },
      { paneId: "workstation/t99", cwd: "/home/soknight/Development/starmc/universe-platform" },
    ],
  });

  const { locations } = resolveSpaceLocations(spaceList, paneList, sessions);

  assert.equal(locations[0].cwd, "/home/soknight/Development/starmc/universe-platform");
  assert.equal(locations[0].overridden, true);
  assert.equal(resolveSpaceName(spaceList[0], locations[0], { name: "universe-platform", linked: false }), "universe-platform");

  assert.equal(locations[1].cwd, "/home/soknight/Development/starmc/universe-desk");
  assert.equal(locations[1].overridden, true);
  assert.equal(resolveSpaceName(spaceList[1], locations[1], null), "universe-desk");

  assert.equal(locations[2].cwd, "/home/soknight");
  assert.equal(locations[2].overridden, true);
  assert.equal(resolveSpaceName(spaceList[2], locations[2], null), "~");

  // Explicitly named spaces are never renamed
  assert.equal(locations[3].overridden, true);
  assert.equal(resolveSpaceName(spaceList[3], locations[3], { name: "universe-platform", linked: false }), "My Custom Space");
});

test("resolveSpaceName preserves worktree folder name for linked worktrees and formats home paths", () => {
  const wtSpace = { id: "s1", name: "old", named: false, folder: "/tmp/old", machine: null, tabs: [{ id: "tb1" }] };
  const loc = { cwd: "/Users/me/proj-feat-auth", rawCwd: "/tmp/old", overridden: true };
  assert.equal(resolveSpaceName(wtSpace, loc, { name: "proj", linked: true }), "proj-feat-auth");
  assert.equal(resolveSpaceName(wtSpace, loc, { name: "proj", linked: false }), "proj");

  assert.equal(folderLabel("/Users/soknight/"), "~");
  assert.equal(folderLabel("/home/soknight"), "~");
  assert.equal(folderLabel("/home/soknight/Development/starmc/universe-platform/"), "universe-platform");
});
