// Code review right panel: Working tree vs branch diff, compact IDEA-style module/package tree,
// branch & file staging/discard, quick open in studio-editor, and zero-lag native hover.
import { View, div, svg } from "gpui-kit";
import { ScrollHandle, h_flex, v_flex } from "gpui-base";
import { checking, focused, notify, panes, props, spaces, theme, watchFolder, window } from "herdr";
import { basename, dirname, discardFile, listChanges, resolveRepo, stageAll, stageFile, stagePaths, unstageAll, unstageFile, unstagePaths } from "./git.js";
import { commentsForRepo, deliverCommentsToAgent, pickDefaultAgent, repoKeyOf, spaceAgents } from "./comments.js";
import { openFileInEditor, openReview } from "./tabs.js";
import { buildReviewTree, flattenReviewTree } from "./tree.js";

const POLL_MS = 10000;
const LOC_POLL_MS = 800;
const INITIAL_ROW_LIMIT = 150;
const REVIEW_STATE_STORAGE = "studio_review.panel_state";
const REVIEW_SPACE_REPO_STORAGE = "studio_review.space_repo";
const MAX_SAVED_REPOS = 30;
const ROW_STRIDE_PX = 25;
const stop = (_e, cx) => cx.stop_propagation();

function readJsonStorage(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readReviewState(repoKey) {
  if (!repoKey) return null;
  return readJsonStorage(REVIEW_STATE_STORAGE)[repoKey] ?? null;
}

function writeReviewState(repoKey, patch) {
  if (!repoKey) return;
  try {
    const all = readJsonStorage(REVIEW_STATE_STORAGE);
    const cur = all[repoKey] ?? {};
    all[repoKey] = { ...cur, ...patch, ts: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_SAVED_REPOS) {
      keys.sort((a, b) => (all[b]?.ts ?? 0) - (all[a]?.ts ?? 0));
      for (const k of keys.slice(MAX_SAVED_REPOS)) delete all[k];
    }
    localStorage.setItem(REVIEW_STATE_STORAGE, JSON.stringify(all));
  } catch {}
}

function readSpaceRepo(spaceId) {
  if (!spaceId) return null;
  return readJsonStorage(REVIEW_SPACE_REPO_STORAGE)[spaceId] ?? null;
}

function writeSpaceRepo(spaceId, repoRoot) {
  if (!spaceId || !repoRoot) return;
  try {
    const all = readJsonStorage(REVIEW_SPACE_REPO_STORAGE);
    if (all[spaceId] === repoRoot) return;
    all[spaceId] = repoRoot;
    localStorage.setItem(REVIEW_SPACE_REPO_STORAGE, JSON.stringify(all));
  } catch {}
}

const STATUS_META = {
  A: { glyph: "+", color: t => t.ansi2 },
  "?": { glyph: "+", color: t => t.ansi2 },
  M: { glyph: "●", color: t => t.ansi4 },
  D: { glyph: "−", color: t => t.ansi1 },
  R: { glyph: "→", color: t => t.accent },
  C: { glyph: "→", color: t => t.accent },
  "!": { glyph: "!", color: t => t.ansi3 },
};

export class ReviewPanel {
  init(cx) {
    this.handle = cx.focus_handle();
    this.sourceMode = localStorage.getItem("studio_review.source_mode") === "branch" ? "branch" : "working";
    this.viewMode = localStorage.getItem("studio_review.view_mode") === "flat" ? "flat" : "tree";
    this.collapsedNodes = new Set();
    this.expandedGroups = new Set();
    this.repo = null;
    this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
    this.treeByGroup = new Map();
    this.flatByGroup = new Map();
    this.loading = false;
    this.busy = false;
    this.error = null;
    this.selectedKey = null;
    this.confirmDiscardKey = null;
    this.watchedRoot = null;
    this.watcher = null;
    this.lastLocationKey = "";
    this.lastRepoBySpace = new Map();
    this.loadedRepoKey = null;
    this.pendingScrollIndex = null;
    this.lastScrollSaveAt = 0;
    this.scroll = ScrollHandle.new();

    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(LOC_POLL_MS, cx2 => {
      if (this.closed || window()?.visible === false) return;
      const ctx = this.detectContext();
      const locKey = `${ctx.spaceId}|${ctx.on ?? ""}|${ctx.cwd ?? ""}|${this.sourceMode}`;
      if (locKey !== this.lastLocationKey) this.refresh(cx2, false);
    });
    cx.timer.every(POLL_MS, cx2 => {
      if (this.closed || window()?.visible === false) return;
      this.refresh(cx2, false);
    });
  }

  currentScrollIndex() {
    try {
      const y = this.scroll?.offset()?.y ?? 0;
      return Math.max(0, Math.floor(y / ROW_STRIDE_PX));
    } catch {
      return 0;
    }
  }

  persistPanelState(includeScroll = true) {
    if (checking() || !this.loadedRepoKey) return;
    const patch = {
      collapsedNodes: [...this.collapsedNodes],
      expandedGroups: [...this.expandedGroups],
      selectedKey: this.selectedKey,
    };
    if (includeScroll) patch.scrollIndex = this.currentScrollIndex();
    writeReviewState(this.loadedRepoKey, patch);
  }

  persistScrollDebounced() {
    if (checking() || !this.loadedRepoKey) return;
    const now = Date.now();
    if (now - this.lastScrollSaveAt < 250) return;
    this.lastScrollSaveAt = now;
    writeReviewState(this.loadedRepoKey, { scrollIndex: this.currentScrollIndex() });
  }

  close() {
    this.closed = true;
    this.persistPanelState(true);
    try { this.watcher?.cancel(); } catch {}
    try { this.scroll?.release(); } catch {}
    this.scroll = null;
  }

  focus() {
    this.handle?.focus();
  }

  command(cmd, cx) {
    if (cmd === "panel.refresh") this.refresh(cx, true);
  }

  rebuildTreeCache() {
    this.treeByGroup = new Map();
    for (const group of this.changes.groups ?? []) {
      this.treeByGroup.set(group.id, buildReviewTree(group.id, group.items));
    }
    this.rebuildFlatCache();
  }

  rebuildFlatCache() {
    this.flatByGroup = new Map();
    for (const group of this.changes.groups ?? []) {
      const tree = this.treeByGroup.get(group.id) ?? [];
      this.flatByGroup.set(group.id, flattenReviewTree(tree, this.collapsedNodes));
    }
  }

  detectContext() {
    const space = spaces().find(s => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
    const on = f?.pane === null
      ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
      : (space?.machine ?? null);
    const cwd = pane?.cwd || f?.cwd || this.lastRepoBySpace.get(space?.id) || readSpaceRepo(space?.id) || space?.folder || null;
    return { spaceId: space?.id ?? "", cwd, on };
  }

  ensureWatch(repo, cx) {
    if (!repo?.root || repo.on) {
      try { this.watcher?.cancel(); } catch {}
      this.watcher = null;
      this.watchedRoot = null;
      return;
    }
    if (this.watchedRoot === repo.root) return;
    try { this.watcher?.cancel(); } catch {}
    this.watchedRoot = repo.root;
    const targetRoot = repo.root;
    cx.spawn(async cx2 => {
      try {
        while (!this.closed && this.watchedRoot === targetRoot) {
          this.watcher = watchFolder(targetRoot);
          await this.watcher;
          if (this.closed || this.watchedRoot !== targetRoot) break;
          this.refresh(cx2, false);
        }
      } catch {
        if (this.watchedRoot === targetRoot) this.watchedRoot = null;
      }
    });
  }

  refresh(cx, force = false) {
    if (checking() || this.closed) return;
    const ctx = this.detectContext();
    const locKey = `${ctx.spaceId}|${ctx.on ?? ""}|${ctx.cwd ?? ""}|${this.sourceMode}`;
    if (this.loading && !force) return;
    this.loading = true;
    this.lastLocationKey = locKey;
    cx.spawn(async cx2 => {
      try {
        if (!ctx.cwd) {
          this.repo = null;
          this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
          this.rebuildTreeCache();
          this.error = null;
          return;
        }
        const repo = await resolveRepo(ctx.cwd, ctx.on);
        if (this.closed) return;
        this.repo = repo;
        if (!repo) {
          this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
          this.rebuildTreeCache();
          this.error = null;
          return;
        }
        if (ctx.spaceId) {
          this.lastRepoBySpace.set(ctx.spaceId, repo.root);
          writeSpaceRepo(ctx.spaceId, repo.root);
        }
        const rk = repoKeyOf(repo);
        if (rk && rk !== this.loadedRepoKey) {
          if (this.loadedRepoKey) this.persistPanelState(true);
          this.loadedRepoKey = rk;
          const saved = readReviewState(rk);
          this.collapsedNodes = new Set(Array.isArray(saved?.collapsedNodes) ? saved.collapsedNodes : []);
          this.expandedGroups = new Set(Array.isArray(saved?.expandedGroups) ? saved.expandedGroups : []);
          this.selectedKey = saved?.selectedKey ?? null;
          this.pendingScrollIndex = Number(saved?.scrollIndex) > 0 ? Number(saved.scrollIndex) : null;
        }
        this.ensureWatch(repo, cx2);
        const ch = await listChanges(repo, this.sourceMode);
        if (this.closed) return;
        this.changes = ch;
        this.rebuildTreeCache();
        this.error = ch.note ?? null;
      } catch (e) {
        if (!this.closed) this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        const targetIdx = this.pendingScrollIndex;
        if (targetIdx !== null && !this.closed && this.scroll) {
          this.pendingScrollIndex = null;
          cx2.spawn(async cx3 => {
            await cx3.sleep(35);
            if (this.closed || !this.scroll) return;
            try { this.scroll.scroll_to_item(targetIdx); } catch {}
          });
        }
        cx2.notify();
      }
    });
    if (force) cx.notify();
  }

  setSourceMode(mode, cx) {
    if (this.sourceMode === mode) return;
    this.sourceMode = mode;
    localStorage.setItem("studio_review.source_mode", mode);
    this.confirmDiscardKey = null;
    this.expandedGroups.clear();
    this.refresh(cx, true);
  }

  toggleViewMode(cx) {
    this.viewMode = this.viewMode === "tree" ? "flat" : "tree";
    localStorage.setItem("studio_review.view_mode", this.viewMode);
    cx.notify();
  }

  toggleBranch(id, cx) {
    if (this.collapsedNodes.has(id)) this.collapsedNodes.delete(id);
    else this.collapsedNodes.add(id);
    this.rebuildFlatCache();
    this.persistPanelState(true);
    cx.notify();
  }

  runAction(fn, cx) {
    if (this.busy || !this.repo) return;
    this.busy = true;
    cx.spawn(async cx2 => {
      try {
        const res = await fn();
        if (res && res.code !== 0) {
          notify({ title: "Git error", body: (res.stderr || res.stdout || "").trim(), level: "error", timeout: 4500 });
        }
      } catch (e) {
        notify({ title: "Git error", body: String(e?.message ?? e), level: "error", timeout: 4500 });
      } finally {
        this.busy = false;
        this.confirmDiscardKey = null;
        this.refresh(cx2, true);
      }
    });
    cx.notify();
  }

  openFileDiff(file, pinned = false) {
    if (!this.repo) return;
    this.selectedKey = `${file.group}:${file.path}`;
    this.persistPanelState(true);
    openReview({
      repo: this.repo,
      sourceMode: this.sourceMode,
      mergeBase: this.changes.mergeBase,
      mode: "file",
      file,
    }, { pinned });
  }

  openAllDiff(pinned = false) {
    if (!this.repo) return;
    openReview({
      repo: this.repo,
      sourceMode: this.sourceMode,
      mergeBase: this.changes.mergeBase,
      mode: "all",
      file: null,
    }, { pinned });
  }

  sendPendingComments(notes, cx) {
    const spaceId = spaces().find(s => s.active)?.id;
    const list = spaceAgents(spaceId);
    const target = pickDefaultAgent(list, localStorage.getItem("studio_review.last_agent"));
    if (!target) {
      notify({ title: "No active agent", body: "Start an agent session in this space first", level: "warning", timeout: 3500 });
      return;
    }
    this.busy = true;
    cx.spawn(async cx2 => {
      try {
        await deliverCommentsToAgent(notes, target);
        localStorage.setItem("studio_review.last_agent", target);
      } catch (e) {
        notify({ title: "Failed to send comments", body: String(e?.message ?? e), level: "error", timeout: 5000 });
      } finally {
        this.busy = false;
        cx2.notify();
      }
    });
    cx.notify();
  }

  miniBtn(id, iconName, tip, action, t, danger = false) {
    return h_flex().id(id).size(18).flex_none()
      .items_center().justify_center().rounded(4)
      .text_color(t.dim)
      .hover(s => s.bg(danger ? t.ansi1 + "28" : t.selected).text_color(danger ? t.ansi1 : t.foreground))
      .tooltip(tip).cursor_pointer()
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(`mods/studio-review/icons/${iconName}.svg`).size(11.5));
  }

  branchRow(group, entry, idx, t) {
    const { node, depth, collapsed } = entry;
    const canAct = this.sourceMode === "working" && group.id !== "conflicts";
    const paths = node.files.map(f => f.path);
    const isPkg = node.kind === "package" || node.kind === "module";
    const iconName = isPkg ? "package" : "folder";
    const iconColor = node.kind === "module" ? t.accent : node.kind === "package" ? t.ansi4 : t.muted;

    return h_flex()
      .id(`rev-br-${idx}`)
      .h(24)
      .pl(6 + depth * 14)
      .pr(4)
      .gap(5)
      .rounded(6)
      .flex_none()
      .items_center()
      .hover(s => s.bg(t.hover))
      .cursor_pointer()
      .on_click((_e, cx) => this.toggleBranch(node.id, cx))
      .child(svg(`mods/studio-review/icons/chevron-${collapsed ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim))
      .child(h_flex().size(14).flex_none().items_center().justify_center()
        .child(svg(`mods/studio-review/icons/${iconName}.svg`).size(13).flex_none().text_color(iconColor)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5)
        .when(node.kind === "module", e => e.font_semibold().text_color(t.foreground))
        .when(node.kind !== "module", e => e.text_color(t.muted))
        .child(node.label))
      .child(div().flex_none().text_size(10).text_color(t.dim).child(String(paths.length)))
      .when(canAct && group.id === "staged", el => el.child(
        this.miniBtn(`rev-bu-${idx}`, "minus", `Unstage ${paths.length} in branch`, cx => this.runAction(() => unstagePaths(this.repo, paths), cx), t)
      ))
      .when(canAct && group.id !== "staged", el => el.child(
        this.miniBtn(`rev-bs-${idx}`, "plus", `Stage ${paths.length} in branch`, cx => this.runAction(() => stagePaths(this.repo, paths), cx), t)
      ));
  }

  fileRow(file, idx, t, depth = 0, showDir = true) {
    const key = `${file.group}:${file.path}`;
    const selected = this.selectedKey === key;
    const confirming = this.confirmDiscardKey === key;
    const meta = STATUS_META[file.status] ?? { glyph: "•", color: th => th.muted };
    const color = meta.color(t);
    const name = basename(file.path);
    const dir = showDir ? dirname(file.path) : "";
    const canAct = this.sourceMode === "working" && file.group !== "conflicts";
    const canEdit = file.status !== "D" && !file.binary;

    return h_flex().id(`rev-f-${idx}`).h(24).pl(showDir ? 8 : 6 + depth * 14).pr(4).gap(5).rounded(6).flex_none().items_center()
      .when(selected, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count >= 2) { cx.stop_propagation(); this.openFileDiff(file, true); }
      })
      .on_click((_e, cx) => { this.openFileDiff(file, false); cx.notify(); })
      .when(!showDir, el => el.child(div().w(11).flex_none()))
      .child(h_flex().size(14).flex_none().items_center().justify_center().rounded(4)
        .bg(color + "22").text_color(color).text_size(10.5).font_semibold().child(meta.glyph))
      .child(h_flex().flex_1().min_w(0).items_center().gap(4)
        .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(name))
        .when(Boolean(dir), el => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(dir))))
      .when(!confirming, el => el.child(h_flex().gap(1).flex_none().items_center()
        .when(canEdit, e => e.child(this.miniBtn(`rev-fe-${idx}`, "edit", "Open in editor", () => openFileInEditor(this.repo, file.path), t)))
        .when(canAct && file.group === "staged", e => e.child(this.miniBtn(`rev-fu-${idx}`, "minus", "Unstage", cx => this.runAction(() => unstageFile(this.repo, file.path), cx), t)))
        .when(canAct && file.group !== "staged", e => e.child(this.miniBtn(`rev-fs-${idx}`, "plus", "Stage", cx => this.runAction(() => stageFile(this.repo, file.path), cx), t)))
        .when(canAct && file.group !== "staged", e => e.child(this.miniBtn(`rev-fd-${idx}`, "undo", "Discard", cx => { this.confirmDiscardKey = key; cx.notify(); }, t, true)))))
      .when(confirming, el => el.child(h_flex().gap(3).flex_none().items_center()
        .child(h_flex().id(`rev-cf-${idx}`).h(18).px(5).items_center().rounded(4)
          .bg(t.ansi1 + "28").border(1).border_color(t.ansi1).text_size(10).font_medium().text_color(t.ansi1).cursor_pointer()
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.runAction(() => discardFile(this.repo, file), cx); })
          .child("Discard"))
        .child(h_flex().id(`rev-cc-${idx}`).h(18).px(4).items_center().rounded(4)
          .text_size(10).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.confirmDiscardKey = null; cx.notify(); })
          .child("✕"))));
  }

  renderGroupItems(group, flatCounter, t) {
    const showAll = this.expandedGroups.has(group.id);
    if (this.viewMode === "flat") {
      const items = group.items ?? [];
      const shown = showAll ? items : items.slice(0, INITIAL_ROW_LIMIT);
      const rows = shown.map(f => this.fileRow(f, flatCounter.n++, t, 0, true));
      if (!showAll && items.length > INITIAL_ROW_LIMIT) {
        rows.push(h_flex().id(`rev-more-${group.id}`).h(24).px(8).items_center().justify_center().rounded(5)
          .bg(t.raised).text_size(11).text_color(t.accent).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.expandedGroups.add(group.id); cx.notify(); })
          .child(`Show ${items.length - INITIAL_ROW_LIMIT} more files`));
      }
      return rows;
    }

    const allRows = this.flatByGroup.get(group.id) ?? [];
    const shown = showAll ? allRows : allRows.slice(0, INITIAL_ROW_LIMIT);
    const out = shown.map(entry => {
      if (entry.node.kind === "file") {
        return this.fileRow(entry.node.file, flatCounter.n++, t, entry.depth, false);
      }
      return this.branchRow(group, entry, flatCounter.n++, t);
    });
    if (!showAll && allRows.length > INITIAL_ROW_LIMIT) {
      out.push(h_flex().id(`rev-more-${group.id}`).h(24).px(8).items_center().justify_center().rounded(5)
        .bg(t.raised).text_size(11).text_color(t.accent).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.expandedGroups.add(group.id); cx.notify(); })
        .child(`Show ${allRows.length - INITIAL_ROW_LIMIT} more rows`));
    }
    return out;
  }

  render() {
    const t = theme();
    const bare = props()?.bare === true;
    const ch = this.changes;
    const repoKey = repoKeyOf(this.repo);
    const pendingComments = commentsForRepo(repoKey);
    const baseLabel = this.repo?.baseRef ? `vs ${this.repo.baseRef}` : "vs main";

    const segBtn = (id, label, active, action) => h_flex().id(id).flex_1().min_w(0).h(22).px(8).items_center().justify_center().rounded(5)
      .text_size(11.5).cursor_pointer().on_mouse_down("left", stop).on_click(action)
      .when(active, e => e.bg(t.selected).text_color(t.foreground).font_medium())
      .when(!active, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .child(label);

    const headerBtn = (id, iconName, tip, action, active = false) => h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6)
      .when(active, e => e.bg(t.selected).text_color(t.accent))
      .when(!active, e => e.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .cursor_pointer().tooltip(tip).on_mouse_down("left", stop).on_click(action)
      .child(svg(`mods/studio-review/icons/${iconName}.svg`).size(13.5));

    const flatCounter = { n: 0 };

    return v_flex().id("studio-review-panel").size_full().min_h(0).overflow_hidden()
      .text_color(t.foreground).text_size(13)
      .when(!bare, e => e.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(12).gap(6).items_center()
        .when(bare, e => e.text_size(12.5))
        .when(!bare, e => e.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Review"))
        .child(div().px(5).h(17).flex().items_center().rounded(4).border(1).border_color(t.border).text_size(10.5).text_color(t.muted)
          .child(`${ch.files.length}`))
        .when(ch.add > 0, e => e.child(div().text_size(11).text_color(t.ansi2).child(`+${ch.add}`)))
        .when(ch.del > 0, e => e.child(div().text_size(11).text_color(t.ansi1).child(`−${ch.del}`)))
        .child(div().flex_1())
        .child(headerBtn(
          "rev-view-mode",
          this.viewMode === "tree" ? "tree" : "list",
          this.viewMode === "tree" ? "Compact Tree (click for Flat)" : "Flat List (click for Compact Tree)",
          (_e, cx2) => this.toggleViewMode(cx2),
          this.viewMode === "tree"
        ))
        .when(ch.files.length > 0, e => e.child(headerBtn("rev-all-diff", "layers", "Open all changes (Multibuffer)", () => this.openAllDiff(false))))
        .child(headerBtn("rev-refresh", "refresh", "Refresh", (_e, cx2) => this.refresh(cx2, true))))
      .child(v_flex().w_full().flex_none().px(10).pb(6).gap(6)
        .child(h_flex().w_full().h(28).flex_none().p(2).gap(2).items_center().rounded(7).bg(t.raised).border(1).border_color(t.border)
          .child(segBtn("rev-src-working", "Working", this.sourceMode === "working", (_e, cx2) => this.setSourceMode("working", cx2)))
          .child(segBtn("rev-src-branch", baseLabel, this.sourceMode === "branch", (_e, cx2) => this.setSourceMode("branch", cx2))))
        .when(Boolean(this.repo), el => el.child(h_flex().w_full().px(4).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/studio-review/icons/branch.svg").size(12))
          .child(div().flex_1().truncate().child(this.repo.branch || "HEAD"))
          .when(this.sourceMode === "branch" && ch.aheadCount > 0, e => e.child(div().text_color(t.accent).child(`↑${ch.aheadCount}`)))
          .when(this.sourceMode === "working" && ch.files.some(f => f.group !== "staged" && f.group !== "conflicts"), e => e.child(
            div().id("rev-stage-all").px(5).h(18).flex().items_center().rounded(4).bg(t.raised).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
              .on_mouse_down("left", stop).on_click((_e, cx2) => this.runAction(() => stageAll(this.repo), cx2))
              .child("Stage all")))
          .when(this.sourceMode === "working" && ch.files.some(f => f.group === "staged"), e => e.child(
            div().id("rev-unstage-all").px(5).h(18).flex().items_center().rounded(4).bg(t.raised).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
              .on_mouse_down("left", stop).on_click((_e, cx2) => this.runAction(() => unstageAll(this.repo), cx2))
              .child("Unstage")))))
        .when(pendingComments.length > 0, el => el.child(h_flex().id("rev-send-banner").w_full().h(26).px(9).gap(6).items_center().rounded(7)
          .bg(t.accent + "1f").border(1).border_color(t.accent + "66")
          .child(svg("mods/studio-review/icons/comment.svg").size(12).text_color(t.accent))
          .child(div().flex_1().text_size(11.5).text_color(t.foreground)
            .child(`${pendingComments.length} comment${pendingComments.length === 1 ? "" : "s"}`))
          .child(div().id("rev-banner-send").px(7).h(18).flex().items_center().rounded(4).bg(t.accent).text_size(10.5).font_semibold()
            .text_color(t.accent_foreground).cursor_pointer().hover(s => s.opacity(0.9))
            .on_mouse_down("left", stop).on_click((_e, cx2) => this.sendPendingComments(pendingComments, cx2))
            .child("Send →")))))
      .child(v_flex().id("studio-review-list").flex_1().min_h(0).px(6).pb(8).gap(1)
        .overflow_y_scroll()
        .when(Boolean(this.scroll), el => el.track_scroll(this.scroll))
        .on_scroll_wheel(() => this.persistScrollDebounced())
        .when(!this.repo && !this.loading, el => el.child(div().p(10).text_size(12).text_color(t.dim).child("Open a pane inside a Git repository")))
        .when(Boolean(this.error), el => el.child(div().p(10).text_size(11.5).text_color(t.dim).child(this.error)))
        .when(Boolean(this.repo) && !this.error && ch.files.length === 0, el => el.child(div().p(10).text_size(12).text_color(t.dim)
          .child(this.sourceMode === "branch" ? `No differences from ${this.repo.baseRef}` : "Working tree clean")))
        .children(ch.groups.flatMap((group, gi) => [
          h_flex().id(`rev-gh-${group.id}`).flex_none().px(6).pt(gi === 0 ? 4 : 10).pb(2).items_center().justify_between()
            .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(group.label))
            .child(div().text_size(10.5).text_color(t.dim).child(String(group.items.length))),
          ...this.renderGroupItems(group, flatCounter, t),
        ])));
  }
}
