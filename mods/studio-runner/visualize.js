import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { settings } from "herdr";
import { copyTextToClipboard, openFileJumpOverlay } from "./file-jump.js";

const stop = (_e, cx) => cx.stop_propagation();
const monoFont = () => settings().font_family ?? "JetBrains Mono";
const escHtml = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const selectableBlock = (id, text) => TextView.html(id, `<span>${escHtml(text).replace(/\n/g, "<br>")}</span>`).selectable(true).scrollable(false);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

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
    case "failed":     return { badge: "FAILED",     color: t.ansi1,   spin: false };
    case "executed":   return { badge: null,         color: t.ansi2,   spin: false };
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

function renderBanner(view, t, r, data) {
  const live = r.state === "live";
  const build = data.build ?? {};
  const stats = data.stats ?? {};
  const tasks = data.tasks ?? [];
  const outcome = build.outcome;

  let statusColor = t.muted;
  let headline = live ? "Running" : (r.exitCode === 0 ? "Finished (0)" : (r.exitCode != null ? `Exit ${r.exitCode}` : (r.reason || "Finished")));
  if (live) {
    statusColor = t.working;
    if (build.phase) {
      headline = build.percent != null ? `${build.phase} · ${build.percent}%` : build.phase;
    } else {
      headline = r.jvmPid ? `RUNNING · PID ${r.jvmPid}` : "RUNNING";
    }
  } else if (outcome === "success" || r.exitCode === 0) {
    statusColor = t.ansi2;
    headline = outcome === "success"
      ? (build.duration ? `BUILD SUCCESSFUL in ${build.duration}` : "BUILD SUCCESSFUL")
      : "Completed successfully";
  } else if (outcome === "failed" || (r.exitCode != null && r.exitCode !== 0)) {
    statusColor = t.ansi1;
    headline = outcome === "failed"
      ? (build.duration ? `BUILD FAILED in ${build.duration}` : "BUILD FAILED")
      : `Failed (exit ${r.exitCode})`;
  }

  const cacheLabel = build.configCache === "reused"
    ? "Config cache reused"
    : (build.configCache === "stored" ? "Config cache stored" : (build.configCache === "calculating" ? "Calculating graph" : null));

  const subToggle = (val, label) => {
    const on = (view.vizSubTab || "result") === val;
    return div().id(`viz-sub-${val}`).px(7).py(2).rounded(4).cursor_pointer().text_size(10.5)
      .when(on, el => el.bg(t.selected).font_medium().text_color(t.foreground))
      .when(!on, el => el.text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { view.vizSubTab = val; cx.notify(); })
      .child(label);
  };

  return h_flex().w_full().flex_none().px(12).py(8).gap(10).items_center().justify_between()
    .rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().gap(8).items_center().min_w(0)
      .when(live, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(statusColor).spin(900)))
      .when(!live, el => el.child(div().size(8).rounded_full().flex_none().bg(statusColor)))
      .child(div().truncate().text_size(12).font_semibold().text_color(t.foreground).child(headline))
      .when(build.percent != null, el => el.child(div().w(108).h(5).flex_none().rounded_full().bg(t.raised).overflow_hidden()
        .child(div().h_full().w(pctWidth(build.percent)).rounded_full().bg(outcome === "failed" ? t.ansi1 : (live ? t.accent : t.ansi2)))))
      .when(Boolean(build.elapsed), el => el.child(div().font_family(monoFont()).text_size(10.5).text_color(t.dim).child(build.elapsed)))
      .when(Boolean(cacheLabel), el => el.child(pill(t, cacheLabel, t.muted, "14"))))
    .child(h_flex().gap(5).flex_none().items_center()
      .when(!live && tasks.length > 0, el => el.child(h_flex().gap(2).p(1).rounded(5).bg(t.raised).border(1).border_color(t.border)
        .child(subToggle("result", "Result"))
        .child(subToggle("tasks", `Tasks (${tasks.length})`))))
      .when((stats.totalTasks ?? 0) > 0, el => el.child(pill(t, `${stats.totalTasks} tasks`, t.muted, "16")))
      .when((stats.executed ?? 0) > 0, el => el.child(pill(t, `${stats.executed} ran`, t.ansi2)))
      .when((stats.cached ?? 0) > 0, el => el.child(pill(t, `${stats.cached} cache`, t.ansi6)))
      .when((stats.upToDate ?? 0) > 0, el => el.child(pill(t, `${stats.upToDate} up-to-date`, t.dim, "16")))
      .when((stats.errors ?? 0) > 0, el => el.child(statPill(plural(stats.errors, "error", "errors"), t.ansi1)))
      .when((stats.warnings ?? 0) > 0, el => el.child(statPill(plural(stats.warnings, "warning", "warnings"), t.ansi3))));
}

function renderWorkersSection(t, workers, liveGradle) {
  const activeCount = workers.filter(w => w.state === "busy").length;
  const headerText = workers.length > 0
    ? (activeCount > 0 ? `WORKERS · ${activeCount}/${workers.length} ACTIVE` : `WORKERS · ${workers.length} IDLE`)
    : "WORKERS · INITIALIZING";

  return v_flex().w_full().flex_none().p(9).gap(4).rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().w_full().pb(2).justify_between().items_center()
      .child(div().text_size(10).font_semibold().text_color(t.dim).child(headerText)))
    .when(workers.length === 0 && liveGradle, el => el.child(h_flex().gap(6).items_center().py(2)
      .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
      .child(div().text_size(11).text_color(t.muted).child("Waiting for Gradle daemon workers…"))))
    .children(workers.map((w, i) => {
      const busy = w.state === "busy";
      const label = w.task || w.detail || w.raw || "WORKING";
      return h_flex().id(`viz-w-${i}`).w_full().min_h(21).px(6).py(2).gap(6).items_center().rounded(5)
        .bg(busy ? t.raised : "#00000000")
        .when(busy, el => el.child(div().size(6).rounded_full().flex_none().bg(t.ansi2)))
        .when(!busy, el => el.child(div().size(6).rounded_full().flex_none().border(1).border_color(t.dim)))
        .child(div().w(18).flex_none().font_family(monoFont()).text_size(10).text_color(t.dim).child(`#${w.slot}`))
        .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).text_size(11)
          .text_color(busy ? t.foreground : t.dim).child(busy ? label : "IDLE"))
        .when(busy && Boolean(w.task && w.detail), el => el.child(div().max_w(110).truncate().text_size(10).text_color(t.dim).child(w.detail)));
    }));
}

function renderTaskTreeSection(view, t, tasks) {
  const filter = view.taskFilter || "all";
  const filtered = tasks.filter(tk => {
    if (filter === "active") return tk.status === "running" || tk.status === "executed" || tk.status === "failed";
    if (filter === "failed") return tk.status === "failed" || (tk.errorCount ?? 0) > 0;
    return true;
  });

  const groups = [];
  const byMod = new Map();
  for (const tk of filtered) {
    const mod = tk.module || "root";
    if (!byMod.has(mod)) {
      const g = { mod, items: [] };
      byMod.set(mod, g);
      groups.push(g);
    }
    byMod.get(mod).items.push(tk);
  }

  const filterChip = (val, label) => {
    const on = filter === val;
    return div().id(`viz-tf-${val}`).px(6).py(1.5).rounded(4).cursor_pointer().text_size(10)
      .when(on, el => el.bg(t.selected).font_medium().text_color(t.foreground))
      .when(!on, el => el.text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { view.taskFilter = val; cx.notify(); })
      .child(label);
  };

  return v_flex().w_full().flex_none().p(9).gap(4).rounded(9).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().w_full().pb(2).justify_between().items_center().gap(6)
      .child(div().text_size(10).font_semibold().text_color(t.dim).child(`TASKS · ${filtered.length}`))
      .child(h_flex().gap(2).p(1).rounded(5).bg(t.raised).border(1).border_color(t.border)
        .child(filterChip("all", "All"))
        .child(filterChip("active", "Active"))
        .child(filterChip("failed", "Failed"))))
    .when(filtered.length === 0, el => el.child(div().py(6).text_size(11).text_color(t.dim).child("Waiting for Gradle tasks…")))
    .children(groups.map((grp, gi) => {
      const collapsed = view.collapsedModules.has(grp.mod);
      const anyFailed = grp.items.some(x => x.status === "failed");
      const anyRunning = grp.items.some(x => x.status === "running");
      return v_flex().id(`viz-mod-${gi}`).w_full().flex_none().gap(1)
        .child(h_flex().id(`viz-mod-hdr-${gi}`).w_full().h(23).px(5).gap(5).items_center().rounded(5).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            if (view.collapsedModules.has(grp.mod)) view.collapsedModules.delete(grp.mod);
            else view.collapsedModules.add(grp.mod);
            cx.notify();
          })
          .child(svg(`mods/files/${collapsed ? "chevron-right" : "chevron-down"}.svg`).size(11).flex_none().text_color(t.dim))
          .when(anyFailed, el => el.child(div().size(5).rounded_full().flex_none().bg(t.ansi1)))
          .when(!anyFailed && anyRunning, el => el.child(div().size(5).rounded_full().flex_none().bg(t.working)))
          .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).text_size(11).font_medium().text_color(t.muted).child(grp.mod))
          .child(div().text_size(10).text_color(t.dim).child(String(grp.items.length))))
        .when(!collapsed, el => el.child(v_flex().w_full().pl(12).gap(1)
          .children(grp.items.map((tk, ti) => {
            const sel = view.selectedTaskPath === tk.path;
            const meta = taskStatusMeta(t, tk.status);
            return h_flex().id(`viz-tk-${gi}-${ti}`).w_full().h(23).px(6).gap(6).items_center().rounded(5).cursor_pointer()
              .when(sel, el => el.bg(t.selected))
              .when(!sel, el => el.hover(s => s.bg(t.hover)))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                view.selectedTaskPath = sel ? null : tk.path;
                cx.notify();
              })
              .when(meta.spin, el2 => el2.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(meta.color).spin(900)))
              .when(!meta.spin, el2 => el2.child(div().size(6).rounded_full().flex_none().bg(meta.color)))
              .child(div().flex_1().min_w(0).truncate().font_family(monoFont()).text_size(11)
                .text_color(sel || tk.status === "failed" || tk.status === "running" ? t.foreground : t.muted)
                .child(tk.name))
              .when((tk.errorCount ?? 0) > 0, el2 => el2.child(div().px(4).rounded(3).bg(t.ansi1 + "24").text_size(9.5).font_semibold().text_color(t.ansi1).child(String(tk.errorCount))))
              .when(Boolean(meta.badge) && (tk.errorCount ?? 0) === 0, el2 => el2.child(div().px(4).py(0.5).rounded(3).bg(meta.color + "1A").text_size(9).font_medium().text_color(meta.color).child(meta.badge)));
          }))));
    }));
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
    .child(v_flex().id("viz-workers-scroll").w(340).h_full().min_h(0).flex_none().pr(8).gap(8)
      .overflow_y_scrollbar().mode("hover").track_scroll(view.vizLeftScroll)
      .when(showWorkers, el => el.child(renderWorkersSection(t, workers, live && r.kind === "gradle")))
      .when(!showWorkers, el => el.child(v_flex().w_full().flex_none().p(10).gap(5)
        .rounded(9).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child("EXECUTION MONITOR"))
        .child(div().font_family(monoFont()).text_size(11).text_color(t.foreground).child(`kind: ${r.kind || "shell"}`))
        .when(Boolean(r.terminal), el2 => el2.child(div().font_family(monoFont()).text_size(11).text_color(t.muted).child(`terminal: ${r.terminal}`)))
        .when(Boolean(r.jvmPid), el2 => el2.child(div().font_family(monoFont()).text_size(11).text_color(t.accent).child(`JVM PID: ${r.jvmPid}`))))))
    .child(v_flex().id("viz-tasks-scroll").flex_1().h_full().min_h(0).min_w(0).pr(10).gap(8)
      .overflow_y_scrollbar().mode("hover").track_scroll(view.vizRightScroll)
      .when(showTasks, el => el.child(renderTaskTreeSection(view, t, tasks)))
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
  const succeeded = build.outcome === "success" || r.exitCode === 0;
  const failed = build.outcome === "failed" || (r.exitCode != null && r.exitCode !== 0);
  const errCount = stats.errors ?? 0;
  const warnCount = stats.warnings ?? 0;
  const diagHeader = `DIAGNOSTICS · ${plural(errCount, "error", "errors")}${warnCount > 0 ? ` · ${plural(warnCount, "warning", "warnings")}` : ""}`;
  const cacheStr = build.configCache === "reused" ? "Reused" : (build.configCache === "stored" ? "Stored" : null);

  return v_flex().id("viz-result-scroll").flex_1().w_full().min_h(0).min_w(0).pr(10).gap(10)
    .overflow_y_scrollbar().mode("hover").track_scroll(view.vizRightScroll)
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
    .child(renderBanner(view, t, r, data))
    .child(showMonitor ? renderTaskMonitor(view, t, r, data) : renderResultView(view, t, r, data));
}
