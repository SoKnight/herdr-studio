// Multi-machine usage collection helpers: local-first quotas with remote fallback,
// and combined session metrics across all machines.

const ALERT_THRESHOLDS = [20, 10, 5];

export function agentMachine(agent, spaceById) {
  const fromSpace = spaceById?.get(agent?.space)?.machine;
  if (fromSpace) return fromSpace;
  const addr = agent?.address;
  if (typeof addr === "string" && addr.includes("/")) {
    return addr.split("/")[0] || null;
  }
  return null;
}

export function collectTargetMachines(spaceList, agentList, machineList) {
  const spaceById = new Map((spaceList ?? []).map(s => [s.id, s]));
  const remotes = new Set();
  for (const s of spaceList ?? []) {
    if (s?.machine) remotes.add(s.machine);
  }
  for (const a of agentList ?? []) {
    const m = agentMachine(a, spaceById);
    if (m) remotes.add(m);
  }
  for (const m of machineList ?? []) {
    if (m?.name && (!m.layout || m.layout === "ready")) {
      remotes.add(m.name);
    }
  }
  return [null, ...[...remotes].sort()];
}

export function groupOpenPanesByMachine(agentList, paneList, spaceList) {
  const spaceById = new Map((spaceList ?? []).map(s => [s.id, s]));
  const byPane = new Map((paneList ?? []).map(p => [p.pane, p]));
  const byMachine = new Map();
  const orderedPaneIds = [];

  for (const a of agentList ?? []) {
    const key = a?.program?.key ?? a?.app ?? "";
    if (!key || !a?.address) continue;
    const label = /^\d+$/.test(a.tab_name ?? "")
      ? `${a.space_name} ${a.tab_name}`
      : (a.tab_name || a.space_name || key);
    const machine = agentMachine(a, spaceById);
    if (!byMachine.has(machine)) byMachine.set(machine, []);
    byMachine.get(machine).push({
      paneId: a.address,
      agent: key,
      label,
      cwd: byPane.get(a.pane)?.cwd ?? null,
    });
    orderedPaneIds.push(a.address);
  }

  return { byMachine, orderedPaneIds };
}

function providerRank(provider) {
  if (!provider || provider.status === "no-data") return 0;
  if (!Array.isArray(provider.windows) || provider.windows.length === 0) return 0;
  return provider.status === "stale" ? 1 : 2;
}

export function buildUsageSummary(providers) {
  let minLeftPct = null;
  let minWindowLabel = "";
  let minProvider = "";
  let minProviderLabel = "";
  const alerts = [];

  for (const prov of providers ?? []) {
    if (!prov || prov.status === "no-data") continue;
    for (const w of prov.windows ?? []) {
      const left = w?.leftPct;
      if (left === null || left === undefined) continue;
      const wLabel = w.groupLabel ? `${w.groupLabel} ${w.label}` : String(w.label ?? "");
      if (minLeftPct === null || left < minLeftPct) {
        minLeftPct = left;
        minWindowLabel = wLabel;
        minProvider = String(prov.id ?? "");
        minProviderLabel = String(prov.label ?? "");
      }
      if (prov.status === "stale") continue;
      const crossed = ALERT_THRESHOLDS.filter(t => left <= t);
      if (crossed.length > 0) {
        const threshold = Math.min(...crossed);
        const rMs = w.resetsAtMs;
        const rSec = rMs && rMs > 0 ? Math.floor(rMs / 1000) : 0;
        alerts.push({
          key: `${prov.id}:${w.key}:${rSec}:${threshold}`,
          provider: prov.id,
          providerLabel: prov.label,
          window: wLabel,
          threshold,
          leftPct: left,
          resetsInSec: w.resetsInSec,
        });
      }
    }
  }

  return {
    minLeftPct,
    minWindowLabel,
    minProvider,
    minProviderLabel,
    alerts,
  };
}

export function mergeUsageReports(reportsByMachine, { activeMachine = null, openPaneIds = null } = {}) {
  const entries = reportsByMachine instanceof Map
    ? [...reportsByMachine.entries()]
    : Object.entries(reportsByMachine ?? {}).map(([k, v]) => [k === "null" || k === "" ? null : k, v]);

  const valid = entries.filter(([, r]) => r && r.version === 1);
  const localReport = valid.find(([m]) => m === null)?.[1] ?? null;
  const remoteEntries = valid.filter(([m]) => m !== null);

  // Preserve canonical provider order starting from local, then any additional IDs from remotes
  const providerOrder = [];
  const seenProviders = new Set();
  const addIds = report => {
    for (const p of report?.providers ?? []) {
      if (p?.id && !seenProviders.has(p.id)) {
        seenProviders.add(p.id);
        providerOrder.push(p.id);
      }
    }
  };
  if (localReport) addIds(localReport);
  for (const [, r] of remoteEntries) addIds(r);

  // Select each provider: local-first, falling back to remote when local has no data
  // or local is stale while a remote has fresh ("ok") data.
  const providers = [];
  for (const id of providerOrder) {
    const localProv = localReport?.providers?.find(p => p?.id === id) ?? null;
    const remoteCands = [];
    for (const [machine, report] of remoteEntries) {
      const p = report?.providers?.find(item => item?.id === id);
      if (p) remoteCands.push({ machine, provider: p });
    }
    remoteCands.sort((a, b) => {
      const rankDiff = providerRank(b.provider) - providerRank(a.provider);
      if (rankDiff !== 0) return rankDiff;
      const timeDiff = (b.provider.updatedAtMs ?? 0) - (a.provider.updatedAtMs ?? 0);
      if (timeDiff !== 0) return timeDiff;
      const activeDiff = (b.machine === activeMachine ? 1 : 0) - (a.machine === activeMachine ? 1 : 0);
      if (activeDiff !== 0) return activeDiff;
      return String(a.machine).localeCompare(String(b.machine));
    });

    const bestRemote = remoteCands[0] ?? null;
    const localRank = providerRank(localProv);
    const remoteRank = providerRank(bestRemote?.provider);

    let chosen = localProv;
    let chosenMachine = null;
    if (localRank === 2) {
      chosen = localProv;
      chosenMachine = null;
    } else if (localRank === 1) {
      if (remoteRank === 2) {
        chosen = bestRemote.provider;
        chosenMachine = bestRemote.machine;
      } else {
        chosen = localProv;
        chosenMachine = null;
      }
    } else if (remoteRank > 0) {
      chosen = bestRemote.provider;
      chosenMachine = bestRemote.machine;
    } else if (!localProv && bestRemote) {
      chosen = bestRemote.provider;
      chosenMachine = bestRemote.machine;
    }

    if (chosen) {
      providers.push({ ...chosen, machine: chosenMachine });
    }
  }

  // Merge all sessions across all machines, deduplicated by paneId
  const sessionByPane = new Map();
  for (const [, report] of valid) {
    for (const s of report?.sessions ?? []) {
      if (!s?.paneId) continue;
      const prev = sessionByPane.get(s.paneId);
      if (!prev || (s.updatedAtMs ?? 0) > (prev.updatedAtMs ?? 0)) {
        sessionByPane.set(s.paneId, s);
      }
    }
  }

  let sessions;
  if (Array.isArray(openPaneIds)) {
    const added = new Set();
    sessions = [];
    for (const paneId of openPaneIds) {
      if (added.has(paneId)) continue;
      const s = sessionByPane.get(paneId);
      if (s) {
        sessions.push(s);
        added.add(paneId);
      }
    }
  } else {
    sessions = [...sessionByPane.values()];
  }

  let generatedAtMs = 0;
  for (const [, report] of valid) {
    if ((report.generatedAtMs ?? 0) > generatedAtMs) generatedAtMs = report.generatedAtMs;
  }

  return {
    version: 1,
    generatedAtMs: generatedAtMs || Date.now(),
    providers,
    sessions,
    summary: buildUsageSummary(providers),
  };
}
