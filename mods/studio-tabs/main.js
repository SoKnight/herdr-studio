import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { agents, checking, exec, layout, machines, nextCommand, notify, openOverlay, panes, run, setShared, settings, shared, spaces, theme, window } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";
import { collectTargetMachines, groupOpenPanesByMachine, mergeUsageReports } from "./usage.js";

const fmtResetShort = sec => {
  if (sec === null || sec === undefined) return "";
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), remM = m % 60;
  return h < 48 ? (remM > 0 ? `${h}h ${remM}m` : `${h}h`) : `${Math.floor(h / 24)}d ${h % 24}h`;
};

const usageShownNow = () => {
  const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  return Boolean(panel && !panel.hidden && body?.active === "usage");
};

const bottomShown = child => {
  const root = layout(), bp = findNode(root, "bottom-panel"), bb = findNode(root, "bottom-body");
  return Boolean(bp && !bp.hidden && bb?.active === child);
};


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.hoveredTab = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.usageBusy = false;
    this.usagePending = false;
    this.usageTick = 0;
    this.usageMachinesKey = undefined;
    this.usageByMachine = new Map();
    try { this.seenAlerts = new Set(JSON.parse(localStorage.getItem("studio_usage.alerts") ?? "[]")); }
    catch { this.seenAlerts = new Set(); }

    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        const space = spaces().find(p => p.active);
        if (cmd === "open-usage" || cmd === "toggle-usage") run("studio-side.toggle-quotas");
        else if (cmd === "refresh-usage") this.collectUsage(cx, true);
        else if (cmd === "open-review") this.choosePanel(space, "changes", cx);
        else if (cmd === "toggle-review") {
          const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
          const revShown = Boolean(panel && !panel.hidden && body?.active === "changes");
          this.choosePanel(space, revShown ? null : "changes", cx);
        } else if (cmd === "open-runner") this.chooseBottom("runner", cx);
        else if (cmd === "toggle-runner") this.chooseBottom(bottomShown("runner") ? null : "runner", cx);
        else if (cmd === "open-profile") this.chooseBottom("profile", cx);
        else if (cmd === "toggle-profile") this.chooseBottom(bottomShown("profile") ? null : "profile", cx);
        else if (cmd === "close-bottom") this.chooseBottom(null, cx);
      }
    });
    this.collectUsage(cx, false);
    cx.timer.every(15000, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      this.usageTick += 1;
      if (this.usageTick % 2 === 0) this.collectUsage(cx, false);
    });
  }

  close() {
    this.closed = true;
  }

  collectUsage(cx, showBusy = false) {
    if (checking() || this.closed) return;
    if (this.usageBusy) { this.usagePending = true; return; }
    this.usageBusy = true;
    const spaceList = spaces();
    const agentList = agents();
    const paneList = panes();
    const machineList = machines();
    const activeMachine = spaceList.find(p => p.active)?.machine ?? null;
    const targets = collectTargetMachines(spaceList, agentList, machineList);
    this.usageMachinesKey = JSON.stringify(targets);
    const { byMachine, orderedPaneIds } = groupOpenPanesByMachine(agentList, paneList, spaceList);
    if (showBusy) setShared("studio.usage.busy", { busy: true, machine: activeMachine, error: null });
    cx.spawn(async cx => {
      try {
        const results = await Promise.allSettled(targets.map(async target => {
          const panesJson = JSON.stringify(byMachine.get(target) ?? []);
          const collectArgs = ["--panes", panesJson];
          if (showBusy) collectArgs.push("--force-grok");
          const res = await exec("sh", ["-c", 'exec "$HOME/.local/bin/studio-usage-collect" "$@"', "_", ...collectArgs], { on: target, timeout: 8000 });
          if (res.code !== 0) throw new Error((res.stderr || res.stdout || "").trim() || `exit ${res.code}`);
          const report = JSON.parse(res.stdout);
          if (report?.version !== 1) throw new Error("Invalid collector report version");
          return { machine: target, report };
        }));
        if (this.closed) return;

        const targetSet = new Set(targets);
        for (const key of [...this.usageByMachine.keys()]) {
          if (!targetSet.has(key)) this.usageByMachine.delete(key);
        }

        let succeeded = 0;
        let firstError = null;
        for (const r of results) {
          if (r.status === "fulfilled") {
            this.usageByMachine.set(r.value.machine, r.value.report);
            succeeded += 1;
          } else if (!firstError) {
            firstError = r.reason;
          }
        }

        if (this.usageByMachine.size === 0) {
          throw firstError ?? new Error("No usage collector succeeded");
        }

        const merged = mergeUsageReports(this.usageByMachine, { activeMachine, openPaneIds: orderedPaneIds });
        setShared("studio.usage", merged);
        setShared("studio.usage.busy", {
          busy: false,
          machine: activeMachine,
          error: succeeded === 0 ? String(firstError?.message ?? firstError) : null,
        });
        this.emitUsageAlerts(merged);
      } catch (e) {
        if (this.closed) return;
        setShared("studio.usage.busy", { busy: false, machine: activeMachine, error: String(e?.message ?? e) });
      } finally {
        this.usageBusy = false;
        if (this.usagePending && !this.closed) {
          this.usagePending = false;
          this.collectUsage(cx, false);
        }
      }
    });
  }

  emitUsageAlerts(report) {
    const alerts = report?.summary?.alerts ?? [];
    if (!alerts.length) return;
    let dirty = false;
    for (const a of alerts) {
      if (!a?.key || this.seenAlerts.has(a.key)) continue;
      this.seenAlerts.add(a.key);
      dirty = true;
      const rst = fmtResetShort(a.resetsInSec);
      notify({
        title: `${a.providerLabel} · ${a.window}`,
        body: `${Math.round(a.leftPct)}% remaining${rst ? ` · resets in ${rst}` : ""}`,
        level: a.threshold <= 10 ? "error" : "warning",
        action: { name: "studio-tabs.open-usage" },
      });
    }
    if (dirty) {
      const list = [...this.seenAlerts].slice(-100);
      this.seenAlerts = new Set(list);
      localStorage.setItem("studio_usage.alerts", JSON.stringify(list));
    }
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  savedBottoms() {
    try {
      const parsed = JSON.parse(localStorage.getItem("studio.panels.bottom") ?? "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }

  saveBottom(space, value) {
    if (checking() || !space) return;
    const all = this.savedBottoms();
    if (all[space] === value) return;
    localStorage.setItem("studio.panels.bottom", JSON.stringify({ ...all, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    cx.timer.after(1000, cx2 => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx2.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  showBottom(value, cx) {
    const pending = { want: value };
    this.pendingBottom = pending;
    cx.timer.after(1000, cx2 => {
      if (this.pendingBottom !== pending) return;
      this.pendingBottom = null;
      cx2.notify();
    });
    if (value) {
      run("layout.select", { stack: "bottom-body", child: value });
      run("layout.show", { id: "bottom-panel" });
    } else {
      run("layout.hide", { id: "bottom-panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  chooseBottom(value, cx) {
    const space = spaces().find(s => s.active);
    if (space) this.saveBottom(space.id, value);
    this.showBottom(value, cx);
    cx?.notify?.();
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // Restore both right and bottom panel state on startup/reload and on space switch.
  syncPanel(space, panel, body, bottomPanel, bottomBody, enabled, cx) {
    if (!space) return;
    const isNewSpace = space.id !== this.space;
    if (isNewSpace) {
      this.space = space.id;
      this.pending = null;
      this.pendingBottom = null;
    }

    if (panel) {
      const now = shownPanel(panel, body);
      const panelsMap = savedPanels();
      const hasStored = Object.prototype.hasOwnProperty.call(panelsMap, space.id);
      const stored = panelsMap[space.id];
      if (isNewSpace && hasStored) {
        const want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.showPanel(want, cx);
        }
      } else if (!this.pending || this.pending.want === now) {
        this.pending = null;
        if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
          this.savePanel(space.id, now);
        }
      }
    }

    if (bottomPanel) {
      const nowBottom = shownPanel(bottomPanel, bottomBody);
      const bottomsMap = this.savedBottoms();
      const hasStoredB = Object.prototype.hasOwnProperty.call(bottomsMap, space.id);
      const storedB = bottomsMap[space.id];
      if (isNewSpace && hasStoredB) {
        const wantB = (storedB === "runner" || storedB === "profile") ? storedB : null;
        if (wantB !== nowBottom) {
          this.showBottom(wantB, cx);
        }
      } else if (!this.pendingBottom || this.pendingBottom.want === nowBottom) {
        this.pendingBottom = null;
        this.saveBottom(space.id, nowBottom);
      }
    }
  }

  render(cx) {
    const t = theme();
    const spaceList = spaces();
    const space = spaceList.find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = (shared("workspace.panels") ?? ["files", "changes"]).filter(p => p === "files" || p === "changes");
    if (!checking() && this.usageMachinesKey !== undefined) {
      const nextKey = JSON.stringify(collectTargetMachines(spaceList, agents(), machines()));
      if (nextKey !== this.usageMachinesKey) this.collectUsage(cx, false);
    }
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + 188;
    const iconWidths = (enabled.length + 2) * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/studio-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const editorMeta = shared("studio.editor.meta") ?? {};
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const edMeta = editorMeta[c.id];
      const name = label(c, lead);
      const hovered = this.hoveredTab === c.id;
      const showClose = c.active || hovered;
      const ink = c.active ? sheetInk ?? t.foreground : hovered ? t.foreground : t.muted;
      const squeeze = narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).px(squeeze ? 4 : 10).gap(squeeze ? 4 : 7).items_center().flex_none().text_size(12.5).font_medium()
        .when(c.active, el => el.h(TAB_HEIGHT).rounded_t(9).bg(sheetColor ?? t.background)
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!c.active, el => el.h(28).rounded(7).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .text_color(ink)
        .on_hover((over, cx) => {
          if (over) {
            if (this.hoveredTab !== c.id) { this.hoveredTab = c.id; cx.notify(); }
          } else if (this.hoveredTab === c.id) {
            this.hoveredTab = null; cx.notify();
          }
        })
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active || hovered ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .when(!program?.icon && Boolean(edMeta), el => el.child(svg("mods/studio-editor/icons/file.svg").size(13.5).flex_none().text_color(c.active ? t.accent : ink)))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(edMeta?.dirty), el => el.child(div().size(6).flex_none().rounded(3).bg(t.ansi3).tooltip("Unsaved changes")))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(!squeeze, el => el.child(showClose
          ? div().id(`close-${c.id}`).size(12).flex_none().flex().items_center().justify_center()
            .text_color(c.active ? (closeInk ?? t.dim) : t.dim)
            .hover(s => s.text_color(c.active ? ink : t.foreground))
            .accessibility_label("Close tab").tooltip("Close tab")
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
            .child(svg("mods/pane/close.svg").size(12))
          : div().size(12).flex_none()));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_center().flex_none()
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(-9)))
        .when(c.active && !compact, el => el.child(foot("right").right(-9)));
    };
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    const bottomPanel = findNode(root, "bottom-panel"), bottomBody = findNode(root, "bottom-body");
    this.syncPanel(space, panel, body, bottomPanel, bottomBody, enabled, cx);
    const panelButton = (id, label, icon, badge = null) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14))
        .when(panelLabels, el => el.child(label))
        .when(Boolean(badge), el => el.child(div().px(4).py(0.5).rounded(4).bg(badge.color + "24").text_size(10.5).font_medium().text_color(badge.color).child(badge.text)));
    };
    const bottomButton = (id, label, icon, badge = null) => {
      const on = bottomPanel && !bottomPanel.hidden && bottomBody?.active === id;
      return h_flex().id(`bottom-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.chooseBottom(on ? null : id, cx)).child(svg(icon).size(14))
        .when(panelLabels, el => el.child(label))
        .when(Boolean(badge), el => el.child(div().px(4).py(0.5).rounded(4).bg(badge.color + "24").text_size(10.5).font_medium().text_color(badge.color).child(badge.text)));
    };
    const minLeft = shared("studio.usage")?.summary?.minLeftPct;
    const usageBadge = minLeft !== null && minLeft !== undefined
      ? { text: `${Math.round(minLeft)}%`, color: minLeft < 15 ? t.ansi1 : minLeft < 30 ? t.ansi3 : t.muted }
      : null;
    const liveRuns = shared("studio.runner.liveCount") ?? 0;
    const runBadge = liveRuns > 0 ? { text: String(liveRuns), color: t.ansi2 } : null;
    const profRec = Boolean(shared("studio.profile.recording"));
    const profBadge = profRec ? { text: "REC", color: t.ansi1 } : null;
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().when(!compact, el => el.px(9)).gap(compact ? 2 : 4).overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item)))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center().gap(3)
        .when(panelIcons, el => el.child(bottomButton("runner", "Runner", "mods/studio-runner/icons/play.svg", runBadge)))
        .when(panelIcons, el => el.child(bottomButton("profile", "Profiler", "mods/studio-profile/icons/flame.svg", profBadge)))
        .when(panelIcons && (enabled.includes("files") || enabled.includes("changes")), el => el.child(div().w(1).h(14).mx(3).bg(t.border).flex_none()))
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Review", "mods/studio-review/icons/review.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
