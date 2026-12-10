import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking, settings } from "herdr";
import { copyTextToClipboard, openFileJumpOverlay } from "./file-jump.js";

const stop = (_e, cx) => cx.stop_propagation();
const monoFont = () => settings().font_family ?? "JetBrains Mono";
const escHtml = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const selectableBlock = (id, text) => TextView.html(id, `<span>${escHtml(text).replace(/\n/g, "<br>")}</span>`).selectable(true).scrollable(false);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const TASK_ROW_H = 24;
const TASK_ROW_STEP = 26;
const WORKER_ROW_H = 22;
const WORKER_ROW_STEP = 25;

export function initVizAnim(view) {
  view.vizAnimRunId = null;
  view.vizTaskRows = [];
  view.vizWorkerRows = [];
  view.vizEnterTimer = null;
  view.vizPruneTimer = null;
  view.vizFadeIn = false;
  view.vizFadeTimer = null;
}

export function disposeVizAnim(view) {
  view.vizEnterTimer?.cancel?.();
  view.vizEnterTimer = null;
  view.vizPruneTimer?.cancel?.();
  view.vizPruneTimer = null;
  view.vizFadeTimer?.cancel?.();
  view.vizFadeTimer = null;
}

export function resetVizAnim(view) {
  disposeVizAnim(view);
  view.vizAnimRunId = null;
  view.vizTaskRows = [];
  view.vizWorkerRows = [];
  view.vizFadeIn = false;
}

export function triggerVizFade(view, cx) {
  if (checking() || view.closed || !cx?.timer) return;
  view.vizFadeIn = true;
  view.vizFadeTimer?.cancel?.();
  view.vizFadeTimer = cx.timer.after(16, cx => {
    if (view.closed) return;
    view.vizFadeTimer = null;
    view.vizFadeIn = false;
    cx.notify();
  });
}

export function isCancelledRun(r) {
  return Boolean(r) && r.state !== "live" && (
    r.exitCode === 130 || r.exitCode === 143 || r.exitCode === 137 ||
    r.reason === "killed" || r.reason === "interrupted"
  );
}

function isFailedRun(r, build) {
  return Boolean(r) && r.state !== "live" && !isCancelledRun(r) && (
    build?.outcome === "failed" || (r.exitCode != null && r.exitCode !== 0)
  );
}

function effectiveTaskStatus(status, r, build) {
  if (status !== "running" || !r || r.state === "live") return status;
  if (isCancelledRun(r)) return "cancelled";
  if (isFailedRun(r, build)) return "aborted";
  return "executed";
}

function computeLatestTasks(tasks, filter, r = null, build = null) {
  const filtered = (tasks ?? []).filter(tk => {
    const st = effectiveTaskStatus(tk.status, r, build);
    if (filter === "active") return st === "running" || st === "executed" || st === "failed" || st === "cancelled" || st === "aborted";
    if (filter === "failed") return st === "failed" || st === "aborted" || (tk.errorCount ?? 0) > 0;
    return true;
  });
  const isPinned = tk => {
    const st = effectiveTaskStatus(tk.status, r, build);
    return st === "running" || st === "cancelled" || st === "aborted";
  };
  const pinnedTasks = filtered.filter(isPinned);
  const otherTasks = filtered.filter(tk => !isPinned(tk));
  return { filtered, latest: [...pinnedTasks, ...otherTasks.slice().reverse()].slice(0, 5) };
}

function computeSortedWorkers(workers) {
  const list = workers ?? [];
  return [...list.filter(w => w.state === "busy"), ...list.filter(w => w.state !== "busy")];
}

function reconcileAnimatedRows(prevRows, nextItems, getKey, now) {
  const prevByKey = new Map((prevRows ?? []).map(row => [row.key, row]));
  const nextKeys = new Set();
  const rows = [];
  let hasEntering = false;

  nextItems.forEach((item, idx) => {
    const key = getKey(item);
    nextKeys.add(key);
    const prev = prevByKey.get(key);
    if (prev && prev.phase === "enter") {
      hasEntering = true;
      rows.push({ key, item, index: idx, phase: "enter", leaveAt: 0 });
    } else if (prev) {
      rows.push({ key, item, index: idx, phase: "stay", leaveAt: 0 });
    } else {
      const phase = checking() ? "stay" : "enter";
      if (phase === "enter") hasEntering = true;
      rows.push({ key, item, index: idx, phase, leaveAt: 0 });
    }
  });

  let hasLeaving = false;
  for (const prev of prevRows ?? []) {
    if (nextKeys.has(prev.key)) continue;
    if (prev.phase === "enter") continue;
    hasLeaving = true;
    rows.push({
      key: prev.key,
      item: prev.item,
      index: prev.index,
      phase: "leave",
      leaveAt: prev.phase === "leave" ? prev.leaveAt : now,
    });
  }

  return { rows, hasEntering, hasLeaving };
}

function schedulePrune(view, cx) {
  view.vizPruneTimer?.cancel?.();
  view.vizPruneTimer = cx.timer.after(200, cx => {
    if (view.closed) return;
    view.vizPruneTimer = null;
    const now = Date.now();
    const keepFresh = row => row.phase !== "leave" || now - row.leaveAt < 180;
    const prevTasks = view.vizTaskRows ?? [];
    const prevWorkers = view.vizWorkerRows ?? [];
    view.vizTaskRows = prevTasks.filter(keepFresh);
    view.vizWorkerRows = prevWorkers.filter(keepFresh);
    const changed = view.vizTaskRows.length !== prevTasks.length || view.vizWorkerRows.length !== prevWorkers.length;
    const stillLeaving = view.vizTaskRows.some(r => r.phase === "leave") || view.vizWorkerRows.some(r => r.phase === "leave");
    if (stillLeaving) schedulePrune(view, cx);
    if (changed) cx.notify();
  });
}

export function syncVizAnim(view, cx) {
  if (checking() || view.closed || !cx?.timer) return;
  const data = view.inspectData;
  if (!data) {
    view.vizTaskRows = [];
    view.vizWorkerRows = [];
    return;
  }
  if (view.vizAnimRunId !== data.runId) {
    view.vizTaskRows = [];
    view.vizWorkerRows = [];
    view.vizAnimRunId = data.runId;
  }
  const now = Date.now();
  const r = view.currentRun?.() ?? null;
  const { latest } = computeLatestTasks(data.tasks ?? [], view.taskFilter || "all", r, data.build);
  const taskRes = reconcileAnimatedRows(view.vizTaskRows ?? [], latest, tk => tk.path, now);
  view.vizTaskRows = taskRes.rows;

  const sortedWorkers = computeSortedWorkers(data.workers ?? []);
  const workerRes = reconcileAnimatedRows(view.vizWorkerRows ?? [], sortedWorkers, w => String(w.slot), now);
  view.vizWorkerRows = workerRes.rows;

  if (taskRes.hasEntering || workerRes.hasEntering) {
    view.vizEnterTimer?.cancel?.();
    view.vizEnterTimer = cx.timer.after(16, cx => {
      if (view.closed) return;
      view.vizEnterTimer = null;
      let changed = false;
      for (const row of view.vizTaskRows ?? []) {
        if (row.phase === "enter") { row.phase = "stay"; changed = true; }
      }
      for (const row of view.vizWorkerRows ?? []) {
        if (row.phase === "enter") { row.phase = "stay"; changed = true; }
      }
      if (changed) cx.notify();
    });
  }

  if (taskRes.hasLeaving || workerRes.hasLeaving) {
    schedulePrune(view, cx);
  }
}

const pctWidth = pct => {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  return `${Math.round(clamped * 10) / 10}%`;
};

const pill = (t, text, color, bgAlpha = "1E") => h_flex().h(18).px(6).flex_none().items_center().rounded(5)
  .bg(color + bgAlpha).border(1).border_color(color + "44")
  .text_size(10).font_medium().text_color(color)
  .child(text);

const statPill = (text, color) => h_flex().h(20).px(7).gap(5).flex_none().items_center().rounded(6)
  .bg(color + "1A").border(1).border_color(color + "38")
  .child(div().size(5).rounded_full().flex_none().bg(color))
  .child(div().text_size(10.5).font_medium().text_color(color).child(text));

const metricTile = (t, label, value, color = t.foreground) => v_flex().flex_none().px(10).py(6).gap(2)
  .rounded(7).bg(t.raised).border(1).border_color(t.border)
  .child(div().text_size(10).text_color(t.dim).child(label))
  .child(div().font_family(monoFont()).text_size(12).font_semibold().text_color(color).child(String(value)));

function taskStatusMeta(t, status) {
  switch (status) {
    case "running":    return { badge: "RUNNING",    color: t.working, spin: true };
    case "cancelled":  return { badge: "STOPPED",    color: t.ansi3,   spin: false };
    case "aborted":    return { badge: "ABORTED",    color: t.ansi1,   spin: false };
    case "failed":     return { badge: "FAILED",     color: t.ansi1,   spin: false };
    case "executed":   return { badge: "DONE",       color: t.ansi2,   spin: false };
    case "from-cache": return { badge: "CACHE",      color: t.ansi6,   spin: false };
    case "up-to-date": return { badge: "UP-TO-DATE", color: t.dim,     spin: false };
    case "no-source":  return { badge: "NO-SOURCE",  color: t.dim,     spin: false };
    case "skipped":    return { badge: "SKIPPED",    color: t.dim,     spin: false };
    default:           return { badge: null,         color: t.muted,   spin: false };
  }
}

function renderAccentCard(t, stripeColor, bodyEl) {
  return h_flex().w_full().flex_none().rounded(9).overflow_hidden().bg(t.surface).border(1).border_color(t.border)
    .child(div().w(3).flex_none().bg(stripeColor))
    .child(v_flex().flex_1().min_w(0).p(11).gap(6).child(bodyEl));
}

function renderIssueCard(view, t, r, iss, idx) {
  const sevColor = iss.severity === "warning" ? t.ansi3 : t.ansi1;
  const sevLabel = iss.severity === "warning" ? "WARN" : "ERROR";
  const detailLines = iss.detail ? iss.detail.split("\n").slice(0, 6) : [];
  const ref = iss.ref;
  const locText = ref ? `${ref.displayPath}:${ref.line}${ref.column ? `:${ref.column}` : ""}` : "";
  const copyPayload = `${iss.title}${ref ? ` (${ref.displayPath}:${ref.line})` : ""}${iss.detail ? `\n${iss.detail}` : ""}`;

  return h_flex().id(`viz-iss-${idx}`).w_full().flex_none().rounded(8).overflow_hidden()
    .bg(t.surface).border(1).border_color(t.border)
    .child(div().w(3).flex_none().bg(sevColor))
    .child(v_flex().flex_1().min_w(0).p(10).gap(6)
      .child(h_flex().w_full().justify_between().items_center().gap(6)
        .child(h_flex().gap(5).items_center().flex_wrap().min_w(0)
          .child(pill(t, sevLabel, sevColor, "22"))
          .when(Boolean(iss.kind), el => el.child(pill(t, String(iss.kind).toUpperCase(), t.muted, "16")))
          .when(Boolean(iss.task), el => el.child(div().px(6).h(18).flex().items_center().rounded(5)
            .bg(t.raised).border(1).border_color(t.border).font_family(monoFont()).text_size(10).text_color(t.muted)
            .child(iss.task))))
        .child(div().id(`viz-copy-${idx}`).px(7).py(2).flex_none().rounded(5).cursor_pointer()
          .bg(t.raised).border(1).border_color(t.border).text_size(10).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => copyTextToClipboard(copyPayload, "Copied diagnostic", r.machine ?? view.machine, cx))
          .child("Copy")))
      .child(div().w_full().text_size(12).font_semibold().text_color(t.foreground)
        .child(selectableBlock(`viz-iss-title-${idx}`, iss.title)))
      .when(detailLines.length > 0, el => el.child(div().w_full().px(9).py(7).rounded(6)
        .bg(t.raised).border(1).border_color(t.border).font_family(monoFont()).text_size(11).text_color(t.muted)
        .child(selectableBlock(`viz-iss-detail-${idx}`, detailLines.join("\n")))))
      .when(Boolean(ref), el => el.child(h_flex().w_full().pt(1).items_center()
        .child(h_flex().id(`viz-jump-${idx}`).h(24).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
          .bg(t.accent + "1A").border(1).border_color(t.accent + "48")
          .text_size(11).font_medium().text_color(t.accent)
          .hover(s => s.bg(t.accent + "2E").border_color(t.accent))
          .tooltip(`Open ${ref.path} at line ${ref.line}`)
          .on_mouse_down("left", stop)
          .on_click(() => openFileJumpOverlay(ref, iss, r.repo || view.repo, r.machine ?? view.machine))
          .child(svg("mods/files/file.svg").size(12).flex_none())
          .child(div().max_w(420).truncate().font_family(monoFont()).child(locText))
          .child(div().text_size(11).child("↗"))))));
}

function renderBanner(view, t, r, data, showMonitor = false) {
  const live = r.state === "live";
  const build = data.build ?? {};
  const stats = data.stats ?? {};
  const tasks = data.tasks ?? [];
  const outcome = build.outcome;

  const cancelled = isCancelledRun(r);
  const failed = isFailedRun(r, build);

  let statusColor = t.muted;
  let headline = live ? "Running" : (r.exitCode === 0 ? "Finished (0)" : (r.exitCode != null ? `Exit ${r.exitCode}` : (r.reason || "Finished")));
  if (live) {
    statusColor = t.working;
    if (build.phase) {
      headline = build.percent != null ? `${build.phase} · ${build.percent}%` : build.phase;
    } else {
      headline = r.jvmPid ? `RUNNING · PID ${r.jvmPid}` : "RUNNING";
    }
  } else if (cancelled) {
    statusColor = t.ansi3;
    headline = r.exitCode != null ? `Stopped (exit ${r.exitCode})` : "Stopped";
  } else if (outcome === "success" || r.exitCode === 0) {
    statusColor = t.ansi2;
    headline = outcome === "success"
      ? (build.duration ? `BUILD SUCCESSFUL in ${build.duration}` : "BUILD SUCCESSFUL")
      : "Completed successfully";
  } else if (failed) {
    statusColor = t.ansi1;
    headline = outcome === "failed"
      ? (build.duration ? `BUILD FAILED in ${build.duration}` : "BUILD FAILED")
      : `Failed (exit ${r.exitCode})`;
  }
  const barColor = live ? t.accent : (cancelled ? t.ansi3 : (failed ? t.ansi1 : t.ansi2));

  const cacheLabel = build.configCache === "reused"
    ? "Config cache reused"
    : (build.configCache === "stored" ? "Config cache stored" : (build.configCache === "calculating" ? "Calculating graph" : null));

  const isTasks = (view.vizSubTab || "result") === "tasks";
  const subToggle = (val, label, width) => {
    const on = (view.vizSubTab || "result") === val;
    return div().id(`viz-sub-${val}`).w(width).h(18).flex().items_center().justify_center()
      .rounded(4).cursor_pointer().text_size(10.5)
      .when(on, el => el.font_medium().text_color(t.foreground))
      .when(!on, el => el.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        if (view.vizSubTab === val) return;
        view.vizSubTab = val;
        triggerVizFade(view, cx);
        if (val === "tasks") syncVizAnim(view, cx);
        cx.notify();
      })
      .child(label);
  };
  const fillPx = Math.round(Math.max(0, Math.min(100, Number(build.percent) || 0)) * 1.08);

  return h_flex().w_full().flex_none().px(12).py(8).gap(10).items_center().justify_between()
    .rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().gap(8).items_center().min_w(0)
      .when(live, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(statusColor).spin(900)))
      .when(!live, el => el.child(div().size(8).rounded_full().flex_none().bg(statusColor)))
      .child(div().truncate().text_size(12).font_semibold().text_color(t.foreground).child(headline))
      .when(build.percent != null, el => el.child(div().w(108).h(5).flex_none().rounded_full().bg(t.raised).overflow_hidden()
        .child(div().id("viz-progress-fill").h_full().w(fillPx).rounded_full()
          .bg(barColor)
          .spring("width", { response: 240, damping: 1 }))))
      .when(Boolean(build.elapsed), el => el.child(div().font_family(monoFont()).text_size(10.5).text_color(t.dim).child(build.elapsed)))
      .when(Boolean(cacheLabel), el => el.child(pill(t, cacheLabel, t.muted, "14"))))
    .child(h_flex().gap(5).flex_none().items_center()
      .when(!live && tasks.length > 0, el => el.child(h_flex().relative().h(22).p(1).flex_none().items_center()
        .rounded(5).bg(t.raised).border(1).border_color(t.border)
        .child(div().id("viz-sub-pill").absolute().top(1).h(18)
          .left(isTasks ? 51 : 1).w(isTasks ? 68 : 50)
          .rounded(4).bg(t.selected)
          .spring("left", { response: 180, damping: 0.92 })
          .spring("width", { response: 180, damping: 0.92 }))
        .child(subToggle("result", "Result", 50))
        .child(subToggle("tasks", `Tasks (${tasks.length})`, 68))))
      .when(!showMonitor && (stats.totalTasks ?? 0) > 0, el => el.child(pill(t, `${stats.totalTasks} tasks`, t.muted, "16")))
      .when(!showMonitor && (stats.executed ?? 0) > 0, el => el.child(pill(t, `${stats.executed} ran`, t.ansi2)))
      .when(!showMonitor && (stats.cached ?? 0) > 0, el => el.child(pill(t, `${stats.cached} cache`, t.ansi6)))
      .when(!showMonitor && (stats.upToDate ?? 0) > 0, el => el.child(pill(t, `${stats.upToDate} up-to-date`, t.dim, "16")))
      .when((stats.errors ?? 0) > 0, el => el.child(statPill(plural(stats.errors, "error", "errors"), t.ansi1)))
      .when((stats.warnings ?? 0) > 0, el => el.child(statPill(plural(stats.warnings, "warning", "warnings"), t.ansi3))));
}

function renderWorkersSection(view, t, r, build, workers, liveGradle) {
  const live = r.state === "live";
  const cancelled = isCancelledRun(r);
  const failed = isFailedRun(r, build);
  const activeCount = workers.filter(w => w.state === "busy").length;
  let headerText;
  if (live) {
    headerText = workers.length > 0
      ? (activeCount > 0 ? `WORKERS · ${activeCount}/${workers.length} ACTIVE` : `WORKERS · ${workers.length} IDLE`)
      : "WORKERS · INITIALIZING";
  } else if (cancelled) {
    headerText = activeCount > 0 ? `WORKERS · ${activeCount}/${workers.length} STOPPED` : "WORKERS · STOPPED";
  } else if (failed) {
    headerText = activeCount > 0 ? `WORKERS · ${activeCount}/${workers.length} ABORTED` : "WORKERS · STOPPED";
  } else {
    headerText = "WORKERS · FINISHED";
  }
  const busyDotColor = live ? t.ansi2 : (cancelled ? t.ansi3 : (failed ? t.ansi1 : t.dim));
  const sorted = computeSortedWorkers(workers);
  const rows = view.vizAnimRunId === r.runId
    ? (view.vizWorkerRows ?? [])
    : sorted.map((item, index) => ({ key: String(item.slot), item, index, phase: "stay" }));
  const visibleCount = rows.filter(x => x.phase !== "leave").length;
  const stageH = visibleCount > 0 ? visibleCount * WORKER_ROW_STEP - 3 : 0;

  return v_flex().w_full().max_h_full().min_h(0).p(9).gap(6).rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().w_full().flex_none().pb(2).justify_between().items_center()
      .child(div().text_size(10).font_semibold().text_color(t.dim).child(headerText)))
    .when(workers.length === 0 && liveGradle, el => el.child(h_flex().flex_none().gap(6).items_center().py(2)
      .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
      .child(div().text_size(11).text_color(t.muted).child("Waiting for Gradle daemon workers…"))))
    .when(rows.length > 0, el => el.child(v_flex().id("viz-workers-scroll").w_full().min_h(0)
      .overflow_y_scroll().track_scroll(view.vizLeftScroll)
      .child(div().id("viz-workers-stage").relative().w_full().flex_none().h(stageH).overflow_hidden()
        .transition("height", { duration: 150, easing: "ease-out" })
        .children(rows.map(entry => {
          const w = entry.item;
          const busy = w.state === "busy";
          const label = w.task || w.detail || w.raw || "WORKING";
          const y = entry.index * WORKER_ROW_STEP;
          const x = entry.phase === "enter" ? -14 : (entry.phase === "leave" ? 18 : 0);
          const op = entry.phase === "stay" ? 1 : 0;
          return h_flex().id(`viz-w-slot-${entry.key}`).absolute().left(x).w_full().top(y).h(WORKER_ROW_H)
            .px(6).gap(6).items_center().rounded(5).opacity(op)
            .bg(busy ? t.raised : "#00000000")
            .transition("left", { duration: 150, easing: "ease-out" })
            .transition("opacity", { duration: 140, easing: "ease-out" })
            .when(busy, el2 => el2.child(div().size(6).rounded_full().flex_none().bg(busyDotColor)))
            .when(!busy, el2 => el2.child(div().size(6).rounded_full().flex_none().border(1).border_color(t.dim)))
            .child(div().w(18).flex_none().font_family(monoFont()).text_size(10).text_color(t.dim).child(`#${w.slot}`))
            .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).text_size(11)
              .text_color(busy ? t.foreground : t.dim).child(busy ? label : "IDLE"))
            .when(busy && Boolean(w.task && w.detail), el2 => el2.child(div().max_w(110).truncate().text_size(10).text_color(t.dim).child(w.detail)));
        })))));
}

function renderTasksPanel(view, t, r, build, tasks, stats = {}) {
  const filter = view.taskFilter || "all";
  const { filtered, latest } = computeLatestTasks(tasks, filter, r, build);
  const rows = view.vizAnimRunId === r.runId
    ? (view.vizTaskRows ?? [])
    : latest.map((item, index) => ({ key: item.path, item, index, phase: "stay" }));
  const visibleCount = rows.filter(x => x.phase !== "leave").length;
  const listH = visibleCount > 0 ? visibleCount * TASK_ROW_STEP - 2 : 0;

  const live = r.state === "live";
  const cancelled = isCancelledRun(r);
  const failedRun = isFailedRun(r, build);
  const totalCount = stats.totalTasks ?? tasks.length;
  const runningCount = stats.running ?? 0;
  const executedCount = stats.executed ?? 0;
  const cachedCount = stats.cached ?? 0;
  const upToDateCount = stats.upToDate ?? 0;
  const reusedCount = cachedCount + upToDateCount;
  const failedCount = stats.failed ?? 0;
  const headerTitle = filter !== "all" ? `TASKS · ${filtered.length}/${tasks.length}` : `TASKS · ${tasks.length}`;
  const filterIdx = filter === "active" ? 1 : (filter === "failed" ? 2 : 0);

  let runTileLabel = "Running";
  let runTileValue = live ? runningCount : 0;
  let runTileColor = live && runningCount > 0 ? t.working : t.dim;
  if (!live && cancelled) {
    runTileLabel = "Stopped";
    runTileValue = runningCount;
    runTileColor = runningCount > 0 ? t.ansi3 : t.dim;
  } else if (!live && failedRun) {
    runTileLabel = "Aborted";
    runTileValue = runningCount;
    runTileColor = runningCount > 0 ? t.ansi1 : t.dim;
  }

  const filterChip = (val, label) => {
    const on = filter === val;
    return div().id(`viz-tf-${val}`).w(44).h(18).flex().items_center().justify_center()
      .rounded(4).cursor_pointer().text_size(10)
      .when(on, el => el.font_medium().text_color(t.foreground))
      .when(!on, el => el.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        if (view.taskFilter === val) return;
        view.taskFilter = val;
        syncVizAnim(view, cx);
        cx.notify();
      })
      .child(label);
  };

  const statTile = (id, label, value, color = t.foreground, tip = null) => v_flex().id(id).flex_1().min_w(0)
    .px(8).py(5).gap(1).rounded(7).bg(t.raised).border(1).border_color(t.border)
    .when(Boolean(tip), el => el.tooltip(tip))
    .child(div().text_size(10).text_color(t.dim).truncate().child(label))
    .child(div().font_family(monoFont()).text_size(12).font_semibold().text_color(color).truncate().child(String(value)));

  return v_flex().w_full().flex_none().p(9).gap(7).rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().w_full().flex_none().justify_between().items_center().gap(6)
      .child(div().text_size(10).font_semibold().text_color(t.dim).child(headerTitle))
      .child(h_flex().relative().h(22).p(1).flex_none().items_center().rounded(5).bg(t.raised).border(1).border_color(t.border)
        .child(div().id("viz-tf-pill").absolute().top(1).h(18).w(44).left(1 + filterIdx * 44)
          .rounded(4).bg(t.selected).spring("left", { response: 180, damping: 0.92 }))
        .child(filterChip("all", "All"))
        .child(filterChip("active", "Active"))
        .child(filterChip("failed", "Failed"))))
    .child(h_flex().w_full().flex_none().gap(6)
      .child(statTile("viz-tile-total", "Total", totalCount, t.foreground))
      .child(statTile("viz-tile-run", runTileLabel, runTileValue, runTileColor))
      .child(statTile("viz-tile-exec", "Executed", executedCount, executedCount > 0 ? t.ansi2 : t.dim))
      .child(statTile("viz-tile-reused", "Reused", reusedCount, reusedCount > 0 ? t.ansi6 : t.dim, `${cachedCount} from cache · ${upToDateCount} up-to-date`))
      .child(statTile("viz-tile-fail", "Failed", failedCount, failedCount > 0 ? t.ansi1 : t.dim)))
    .when(rows.length === 0, el => el.child(div().py(6).text_size(11).text_color(t.dim)
      .child(tasks.length > 0 ? "No tasks match filter." : "Waiting for Gradle tasks…")))
    .when(rows.length > 0, el => el.child(div().id("viz-task-list").relative().w_full().flex_none().h(listH).overflow_hidden()
      .transition("height", { duration: 150, easing: "ease-out" })
      .children(rows.map(entry => {
        const tk = entry.item;
        const leaving = entry.phase === "leave";
        const sel = !leaving && view.selectedTaskPath === tk.path;
        const effStatus = effectiveTaskStatus(tk.status, r, build);
        const meta = taskStatusMeta(t, effStatus);
        const highlight = sel || effStatus === "failed" || effStatus === "aborted" || effStatus === "cancelled" || effStatus === "running" || effStatus === "executed";
        const y = entry.phase === "enter"
          ? Math.max(0, entry.index * TASK_ROW_STEP - 6)
          : entry.index * TASK_ROW_STEP;
        const x = leaving ? 20 : 0;
        const op = entry.phase === "stay" ? 1 : 0;
        return h_flex().id(`viz-tk-${entry.key}`).absolute().left(x).w_full().top(y).h(TASK_ROW_H)
          .px(6).gap(6).items_center().rounded(5).opacity(op)
          .transition("top", { duration: 130, easing: "ease-out" })
          .transition("left", { duration: 150, easing: "ease-out" })
          .transition("opacity", { duration: 140, easing: "ease-out" })
          .when(!leaving, el2 => el2.cursor_pointer()
            .when(sel, el3 => el3.bg(t.selected))
            .when(!sel, el3 => el3.hover(s => s.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              view.selectedTaskPath = sel ? null : tk.path;
              cx.notify();
            }))
          .when(meta.spin, el2 => el2.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(meta.color).spin(900)))
          .when(!meta.spin, el2 => el2.child(div().size(6).rounded_full().flex_none().bg(meta.color)))
          .child(div().flex_none().font_family(monoFont()).text_size(11)
            .text_color(highlight ? t.foreground : t.muted).child(tk.name))
          .when(Boolean(tk.module) && tk.module !== "root", el2 => el2.child(div().flex_1().min_w(0).truncate()
            .font_family(monoFont()).text_size(10.5).text_color(t.dim).child(tk.module)))
          .when(!tk.module || tk.module === "root", el2 => el2.child(div().flex_1()))
          .when((tk.errorCount ?? 0) > 0, el2 => el2.child(div().flex_none().px(4).rounded(3).bg(t.ansi1 + "24")
            .text_size(9.5).font_semibold().text_color(t.ansi1).child(String(tk.errorCount))))
          .when(Boolean(meta.badge), el2 => el2.child(div().flex_none().px(5).py(0.5).rounded(3).bg(meta.color + "1A")
            .text_size(9).font_medium().text_color(meta.color).child(meta.badge)));
      }))))
    .when(filtered.length > 5, el => el.child(div().px(2).pt(1).text_size(10).text_color(t.dim)
      .child(`Showing latest 5 of ${filtered.length} tasks`)));
}

function renderTaskMonitor(view, t, r, data) {
  const live = r.state === "live";
  const workers = data.workers ?? [];
  const tasks = data.tasks ?? [];
  const issues = data.issues ?? [];
  const showWorkers = workers.length > 0 || (live && r.kind === "gradle");
  const showTasks = tasks.length > 0 || r.kind === "gradle";
  const selectedIssues = view.selectedTaskPath ? issues.filter(iss => iss.task === view.selectedTaskPath) : [];

  return h_flex().flex_1().w_full().min_h(0).min_w(0).gap(10)
    .child(v_flex().w(310).h_full().min_h(0).flex_none()
      .when(showWorkers, el => el.child(renderWorkersSection(view, t, r, data.build, workers, live && r.kind === "gradle")))
      .when(!showWorkers, el => el.child(v_flex().w_full().flex_none().p(10).gap(5)
        .rounded(9).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child("EXECUTION MONITOR"))
        .child(div().font_family(monoFont()).text_size(11).text_color(t.foreground).child(`kind: ${r.kind || "shell"}`))
        .when(Boolean(r.terminal), el2 => el2.child(div().font_family(monoFont()).text_size(11).text_color(t.muted).child(`terminal: ${r.terminal}`)))
        .when(Boolean(r.jvmPid), el2 => el2.child(div().font_family(monoFont()).text_size(11).text_color(t.accent).child(`JVM PID: ${r.jvmPid}`))))))
    .child(v_flex().id("viz-tasks-scroll").flex_1().h_full().min_h(0).min_w(0).gap(8)
      .overflow_y_scroll().track_scroll(view.vizRightScroll)
      .when(showTasks, el => el.child(renderTasksPanel(view, t, r, data.build, tasks, data.stats ?? {})))
      .when(selectedIssues.length > 0, el => el.child(v_flex().w_full().flex_none().gap(6)
        .child(h_flex().w_full().px(2).justify_between().items_center()
          .child(div().text_size(10).font_semibold().text_color(t.dim).child(`TASK DIAGNOSTICS · ${view.selectedTaskPath}`))
          .child(div().id("viz-task-clr").px(6).py(1.5).rounded(4).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
            .text_size(10).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => { view.selectedTaskPath = null; cx.notify(); })
            .child("Clear")))
        .children(selectedIssues.map((iss, idx) => renderIssueCard(view, t, r, iss, idx)))))
      .when(!showTasks, el => el.child(renderAccentCard(
        t,
        t.working,
        v_flex().w_full().gap(6)
          .child(h_flex().w_full().justify_between().items_center()
            .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Live process running"))
            .child(div().id("viz-live-open-logs").px(8).py(2).rounded(5).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.foreground).hover(s => s.bg(t.hover))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => { view.inspectTab = "logs"; cx.notify(); })
              .child("Open Logs")))
          .child(div().text_size(11.5).text_color(t.muted).child("Task monitoring is active for Gradle configurations; switch to Logs to view process output."))))));
}

function renderResultView(view, t, r, data) {
  const build = data.build ?? {};
  const stats = data.stats ?? {};
  const issues = data.issues ?? [];
  const cancelled = isCancelledRun(r);
  const succeeded = !cancelled && (build.outcome === "success" || r.exitCode === 0);
  const failed = isFailedRun(r, build);
  const errCount = stats.errors ?? 0;
  const warnCount = stats.warnings ?? 0;
  const diagHeader = `DIAGNOSTICS · ${plural(errCount, "error", "errors")}${warnCount > 0 ? ` · ${plural(warnCount, "warning", "warnings")}` : ""}`;
  const cacheStr = build.configCache === "reused" ? "Reused" : (build.configCache === "stored" ? "Stored" : null);

  return v_flex().id("viz-result-scroll").flex_1().w_full().min_h(0).min_w(0).gap(10)
    .overflow_y_scroll().track_scroll(view.vizRightScroll)
    .when(cancelled, el => el.child(renderAccentCard(
      t,
      t.ansi3,
      h_flex().w_full().justify_between().items_center().gap(10)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(12.5).font_semibold().text_color(t.ansi3)
            .child(r.exitCode != null ? `Stopped (exit ${r.exitCode})` : "Execution stopped"))
          .child(div().text_size(11.5).text_color(t.muted).child("Run was interrupted before completion.")))
        .child(div().id("viz-open-logs-stop").px(8).py(3).flex_none().rounded(6).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
          .text_size(11).text_color(t.foreground).hover(s => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { view.inspectTab = "logs"; cx.notify(); })
          .child("Open Logs")))))
    .when(succeeded, el => el.child(renderAccentCard(
      t,
      t.ansi2,
      v_flex().w_full().gap(8)
        .child(div().text_size(12.5).font_semibold().text_color(t.ansi2)
          .child(build.duration ? `Build succeeded in ${build.duration}` : "Execution completed with exit code 0"))
        .when(Boolean(build.actionableSummary), el2 => el2.child(div().font_family(monoFont()).text_size(11).text_color(t.muted)
          .child(selectableBlock("viz-ok-summary", build.actionableSummary))))
        .child(h_flex().w_full().gap(8).items_center().flex_wrap()
          .when(Boolean(build.duration), el2 => el2.child(metricTile(t, "Duration", build.duration)))
          .when((stats.totalTasks ?? 0) > 0, el2 => el2.child(metricTile(t, "Tasks", stats.totalTasks)))
          .when((stats.executed ?? 0) > 0, el2 => el2.child(metricTile(t, "Executed", stats.executed, t.ansi2)))
          .when((stats.cached ?? 0) > 0, el2 => el2.child(metricTile(t, "From cache", stats.cached, t.ansi6)))
          .when((stats.upToDate ?? 0) > 0, el2 => el2.child(metricTile(t, "Up-to-date", stats.upToDate, t.muted)))
          .when(Boolean(cacheStr), el2 => el2.child(metricTile(t, "Config cache", cacheStr, t.accent)))
          .when(warnCount > 0, el2 => el2.child(metricTile(t, "Warnings", warnCount, t.ansi3)))))))
    .when(issues.length > 0, el => el.child(v_flex().w_full().flex_none().gap(7)
      .child(div().px(2).text_size(10.5).font_semibold().text_color(t.dim).child(succeeded ? `WARNINGS · ${plural(warnCount, "warning", "warnings")}` : diagHeader))
      .children(issues.map((iss, idx) => renderIssueCard(view, t, r, iss, idx)))))
    .when(failed && issues.length === 0, el => el.child(renderAccentCard(
      t,
      t.ansi1,
      h_flex().w_full().justify_between().items_center().gap(10)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(12.5).font_semibold().text_color(t.ansi1).child(`Exited with code ${r.exitCode ?? 1}`))
          .child(div().text_size(11.5).text_color(t.muted).child("No structured diagnostics matched this failure.")))
        .child(div().id("viz-open-logs-fail").px(8).py(3).flex_none().rounded(6).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
          .text_size(11).text_color(t.foreground).hover(s => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { view.inspectTab = "logs"; cx.notify(); })
          .child("Open Logs")))))
    .when(!succeeded && !failed && issues.length === 0, el => el.child(renderAccentCard(
      t,
      t.muted,
      h_flex().w_full().justify_between().items_center().gap(10)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(r.reason === "archived" ? "Archived execution" : "Execution finished"))
          .child(div().text_size(11.5).text_color(t.muted).child("Switch to Logs to inspect full terminal output.")))
        .child(div().id("viz-open-logs-arch").px(8).py(3).flex_none().rounded(6).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
          .text_size(11).text_color(t.foreground).hover(s => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { view.inspectTab = "logs"; cx.notify(); })
          .child("Open Logs")))));
}

export function renderVisualizePane(view, t, r) {
  if (!r) return null;
  const data = view.inspectData && view.inspectData.runId === r.runId ? view.inspectData : null;
  if (!data) {
    return v_flex().flex_1().h_full().items_center().justify_center().text_size(12).text_color(t.dim)
      .child("Inspecting run output…");
  }

  const live = r.state === "live";
  const tasks = data.tasks ?? [];
  const showMonitor = live || (tasks.length > 0 && view.vizSubTab === "tasks");

  return v_flex().flex_1().h_full().min_w(0).min_h(0).px(14).py(10).gap(10)
    .child(renderBanner(view, t, r, data, showMonitor))
    .child(v_flex().id(`viz-body-${showMonitor ? "monitor" : "result"}`).flex_1().w_full().min_h(0).min_w(0)
      .opacity(view.vizFadeIn ? 0 : 1)
      .transition("opacity", { duration: 150, easing: "ease-out" })
      .child(showMonitor ? renderTaskMonitor(view, t, r, data) : renderResultView(view, t, r, data)));
}
