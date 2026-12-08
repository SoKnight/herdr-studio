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

const kindColor = (kind, t) => {
  if (kind === "gradle") return t.ansi6;
  if (kind === "jvm") return t.accent;
  if (kind === "npm") return t.ansi2;
  if (kind === "compound") return t.ansi3;
  return t.muted;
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
  if (!jdkId) return "Auto";
  const major = jdkId.split(".")[0];
  return jdkId.includes("-fx") ? `JDK ${major}-fx` : `JDK ${major}`;
};

const STARTER_TOML = `# Herdr Studio run configurations
# Docs: https://github.com/SoKnight/herdr-studio

[defaults]
env_files = [".env"]

[[run]]
name = "Dev Check"
kind = "shell"
command = "git status -sb"
`;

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
        if (cmd === "refresh") this.refreshAll(cx, true);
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
          if (this.inspectTab === "logs") await this.fetchLogsInline(this.selectedRunId);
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

  createStarterToml(cx) {
    if (!this.repo || this.closed) return;
    const target = `${this.repo.replace(/\/+$/, "")}/studio-run.toml`;
    cx.spawn(async cx => {
      try {
        const res = await exec("sh", ["-c", '[ ! -e "$1" ] && printf "%s" "$2" > "$1"', "_", target, STARTER_TOML], { on: this.machine, timeout: 6000 });
        if (res.code !== 0) throw new Error(res.stderr || "studio-run.toml already exists");
        notify({ title: "Created studio-run.toml", body: target, level: "info" });
        this.refreshAll(cx, false);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  cycleJdk(cx) {
    const options = ["", ...this.jdks.map(j => j.id)];
    const idx = options.indexOf(this.selectedJdk);
    const next = options[(idx + 1) % options.length];
    this.selectedJdk = next;
    localStorage.setItem("studio.runner.jdk", next);
    cx.notify();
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

  actionBtn(t, id, label, tint, onClick, tip = null) {
    return h_flex().id(id).h(24).px(9).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
      .bg(tint + "20").border(1).border_color(tint + "55").text_size(11).font_medium().text_color(tint)
      .hover(s => s.bg(tint + "30").border_color(tint + "88"))
      .when(Boolean(tip), e => e.tooltip(tip))
      .on_mouse_down("left", stop)
      .on_click(onClick)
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
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "No repo";
    const hasJvmConfig = this.configs.some(c => c.kind === "gradle" || c.kind === "jvm");
    const curJdkObj = this.jdks.find(j => j.id === this.selectedJdk);
    const placeBtn = (val, label, tip) => this.segBtn(t, `run-place-${val}`, label, this.openPlace === val, (_e, cx) => {
      this.openPlace = val;
      localStorage.setItem("studio.runner.place", val);
      cx.notify();
    }, tip);

    return h_flex().w_full().h(36).px(12).gap(8).flex_none().items_center().justify_between()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(this.segGroup(t, [
          this.segBtn(t, "sw-runner", "Runner", true, () => {}, "Run configurations"),
          this.segBtn(t, "sw-profiler", "Profiler", false, () => run("studio-tabs.open-profile"), "Switch to Profiler"),
        ]))
        .child(div().h(20).px(7).flex().items_center().rounded(6).bg(t.raised).border(1).border_color(t.border)
          .text_size(11).text_color(t.muted).child(repoName))
        .when(Boolean(this.machine), el => el.child(div().h(20).px(6).flex().items_center().rounded(6)
          .bg(t.accent + "20").border(1).border_color(t.accent + "44").text_size(10.5).text_color(t.accent).child(this.machine))))
      .child(h_flex().gap(6).items_center().flex_none()
        .when(hasJvmConfig && this.jdks.length > 0, el => el.child(
          h_flex().id("run-jdk-cycle").h(24).px(8).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
            .bg(t.raised).border(1).border_color(this.selectedJdk ? t.accent + "66" : t.border)
            .text_size(11).text_color(this.selectedJdk ? t.accent : t.muted)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(curJdkObj ? `Active JDK: ${curJdkObj.path} (click to cycle)` : "JDK: Auto (click to cycle SDKMAN/system JDKs)")
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.cycleJdk(cx))
            .child(icon("coffee", 12))
            .child(`JDK: ${shortJdk(this.selectedJdk)}`)
        ))
        .child(this.segGroup(t, [
          placeBtn("down", "Split ↓", "Open run console split below agent"),
          placeBtn("tab", "Tab", "Open run console in a new tab"),
          placeBtn("bg", "Bg", "Run in background without opening a pane"),
        ]))
        .child(h_flex().gap(2).items_center()
          .child(this.iconBtn(t, "run-refresh", "refresh", "Refresh configurations and runs", (_e, cx) => this.refreshAll(cx, true)))
          .child(this.iconBtn(t, "run-close", "close", "Hide bottom panel", () => run("studio-tabs.close-bottom")))));
  }

  renderEmptyState(t, cx) {
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "this directory";
    return v_flex().flex_1().w_full().min_h(0).items_center().justify_center().p(16)
      .child(v_flex().w_full().max_w(450).p(16).gap(10).rounded(10).bg(t.chrome).border(1).border_color(t.border)
        .child(h_flex().gap(10).items_center()
          .child(div().size(32).flex().items_center().justify_center().rounded(8).bg(t.raised).border(1).border_color(t.border)
            .text_color(t.ansi2).child(icon("play", 15)))
          .child(v_flex().gap(2).min_w(0).flex_1()
            .child(div().text_size(13).font_medium().text_color(t.foreground).child(`No run configurations in ${repoName}`))
            .child(div().text_size(11.5).text_color(t.dim).child("Reads .run/*.run.xml, .idea/runConfigurations/*.xml, or studio-run.toml"))))
        .child(h_flex().gap(8).items_center().justify_between().pt(2)
          .child(div().text_size(11).text_color(t.muted).child("Works with Gradle, Ktor/JVM, npm/pnpm/bun, and shell commands."))
          .child(this.actionBtn(t, "btn-create-toml", "+ Create studio-run.toml", t.accent, (_e, cx) => this.createStarterToml(cx)))));
  }

  renderLeftPane(t, cx) {
    return v_flex().w(292).h_full().flex_none().bg(t.chrome).border_r(1).border_color(t.border)
      .child(v_flex().id("runner-left-scroll").flex_1().min_h(0).p(8).gap(6).overflow_y_scrollbar().mode("hover").track_scroll(this.leftScroll)
        .child(h_flex().w_full().flex_none().justify_between().items_center().px(4).pb(2)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`CONFIGURATIONS (${this.configs.length})`))
          .when(this.busy, el => el.child(div().text_size(10.5).text_color(t.dim).child("Scanning…"))))
        .when(this.configs.length === 0 && !this.busy, el => el.child(div().flex_none().p(8).rounded(8).bg(t.raised).border(1).border_color(t.border)
          .text_size(11.5).text_color(t.dim).child("No configurations found.")))
        .children(this.configs.map((cfg, i) => {
          const sel = this.inspectTab === "config" && this.selectedConfigId === cfg.id;
          const kIcon = KIND_ICON[cfg.kind] ?? "terminal";
          const kTint = kindColor(cfg.kind, t);
          return h_flex().id(`cfg-row-${i}`).w_full().flex_none().px(8).py(6).gap(8).items_center().rounded(8).cursor_pointer()
            .when(sel, el => el.bg(t.selected))
            .when(!sel, el => el.hover(s => s.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              this.selectedConfigId = cfg.id;
              this.inspectTab = "config";
              cx.notify();
            })
            .child(div().size(24).flex_none().flex().items_center().justify_center().rounded(6).bg(kTint + "18").text_color(kTint)
              .child(icon(kIcon, 13)))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(h_flex().gap(5).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(cfg.name))
                .child(div().px(4).rounded(4).bg(t.raised).border(1).border_color(t.border).text_size(9.5)
                  .text_color(cfg.format === "toml" ? t.accent : t.dim).child(cfg.format === "toml" ? "TOML" : "IDEA")))
              .child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(cfg.commandPreview || cfg.kind)))
            .child(h_flex().gap(2).flex_none().items_center()
              .child(this.iconBtn(t, `cfg-play-${i}`, "play", `Run ${cfg.name}`, (_e, cx) => this.startConfig(cfg, "run", cx), t.ansi2))
              .when(cfg.kind === "gradle" || cfg.kind === "jvm", el => el.child(
                this.iconBtn(t, `cfg-prof-${i}`, "flame", `Run & Profile ${cfg.name} (JFR)`, (_e, cx) => this.startConfig(cfg, "profile", cx), t.accent)
              )));
        }))
        .when(this.runs.length > 0, el => el.child(h_flex().w_full().flex_none().justify_between().items_center().px(4).pt(8).pb(2)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`EXECUTIONS (${this.runs.length})`))))
        .children(this.runs.slice(0, 12).map((r, i) => {
          const sel = this.inspectTab === "logs" && this.selectedRunId === r.runId;
          const live = r.state === "live";
          const dotColor = live ? t.ansi2 : (r.exitCode === 0 ? t.muted : t.ansi1);
          return h_flex().id(`run-row-${i}`).w_full().flex_none().px(8).py(6).gap(7).items_center().rounded(8).cursor_pointer()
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
                this.iconBtn(t, `run-stop-${i}`, "stop", "Interrupt (Ctrl+C)", (_e, cx) => this.stopRun(r, false, cx), t.ansi1)
              ))
              .when(live && Boolean(r.jvmPid), el2 => el2.child(
                this.iconBtn(t, `run-prof-${i}`, "flame", `Open in Profiler (PID ${r.jvmPid})`, () => {
                  setShared("studio.profile.targetPid", r.jvmPid);
                  run("studio-tabs.open-profile");
                }, t.accent)
              )));
        })));
  }

  renderConfigDetails(t, cfg, cx) {
    if (!cfg) {
      return v_flex().flex_1().h_full().items_center().justify_center().text_size(12).text_color(t.dim)
        .child("Select a configuration or execution on the left.");
    }
    const envEntries = Object.entries(cfg.env ?? {});
    return v_flex().flex_1().h_full().min_w(0)
      .child(v_flex().id("runner-cfg-scroll").flex_1().min_h(0).p(12).gap(10).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .child(h_flex().w_full().min_h(26).gap(8).flex_none().items_center().justify_between()
          .child(h_flex().gap(8).items_center().min_w(0)
            .when(Boolean(this.currentRun()), el => el.child(this.segGroup(t, [
              this.segBtn(t, "tab-cfg", "Config", true, () => {}),
              this.segBtn(t, "tab-logs", "Logs", false, (_e, cx) => {
                this.inspectTab = "logs";
                this.fetchLogs(this.currentRun().runId, cx);
                cx.notify();
              }),
            ])))
            .child(div().text_size(12.5).font_medium().text_color(t.foreground).truncate().child(cfg.name))
            .when(Boolean(cfg.sourcePath), el => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(cfg.sourcePath))))
          .child(h_flex().gap(6).flex_none().items_center()
            .child(this.actionBtn(t, "btn-run-primary", "▶ Run", t.ansi2, (_e, cx) => this.startConfig(cfg, "run", cx), "Run configuration"))
            .when(cfg.kind === "gradle" || cfg.kind === "jvm", el => el.child(
              this.actionBtn(t, "btn-run-profile", "Profile (JFR)", t.accent, (_e, cx) => this.startConfig(cfg, "profile", cx), "Launch with JFR startup recording")
            ))))
        .child(v_flex().w_full().flex_none().p(11).gap(6).rounded(9).bg(t.chrome).border(1).border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("COMMAND"))
          .child(div().w_full().text_size(12).text_color(t.foreground).child(cfg.commandPreview || "(empty)"))
          .child(h_flex().gap(14).pt(2).text_size(11).text_color(t.dim)
            .child(`Type: ${cfg.kind}`)
            .when(Boolean(cfg.cwd), el => el.child(`CWD: ${cfg.cwd}`))
            .when(Boolean(cfg.jdk), el => el.child(`Config JDK: ${cfg.jdk}`))))
        .when(Boolean(cfg.mainClass) || Boolean(cfg.module), el => el.child(v_flex().w_full().flex_none().p(11).gap(4).rounded(9).bg(t.chrome).border(1).border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("JVM TARGET"))
          .when(Boolean(cfg.mainClass), el2 => el2.child(div().text_size(11.5).text_color(t.foreground).child(`Main: ${cfg.mainClass}`)))
          .when(Boolean(cfg.module), el2 => el2.child(div().text_size(11.5).text_color(t.muted).child(`Module: ${cfg.module}`)))))
        .when((cfg.envFiles?.length ?? 0) > 0, el => el.child(v_flex().w_full().flex_none().p(11).gap(4).rounded(9).bg(t.chrome).border(1).border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("ENV FILES"))
          .children((cfg.envFiles ?? []).map(f => div().text_size(11.5).text_color(t.muted).child(f)))))
        .when(envEntries.length > 0, el => el.child(v_flex().w_full().flex_none().p(11).gap(5).rounded(9).bg(t.chrome).border(1).border_color(t.border)
          .child(h_flex().w_full().justify_between().items_center()
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`ENVIRONMENT (${envEntries.length})`))
            .child(this.segBtn(t, "toggle-secrets", this.showSecrets ? "Hide secrets" : "Show values", false, (_e, cx) => {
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
      .child(v_flex().id("runner-logs-scroll").flex_1().min_h(0).p(12).gap(8).overflow_y_scrollbar().mode("hover").track_scroll(this.rightScroll)
        .child(h_flex().w_full().min_h(26).gap(6).flex_none().items_center().justify_between()
          .child(h_flex().gap(8).items_center().min_w(0)
            .when(Boolean(this.currentConfig()), el => el.child(this.segGroup(t, [
              this.segBtn(t, "tab-cfg2", "Config", false, (_e, cx) => {
                this.inspectTab = "config";
                cx.notify();
              }),
              this.segBtn(t, "tab-logs2", "Logs", true, () => {}),
            ])))
            .child(div().truncate().text_size(12).font_medium().text_color(t.foreground).child(r.configName || r.runId))
            .when(Boolean(r.terminal), el => el.child(div().text_size(10.5).text_color(t.dim).child(r.terminal))))
          .child(h_flex().gap(4).flex_none().items_center()
            .when(Boolean(r.terminal), el => el.child(this.segGroup(t, [
              this.segBtn(t, "log-split", "Split ↓", false, () => run("terminal.keep", { terminal: r.terminal, place: "down" })),
              this.segBtn(t, "log-tab", "Tab", false, () => run("terminal.keep", { terminal: r.terminal, place: "tab" })),
              this.segBtn(t, "log-peek", "Peek", false, () => run("terminal.peek", { terminal: r.terminal })),
            ])))
            .when(live && Boolean(r.jvmPid), el => el.child(this.actionBtn(t, "log-prof", `Profile ${r.jvmPid}`, t.accent, () => {
              setShared("studio.profile.targetPid", r.jvmPid);
              run("studio-tabs.open-profile");
            })))
            .when(Boolean(cfgMatch), el => el.child(this.actionBtn(t, "log-rerun", "Rerun", t.ansi2, (_e, cx) => this.startConfig(cfgMatch, r.mode || "run", cx))))
            .when(live, el => el.child(this.actionBtn(t, "log-stop", "Stop", t.ansi1, (_e, cx) => this.stopRun(r, false, cx))))))
        .child(v_flex().w_full().flex_none().p(10).gap(1).rounded(9).bg(t.chrome).border(1).border_color(t.border)
          .children(lines.map((ln, idx) => div().id(`log-ln-${idx}`).w_full().flex_none().text_size(11.5).line_height("16px")
            .text_color(/error|exception|failed/i.test(ln) ? t.ansi1 : (/warn/i.test(ln) ? t.ansi3 : t.foreground))
            .child(ln || " ")))));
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
    const isEmpty = !this.busy && !this.error && this.configs.length === 0 && this.runs.length === 0;

    return v_flex().id("studio-runner-root").size_full().min_h(0).bg(t.background)
      .when(!bare, el => el.rounded(10).border_1().border_color(t.border))
      .child(this.renderHeader(t, cx))
      .when(Boolean(this.error), el => el.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
        .text_size(11.5).text_color(t.ansi1).child(this.error)))
      .when(isEmpty, el => el.child(this.renderEmptyState(t, cx)))
      .when(!isEmpty, el => el.child(h_flex().flex_1().min_h(0).w_full()
        .child(this.renderLeftPane(t, cx))
        .child(this.inspectTab === "logs" && activeRun ? this.renderRunLogs(t, activeRun, cx) : this.renderConfigDetails(t, cfg, cx))));
  }
}
