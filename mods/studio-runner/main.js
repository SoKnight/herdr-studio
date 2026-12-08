import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { checking, exec, layout, nextCommand, notify, panes, props, run, setShared, spaces, theme, window } from "herdr";

const icon = (name, size = 14) => svg(`mods/studio-runner/icons/${name}.svg`).size(size);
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

const isBottomRunnerVisible = () => {
  const root = layout(), bp = findNode(root, "bottom-panel"), bb = findNode(root, "bottom-body");
  return Boolean(bp && !bp.hidden && bb?.active === "runner");
};

const KIND_ICON = {
  gradle: "gradle",
  jvm: "coffee",
  npm: "node",
  compound: "layers",
  shell: "terminal",
};

const SECRET_RE = /(secret|token|password|passwd|key|jwt|auth|dsn|credential)/i;

const maskValue = (k, v) => {
  if (!SECRET_RE.test(k) || !v || v.length <= 6) return String(v ?? "");
  return `${String(v).slice(0, 3)}•••••${String(v).slice(-2)}`;
};

const fmtAgo = ms => {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
};

const shortJdk = jdkId => {
  if (!jdkId) return "";
  const m = /^(\d+(?:\.\d+)?(?:\.\d+)?(?:-fx)?)/.exec(jdkId);
  if (!m) return jdkId.slice(0, 12);
  const major = jdkId.split(".")[0];
  return jdkId.includes("-fx") ? `JDK ${major}-fx` : `JDK ${major}`;
};

export default class StudioRunner extends View {
  init(_props, cx) {
    this.leftScroll = ScrollHandle.new();
    this.rightScroll = ScrollHandle.new();
    this.repo = null;
    this.machine = null;
    this.lastCtxKey = null;
    this.configs = [];
    this.jdks = [];
    this.runs = [];
    this.selectedConfigId = null;
    this.selectedRunId = null;
    this.inspectTab = "config"; // "config" | "logs"
    this.logText = "";
    this.showSecrets = false;
    this.selectedJdk = localStorage.getItem("studio.runner.jdk") || ""; // "" = auto
    this.openPlace = localStorage.getItem("studio.runner.place") || "down"; // "down" | "tab" | "bg"
    this.busy = false;
    this.error = null;

    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "refresh") this.refreshAll(cx);
        else if (cmd === "run-selected") {
          const cfg = this.currentConfig();
          if (cfg) this.startConfig(cfg, "run", cx);
        }
      }
    });

    this.lastCtxKey = this.detectContext();
    this.refreshAll(cx, true);

    cx.timer.every(4000, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      const visible = isBottomRunnerVisible();
      const hasLive = this.runs.some(r => r.state === "live");
      if (!visible && !hasLive) return;
      this.refreshRuns(cx, visible && this.inspectTab === "logs");
    });
  }

  close() {
    this.closed = true;
  }

  detectContext() {
    const sp = spaces().find(s => s.active);
    const allPanes = panes();
    const foc = allPanes.find(p => p.focused) ?? allPanes.find(p => p.space === sp?.id && p.cwd) ?? allPanes.find(p => p.cwd);
    const repo = foc?.cwd || sp?.folder || null;
    const machine = sp?.machine ?? null;
    this.repo = repo;
    this.machine = machine;
    return `${sp?.id ?? ""}|${machine ?? ""}|${repo ?? ""}`;
  }

  async runCli(args, timeout = 15000) {
    const res = await exec("sh", ["-c", 'exec "$HOME/.local/bin/studio-runner" "$@"', "_", ...args], { on: this.machine, timeout });
    if (res.code !== 0) {
      let msg = (res.stderr || res.stdout || "").trim() || `studio-runner exited ${res.code}`;
      try {
        const err = JSON.parse(msg);
        if (err?.error) msg = err.error;
      } catch {}
      throw new Error(msg);
    }
    return JSON.parse(res.stdout);
  }

  refreshAll(cx, notifyNow = true) {
    if (checking() || this.closed || !this.repo) return;
    this.busy = true;
    this.error = null;
    if (notifyNow) cx.notify();
    const repo = this.repo;
    cx.spawn(async cx => {
      try {
        const [disc, runsRes] = await Promise.all([
          this.runCli(["discover", "--repo", repo], 15000),
          this.runCli(["runs", "--repo", repo], 10000),
        ]);
        if (this.closed) return;
        this.configs = disc.configs ?? [];
        this.jdks = disc.jdks ?? [];
        this.runs = runsRes.runs ?? [];
        const liveCount = this.runs.filter(r => r.state === "live").length;
        setShared("studio.runner.liveCount", liveCount);
        if (!this.selectedConfigId || !this.configs.some(c => c.id === this.selectedConfigId)) {
          this.selectedConfigId = this.configs[0]?.id ?? null;
        }
        if (this.selectedRunId && this.runs.some(r => r.runId === this.selectedRunId)) {
          if (this.inspectTab === "logs") this.fetchLogs(this.selectedRunId, cx);
        } else if (this.runs.length > 0 && !this.selectedRunId) {
          this.selectedRunId = this.runs[0].runId;
        }
      } catch (e) {
        if (this.closed) return;
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  refreshRuns(cx, alsoLogs = false) {
    if (checking() || this.closed || !this.repo) return;
    const repo = this.repo;
    cx.spawn(async cx => {
      try {
        const runsRes = await this.runCli(["runs", "--repo", repo], 10000);
        if (this.closed) return;
        this.runs = runsRes.runs ?? [];
        const liveCount = this.runs.filter(r => r.state === "live").length;
        setShared("studio.runner.liveCount", liveCount);
        if (alsoLogs && this.selectedRunId) {
          await this.fetchLogsInline(this.selectedRunId);
        }
      } catch {}
      cx.notify();
    });
  }

  async fetchLogsInline(runId) {
    if (!runId) return;
    try {
      const res = await this.runCli(["logs", "--target", runId, "--lines", "140", "--strip-ansi", "--json"], 8000);
      this.logText = res.text ?? "";
    } catch (e) {
      this.logText = `Unable to read logs: ${e?.message ?? e}`;
    }
  }

  fetchLogs(runId, cx) {
    if (!runId || this.closed) return;
    cx.spawn(async cx => {
      await this.fetchLogsInline(runId);
      if (!this.closed) cx.notify();
    });
  }

  startConfig(cfg, mode, cx) {
    if (!cfg || !this.repo || this.closed) return;
    this.error = null;
    const args = ["start", "--repo", this.repo, "--config", cfg.id, "--mode", mode];
    if (this.selectedJdk) args.push("--jdk", this.selectedJdk);
    if (this.machine) args.push("--on", this.machine);
    cx.spawn(async cx => {
      try {
        const res = await this.runCli(args, 20000);
        if (this.closed) return;
        const primary = res.compound ? (res.children?.[0] ?? null) : res;
        const targets = res.compound ? (res.children ?? []) : [res];
        for (const item of targets) {
          if (this.openPlace !== "bg" && item?.terminal) {
            run("terminal.keep", { terminal: item.terminal, place: this.openPlace });
          }
        }
        if (primary?.runId) {
          this.selectedRunId = primary.runId;
          this.inspectTab = "logs";
          this.logText = "Starting configuration…";
        }
        notify({
          title: mode === "profile" ? `Profiling: ${cfg.name}` : `Running: ${cfg.name}`,
          body: primary?.terminal ? `Terminal ${primary.terminal}` : "Started",
          level: "info",
        });
        this.refreshRuns(cx, true);
      } catch (e) {
        if (this.closed) return;
        this.error = String(e?.message ?? e);
        notify({ title: `Run failed: ${cfg.name}`, body: this.error, level: "error" });
        cx.notify();
      }
    });
  }

  stopRun(runItem, force, cx) {
    if (!runItem?.runId || this.closed) return;
    const args = ["stop", "--target", runItem.runId];
    if (force) args.push("--force");
    cx.spawn(async cx => {
      try {
        await this.runCli(args, 10000);
        this.refreshRuns(cx, true);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  currentConfig() {
    return this.configs.find(c => c.id === this.selectedConfigId) ?? this.configs[0] ?? null;
  }

  currentRun() {
    return this.runs.find(r => r.runId === this.selectedRunId) ?? this.runs[0] ?? null;
  }

  pill(t, id, label, active, onClick, tooltip = null, accent = null) {
    const col = accent ?? t.accent;
    return h_flex().id(id).h(22).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(11).when(active, el => el.bg(col + "28").text_color(col).font_medium())
      .when(!active, el => el.bg(t.raised).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .when(Boolean(tooltip), el => el.tooltip(tooltip))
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
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "No repo";
    const placeBtn = (val, label, tip) => this.pill(t, `run-place-${val}`, label, this.openPlace === val, (_e, cx) => {
      this.openPlace = val;
      localStorage.setItem("studio.runner.place", val);
      cx.notify();
    }, tip);

    // Compact JDK pills: Auto + up to 4 installed JDKs
    const topJdks = this.jdks.slice(0, 4);

    return h_flex().w_full().h(36).px(10).gap(8).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(icon("play", 14).text_color(t.ansi2))
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Runner"))
        .child(div().px(6).py(1).rounded(5).bg(t.raised).text_size(10.5).text_color(t.muted).child(repoName))
        .when(Boolean(this.machine), el => el.child(div().px(5).py(1).rounded(5).bg(t.accent + "22").text_size(10.5).text_color(t.accent).child(this.machine))))
      .child(h_flex().gap(6).items_center().flex_none()
        .when(topJdks.length > 0, el => el.child(h_flex().gap(3).items_center()
          .child(this.pill(t, "run-jdk-auto", "JDK: Auto", !this.selectedJdk, (_e, cx) => {
            this.selectedJdk = "";
            localStorage.setItem("studio.runner.jdk", "");
            cx.notify();
          }, "Use project/config JDK"))
          .children(topJdks.map(j => this.pill(t, `run-jdk-${j.id}`, shortJdk(j.id), this.selectedJdk === j.id, (_e, cx) => {
            this.selectedJdk = j.id;
            localStorage.setItem("studio.runner.jdk", j.id);
            cx.notify();
          }, j.path)))))
        .child(h_flex().gap(3).items_center()
          .child(placeBtn("down", "Split ↓", "Open run console split below agent"))
          .child(placeBtn("tab", "Tab", "Open run console in a new tab"))
          .child(placeBtn("bg", "Bg", "Run in background without opening a pane")))
        .child(this.iconBtn(t, "run-refresh", "refresh", "Refresh configurations and runs", (_e, cx) => this.refreshAll(cx)))
        .child(this.iconBtn(t, "run-close", "close", "Hide bottom panel", () => run("studio-tabs.close-bottom"))));
  }

  renderLeftPane(t, cx) {
    return v_flex().w(300).h_full().flex_none().border_r(1).border_color(t.border)
      .child(v_flex().id("runner-left-scroll").flex_1().min_h(0).p(8).gap(6).overflow_y_scrollbar().mode("hover").track_scroll(this.leftScroll)
        .child(h_flex().w_full().flex_none().justify_between().items_center().px(2)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`CONFIGURATIONS (${this.configs.length})`))
          .when(this.busy, el => el.child(div().text_size(10.5).text_color(t.dim).child("Scanning…"))))
        .when(this.configs.length === 0 && !this.busy, el => el.child(div().flex_none().p(8).rounded(7).bg(t.raised).text_size(11.5).text_color(t.dim)
          .child("No .run.xml or studio-run.toml found in this folder.")))
        .children(this.configs.map((cfg, i) => {
          const sel = this.inspectTab === "config" && this.selectedConfigId === cfg.id;
          const kIcon = KIND_ICON[cfg.kind] ?? "terminal";
          return h_flex().id(`cfg-row-${i}`).w_full().flex_none().px(8).py(6).gap(7).items_center().rounded(7).cursor_pointer()
            .when(sel, el => el.bg(t.selected))
            .when(!sel, el => el.hover(s => s.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              this.selectedConfigId = cfg.id;
              this.inspectTab = "config";
              cx.notify();
            })
            .child(icon(kIcon, 14).flex_none().text_color(sel ? t.foreground : t.muted))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(h_flex().gap(5).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(cfg.name))
                .child(div().px(4).rounded(4).bg(t.raised).text_size(9.5).text_color(cfg.format === "toml" ? t.accent : t.dim)
                  .child(cfg.format === "toml" ? "TOML" : "IDEA")))
              .child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(cfg.commandPreview || cfg.kind)))
            .child(h_flex().gap(2).flex_none().items_center()
              .child(this.iconBtn(t, `cfg-play-${i}`, "play", `Run ${cfg.name}`, (_e, cx) => this.startConfig(cfg, "run", cx)))
              .when(cfg.kind === "gradle" || cfg.kind === "jvm", el => el.child(
                this.iconBtn(t, `cfg-prof-${i}`, "flame", `Run & Profile ${cfg.name} (JFR)`, (_e, cx) => this.startConfig(cfg, "profile", cx))
              )));
        }))
        .when(this.runs.length > 0, el => el.child(h_flex().w_full().flex_none().justify_between().items_center().px(2).pt(6)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`EXECUTIONS (${this.runs.length})`))))
        .children(this.runs.slice(0, 12).map((r, i) => {
          const sel = this.inspectTab === "logs" && this.selectedRunId === r.runId;
          const live = r.state === "live";
          const dotColor = live ? t.ansi2 : (r.exitCode === 0 ? t.muted : t.ansi1);
          return h_flex().id(`run-row-${i}`).w_full().flex_none().px(8).py(5).gap(7).items_center().rounded(7).cursor_pointer()
            .when(sel, el => el.bg(t.selected))
            .when(!sel, el => el.hover(s => s.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              this.selectedRunId = r.runId;
              this.inspectTab = "logs";
              this.fetchLogs(r.runId, cx);
              cx.notify();
            })
            .child(div().size(7).rounded_full().flex_none().bg(dotColor))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().w_full().truncate().text_size(12).text_color(t.foreground).child(r.configName || r.runId))
              .child(h_flex().gap(5).items_center().text_size(10.5).text_color(t.dim)
                .child(live ? "running" : (r.exitCode !== null && r.exitCode !== undefined ? `exit ${r.exitCode}` : (r.reason || "finished")))
                .when(Boolean(r.jvmPid), el2 => el2.child(div().text_color(t.accent).child(`PID ${r.jvmPid}`)))
                .when(Boolean(r.startedAtMs), el2 => el2.child(fmtAgo(r.startedAtMs)))))
            .child(h_flex().gap(2).flex_none().items_center()
              .when(live && Boolean(r.terminal), el2 => el2.child(
                this.iconBtn(t, `run-stop-${i}`, "stop", "Interrupt (Ctrl+C)", (_e, cx) => this.stopRun(r, false, cx), true)
              ))
              .when(live && Boolean(r.jvmPid), el2 => el2.child(
                this.iconBtn(t, `run-prof-${i}`, "flame", `Open in Profiler (PID ${r.jvmPid})`, () => {
                  setShared("studio.profile.targetPid", r.jvmPid);
                  run("studio-tabs.open-profile");
                })
              )));
        })));
  }

  renderConfigDetails(t, cfg, cx) {
    if (!cfg) {
      return v_flex().flex_1().h_full().items_center().justify_center().text_size(12).text_color(t.dim)
        .child("Select a run configuration on the left or add studio-run.toml to the repo.");
    }
    const envEntries = Object.entries(cfg.env ?? {});
    return v_flex().flex_1().h_full().min_w(0)
      .child(h_flex().w_full().h(34).px(12).gap(8).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(this.pill(t, "tab-cfg", "Config", true, () => {}))
          .when(Boolean(this.currentRun()), el => el.child(this.pill(t, "tab-logs", "Logs", false, (_e, cx) => {
            this.inspectTab = "logs";
            this.fetchLogs(this.currentRun().runId, cx);
            cx.notify();
          })))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(cfg.sourcePath || "")))
        .child(h_flex().gap(6).flex_none().items_center()
          .child(this.pill(t, "btn-run-primary", "▶ Run", true, (_e, cx) => this.startConfig(cfg, "run", cx), "Run configuration", t.ansi2))
          .when(cfg.kind === "gradle" || cfg.kind === "jvm", el => el.child(
            this.pill(t, "btn-run-profile", "Profile (JFR)", false, (_e, cx) => this.startConfig(cfg, "profile", cx), "Launch with JFR startup recording", t.accent)
          ))))
      .child(v_flex().id("runner-cfg-scroll").flex_1().min_h(0).p(12).gap(10).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .child(v_flex().w_full().flex_none().p(10).gap(6).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .child(div().text_size(11).font_medium().text_color(t.dim).child("COMMAND"))
          .child(div().w_full().text_size(12).text_color(t.foreground).child(cfg.commandPreview || "(empty)"))
          .child(h_flex().gap(12).pt(2).text_size(11).text_color(t.dim)
            .child(`Type: ${cfg.kind}`)
            .when(Boolean(cfg.cwd), el => el.child(`CWD: ${cfg.cwd}`))
            .when(Boolean(cfg.jdk), el => el.child(`Config JDK: ${cfg.jdk}`))))
        .when(Boolean(cfg.mainClass) || Boolean(cfg.module), el => el.child(v_flex().w_full().flex_none().p(10).gap(4).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .child(div().text_size(11).font_medium().text_color(t.dim).child("JVM TARGET"))
          .when(Boolean(cfg.mainClass), el2 => el2.child(div().text_size(11.5).text_color(t.foreground).child(`Main: ${cfg.mainClass}`)))
          .when(Boolean(cfg.module), el2 => el2.child(div().text_size(11.5).text_color(t.muted).child(`Module: ${cfg.module}`)))))
        .when((cfg.envFiles?.length ?? 0) > 0, el => el.child(v_flex().w_full().flex_none().p(10).gap(4).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .child(div().text_size(11).font_medium().text_color(t.dim).child("ENV FILES"))
          .children((cfg.envFiles ?? []).map(f => div().text_size(11.5).text_color(t.muted).child(f)))))
        .when(envEntries.length > 0, el => el.child(v_flex().w_full().flex_none().p(10).gap(5).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .child(h_flex().w_full().justify_between().items_center()
            .child(div().text_size(11).font_medium().text_color(t.dim).child(`ENVIRONMENT (${envEntries.length})`))
            .child(this.pill(t, "toggle-secrets", this.showSecrets ? "Hide secrets" : "Show values", false, (_e, cx) => {
              this.showSecrets = !this.showSecrets;
              cx.notify();
            })))
          .children(envEntries.map(([k, v]) => h_flex().w_full().gap(8).text_size(11.5)
            .child(div().w(200).flex_none().truncate().text_color(t.muted).child(k))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.showSecrets ? String(v) : maskValue(k, v))))))));
  }

  renderRunLogs(t, r, cx) {
    if (!r) return this.renderConfigDetails(t, this.currentConfig(), cx);
    const live = r.state === "live";
    const lines = (this.logText || "(waiting for terminal output…)").split("\n").slice(-100);
    const cfgMatch = this.configs.find(c => c.id === r.configId || c.name === r.configName);
    return v_flex().flex_1().h_full().min_w(0)
      .child(h_flex().w_full().h(34).px(12).gap(6).flex_none().items_center().justify_between().border_b(1).border_color(t.border)
        .child(h_flex().gap(6).items_center().min_w(0)
          .when(Boolean(this.currentConfig()), el => el.child(this.pill(t, "tab-cfg2", "Config", false, (_e, cx) => {
            this.inspectTab = "config";
            cx.notify();
          })))
          .child(this.pill(t, "tab-logs2", "Logs", true, () => {}))
          .child(div().truncate().text_size(11.5).text_color(t.foreground).child(r.configName || r.runId))
          .when(Boolean(r.terminal), el => el.child(div().text_size(10.5).text_color(t.dim).child(r.terminal))))
        .child(h_flex().gap(4).flex_none().items_center()
          .when(Boolean(r.terminal), el => el.child(this.pill(t, "log-split", "Split ↓", false, () => run("terminal.keep", { terminal: r.terminal, place: "down" }))))
          .when(Boolean(r.terminal), el => el.child(this.pill(t, "log-tab", "Tab", false, () => run("terminal.keep", { terminal: r.terminal, place: "tab" }))))
          .when(Boolean(r.terminal), el => el.child(this.pill(t, "log-peek", "Peek", false, () => run("terminal.peek", { terminal: r.terminal }))))
          .when(live && Boolean(r.jvmPid), el => el.child(this.pill(t, "log-prof", `Profile ${r.jvmPid}`, false, () => {
            setShared("studio.profile.targetPid", r.jvmPid);
            run("studio-tabs.open-profile");
          }, null, t.accent)))
          .when(Boolean(cfgMatch), el => el.child(this.pill(t, "log-rerun", "Rerun", false, (_e, cx) => this.startConfig(cfgMatch, r.mode || "run", cx), null, t.ansi2)))
          .when(live, el => el.child(this.pill(t, "log-stop", "Stop", false, (_e, cx) => this.stopRun(r, false, cx), null, t.ansi1)))))
      .child(v_flex().id("runner-logs-scroll").flex_1().min_h(0).p(10).gap(1).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .children(lines.map((ln, idx) => div().id(`log-ln-${idx}`).w_full().flex_none().text_size(11.5).line_height("16px")
          .text_color(/error|exception|failed/i.test(ln) ? t.ansi1 : (/warn/i.test(ln) ? t.ansi3 : t.foreground))
          .child(ln || " "))));
  }

  render(cx) {
    const t = theme();
    const ctxKey = this.detectContext();
    if (!checking() && ctxKey !== this.lastCtxKey) {
      this.lastCtxKey = ctxKey;
      this.refreshAll(cx, false);
    }
    const bare = props()?.bare === true;
    const cfg = this.currentConfig();
    const activeRun = this.currentRun();

    return v_flex().id("studio-runner-root").size_full().min_h(0).bg(t.background)
      .when(!bare, el => el.rounded(10).border_1().border_color(t.border))
      .child(this.renderHeader(t, cx))
      .when(Boolean(this.error), el => el.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
        .text_size(11.5).text_color(t.ansi1).child(this.error)))
      .child(h_flex().flex_1().min_h(0).w_full()
        .child(this.renderLeftPane(t, cx))
        .child(this.inspectTab === "logs" && activeRun ? this.renderRunLogs(t, activeRun, cx) : this.renderConfigDetails(t, cfg, cx)));
  }
}
