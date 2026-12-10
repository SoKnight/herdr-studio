import test from "node:test";
import assert from "node:assert/strict";
import {
  agentMachine,
  buildUsageSummary,
  collectTargetMachines,
  groupOpenPanesByMachine,
  mergeUsageReports,
} from "../mods/studio-tabs/usage.js";

const makeProvider = (id, label, status, windows = [], updatedAtMs = 1000) => ({
  id,
  label,
  status,
  updatedAtMs,
  windows,
});

const makeWindow = (key, label, leftPct, extra = {}) => ({
  key,
  label,
  leftPct,
  usedPct: 100 - leftPct,
  resetsAtMs: 1_800_000_000_000,
  resetsInSec: 3600,
  ...extra,
});

test("collectTargetMachines always includes local plus spaces, agents, and ready remotes", () => {
  const targets = collectTargetMachines(
    [{ id: "s1", machine: null }, { id: "s2", machine: "devbox" }],
    [{ address: "gpu/t1", space: "s-unknown" }, { address: "t2", space: "s1" }],
    [
      { name: "ready-only", layout: "ready" },
      { name: "offline-box", layout: "disconnected" },
    ],
  );
  assert.deepEqual(targets, [null, "devbox", "gpu", "ready-only"]);
});

test("groupOpenPanesByMachine separates local and remote panes and preserves order", () => {
  const spaceList = [
    { id: "s-local", machine: null },
    { id: "s-remote", machine: "work" },
  ];
  const agentList = [
    { address: "t1", pane: "p1", space: "s-local", space_name: "local", tab_name: "1", program: { key: "claude" } },
    { address: "work/t2", pane: "p2", space: "s-remote", space_name: "api", tab_name: "fix-auth", program: { key: "agy" } },
    { address: "other/t3", pane: "p3", space: "missing", space_name: "ops", tab_name: "2", program: { key: "grok" } },
  ];
  const paneList = [
    { pane: "p1", cwd: "/Users/me/proj" },
    { pane: "p2", cwd: "/home/dev/api" },
    { pane: "p3", cwd: "/home/dev/ops" },
  ];

  const { byMachine, orderedPaneIds } = groupOpenPanesByMachine(agentList, paneList, spaceList);
  assert.deepEqual(orderedPaneIds, ["t1", "work/t2", "other/t3"]);
  assert.deepEqual(byMachine.get(null), [
    { paneId: "t1", agent: "claude", label: "local 1", cwd: "/Users/me/proj" },
  ]);
  assert.deepEqual(byMachine.get("work"), [
    { paneId: "work/t2", agent: "agy", label: "fix-auth", cwd: "/home/dev/api" },
  ]);
  assert.deepEqual(byMachine.get("other"), [
    { paneId: "other/t3", agent: "grok", label: "ops 2", cwd: "/home/dev/ops" },
  ]);
  assert.equal(agentMachine({ address: "t1", space: "s-local" }, new Map([["s-local", { machine: null }]])), null);
});

test("mergeUsageReports prefers local ok quotas, falls back to remote for no-data or stale, and keeps all sessions", () => {
  const localReport = {
    version: 1,
    generatedAtMs: 5000,
    providers: [
      // Local fresh -> must win over remote fresh
      makeProvider("claude", "Claude", "ok", [makeWindow("5h", "5h", 80)], 4000),
      // Local stale -> should fall back to remote ok
      makeProvider("agy", "Antigravity", "stale", [makeWindow("gemini-5h", "5h", 50, { groupLabel: "Gemini" })], 1000),
      // Local no-data -> should fall back to remote stale
      makeProvider("grok", "Grok", "no-data", [], 0),
    ],
    sessions: [
      { paneId: "t1", agent: "claude", label: "mac-chat", contextTokens: 12000, updatedAtMs: 4500 },
    ],
  };

  const remoteReport = {
    version: 1,
    generatedAtMs: 6000,
    providers: [
      makeProvider("claude", "Claude", "ok", [makeWindow("5h", "5h", 40)], 5500),
      makeProvider("agy", "Antigravity", "ok", [makeWindow("gemini-5h", "5h", 18, { groupLabel: "Gemini" })], 5800),
      makeProvider("grok", "Grok", "stale", [makeWindow("weekly", "7d", 65)], 2000),
    ],
    sessions: [
      { paneId: "devbox/t2", agent: "agy", label: "remote-chat", contextTokens: 84000, updatedAtMs: 5900 },
      { paneId: "devbox/closed", agent: "claude", label: "closed-chat", contextTokens: 5000, updatedAtMs: 3000 },
    ],
  };

  const reports = new Map([
    [null, localReport],
    ["devbox", remoteReport],
  ]);

  const merged = mergeUsageReports(reports, {
    activeMachine: null,
    openPaneIds: ["t1", "devbox/t2"],
  });

  assert.equal(merged.version, 1);
  assert.equal(merged.generatedAtMs, 6000);

  const byId = new Map(merged.providers.map(p => [p.id, p]));
  // Local ok wins even though remote has a newer timestamp
  assert.equal(byId.get("claude").machine, null);
  assert.equal(byId.get("claude").windows[0].leftPct, 80);
  // Local stale falls back to remote ok
  assert.equal(byId.get("agy").machine, "devbox");
  assert.equal(byId.get("agy").windows[0].leftPct, 18);
  // Local no-data falls back to remote stale
  assert.equal(byId.get("grok").machine, "devbox");
  assert.equal(byId.get("grok").windows[0].leftPct, 65);

  // All open sessions from both machines are present; closed pane is filtered out
  assert.deepEqual(merged.sessions.map(s => s.paneId), ["t1", "devbox/t2"]);

  // Summary recomputed from merged providers
  assert.equal(merged.summary.minLeftPct, 18);
  assert.equal(merged.summary.minProvider, "agy");
  assert.equal(merged.summary.minWindowLabel, "Gemini 5h");
  assert.equal(merged.summary.alerts.length, 1);
  assert.equal(merged.summary.alerts[0].threshold, 20);
});

test("mergeUsageReports keeps local stale when remote is also stale and falls back cleanly when local is absent", () => {
  const localStale = {
    version: 1,
    generatedAtMs: 2000,
    providers: [makeProvider("claude", "Claude", "stale", [makeWindow("5h", "5h", 72)], 1500)],
    sessions: [],
  };
  const remoteStale = {
    version: 1,
    generatedAtMs: 2500,
    providers: [makeProvider("claude", "Claude", "stale", [makeWindow("5h", "5h", 30)], 2200)],
    sessions: [{ paneId: "devbox/t9", agent: "claude", label: "r9", updatedAtMs: 2200 }],
  };

  const bothStale = mergeUsageReports(new Map([[null, localStale], ["devbox", remoteStale]]));
  assert.equal(bothStale.providers[0].machine, null);
  assert.equal(bothStale.providers[0].windows[0].leftPct, 72);
  assert.deepEqual(bothStale.sessions.map(s => s.paneId), ["devbox/t9"]);

  // If local collector failed completely, remote still supplies everything
  const remoteOnly = mergeUsageReports(new Map([["devbox", remoteStale]]));
  assert.equal(remoteOnly.providers[0].machine, "devbox");
  assert.equal(remoteOnly.providers[0].windows[0].leftPct, 30);
  assert.equal(remoteOnly.summary.minLeftPct, 30);
  assert.equal(buildUsageSummary(remoteOnly.providers).alerts.length, 0);
});
