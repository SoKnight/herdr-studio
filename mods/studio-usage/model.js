// Pure formatting helpers for the studio-usage panel (no side effects)

export const openPanesArg = (agentList, paneList) => {
  const byPane = new Map((paneList ?? []).map(p => [p.pane, p]));
  return (agentList ?? [])
    .map(a => {
      const key = a.program?.key ?? a.app ?? "";
      const label = /^\d+$/.test(a.tab_name ?? "")
        ? `${a.space_name} ${a.tab_name}`
        : (a.tab_name || a.space_name || key);
      return {
        paneId: a.address,
        agent: key,
        label,
        cwd: byPane.get(a.pane)?.cwd ?? null,
      };
    })
    .filter(p => p.agent && p.paneId);
};

export const leftColor = (leftPct, t) => {
  if (leftPct === null || leftPct === undefined) return t.dim;
  if (leftPct < 20) return t.ansi1;
  if (leftPct < 50) return t.ansi3;
  return t.ansi2;
};

export const pctWidth = pct => {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  return `${Math.round(clamped * 10) / 10}%`;
};

export const fmtDuration = sec => {
  if (sec === null || sec === undefined) return "";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 48) return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
};

export const fmtMinSec = sec => {
  if (sec === null || sec === undefined) return "";
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
};

export const fmtTokens = n => {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
};

export const agoText = (ms, now = Date.now()) => {
  if (!ms) return "";
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};

export const clockStr = ms => (ms ? new Date(ms).toTimeString().slice(0, 5) : "--:--");

export const paceInfo = (w, t) => {
  if (!w) return null;
  if (w.emptyInSec !== null && w.emptyInSec !== undefined) {
    const crit = w.resetsInSec ? w.emptyInSec < w.resetsInSec * 0.5 : w.leftPct < 25;
    return {
      text: `⚠ fast · empty in ~${fmtDuration(w.emptyInSec)}`,
      color: crit ? t.ansi1 : t.ansi3,
    };
  }
  if (w.paceRatio === null || w.paceRatio === undefined) return null;
  if (w.paceState === "fast") return { text: `⚠ fast pace (${w.paceRatio}×)`, color: t.ansi3 };
  if (w.paceState === "warm") return { text: `elevated pace (${w.paceRatio}×)`, color: t.ansi3 };
  return { text: `on pace (${w.paceRatio}×)`, color: t.muted };
};

export const cacheColor = (band, t) => {
  if (band === "low") return t.ansi1;
  if (band === "mid") return t.ansi3;
  if (band === "high") return t.ansi2;
  return t.muted;
};
