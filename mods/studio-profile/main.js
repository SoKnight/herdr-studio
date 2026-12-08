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
  if (jvm.configName) return `${jvm.configName} (${jvm.pid})`;
  const cls = String(jvm.main || "").split(" ")[0].split(".").pop() || `pid ${jvm.pid}`;
  return `${cls} (${jvm.pid})`;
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
    this.durationSec = 10; // 10 | 30 | 0 (0 = manual start/stop)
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
        setShared("studio.profile.recording", Boolean(this.activeRec || this.busy));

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
        this.recordingBusy = false;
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

  pill(t, id, label, active, onClick, tip = null, accent = null) {
    const col = accent ?? t.accent;
    return h_flex().id(id).h(22).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(11).when(active, el => el.bg(col + "28").text_color(col).font_medium())
      .when(!active, el => el.bg(t.raised).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(label);
  }

  iconBtn(t, id, iconName, tooltip, onClick, danger = false) {
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(danger ? t.ansi1 : t.muted)
      .hover(s => s.bg(danger ? t.ansi1 + "22" : t.hover).text_color(danger ? t.ansi1 : t.foreground))
      .tooltip(tooltip)
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(icon(iconName, 13));
  }

  renderHeader(t, cx) {
    const engineLabel = this.engines.asprof ? "asprof + JFR" : (this.engines.jfr ? "JFR" : "No JDK");
    const appJvms = this.jvms.filter(j => !j.isDaemon);
    const shownJvms = (appJvms.length > 0 ? appJvms : this.jvms).slice(0, 3);

    return h_flex().w_full().h(36).px(10).gap(6).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(icon("flame", 14).text_color(t.accent))
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Profiler"))
        .child(div().px(5).py(1).rounded(5).bg(t.raised).text_size(10).text_color(t.dim).child(engineLabel))
        .children(shownJvms.map(j => this.pill(t, `prof-jvm-${j.pid}`, shortJvmName(j), this.selectedPid === j.pid, (_e, cx) => {
          this.selectedPid = j.pid;
          this.refreshAll(cx);
        }, j.main, t.ansi4))))
      .child(h_flex().gap(5).items_center().flex_none()
        .child(h_flex().gap(2)
          .child(this.pill(t, "ev-cpu", "CPU", this.eventKind === "cpu", (_e, cx) => { this.eventKind = "cpu"; cx.notify(); }))
          .child(this.pill(t, "ev-alloc", "Alloc", this.eventKind === "alloc", (_e, cx) => { this.eventKind = "alloc"; cx.notify(); }))
          .child(this.pill(t, "ev-lock", "Lock", this.eventKind === "lock", (_e, cx) => { this.eventKind = "lock"; cx.notify(); })))
        .child(h_flex().gap(2)
          .child(this.pill(t, "dur-10", "10s", this.durationSec === 10, (_e, cx) => { this.durationSec = 10; cx.notify(); }))
          .child(this.pill(t, "dur-30", "30s", this.durationSec === 30, (_e, cx) => { this.durationSec = 30; cx.notify(); }))
          .child(this.pill(t, "dur-0", "Manual", this.durationSec === 0, (_e, cx) => { this.durationSec = 0; cx.notify(); })))
        .when(!this.activeRec, el => el.child(
          this.pill(t, "prof-rec", this.recordingBusy ? "Recording…" : "● Record", Boolean(this.selectedPid) && !this.busy, (_e, cx) => this.recordSnapshot(cx), "Record JFR profile", t.ansi1)
        ))
        .when(Boolean(this.activeRec), el => el.child(
          this.pill(t, "prof-stop", "■ Stop", true, (_e, cx) => this.stopRecording(cx), "Stop and save snapshot", t.ansi1)
        ))
        .child(this.iconBtn(t, "prof-threads", "threads", "Capture Thread Dump", (_e, cx) => this.captureInstant("thread-dump", cx)))
        .child(this.iconBtn(t, "prof-heap", "heap", "Capture Heap Histogram", (_e, cx) => this.captureInstant("heap-histogram", cx)))
        .child(this.iconBtn(t, "prof-refresh", "refresh", "Refresh JVMs and snapshots", (_e, cx) => this.refreshAll(cx)))
        .child(this.iconBtn(t, "prof-close", "close", "Hide bottom panel", () => run("studio-tabs.close-bottom"))));
  }

  renderLeftPane(t, cx) {
    const m = this.metrics;
    const deadlocks = m?.threads?.deadlockCount ?? 0;
    return v_flex().w(280).h_full().flex_none().border_r(1).border_color(t.border)
      .child(v_flex().id("prof-left-scroll").flex_1().min_h(0).p(8).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.leftScroll)
        .child(v_flex().w_full().flex_none().p(8).gap(4).rounded(8).bg(t.raised).border(1).border_color(deadlocks > 0 ? t.ansi1 : t.border)
          .child(h_flex().w_full().justify_between().items_center()
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child(this.selectedPid ? `LIVE JVM · PID ${this.selectedPid}` : "NO LIVE JVM"))
            .when(Boolean(m?.uptimeSec), el => el.child(div().text_size(10.5).text_color(t.dim).child(`up ${Math.round(m.uptimeSec)}s`))))
          .when(Boolean(m?.ps?.state === "alive"), el => el.child(h_flex().gap(10).text_size(11.5).text_color(t.foreground)
            .child(`CPU ${m.ps.cpuPct ?? 0}%`)
            .child(`RSS ${m.ps.rssMb ?? 0}M`)
            .child(`Threads ${m.threads?.total ?? 0}`)))
          .when(deadlocks > 0, el => el.child(div().text_size(11).font_medium().text_color(t.ansi1).child(`⚠ ${deadlocks} Java deadlock(s) detected`)))
          .when(Boolean(m?.heapSummary), el => el.child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(m.heapSummary)))
          .when(!m && !this.selectedPid, el => el.child(div().text_size(11).text_color(t.dim).child("Start a JVM or select a snapshot below."))))
        .child(h_flex().w_full().flex_none().justify_between().items_center().px(2)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`SNAPSHOTS (${this.snapshots.length})`))
          .when(Boolean(this.baselineSnapId), el => el.child(this.pill(t, "clear-base", `Base: ${this.baselineSnapId.slice(0, 8)} ✕`, true, (_e, cx) => {
            this.baselineSnapId = null;
            this.diffResult = null;
            cx.notify();
          }))))
        .children(this.snapshots.map((s, i) => {
          const sel = this.selectedSnapId === s.id;
          const isBase = this.baselineSnapId === s.id;
          const kindTag = s.kind === "threads" ? "TD" : (s.kind === "heap" ? "HEAP" : (s.event || "JFR").toUpperCase());
          return h_flex().id(`snap-row-${i}`).w_full().flex_none().px(8).py(6).gap(6).items_center().rounded(7).cursor_pointer()
            .when(sel, el => el.bg(t.selected))
            .when(!sel, el => el.hover(st => st.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.selectSnapshot(s.id, cx))
            .child(div().px(4).py(1).rounded(4).bg(t.raised).text_size(9.5).font_medium()
              .text_color(s.status === "recording" ? t.ansi1 : t.accent).child(kindTag))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().w_full().truncate().text_size(11.5).text_color(t.foreground).child(s.configName || s.label || s.id))
              .child(div().w_full().truncate().text_size(10.5).text_color(t.dim)
                .child(`${fmtTime(s.createdAtMs)}${s.totalSamples !== undefined ? ` · ${s.totalSamples} smp` : ""}${s.threadCount !== undefined ? ` · ${s.threadCount} thr` : ""}`)))
            .child(h_flex().gap(2).flex_none().items_center()
              .child(this.pill(t, `snap-base-${i}`, "A", isBase, (_e, cx) => {
                this.baselineSnapId = isBase ? null : s.id;
                if (this.baselineSnapId && this.selectedSnapId && this.baselineSnapId !== this.selectedSnapId) {
                  this.loadDiff(this.baselineSnapId, this.selectedSnapId, cx);
                  this.detailTab = "diff";
                }
                cx.notify();
              }, "Set as Diff Baseline A"))
              .child(this.iconBtn(t, `snap-del-${i}`, "trash", "Delete snapshot", (_e, cx) => this.deleteSnapshot(s.id, cx), true)));
        })));
  }

  renderRowsTable(t, rows, columns, emptyText) {
    if (!rows || rows.length === 0) {
      return div().flex_none().p(10).rounded(7).bg(t.raised).text_size(11.5).text_color(t.dim).child(emptyText);
    }
    return v_flex().w_full().flex_none().rounded(8).bg(t.raised).border(1).border_color(t.border).p(6).gap(3)
      .children(rows.slice(0, 18).map((row, idx) => h_flex().id(`tbl-${idx}`).w_full().flex_none().py(2).px(4).gap(8).items_center()
        .children(columns.map(col => div()
          .when(Boolean(col.w), el => el.w(col.w).flex_none())
          .when(!col.w, el => el.flex_1().min_w(0))
          .truncate().text_size(11.5)
          .text_color(col.color ? col.color(row, t) : t.foreground)
          .child(String(col.get(row) ?? ""))))));
  }

  renderDetails(t, cx) {
    const snap = this.snapshots.find(s => s.id === this.selectedSnapId) ?? null;
    const sum = this.selectedSummary ?? {};
    const tabBtn = (id, label) => this.pill(t, `ptab-${id}`, label, this.detailTab === id, (_e, cx) => {
      this.detailTab = id;
      if (id === "diff" && this.baselineSnapId && this.selectedSnapId) this.loadDiff(this.baselineSnapId, this.selectedSnapId, cx);
      cx.notify();
    });

    let bodyEl;
    if (!snap) {
      bodyEl = div().flex_none().p(12).text_size(12).text_color(t.dim)
        .child("Select a JVM above and click Record, Thread Dump, or Heap Histogram.");
    } else if (this.detailTab === "hot") {
      bodyEl = this.renderRowsTable(t, sum.cpu?.topSelf, [
        { w: 60, get: r => `${r.pct}%`, color: (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3) },
        { w: 68, get: r => `${r.samples} smp`, color: (_r, th) => th.dim },
        { get: r => r.method },
      ], "No CPU execution samples recorded in this snapshot.");
    } else if (this.detailTab === "alloc") {
      const rows = (sum.alloc?.topClasses?.length ?? 0) > 0 ? sum.alloc.topClasses : sum.heap?.topClasses;
      bodyEl = this.renderRowsTable(t, rows, [
        { w: 74, get: r => r.mb !== undefined ? `${r.mb} MB` : fmtMb(r.bytes), color: (_r, th) => th.accent },
        { w: 72, get: r => r.pct !== undefined ? `${r.pct}%` : `${r.instances}x`, color: (_r, th) => th.dim },
        { get: r => r.className },
      ], "No allocation or heap histogram entries in this snapshot.");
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
        ? div().flex_none().p(12).rounded(8).bg(t.raised).text_size(11.5).text_color(t.dim)
            .child("Mark a snapshot with [A] on the left, then select target snapshot B to inspect CPU & memory deltas.")
        : v_flex().w_full().flex_none().gap(8)
            .child(div().text_size(11.5).text_color(t.muted).child(`Baseline ${d.baseline.id} → Target ${d.target.id}`))
            .child(this.renderRowsTable(t, d.cpuPctDeltas, [
              { w: 76, get: r => `${r.delta > 0 ? "+" : ""}${r.delta}%`, color: (r, th) => (r.delta > 0 ? th.ansi1 : th.ansi2) },
              { w: 110, get: r => `${r.before}% → ${r.after}%`, color: (_r, th) => th.dim },
              { get: r => r.key },
            ], "No significant CPU % delta between A and B."));
    } else {
      bodyEl = v_flex().w_full().flex_none().gap(8)
        .when((sum.highlights?.length ?? 0) > 0, el => el.child(v_flex().w_full().flex_none().p(10).gap(4).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("HIGHLIGHTS"))
          .children((sum.highlights ?? []).map(h => div().text_size(11.5).text_color(t.foreground).child(`• ${h}`)))))
        .when((sum.cpu?.topSelf?.length ?? 0) > 0, el => el.child(this.renderRowsTable(t, sum.cpu.topSelf.slice(0, 6), [
          { w: 60, get: r => `${r.pct}%`, color: (r, th) => (r.pct >= 20 ? th.ansi1 : th.ansi3) },
          { get: r => r.method },
        ], "")));
    }

    return v_flex().flex_1().h_full().min_w(0)
      .child(h_flex().w_full().h(34).px(12).gap(6).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
        .child(h_flex().gap(4).items_center()
          .child(tabBtn("overview", "Overview"))
          .child(tabBtn("hot", "Hot Methods"))
          .child(tabBtn("alloc", "Alloc / GC"))
          .child(tabBtn("locks", "Locks / Threads"))
          .child(tabBtn("diff", "Diff (A→B)")))
        .when(Boolean(snap), el => el.child(h_flex().gap(5).flex_none().items_center()
          .when(Boolean(snap.flamegraphPath), el2 => el2.child(
            this.pill(t, "open-flame", "Flamegraph ↗", false, () => this.openFlamegraph(snap), "Open interactive HTML flamegraph", t.accent)
          ))
          .child(this.pill(t, "send-agent", "Send to Agent", false, (_e, cx) => this.sendToAgent(snap, cx), "Send snapshot summary to idle agent via hc send", t.ansi2)))))
      .child(v_flex().id("prof-right-scroll").flex_1().min_h(0).p(10).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .child(bodyEl));
  }

  render(cx) {
    const t = theme();
    const bare = props()?.bare === true;
    return v_flex().id("studio-profile-root").size_full().min_h(0).bg(t.background)
      .when(!bare, el => el.rounded(10).border_1().border_color(t.border))
      .child(this.renderHeader(t, cx))
      .when(Boolean(this.error), el => el.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
        .text_size(11.5).text_color(t.ansi1).child(this.error)))
      .child(h_flex().flex_1().min_h(0).w_full()
        .child(this.renderLeftPane(t, cx))
        .child(this.renderDetails(t, cx)));
  }
}
