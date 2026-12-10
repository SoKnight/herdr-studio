import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, ScrollHandle, Editor, EditorState } from "gpui-base";
import { checking, exec, home, layout, nextCommand, notify, panes, props, run, setShared, settings, spaces, terminals, theme, window } from "herdr";
import { copyTextToClipboard, loadFileJump, renderFileJumpDialog } from "./file-jump.js";
import { disposeVizAnim, initVizAnim, isCancelledRun, renderVisualizePane, resetVizAnim, syncVizAnim, triggerVizFade } from "./visualize.js";

const icon = (name, size = 14) => svg(`mods/studio-runner/icons/${name}.svg`).size(size);
const stop = (_e, cx) => cx.stop_propagation();
const monoFont = () => settings().font_family ?? "JetBrains Mono";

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

const toolIconFor = cfg => {
  if (!cfg) return "mods/studio-runner/icons/tool-shell.svg";
  const k = cfg.kind;
  if (k === "gradle") return "mods/studio-runner/icons/tool-gradle.svg";
  if (k === "jvm") {
    if (cfg.ideaType === "KtorApplicationConfigurationType" || /ktor/i.test(cfg.name || "")) {
      return "mods/studio-runner/icons/tool-ktor.svg";
    }
    if ((cfg.mainClass || "").endsWith("Kt")) return "mods/studio-runner/icons/tool-kotlin.svg";
    return "mods/studio-runner/icons/tool-java.svg";
  }
  if (k === "npm") {
    if (cfg.packageManager === "pnpm") return "mods/studio-runner/icons/tool-pnpm.svg";
    if (cfg.packageManager === "bun") return "mods/studio-runner/icons/tool-bun.svg";
    return "mods/studio-runner/icons/tool-node.svg";
  }
  if (k === "compound") return "mods/studio-runner/icons/tool-compound.svg";
  return "mods/studio-runner/icons/tool-shell.svg";
};

const kindBadgeLabel = cfg => {
  if (!cfg) return "";
  const fmt = cfg.format === "toml" ? "TOML" : "IDEA";
  const k = cfg.kind === "jvm"
    ? (cfg.ideaType === "KtorApplicationConfigurationType" ? "Ktor" : "JVM")
    : (cfg.kind === "gradle" ? "Gradle" : (cfg.kind === "npm" ? (cfg.packageManager || "npm") : (cfg.kind === "compound" ? "Compound" : "Shell")));
  return `${fmt} · ${k}`;
};

const configSubtitle = cfg => {
  if (!cfg) return "";
  if (cfg.kind === "gradle") {
    const parts = [...(cfg.tasks ?? []), ...(cfg.args ?? [])];
    return parts.length > 0 ? parts.join(" · ") : "gradle";
  }
  if (cfg.kind === "jvm") {
    const cls = (cfg.mainClass || "").split(".").pop() || cfg.mainClass || "JVM";
    return cfg.module ? `${cls} · ${cfg.module}` : cls;
  }
  if (cfg.kind === "npm") return `${cfg.packageManager || "npm"} ${(cfg.args ?? []).join(" ")}`.trim();
  if (cfg.kind === "compound") return (cfg.runs ?? []).join(" + ");
  return cfg.commandPreview || "shell";
};

const shortPath = p => {
  if (!p) return "";
  const h = home();
  if (h && p === h) return "~";
  if (h && p.startsWith(h + "/")) return "~" + p.slice(h.length);
  return p;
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
    if (props()?.fileJump) {
      this.fileJump = props().fileJump;
      this.jumpScroll = ScrollHandle.new();
      this.jumpData = null;
      if (!checking()) loadFileJump(this, cx);
      return;
    }

    this.leftScroll = ScrollHandle.new();
    this.rightScroll = ScrollHandle.new();
    this.vizLeftScroll = ScrollHandle.new();
    this.vizRightScroll = ScrollHandle.new();
    this.cfgMenuScroll = ScrollHandle.new();
    this.repo = null;
    this.machine = null;
    this.lastCtxKey = null;
    this.configs = [];
    this.jdks = [];
    this.runs = [];
    this.selectedConfigId = null;
    this.configMenuOpen = false;
    this.cfgTriggerWidth = null;
    this.selectedRunId = null;
    this.selectedTaskPath = null;
    this.taskFilter = "all";
    this.vizSubTab = "result"; // "result" | "tasks"
    this.inspectTab = "config"; // "config" | "visualize" | "logs"
    this.inspectData = null;
    this.inspectBusy = false;
    this.logText = "";
    this.logEditor = null;
    this.logEditorValue = "";
    this.showSecrets = false;
    this.selectedJdk = localStorage.getItem("studio.runner.jdk") || ""; // "" = auto
    this.openPlace = localStorage.getItem("studio.runner.place") || "bg"; // "bg" | "down" | "tab"
    this.busy = false;
    this.error = null;
    this.pollTick = 0;
    initVizAnim(this);

    if (checking()) return;
    this.syncLogEditor(this.logText);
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

    cx.timer.every(250, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      this.pollTick += 1;
      const visible = isBottomRunnerVisible();
      const hasLive = this.runs.some(r => r.state === "live");
      if (!visible && !hasLive) return;
      const viewingRun = this.inspectTab === "visualize" || this.inspectTab === "logs";
      if (hasLive && visible) {
        if (viewingRun && this.selectedRunId) this.fetchInspect(this.selectedRunId, cx);
        if (this.pollTick % 6 === 0) this.refreshRuns(cx, false);
        return;
      }
      if (this.pollTick % 12 === 0) {
        this.refreshRuns(cx, visible && viewingRun);
      }
    });
  }

  close() {
    this.closed = true;
    disposeVizAnim(this);
    this.logEditor?.release();
    this.logEditor = null;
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
          if (this.inspectTab === "visualize" || this.inspectTab === "logs") {
            await this.fetchInspectInline(this.selectedRunId, cx);
          }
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

  refreshRuns(cx, alsoInspect = false) {
    if (checking() || this.closed || !this.repo) return;
    const repo = this.repo;
    cx.spawn(async cx => {
      try {
        const runsRes = await this.runCli(["runs", "--repo", repo], 10000);
        if (this.closed) return;
        this.runs = runsRes.runs ?? [];
        const liveCount = this.runs.filter(r => r.state === "live").length;
        setShared("studio.runner.liveCount", liveCount);
        if (alsoInspect && this.selectedRunId) {
          await this.fetchInspectInline(this.selectedRunId, cx);
        } else if (this.inspectData?.runId === this.selectedRunId) {
          syncVizAnim(this, cx);
        }
      } catch {}
      cx.notify();
    });
  }

  async fetchInspectInline(runId, cx = null) {
    if (!runId || this.inspectBusy) return;
    this.inspectBusy = true;
    try {
      const res = await this.runCli(["inspect", "--target", runId, "--lines", "1200"], 8000);
      if (this.selectedRunId === runId) {
        this.inspectData = res;
        if (cx) syncVizAnim(this, cx);
        this.setLogText(res.rawText ?? "");
      }
    } catch (e) {
      if (this.selectedRunId === runId && !this.logText) {
        this.setLogText(`Unable to inspect logs: ${e?.message ?? e}`);
      }
    } finally {
      this.inspectBusy = false;
    }
  }

  fetchInspect(runId, cx) {
    if (!runId || this.closed || this.inspectBusy) return;
    cx.spawn(async cx => {
      await this.fetchInspectInline(runId, cx);
      if (this.closed) return;
      const cur = this.runs.find(r => r.runId === runId);
      if (cur?.state === "live" && this.inspectData?.runId === runId && this.inspectData?.build?.outcome) {
        this.refreshRuns(cx, false);
      }
      cx.notify();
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

  keepTerminalWhenLive(termId, place, cx, attempts = 0) {
    if (!termId || this.closed) return;
    const hit = terminals().find(x => x.address === termId);
    if (hit) {
      if (hit.state === "live") run("terminal.keep", { terminal: termId, place });
      return;
    }
    if (attempts < 20) {
      cx.timer.after(100, cx => this.keepTerminalWhenLive(termId, place, cx, attempts + 1));
    }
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
            this.keepTerminalWhenLive(item.terminal, this.openPlace, cx);
          }
        }
        if (primary?.runId) {
          resetVizAnim(this);
          this.configMenuOpen = false;
          this.selectedRunId = primary.runId;
          this.selectedTaskPath = null;
          this.vizSubTab = "result";
          this.inspectData = null;
          this.inspectTab = "visualize";
          this.setLogText("Starting configuration…");
        }
        const placeNote = this.openPlace === "down"
          ? "Opening split console"
          : (this.openPlace === "tab" ? "Opening tab console" : "Streaming logs in Runner");
        notify({
          title: mode === "profile" ? `Profiling: ${cfg.name}` : `Running: ${cfg.name}`,
          body: placeNote,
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
    return h_flex().h(22).p(1).gap(1).flex_none().items_center().rounded(6).bg(t.raised).border(1).border_color(t.border)
      .children(children);
  }

  segBtn(t, id, label, active, onClick, tip = null, accent = null) {
    return h_flex().id(id).h(18).px(7).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
      .text_size(11).on_mouse_down("left", stop).on_click(onClick)
      .when(active && !accent, e => e.bg(t.selected).text_color(t.foreground).font_medium())
      .when(active && Boolean(accent), e => e.bg(accent + "28").text_color(accent).font_medium())
      .when(!active, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .when(Boolean(tip), e => e.tooltip(tip))
      .child(label);
  }

  actionBtn(t, id, label, tint, onClick, tip = null) {
    return h_flex().id(id).h(22).px(8).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .bg(tint + "1E").border(1).border_color(tint + "50").text_size(11).font_medium().text_color(tint)
      .hover(s => s.bg(tint + "2E").border_color(tint + "80"))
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
      .child(icon(iconName, 13.5));
  }

  scrollArea(id, handle, contentEl) {
    return v_flex().id(id).flex_1().w_full().min_h(0).min_w(0)
      .overflow_y_scroll().track_scroll(handle)
      .child(contentEl);
  }

  setLogText(text) {
    this.logText = text || "";
    this.syncLogEditor(this.logText);
  }

  syncLogEditor(text) {
    if (checking() || this.closed) return;
    const val = text || "(waiting for terminal output…)";
    if (!this.logEditor) {
      this.logEditor = EditorState.new({
        language: "txt",
        readonly: true,
        line_numbers: false,
        folding: false,
        soft_wrap: true,
        font_family: monoFont(),
        font_size: 11.5,
        value: val,
      });
      this.logEditorValue = val;
    } else if (this.logEditorValue !== val) {
      this.logEditor.set_value(val);
      this.logEditorValue = val;
    }
  }

  renderToolbarControls(t, cx) {
    const hasJvmConfig = this.configs.some(c => c.kind === "gradle" || c.kind === "jvm");
    const curJdkObj = this.jdks.find(j => j.id === this.selectedJdk);
    const placeBtn = (val, label, tip) => this.segBtn(t, `run-place-${val}`, label, this.openPlace === val, (_e, cx) => {
      this.openPlace = val;
      localStorage.setItem("studio.runner.place", val);
      cx.notify();
    }, tip);

    return h_flex().gap(6).items_center().flex_none()
      .when(hasJvmConfig && this.jdks.length > 0, el => el.child(
        h_flex().id("run-jdk-cycle").h(22).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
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
        placeBtn("bg", "Panel", "Stream logs in Runner panel without opening a pane"),
        placeBtn("down", "Split ↓", "Also open live run console split below agent"),
        placeBtn("tab", "Tab", "Also open live run console in a new tab"),
      ]))
      .child(this.iconBtn(t, "run-refresh", "refresh", "Refresh configurations and runs", (_e, cx) => this.refreshAll(cx, true)))
      .child(this.iconBtn(t, "run-close", "close", "Hide Runner panel", () => run("studio-tabs.close-bottom")));
  }

  renderEmptyTopBar(t, bare, cx) {
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "No repo";
    return h_flex().w_full().h(bare ? 34 : 42).px(12).gap(8).flex_none().items_center().justify_between()
      .when(!bare, e => e.border_b(1).border_color(t.border))
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Runner"))
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(repoName))
        .when(Boolean(this.machine), el => el.child(div().px(5).h(18).flex().items_center().rounded(5)
          .bg(t.accent + "1E").text_size(10.5).text_color(t.accent).child(this.machine))))
      .child(this.renderToolbarControls(t, cx));
  }

  renderRightTopBar(t, bare, cfg, activeRun, cx) {
    const viewingRun = (this.inspectTab === "visualize" || this.inspectTab === "logs") && Boolean(activeRun);
    let leftEl = div().flex_1();

    if (viewingRun) {
      const r = activeRun;
      const cfgMatch = this.configs.find(c => c.id === r.configId || c.name === r.configName);
      const live = r.state === "live";
      const cancelled = isCancelledRun(r);
      const statusColor = live ? t.ansi2 : (cancelled ? t.ansi3 : (r.exitCode === 0 ? t.ansi2 : t.ansi1));
      const statusText = live
        ? (r.jvmPid ? `Running · PID ${r.jvmPid}` : "Running")
        : (cancelled
          ? (r.exitCode != null ? `Stopped (${r.exitCode})` : "Stopped")
          : (r.exitCode !== null && r.exitCode !== undefined ? (r.exitCode === 0 ? "Done (0)" : `Exit ${r.exitCode}`) : (r.reason || "Finished")));

      leftEl = h_flex().flex_1().gap(8).items_center().min_w(0)
        .when(Boolean(cfgMatch), el => el.child(image(toolIconFor(cfgMatch)).size(17).flex_none()))
        .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(r.configName || r.runId))
        .child(h_flex().h(19).px(7).gap(5).flex_none().items_center().rounded(5)
          .bg(statusColor + "1E").border(1).border_color(statusColor + "44")
          .when(Boolean(r.terminal), el => el.tooltip(`Terminal: ${r.terminal}`))
          .child(div().size(6).rounded_full().bg(statusColor))
          .child(div().text_size(10.5).font_medium().text_color(statusColor).child(statusText)));
    } else if (cfg) {
      leftEl = h_flex().flex_1().gap(8).items_center().min_w(0)
        .child(image(toolIconFor(cfg)).size(17).flex_none())
        .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(cfg.name))
        .child(div().px(6).h(18).flex().items_center().flex_none().rounded(5).bg(t.raised).border(1).border_color(t.border)
          .text_size(10.5).text_color(t.muted).child(kindBadgeLabel(cfg)));
    }

    return h_flex().w_full().h(bare ? 34 : 42).px(14).gap(8).flex_none().items_center().justify_between()
      .when(!bare, e => e.border_b(1).border_color(t.border))
      .child(leftEl)
      .child(this.renderToolbarControls(t, cx));
  }

  renderEmptyState(t, cx) {
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "this folder";
    return v_flex().flex_1().w_full().min_h(0).items_center().justify_center().gap(6).px(16)
      .child(div().text_size(12.5).text_color(t.muted).child(`No run configurations in ${repoName}`))
      .child(div().text_size(11.5).text_color(t.dim).child("Reads .run/*.run.xml, .idea/runConfigurations/*.xml, or studio-run.toml"))
      .child(h_flex().pt(6)
        .child(h_flex().id("btn-create-toml").h(26).px(12).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
          .bg(t.raised).border(1).border_color(t.border).text_size(11.5).text_color(t.foreground)
          .hover(s => s.bg(t.hover).border_color(t.accent))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.createStarterToml(cx))
          .child("+ Create studio-run.toml")));
  }

  renderConfigDropdown(t, cfg, cx) {
    const hasConfigs = this.configs.length > 0;
    const fallbackW = cfg ? (cfg.kind === "gradle" || cfg.kind === "jvm" ? 215 : 242) : 271;
    const menuW = this.cfgTriggerWidth || fallbackW;
    const trigger = h_flex().id("cfg-dropdown-trigger").w_full().h(30).px(8).gap(7)
      .items_center().rounded(7).cursor_pointer().bg(t.raised).border(1)
      .border_color(this.configMenuOpen ? t.accent : t.border)
      .hover(s => s.bg(t.hover))
      .on_size_change(({ width }, cx) => {
        const lw = Math.round(width / settings().zoom);
        if (lw > 0 && lw !== this.cfgTriggerWidth) {
          this.cfgTriggerWidth = lw;
          cx.notify();
        }
      })
      .when(Boolean(cfg), el => el.child(image(toolIconFor(cfg)).size(16).flex_none()))
      .child(div().flex_1().min_w(0).truncate().text_size(12)
        .when(Boolean(cfg), el => el.font_medium().text_color(t.foreground))
        .when(!cfg, el => el.text_color(t.dim))
        .child(cfg ? cfg.name : (this.busy ? "Scanning…" : "No configurations")))
      .child(svg("mods/files/chevron-down.svg").size(12).flex_none().text_color(t.dim));

    const menuContent = v_flex().id("cfg-dropdown-menu").mt(4).w(menuW).p(5).gap(2)
      .when(this.configs.length > 4, el => el.h(168))
      .rounded(9).bg(t.popover).border(1).border_color(t.border)
      .when(!hasConfigs, el => el.child(div().px(8).py(8).text_size(11.5).text_color(t.dim)
        .child("No configurations found.")))
      .when(hasConfigs, el => el.child(v_flex().id("cfg-dropdown-scroll").flex_1().w_full().min_h(0).gap(2)
        .overflow_y_scroll().track_scroll(this.cfgMenuScroll)
        .children(this.configs.map((c, i) => {
          const active = cfg?.id === c.id;
          return h_flex().id(`cfg-opt-${i}`).w_full().flex_none().px(7).py(5).gap(8)
            .items_center().rounded(7).cursor_pointer()
            .when(active, el2 => el2.bg(t.selected))
            .when(!active, el2 => el2.hover(s => s.bg(t.hover)))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              this.selectedConfigId = c.id;
              this.inspectTab = "config";
              this.configMenuOpen = false;
              cx.notify();
            })
            .child(image(toolIconFor(c)).size(17).flex_none())
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().w_full().truncate().text_size(12)
                .when(active, e => e.font_medium())
                .text_color(t.foreground).child(c.name))
              .child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(configSubtitle(c))))
            .when(active, el2 => el2.child(div().size(6).rounded_full().flex_none().bg(t.accent)));
        }))));

    return h_flex().w_full().gap(5).items_center()
      .child(div().flex_1().min_w(0)
        .child(Popover.new("runner-cfg-picker")
          .open(this.configMenuOpen)
          .anchor("top_left")
          .on_open_change((open, cx) => {
            this.configMenuOpen = open;
            cx.notify();
          })
          .trigger(trigger)
          .content(menuContent)))
      .when(Boolean(cfg), el => el.child(h_flex().gap(3).flex_none().items_center()
        .child(this.iconBtn(t, "cfg-quick-run", "play", `Run ${cfg.name}`, (_e, cx) => this.startConfig(cfg, "run", cx), t.ansi2))
        .when(cfg.kind === "gradle" || cfg.kind === "jvm", el2 => el2.child(
          this.iconBtn(t, "cfg-quick-prof", "flame", `Run & Profile ${cfg.name} (JFR)`, (_e, cx) => this.startConfig(cfg, "profile", cx), t.accent)
        ))));
  }

  renderLeftPane(t, bare, cfg, cx) {
    const repoName = this.repo ? (this.repo.split("/").filter(Boolean).pop() || this.repo) : "No repo";
    const runsInner = v_flex().w_full().px(8).py(4).gap(2)
      .when(this.runs.length === 0, el => el.child(div().px(6).py(8).text_size(11.5).text_color(t.dim)
        .child("No runs yet. Click ▶ to launch.")))
      .children(this.runs.slice(0, 20).map((r, i) => {
        const sel = (this.inspectTab === "logs" || this.inspectTab === "visualize") && this.selectedRunId === r.runId;
        const live = r.state === "live";
        const cancelled = isCancelledRun(r);
        const dotColor = live ? t.ansi2 : (cancelled ? t.ansi3 : (r.exitCode === 0 ? t.muted : t.ansi1));
        const subStatus = live
          ? "running"
          : (cancelled ? "stopped" : (r.exitCode !== null && r.exitCode !== undefined ? `exit ${r.exitCode}` : (r.reason || "finished")));
        return h_flex().id(`run-row-${i}`).w_full().flex_none().px(8).py(5).gap(7).items_center().rounded(7).cursor_pointer()
          .when(sel, el => el.bg(t.selected))
          .when(!sel, el => el.hover(s => s.bg(t.hover)))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            if (this.selectedRunId !== r.runId) {
              resetVizAnim(this);
              this.selectedTaskPath = null;
              this.vizSubTab = "result";
              this.inspectData = null;
              this.setLogText("");
            }
            this.selectedRunId = r.runId;
            if (this.inspectTab === "config") {
              this.inspectTab = "visualize";
              triggerVizFade(this, cx);
            }
            this.fetchInspect(r.runId, cx);
            cx.notify();
          })
          .child(div().size(7).rounded_full().flex_none().bg(dotColor))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().w_full().truncate().text_size(12).when(sel, e => e.font_medium()).text_color(t.foreground).child(r.configName || r.runId))
            .child(h_flex().gap(5).items_center().text_size(10.5).text_color(t.dim)
              .child(subStatus)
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
      }));

    return v_flex().w(292).h_full().flex_none().border_r(1).border_color(t.border)
      .child(h_flex().w_full().h(bare ? 34 : 42).px(12).gap(8).flex_none().items_center().justify_between()
        .child(h_flex().gap(8).items_center().min_w(0)
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Runner"))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child(repoName))
          .when(Boolean(this.machine), el => el.child(div().px(5).h(18).flex().items_center().rounded(5)
            .bg(t.accent + "1E").text_size(10.5).text_color(t.accent).child(this.machine))))
        .when(this.busy, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("Scanning…"))))
      .child(v_flex().w_full().flex_none().px(10).pt(4).pb(9).gap(5).border_b(1).border_color(t.border)
        .child(div().px(2).text_size(10).font_semibold().text_color(t.dim).child(`CONFIGURATION · ${this.configs.length}`))
        .child(this.renderConfigDropdown(t, cfg, cx)))
      .child(h_flex().w_full().flex_none().justify_between().items_center().px(12).pt(8).pb(4)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(`EXECUTIONS · ${this.runs.length}`)))
      .child(this.scrollArea("runner-left-scroll", this.leftScroll, runsInner));
  }

  renderInspectSwitcher(t, activeTab, cx) {
    const curRun = this.currentRun();
    if (!curRun) return null;
    const goTab = tab => (_e, cx) => {
      if (activeTab === tab) return;
      this.inspectTab = tab;
      if (tab === "visualize") {
        triggerVizFade(this, cx);
        syncVizAnim(this, cx);
      }
      if (tab !== "config" && this.inspectData?.runId !== curRun.runId) {
        this.fetchInspect(curRun.runId, cx);
      }
      cx.notify();
    };
    const pillLeft = activeTab === "visualize" ? 55 : (activeTab === "logs" ? 123 : 1);
    const pillW = activeTab === "visualize" ? 68 : (activeTab === "logs" ? 46 : 54);
    const tabBtn = (id, tab, label, width) => {
      const on = activeTab === tab;
      return div().id(id).w(width).h(18).flex().items_center().justify_center()
        .rounded(5).cursor_pointer().text_size(11)
        .when(on, el => el.font_medium().text_color(t.foreground))
        .when(!on, el => el.text_color(t.dim).hover(s => s.text_color(t.foreground)))
        .on_mouse_down("left", stop)
        .on_click(goTab(tab))
        .child(label);
    };
    return h_flex().relative().h(22).p(1).flex_none().items_center()
      .rounded(6).bg(t.raised).border(1).border_color(t.border)
      .child(div().id("inspect-tab-pill").absolute().top(1).h(18).left(pillLeft).w(pillW)
        .rounded(5).bg(t.selected)
        .spring("left", { response: 190, damping: 0.92 })
        .spring("width", { response: 190, damping: 0.92 }))
      .child(tabBtn("tab-cfg", "config", "Config", 54))
      .child(tabBtn("tab-viz", "visualize", "Visualize", 68))
      .child(tabBtn("tab-logs", "logs", "Logs", 46));
  }

  renderConfigDetails(t, cfg, cx) {
    if (!cfg) {
      return v_flex().flex_1().h_full().items_center().justify_center().text_size(12).text_color(t.dim)
        .child("Select a configuration or execution on the left.");
    }
    const envEntries = Object.entries(cfg.env ?? {});
    const pills = cfg.kind === "gradle"
      ? [...(cfg.tasks ?? []), ...(cfg.args ?? [])]
      : (cfg.kind === "npm" ? (cfg.args ?? []) : []);

    const cfgInner = v_flex().w_full().px(14).py(10).gap(10)
      .child(h_flex().w_full().min_h(26).gap(8).flex_none().items_center().justify_between()
        .child(h_flex().gap(8).items_center().min_w(0)
          .when(Boolean(this.currentRun()), el => el.child(this.renderInspectSwitcher(t, "config", cx)))
          .when(Boolean(cfg.sourcePath), el => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(cfg.sourcePath))))
        .child(h_flex().gap(6).flex_none().items_center()
          .child(this.actionBtn(t, "btn-run-primary", "▶ Run", t.ansi2, (_e, cx) => this.startConfig(cfg, "run", cx), "Run configuration"))
          .when(cfg.kind === "gradle" || cfg.kind === "jvm", el => el.child(
            this.actionBtn(t, "btn-run-profile", "Profile (JFR)", t.accent, (_e, cx) => this.startConfig(cfg, "profile", cx), "Launch with JFR startup recording")
          ))))
      .child(v_flex().w_full().flex_none().p(11).gap(8).rounded(9).bg(t.surface).border(1).border_color(t.border)
        .when(pills.length > 0, el => el.child(h_flex().w_full().gap(5).items_center().flex_wrap()
          .children(pills.map((tok, idx) => div().id(`tok-${idx}`).h(20).px(7).flex().items_center().rounded(5)
            .bg(tok.startsWith("-") ? t.raised : t.accent + "1C")
            .border(1).border_color(tok.startsWith("-") ? t.border : t.accent + "44")
            .font_family(monoFont()).text_size(11).text_color(tok.startsWith("-") ? t.muted : t.foreground)
            .child(tok)))))
        .when(Boolean(cfg.mainClass) || Boolean(cfg.module), el => h_flex_wrap_jvm(el, cfg, t))
        .child(div().w_full().px(9).py(6).rounded(6).bg(t.raised).border(1).border_color(t.border)
          .font_family(monoFont()).text_size(11.5).text_color(t.foreground)
          .child(cfg.commandPreview || "(empty)"))
        .child(h_flex().gap(14).items_center().text_size(11).text_color(t.dim)
          .when(Boolean(cfg.cwd), el => el.child(`dir: ${shortPath(cfg.cwd)}`))
          .when(Boolean(cfg.jdk), el => el.child(`config jdk: ${cfg.jdk}`))))
      .when((cfg.envFiles?.length ?? 0) > 0, el => el.child(v_flex().w_full().flex_none().p(11).gap(5).rounded(9).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(10.5).font_medium().text_color(t.dim).child("ENV FILES"))
        .children((cfg.envFiles ?? []).map(f => div().font_family(monoFont()).text_size(11.5).text_color(t.muted).child(shortPath(f))))))
      .when(envEntries.length > 0, el => el.child(v_flex().w_full().flex_none().p(11).gap(6).rounded(9).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().w_full().justify_between().items_center()
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`ENVIRONMENT (${envEntries.length})`))
          .child(this.segBtn(t, "toggle-secrets", this.showSecrets ? "Hide secrets" : "Show values", false, (_e, cx) => {
            this.showSecrets = !this.showSecrets;
            cx.notify();
          })))
        .children(envEntries.map(([k, v]) => h_flex().w_full().gap(8).text_size(11.5).font_family(monoFont())
          .child(div().w(210).flex_none().truncate().text_color(t.muted).child(k))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.showSecrets ? String(v) : maskValue(k, v)))))));

    return v_flex().flex_1().h_full().min_w(0)
      .child(this.scrollArea("runner-cfg-scroll", this.rightScroll, cfgInner));
  }

  renderRunHeader(t, r, activeTab, cfgMatch, cx) {
    const live = r.state === "live";

    return h_flex().w_full().min_h(26).gap(6).flex_none().items_center().justify_between()
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(this.renderInspectSwitcher(t, activeTab, cx)))
      .child(h_flex().gap(4).flex_none().items_center()
        .when(activeTab === "logs" && Boolean(this.logText), el => el.child(
          this.actionBtn(t, "log-copy-all", "Copy", t.muted, (_e, cx) => copyTextToClipboard(this.logText, "Copied logs", r.machine ?? this.machine, cx), "Copy full logs to clipboard")
        ))
        .when(live && Boolean(r.terminal), el => el.child(this.segGroup(t, [
          this.segBtn(t, "log-split", "Split ↓", false, (_e, cx) => this.keepTerminalWhenLive(r.terminal, "down", cx), `Open ${r.terminal} split below`),
          this.segBtn(t, "log-tab", "Tab", false, (_e, cx) => this.keepTerminalWhenLive(r.terminal, "tab", cx), `Open ${r.terminal} as tab`),
          this.segBtn(t, "log-peek", "Peek", false, () => {
            if (terminals().some(x => x.address === r.terminal && x.state === "live")) {
              run("terminal.peek", { terminal: r.terminal });
            }
          }, `Peek ${r.terminal}`),
        ])))
        .when(live && Boolean(r.jvmPid), el => el.child(this.actionBtn(t, "log-prof", `Profile ${r.jvmPid}`, t.accent, () => {
          setShared("studio.profile.targetPid", r.jvmPid);
          run("studio-tabs.open-profile");
        })))
        .when(Boolean(cfgMatch), el => el.child(this.actionBtn(t, "log-rerun", "Rerun", t.ansi2, (_e, cx) => this.startConfig(cfgMatch, r.mode || "run", cx))))
        .when(live, el => el.child(this.actionBtn(t, "log-stop", "Stop", t.ansi1, (_e, cx) => this.stopRun(r, false, cx)))));
  }

  renderRunInspect(t, r, mode, cx) {
    if (!r) return this.renderConfigDetails(t, this.currentConfig(), cx);
    const cfgMatch = this.configs.find(c => c.id === r.configId || c.name === r.configName);
    const header = h_flex().w_full().px(14).pt(10).flex_none()
      .child(this.renderRunHeader(t, r, mode, cfgMatch, cx));

    if (mode === "visualize") {
      return v_flex().flex_1().h_full().min_w(0).min_h(0)
        .child(header)
        .child(renderVisualizePane(this, t, r));
    }

    const body = this.logEditor
      ? Editor.new(this.logEditor).font_family(monoFont()).text_size(11.5).flex_1().w_full().min_h(0)
      : div().p(10).font_family(monoFont()).text_size(11.5).text_color(t.dim).child(this.logText || "(waiting for terminal output…)");

    return v_flex().flex_1().h_full().min_w(0).min_h(0)
      .child(header)
      .child(v_flex().flex_1().w_full().min_h(0).px(14).py(10)
        .child(v_flex().flex_1().w_full().min_h(0).p(6).rounded(9).bg(t.surface).border(1).border_color(t.border)
          .child(body)));
  }

  render(cx) {
    const t = theme();
    if (this.fileJump) return renderFileJumpDialog(this, t, cx);
    const ctxKey = this.detectContext();
    if (!checking() && ctxKey !== this.lastCtxKey) {
      this.lastCtxKey = ctxKey;
      this.refreshAll(cx, false);
    }
    const bare = props()?.bare === true;
    const cfg = this.currentConfig();
    const activeRun = this.currentRun();
    const isEmpty = !this.busy && !this.error && this.configs.length === 0 && this.runs.length === 0;

    return v_flex().id("studio-runner-root").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .when(isEmpty, el => el
        .child(this.renderEmptyTopBar(t, bare, cx))
        .when(Boolean(this.error), el2 => el2.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
          .text_size(11.5).text_color(t.ansi1).child(this.error)))
        .child(this.renderEmptyState(t, cx)))
      .when(!isEmpty, el => el.child(h_flex().flex_1().min_h(0).w_full()
        .child(this.renderLeftPane(t, bare, cfg, cx))
        .child(v_flex().flex_1().h_full().min_w(0).min_h(0)
          .child(this.renderRightTopBar(t, bare, cfg, activeRun, cx))
          .when(Boolean(this.error), el2 => el2.child(div().w_full().flex_none().px(12).py(6).bg(t.ansi1 + "20").border_b(1).border_color(t.ansi1 + "55")
            .text_size(11.5).text_color(t.ansi1).child(this.error)))
          .child((this.inspectTab === "visualize" || this.inspectTab === "logs") && activeRun
            ? this.renderRunInspect(t, activeRun, this.inspectTab, cx)
            : this.renderConfigDetails(t, cfg, cx)))));
  }
}

function h_flex_wrap_jvm(el, cfg, t) {
  return el.child(h_flex().gap(6).items_center().flex_wrap()
    .when(Boolean(cfg.mainClass), e => e.child(div().px(7).h(20).flex().items_center().rounded(5)
      .bg(t.accent + "1C").border(1).border_color(t.accent + "44")
      .font_family(monoFont()).text_size(11).text_color(t.foreground).child(cfg.mainClass)))
    .when(Boolean(cfg.module), e => e.child(div().px(7).h(20).flex().items_center().rounded(5)
      .bg(t.raised).border(1).border_color(t.border)
      .font_family(monoFont()).text_size(11).text_color(t.muted).child(cfg.module))));
}
