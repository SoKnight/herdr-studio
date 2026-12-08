import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, checking, exec, hc, layout, nextCommand, notify, props, run, setShared, shared, spaces, theme, window } from "herdr";

const icon = (name, size = 14) => svg(`mods/studio-profile/icons/${name}.svg`).size(size);
const stop = (_e, cx) => cx.stop_propagation();

const findNode = (node, id) => {
  if (!node) return null;
  if (node.id === id) return node;
  for (const ch of node.children ?? []) {
    const hit = findNode(ch, id);
    if (hit) return hit;
  }
  return null;
};

const isBottomProfileVisible = () => {
  const root = layout(), bp = findNode(root, "bottom-panel"), bb = findNode(root, "bottom-body");
  return Boolean(bp && !bp.hidden && bb?.active === "profile");
};

const fmtTime = ms => {
  if (!ms) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
};

const fmtMb = bytes => `${(Number(bytes || 0) / (1024 * 1024)).toFixed(2)} MB`;

const shortJvmName = jvm => {
  if (!jvm) return "";
  if (jvm.configName) return `${jvm.configName} · ${jvm.pid}`;
  const cls = String(jvm.main || "").split(" ")[0].split(".").pop() || `pid ${jvm.pid}`;
  return `${cls} · ${jvm.pid}`;
};

export default class StudioProfile extends View {
  init(_props, cx) {
    this.leftScroll = ScrollHandle.new();
    this.rightScroll = ScrollHandle.new();
    this.machine = null;
    this.engines = { jfr: false, asprof: false };
    this.jvms = [];
    this.selectedPid = null;
    this.metrics = null;
    this.snapshots = [];
    this.selectedSnapId = null;
    this.selectedSummary = null;
    this.baselineSnapId = null;
    this.diffResult = null;
    this.detailTab = "overview"; // "overview" | "hot" | "alloc" | "locks" | "diff"
    this.eventKind = "cpu"; // "cpu" | "alloc" | "lock"
    this.durationSec = 10; // 10 | 30 | 0 (manual start/stop)
    this.activeRec = null; // { id, pid }
    this.recordingBusy = false;
    this.busy = false;
    this.error = null;

    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "refresh") this.refreshAll(cx);
      }
    });

    this.refreshAll(cx);
    cx.timer.every(5000, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      if (!isBottomProfileVisible() && !this.activeRec) return;
      this.refreshAll(cx, true);
    });
  }

  close() {
    this.closed = true;
  }

  activeMachine() {
    const sp = spaces().find(s => s.active);
    this.machine = sp?.machine ?? null;
    return this.machine;
  }

  async runCli(args, timeout = 30000) {
    const res = await exec("sh", ["-c", 'exec "$HOME/.local/bin/studio-profile" "$@"', "_", ...args], { on: this.activeMachine(), timeout });
    if (res.code !== 0) {
      let msg = (res.stderr || res.stdout || "").trim() || `studio-profile exited ${res.code}`;
      try {
        const err = JSON.parse(msg);
        if (err?.error) msg = err.error;
      } catch {}
      throw new Error(msg);
    }
    return JSON.parse(res.stdout);
  }

  refreshAll(cx, silent = false) {
    if (checking() || this.closed) return;
    if (!silent) {
      this.busy = true;
      this.error = null;
      cx.notify();
    }
    cx.spawn(async cx => {
      try {
        const [jvmRes, listRes] = await Promise.all([
          this.runCli(["jvms"], 10000),
          this.runCli(["list", "--limit", "30"], 15000),
        ]);
        if (this.closed) return;
        this.engines = jvmRes.engines ?? { jfr: false, asprof: false };
        this.jvms = jvmRes.jvms ?? [];
        this.snapshots = listRes.snapshots ?? [];

        const hintedPid = shared("studio.profile.targetPid");
        if (hintedPid && this.jvms.some(j => j.pid === hintedPid)) {
          this.selectedPid = hintedPid;
          setShared("studio.profile.targetPid", null);
        } else if (!this.selectedPid || !this.jvms.some(j => j.pid === this.selectedPid)) {
          const nonDaemon = this.jvms.find(j => !j.isDaemon) ?? this.jvms[0] ?? null;
          this.selectedPid = nonDaemon?.pid ?? null;
        }

        const rec = this.snapshots.find(s => s.status === "recording" && s.recordingName);
        this.activeRec = rec ? { id: rec.id, pid: rec.pid } : null;
        setShared("studio.profile.recording", Boolean(this.activeRec || this.recordingBusy));

        if (!this.selectedSnapId || !this.snapshots.some(s => s.id === this.selectedSnapId)) {
          this.selectedSnapId = this.snapshots[0]?.id ?? null;
        }

        if (this.selectedPid) {
          try {
            this.metrics = await this.runCli(["metrics", "--pid", String(this.selectedPid)], 10000);
          } catch {
            this.metrics = null;
          }
        } else {
          this.metrics = null;
        }

        if (this.selectedSnapId) {
          await this.loadSnapshotSummaryInline(this.selectedSnapId);
        }
      } catch (e) {
        if (this.closed) return;
        if (!silent) this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        setShared("studio.profile.recording", Boolean(this.activeRec));
        cx.notify();
      }
    });
  }

  async loadSnapshotSummaryInline(snapId) {
    if (!snapId) { this.selectedSummary = null; return; }
    try {
      const res = await this.runCli(["summary", "--id", snapId], 15000);
      this.selectedSummary = res.summary ?? {};
    } catch {
      this.selectedSummary = null;
    }
  }

  selectSnapshot(snapId, cx) {
    this.selectedSnapId = snapId;
    if (this.baselineSnapId && this.baselineSnapId !== snapId) {
      this.loadDiff(this.baselineSnapId, snapId, cx);
    }
    cx.spawn(async cx => {
      await this.loadSnapshotSummaryInline(snapId);
      if (!this.closed) cx.notify();
    });
  }

  loadDiff(baselineId, targetId, cx) {
    if (!baselineId || !targetId || baselineId === targetId) return;
    cx.spawn(async cx => {
      try {
        this.diffResult = await this.runCli(["diff", "--baseline", baselineId, "--target", targetId], 15000);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      if (!this.closed) cx.notify();
    });
  }

  recordSnapshot(cx) {
    if (!this.selectedPid || this.busy || this.closed) return;
    this.error = null;
    this.busy = true;
    this.recordingBusy = true;
    setShared("studio.profile.recording", true);
    cx.notify();

    const pid = this.selectedPid;
    const isManual = this.durationSec === 0;
    const args = isManual
      ? ["start", "--pid", String(pid), "--event", this.eventKind]
      : ["record", "--pid", String(pid), "--event", this.eventKind, "--duration", String(this.durationSec)];
    const timeout = isManual ? 15000 : (this.durationSec + 25) * 1000;

    cx.spawn(async cx => {
      try {
        const res = await this.runCli(args, timeout);
        if (this.closed) return;
        const snap = res.snapshot;
        if (isManual && snap?.id) {
          this.activeRec = { id: snap.id, pid };
          notify({ title: "Profiler recording started", body: `PID ${pid} · ${snap.id}`, level: "info" });
        } else if (snap?.id) {
          this.selectedSnapId = snap.id;
          this.selectedSummary = res.summary ?? null;
          notify({ title: "Snapshot ready", body: `${snap.id} (${this.eventKind})`, level: "info" });
        }
        this.refreshAll(cx, true);
      } catch (e) {
        if (this.closed) return;
        this.error = String(e?.message ?? e);
        notify({ title: "Profiler error", body: this.error, level: "error" });
      } finally {
        this.busy = false;
        this.recordingBusy = false;
        setShared("studio.profile.recording", Boolean(this.activeRec));
        cx.notify();
      }
    });
  }

  stopRecording(cx) {
    if (!this.activeRec?.id || this.closed) return;
    const snapId = this.activeRec.id;
    this.busy = true;
    this.recordingBusy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const res = await this.runCli(["stop", "--id", snapId], 30000);
        if (this.closed) return;
        this.activeRec = null;
        this.selectedSnapId = snapId;
        this.selectedSummary = res.summary ?? null;
        notify({ title: "Snapshot saved", body: snapId, level: "info" });
        this.refreshAll(cx, true);
      } catch (e) {
        if (this.closed) return;
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        this.recordingBusy = false;
        setShared("studio.profile.recording", Boolean(this.activeRec));
        cx.notify();
      }
    });
  }

  captureInstant(cmdName, cx) {
    if (!this.selectedPid || this.closed) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const res = await this.runCli([cmdName, "--pid", String(this.selectedPid)], 20000);
        if (this.closed) return;
        this.selectedSnapId = res.snapshot?.id ?? this.selectedSnapId;
        this.selectedSummary = res.summary ?? null;
        this.detailTab = cmdName === "thread-dump" ? "locks" : "alloc";
        this.refreshAll(cx, true);
      } catch (e) {
        if (this.closed) return;
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  deleteSnapshot(snapId, cx) {
    if (!snapId || this.closed) return;
    cx.spawn(async cx => {
      try {
        await this.runCli(["delete", "--id", snapId], 10000);
        if (this.baselineSnapId === snapId) { this.baselineSnapId = null; this.diffResult = null; }
        if (this.selectedSnapId === snapId) { this.selectedSnapId = null; this.selectedSummary = null; }
        this.refreshAll(cx, true);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  openFlamegraph(snap) {
    if (!snap?.flamegraphPath) return;
    const opener = window()?.platform === "macos" ? "open" : "xdg-open";
    exec(opener, [snap.flamegraphPath], { on: this.activeMachine() }).catch(() => {});
  }

  sendToAgent(snap, cx) {
    if (!snap) return;
    const activeSpace = spaces().find(s => s.active);
    const list = agents();
    const candidates = list.filter(a => !activeSpace || a.space === activeSpace.id);
    const target = candidates.find(a => a.status === "idle" || a.status === "done") ?? list.find(a => a.status === "idle" || a.status === "done") ?? candidates[0] ?? list[0];
    if (!target) {
      notify({ title: "No live agent found", body: "Start an agent pane first to send profiling context.", level: "warning" });
      return;
    }
    const sum = this.selectedSummary ?? {};
    const lines = [
      `[Studio Profile Snapshot ${snap.id}] (kind=${snap.kind}, event=${snap.event || "-"}, pid=${snap.pid || "-"})`,
      ...((sum.highlights ?? []).slice(0, 5).map(h => `- ${h}`)),
    ];
    if (this.detailTab === "diff" && this.diffResult) {
      lines.push(`Diff: ${this.diffResult.baseline.id} -> ${this.diffResult.target.id}`);
      for (const d of (this.diffResult.cpuPctDeltas ?? []).slice(0, 5)) {
        lines.push(`  CPU ${d.key}: ${d.before}% -> ${d.after}% (delta ${d.delta > 0 ? "+" : ""}${d.delta}%)`);
      }
    }
    lines.push(`Use studio-mcp profile_summary(id="${snap.id}") to inspect full stacks and allocations.`);
    const msg = lines.join("\n");
    cx.spawn(async () => {
      const r = await hc(["send", "--if", "idle", target.address, msg]);
      if (r.code !== 0) await hc(["send", "--if", "done", target.address, msg]);
      notify({ title: "Sent to agent", body: `${target.address} received ${snap.id}`, level: "info" });
    });
  }

  segGroup(t, children) {
    return h_flex().h(24).p(2).gap(2).flex_none().items_center().rounded(7).bg(t.raised).border(1).border_color(t.border)
      .children(children);
  }

  segBtn(t, id, label, active, onClick, tip = null, accent = null) {
    return h_flex().id(id).h(19).px(8).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
      .text_size(11).on_mouse_down("left", stop).on_click(onClick)
      .when(active && !accent, e => e.bg(t.selected).text_color(t.foreground).font_medium())
      .when(active && Boolean(accent), e => e.bg(accent + "28").text_color(accent).font_medium())
      .when(!active, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .when(Boolean(tip), e => e.tooltip(tip))
      .child(label);
  }

  actionBtn(t, id, label, tint, onClick, enabled = true, tip = null) {
    return h_flex().id(id).h(24).px(9).gap(5).flex_none().items_center().rounded(6)
      .when(enabled, e => e.cursor_pointer().bg(tint + "20").border(1).border_color(tint + "55").text_color(tint)
        .hover(s => s.bg(tint + "30").border_color(tint + "88")).on_mouse_down("left", stop).on_click(onClick))
      .when(!enabled, e => e.bg(t.raised).border(1).border_color(t.border).text_color(t.dim).opacity(0.65))
      .text_size(11).font_medium()
      .when(Boolean(tip), e => e.tooltip(tip))
      .child(label);
  }

  iconBtn(t, id, iconName, tooltip, onClick, hoverTint = null) {
    const tint = hoverTint ?? t.foreground;
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted)
      .hover(s => s.bg(hoverTint ? hoverTint + "22" : t.hover).text_color(tint))
      .tooltip(tooltip)
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(icon(iconName, 13));
  }

  renderHeader(t, cx) {
    const engineLabel = this.engines.asprof ? "asprof + JFR" : (this.engines.jfr ? "JFR" : "No JDK");
    const appJvms = this.jvms.filter(j => !j.isDaemon);
    const shownJvms = (appJvms.length > 0 ? appJvms : this.jvms).slice(0, 3);
    const canRec = Boolean(this.selectedPid) && !this.busy;

    return h_flex().w_full().h(36).px(12).gap(8).flex_none().items_center().justify_between()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(this.segGroup(t, [
          this.segBtn(t, "sw-runner", "Runner", false, () => run("studio-tabs.open-runner"), "Switch to Runner"),
          this.segBtn(t, "sw-profiler", "Profiler", true, () => {}, "JVM Profiler"),
        ]))
        .child(div().h(20).px(7).flex().items_center().rounded(6).bg(t.raised).border(1).border_color(t.border)
          .text_size(10.5).text_color(t.muted).child(engineLabel))
        .when(shownJvms.length > 0, el => el.child(h_flex().gap(4).items_center()
          .children(shownJvms.map(j => this.segBtn(t, `prof-jvm-${j.pid}`, shortJvmName(j), this.selectedPid === j.pid, (_e, cx) => {
            this.selectedPid = j.pid;
            this.refreshAll(cx);
          }, j.main, t.ansi4))))))
      .child(h_flex().gap(6).items_center().flex_none()
        .child(this.segGroup(t, [
          this.segBtn(t, "ev-cpu", "CPU", this.eventKind === "cpu", (_e, cx) => { this.eventKind = "cpu"; cx.notify(); }),
          this.segBtn(t, "ev-alloc", "Alloc", this.eventKind === "alloc", (_e, cx) => { this.eventKind = "alloc"; cx.notify(); }),
          this.segBtn(t, "ev-lock", "Lock", this.eventKind === "lock", (_e, cx) => { this.eventKind = "lock"; cx.notify(); }),
        ]))
        .child(this.segGroup(t, [
          this.segBtn(t, "dur-10", "10s", this.durationSec === 10, (_e, cx) => { this.durationSec = 10; cx.notify(); }),
          this.segBtn(t, "dur-30", "30s", this.durationSec === 30, (_e, cx) => { this.durationSec = 30; cx.notify(); }),
          this.segBtn(t, "dur-0", "∞", this.durationSec === 0, (_e, cx) => { this.durationSec = 0; cx.notify(); }, "Manual Start/Stop recording"),
        ]))
        .when(!this.activeRec, el => el.child(
          this.actionBtn(t, "prof-rec", this.recordingBusy ? "Recording…" : "● Record", t.ansi1, (_e, cx) => this.recordSnapshot(cx), canRec, this.selectedPid ? "Record JFR profile" : "Select a live JVM first")
        ))
        .when(Boolean(this.activeRec), el => el.child(
          this.actionBtn(t, "prof-stop", "■ Stop", t.ansi1, (_e, cx) => this.stopRecording(cx), true, "Stop and save snapshot")
        ))
        .child(h_flex().gap(2).items_center()
          .child(this.iconBtn(t, "prof-threads", "threads", "Capture Thread Dump", (_e, cx) => this.captureInstant("thread-dump", cx), t.ansi4))
          .child(this.iconBtn(t, "prof-heap", "heap", "Capture Heap Histogram", (_e, cx) => this.captureInstant("heap-histogram", cx), t.accent))
          .child(this.iconBtn(t, "prof-refresh", "refresh", "Refresh JVMs and snapshots", (_e, cx) => this.refreshAll(cx)))
          .child(this.iconBtn(t, "prof-close", "close", "Hide bottom panel", () => run("studio-tabs.close-bottom")))));
  }

  renderLeftPane(t, cx) {
    const m = this.metrics;
    const deadlocks = m?.threads?.deadlockCount ?? 0;
    const kpiBox = (lbl, val, col) => v_flex().flex_1().min_w(0).gap(1)
      .child(div().text_size(9.5).text_color(t.dim).child(lbl))
      .child(div().text_size(12).font_medium().text_color(col ?? t.foreground).child(val));

    return v_flex().w(276).h_full().flex_none().bg(t.chrome).border_r(1).border_color(t.border)
      .child(v_flex().id("prof-left-scroll").flex_1().min_h(0).p(8).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.leftScroll)
        .child(v_flex().w_full().flex_none().p(10).gap(6).rounded(9).bg(t.background).border(1).border_color(deadlocks > 0 ? t.ansi1 : t.border)
          .child(h_flex().w_full().justify_between().items_center()
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child(this.selectedPid ? `LIVE JVM · PID ${this.selectedPid}` : "NO LIVE JVM"))
            .when(Boolean(m?.uptimeSec), el => el.child(div().text_size(10.5).text_color(t.dim).child(`up ${Math.round(m.uptimeSec)}s`))))
          .when(m?.ps?.state === "alive", el => el.child(h_flex().w_full().gap(8).pt(1)
            .child(kpiBox("CPU", `${m.ps.cpuPct ?? 0}%`, (m.ps.cpuPct ?? 0) >= 80 ? t.ansi1 : t.ansi2))
            .child(kpiBox("RSS", `${m.ps.rssMb ?? 0}M`, t.foreground))
            .child(kpiBox("THREADS", `${m.threads?.total ?? 0}`, t.ansi4))))
          .when(deadlocks > 0, el => el.child(div().text_size(11).font_medium().text_color(t.ansi1).child(`⚠ ${deadlocks} Java deadlock(s) detected`)))
          .when(Boolean(m?.heapSummary), el => el.child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(m.heapSummary)))
          .when(!m && !this.selectedPid, el => el.child(div().text_size(11).text_color(t.dim).child("Launch a JVM in Runner to inspect live metrics."))))
        .child(h_flex().w_full().flex_none().justify_between().items_center().px(4).pt(2)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`SNAPSHOTS (${this.snapshots.length})`))
          .when(Boolean(this.baselineSnapId), el => el.child(this.segBtn(t, "clear-base", `Base: ${this.baselineSnapId.slice(0, 8)} ✕`, true, (_e, cx) => {
            this.baselineSnapId = null;
            this.diffResult = null;
            cx.notify();
          }))))
        .when(this.snapshots.length === 0, el => el.child(div().flex_none().p(8).rounded(8).bg(t.background).border(1).border_color(t.border)
          .text_size(11).text_color(t.dim).child("No saved snapshots yet.")))
        .children(this.snapshots.map((s, i) => {
          const sel = this.selectedSnapId === s.id;
          const isBase = this.baselineSnapId === s.id;
          const kindTag = s.kind === "threads" ? "TD" : (s.kind === "heap" ? "HEAP" : (s.event || "JFR").toUpperCase());
          const tagTint = s.status === "recording" ? t.ansi1 : (s.kind === "threads" ? t.ansi4 : (s.kind === "heap" ? t.ansi3 : t.accent));
          return h_flex().id(`snap-row-${i}`).w_full().flex_none().px(8).py(6).gap(6).items_center().rounded(8).cursor_pointer()
            .when(sel, el => el.bg(t.selected))
            .when(!sel, el => el.hover(st => st.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.selectSnapshot(s.id, cx))
            .child(div().px(5).py(1).rounded(5).bg(tagTint + "1E").text_size(9.5).font_medium().text_color(tagTint).child(kindTag))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().w_full().truncate().text_size(11.5).text_color(t.foreground).child(s.configName || s.label || s.id))
              .child(div().w_full().truncate().text_size(10.5).text_color(t.dim)
                .child(`${fmtTime(s.createdAtMs)}${s.totalSamples !== undefined ? ` · ${s.totalSamples} smp` : ""}${s.threadCount !== undefined ? ` · ${s.threadCount} thr` : ""}`)))
            .child(h_flex().gap(2).flex_none().items_center()
              .child(this.segBtn(t, `snap-base-${i}`, "A", isBase, (_e, cx) => {
                this.baselineSnapId = isBase ? null : s.id;
                if (this.baselineSnapId && this.selectedSnapId && this.baselineSnapId !== this.selectedSnapId) {
                  this.loadDiff(this.baselineSnapId, this.selectedSnapId, cx);
                  this.detailTab = "diff";
                }
                cx.notify();
              }, "Set as Diff Baseline A", t.accent))
              .child(this.iconBtn(t, `snap-del-${i}`, "trash", "Delete snapshot", (_e, cx) => this.deleteSnapshot(s.id, cx), t.ansi1)));
        })));
  }

  renderRowsTable(t, rows, columns, emptyText, pctFn = null, barTint = null) {
    if (!rows || rows.length === 0) {
      return div().flex_none().p(12).rounded(9).bg(t.chrome).border(1).border_color(t.border)
        .text_size(11.5).text_color(t.dim).child(emptyText);
    }
    return v_flex().w_full().flex_none().rounded(9).bg(t.chrome).border(1).border_color(t.border).p(8).gap(4)
      .children(rows.slice(0, 18).map((row, idx) => {
        const pct = pctFn ? Math.max(0, Math.min(100, Number(pctFn(row) || 0))) : null;
        return v_flex().id(`tbl-${idx}`).w_full().flex_none().gap(3).py(2).px(4)
          .child(h_flex().w_full().gap(8).items_center()
            .children(columns.map(col => div()
              .when(Boolean(col.w), el => el.w(col.w).flex_none())
              .when(!col.w, el => el.flex_1().min_w(0))
              .truncate().text_size(11.5)
              .text_color(col.color ? col.color(row, t) : t.foreground)
              .child(String(col.get(row) ?? "")))))
          .when(pct !== null, el => el.child(div().w_full().h(3).rounded(2).bg(t.raised)
            .child(div().h_full().rounded(2).w(`${Math.max(2, pct)}%`).bg(barTint ? barTint(row, t) : t.accent))));
      }));
  }

  renderEmptySnapState(t, cx) {
    return v_flex().flex_1().w_full().min_h(0).items_center().justify_center().p(16)
      .child(v_flex().w_full().max_w(450).p(16).gap(10).rounded(10).bg(t.chrome).border(1).border_color(t.border)
        .child(h_flex().gap(10).items_center()
          .child(div().size(32).flex().items_center().justify_center().rounded(8).bg(t.raised).border(1).border_color(t.border)
            .text_color(t.accent).child(icon("flame", 15)))
          .child(v_flex().gap(2).min_w(0).flex_1()
            .child(div().text_size(13).font_medium().text_color(t.foreground).child(this.selectedPid ? `Ready to profile PID ${this.selectedPid}` : "No JVM process attached"))
            .child(div().text_size(11.5).text_color(t.dim).child(this.selectedPid
              ? "Record a JFR CPU/Alloc/Lock snapshot, capture thread dumps, or open a Runner configuration with JFR."
              : "Start a Gradle or JVM configuration in Runner (or any local Java process) and click Refresh."))))
        .when(Boolean(this.selectedPid), el => el.child(h_flex().gap(6).pt(2)
          .child(this.actionBtn(t, "empty-rec", "● Record 10s", t.ansi1, (_e, cx) => this.recordSnapshot(cx)))
          .child(this.actionBtn(t, "empty-td", "Thread Dump", t.ansi4, (_e, cx) => this.captureInstant("thread-dump", cx)))
          .child(this.actionBtn(t, "empty-heap", "Heap Histogram", t.accent, (_e, cx) => this.captureInstant("heap-histogram", cx))))));
  }

  renderDetails(t, cx) {
    const snap = this.snapshots.find(s => s.id === this.selectedSnapId) ?? null;
    const sum = this.selectedSummary ?? {};
    const tabBtn = (id, label) => {
      const on = this.detailTab === id;
      return h_flex().id(`ptab-${id}`).h(30).px(2).flex_none().items_center().cursor_pointer()
        .text_size(11.5).on_mouse_down("left", stop).on_click((_e, cx) => {
          this.detailTab = id;
          if (id === "diff" && this.baselineSnapId && this.selectedSnapId) this.loadDiff(this.baselineSnapId, this.selectedSnapId, cx);
          cx.notify();
        })
        .when(on, e => e.border_b(2).border_color(t.accent).text_color(t.foreground).font_medium())
        .when(!on, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
        .child(label);
    };

    let bodyEl = null;
    if (snap) {
      if (this.detailTab === "hot") {
        bodyEl = this.renderRowsTable(t, sum.cpu?.topSelf, [
          { w: 60, get: r => `${r.pct}%`, color: (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3) },
          { w: 68, get: r => `${r.samples} smp`, color: (_r, th) => th.dim },
          { get: r => r.method },
        ], "No CPU execution samples recorded in this snapshot.", r => r.pct, (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3));
      } else if (this.detailTab === "alloc") {
        const rows = (sum.alloc?.topClasses?.length ?? 0) > 0 ? sum.alloc.topClasses : sum.heap?.topClasses;
        const totalHeapBytes = Math.max(1, sum.heap?.totalBytes ?? 1);
        bodyEl = this.renderRowsTable(t, rows, [
          { w: 76, get: r => r.mb !== undefined ? `${r.mb} MB` : fmtMb(r.bytes), color: (_r, th) => th.accent },
          { w: 72, get: r => r.pct !== undefined ? `${r.pct}%` : `${r.instances}x`, color: (_r, th) => th.dim },
          { get: r => r.className },
        ], "No allocation or heap histogram entries in this snapshot.", r => r.pct ?? (r.bytes * 100 / totalHeapBytes), (_r, th) => th.accent);
      } else if (this.detailTab === "locks") {
        if ((sum.locks?.topContended?.length ?? 0) > 0) {
          bodyEl = this.renderRowsTable(t, sum.locks.topContended, [
            { w: 78, get: r => `${r.waitMs} ms`, color: (_r, th) => th.ansi1 },
            { w: 56, get: r => `${r.count}x`, color: (_r, th) => th.dim },
            { get: r => r.monitor },
          ], "No lock contention.");
        } else {
          bodyEl = this.renderRowsTable(t, sum.threads?.topGroups, [
            { w: 50, get: r => `${r.count}x`, color: (_r, th) => th.ansi4 },
            { w: 180, get: r => (r.sampleThreads ?? []).join(", "), color: (_r, th) => th.dim },
            { get: r => r.topFrames?.[0] ?? "(no frames)" },
          ], "No lock contention or thread stack groups in this snapshot.");
        }
      } else if (this.detailTab === "diff") {
        const d = this.diffResult;
        bodyEl = !d
          ? div().flex_none().p(12).rounded(9).bg(t.chrome).border(1).border_color(t.border).text_size(11.5).text_color(t.dim)
              .child("Mark a snapshot with [A] on the left, then select target snapshot B to inspect CPU & memory deltas.")
          : v_flex().w_full().flex_none().gap(8)
              .child(div().text_size(11.5).text_color(t.muted).child(`Baseline ${d.baseline.id} → Target ${d.target.id}`))
              .child(this.renderRowsTable(t, d.cpuPctDeltas, [
                { w: 76, get: r => `${r.delta > 0 ? "+" : ""}${r.delta}%`, color: (r, th) => (r.delta > 0 ? th.ansi1 : th.ansi2) },
                { w: 110, get: r => `${r.before}% → ${r.after}%`, color: (_r, th) => th.dim },
                { get: r => r.key },
              ], "No significant CPU % delta between A and B.", r => Math.abs(r.delta), (r, th) => (r.delta > 0 ? th.ansi1 : th.ansi2)));
      } else {
        bodyEl = v_flex().w_full().flex_none().gap(8)
          .when((sum.highlights?.length ?? 0) > 0, el => el.child(v_flex().w_full().flex_none().p(11).gap(5).rounded(9).bg(t.chrome).border(1).border_color(t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("HIGHLIGHTS"))
            .children((sum.highlights ?? []).map(h => div().text_size(11.5).text_color(t.foreground).child(`• ${h}`)))))
          .when((sum.cpu?.topSelf?.length ?? 0) > 0, el => el.child(this.renderRowsTable(t, sum.cpu.topSelf.slice(0, 6), [
            { w: 60, get: r => `${r.pct}%`, color: (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3) },
            { get: r => r.method },
          ], "", r => r.pct, (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3))));
      }
    }

    return v_flex().flex_1().h_full().min_w(0)
      .child(h_flex().w_full().h(30).px(12).gap(14).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
        .child(h_flex().gap(14).h_full().items_center()
          .child(tabBtn("overview", "Overview"))
          .child(tabBtn("hot", "Hot Methods"))
          .child(tabBtn("alloc", "Alloc / GC"))
          .child(tabBtn("locks", "Locks / Threads"))
          .child(tabBtn("diff", "Diff (A→B)")))
        .when(Boolean(snap), el => el.child(h_flex().gap(6).flex_none().items_center()
          .when(Boolean(snap.flamegraphPath), el2 => el2.child(
            this.actionBtn(t, "open-flame", "Flamegraph ↗", t.accent, () => this.openFlamegraph(snap), true, "Open interactive HTML flamegraph")
          ))
          .child(this.actionBtn(t, "send-agent", "Send to Agent", t.ansi2, (_e, cx) => this.sendToAgent(snap, cx), true, "Send snapshot summary to idle agent via hc send")))))
      .when(!snap, el => el.child(this.renderEmptySnapState(t, cx)))
      .when(Boolean(snap), el => el.child(v_flex().id("prof-right-scroll").flex_1().min_h(0).p(12).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .child(bodyEl)));
  }

  render(cx) {
    const t = theme();
    const bare = props()?.bare === true;
    const isEmpty = !this.busy && !this.error && this.jvms.length === 0 && this.snapshots.length === 0;
    return v_flex().id("studio-profile-root").size_full().min_h(0).bg(t.background)
      .when(!bare, el => el.rounded(10).border_1().border_color(t.border))
      .child(this.renderHeader(t, cx))
      .when(Boolean(this.error), el => el.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
        .text_size(11.5).text_color(t.ansi1).child(this.error)))
      .when(isEmpty, el => el.child(this.renderEmptySnapState(t, cx)))
      .when(!isEmpty, el => el.child(h_flex().flex_1().min_h(0).w_full()
        .child(this.renderLeftPane(t, cx))
        .child(this.renderDetails(t, cx))));
  }
}
