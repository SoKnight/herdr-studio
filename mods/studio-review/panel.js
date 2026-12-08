// Code review right panel: Working tree vs branch diff, git staging/discard, and diff navigation
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, focused, notify, panes, props, spaces, theme, watchFolder, window } from "herdr";
import { basename, dirname, discardFile, listChanges, resolveRepo, stageAll, stageFile, unstageAll, unstageFile } from "./git.js";
import { commentsForRepo, deliverCommentsToAgent, pickDefaultAgent, repoKeyOf, spaceAgents } from "./comments.js";
import { openReview } from "./tabs.js";

const POLL_MS = 10000;
const stop = (_e, cx) => cx.stop_propagation();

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
    this.repo = null;
    this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
    this.loading = false;
    this.busy = false;
    this.error = null;
    this.selectedKey = null;
    this.hoveredKey = null;
    this.confirmDiscardKey = null;
    this.watchedRoot = null;
    this.watcher = null;
    this.lastLocationKey = "";
    this.lastRepoBySpace = new Map();

    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(POLL_MS, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      this.refresh(cx, false);
    });
  }

  close() {
    this.closed = true;
    try { this.watcher?.cancel(); } catch {}
  }

  focus() {
    this.handle?.focus();
  }

  command(cmd, cx) {
    if (cmd === "panel.refresh") this.refresh(cx, true);
  }

  detectContext() {
    const space = spaces().find(s => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
    const on = f?.pane === null
      ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
      : (space?.machine ?? null);
    const cwd = pane?.cwd || f?.cwd || this.lastRepoBySpace.get(space?.id) || space?.folder || null;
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
    cx.spawn(async cx => {
      try {
        while (!this.closed && this.watchedRoot === targetRoot) {
          this.watcher = watchFolder(targetRoot);
          await this.watcher;
          if (this.closed || this.watchedRoot !== targetRoot) break;
          this.refresh(cx, false);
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
    cx.spawn(async cx => {
      try {
        if (!ctx.cwd) {
          this.repo = null;
          this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
          this.error = null;
          return;
        }
        const repo = await resolveRepo(ctx.cwd, ctx.on);
        if (this.closed) return;
        this.repo = repo;
        if (!repo) {
          this.changes = { sourceMode: this.sourceMode, groups: [], files: [], mergeBase: null, aheadCount: 0, add: 0, del: 0 };
          this.error = null;
          return;
        }
        if (ctx.spaceId) this.lastRepoBySpace.set(ctx.spaceId, repo.root);
        this.ensureWatch(repo, cx);
        const ch = await listChanges(repo, this.sourceMode);
        if (this.closed) return;
        this.changes = ch;
        this.error = ch.note ?? null;
      } catch (e) {
        if (!this.closed) this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
    if (force) cx.notify();
  }

  setSourceMode(mode, cx) {
    if (this.sourceMode === mode) return;
    this.sourceMode = mode;
    localStorage.setItem("studio_review.source_mode", mode);
    this.confirmDiscardKey = null;
    this.refresh(cx, true);
  }

  runAction(fn, cx) {
    if (this.busy || !this.repo) return;
    this.busy = true;
    cx.spawn(async cx => {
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
        this.refresh(cx, true);
      }
    });
    cx.notify();
  }

  openFileDiff(file, pinned = false) {
    if (!this.repo) return;
    this.selectedKey = `${file.group}:${file.path}`;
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
    cx.spawn(async cx => {
      try {
        await deliverCommentsToAgent(notes, target);
        localStorage.setItem("studio_review.last_agent", target);
      } catch (e) {
        notify({ title: "Failed to send comments", body: String(e?.message ?? e), level: "error", timeout: 5000 });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  fileRow(file, idx, t) {
    const key = `${file.group}:${file.path}`;
    const selected = this.selectedKey === key;
    const hovered = this.hoveredKey === key;
    const confirming = this.confirmDiscardKey === key;
    const meta = STATUS_META[file.status] ?? { glyph: "•", color: th => th.muted };
    const color = meta.color(t);
    const name = basename(file.path);
    const dir = dirname(file.path);
    const canAct = this.sourceMode === "working" && file.group !== "conflicts";

    const miniBtn = (id, iconName, tip, action, danger = false) => h_flex().id(id).size(20).flex_none()
      .items_center().justify_center().rounded(4)
      .text_color(danger ? t.ansi1 : t.muted)
      .hover(s => s.bg(danger ? t.ansi1 + "28" : t.hover).text_color(danger ? t.ansi1 : t.foreground))
      .tooltip(tip).cursor_pointer()
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(`mods/studio-review/icons/${iconName}.svg`).size(12));

    return h_flex().id(`rev-file-${idx}`).h(26).px(8).gap(6).rounded(6).flex_none().items_center()
      .when(selected, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(file.path)
      .on_hover((over, cx) => {
        if (over) this.hoveredKey = key;
        else if (this.hoveredKey === key) { this.hoveredKey = null; this.confirmDiscardKey = null; }
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count >= 2) { cx.stop_propagation(); this.openFileDiff(file, true); }
      })
      .on_click((_e, cx) => { this.openFileDiff(file, false); cx.notify(); })
      .child(h_flex().size(15).flex_none().items_center().justify_center().rounded(4)
        .bg(color + "22").text_color(color).text_size(11).font_semibold().child(meta.glyph))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .child(div().min_w(0).max_w(180).truncate().text_size(12.5).text_color(t.foreground).child(name))
        .when(Boolean(dir), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))))
      .when(canAct && hovered && !confirming, el => el.child(h_flex().gap(2).flex_none().items_center()
        .when(file.group === "staged", e => e.child(miniBtn(`rev-unstage-${idx}`, "minus", "Unstage", cx => this.runAction(() => unstageFile(this.repo, file.path), cx))))
        .when(file.group !== "staged", e => e.child(miniBtn(`rev-stage-${idx}`, "plus", "Stage", cx => this.runAction(() => stageFile(this.repo, file.path), cx))))
        .when(file.group !== "staged", e => e.child(miniBtn(`rev-discard-${idx}`, "undo", "Discard changes", cx => { this.confirmDiscardKey = key; cx.notify(); }, true)))))
      .when(confirming, el => el.child(h_flex().id(`rev-confirm-${idx}`).h(19).px(6).flex_none().items_center().rounded(4)
        .bg(t.ansi1 + "28").border(1).border_color(t.ansi1).text_size(10.5).font_medium().text_color(t.ansi1).cursor_pointer()
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); this.runAction(() => discardFile(this.repo, file), cx); })
        .child("Discard?")))
      .when(!hovered && !confirming && (file.add > 0 || file.del > 0), el => el.child(h_flex().gap(4).flex_none().text_size(11)
        .when(file.add > 0, e => e.child(div().text_color(t.ansi2).child(`+${file.add}`)))
        .when(file.del > 0, e => e.child(div().text_color(t.ansi1).child(`−${file.del}`)))));
  }

  render(cx) {
    const t = theme();
    const bare = props()?.bare === true;
    const ctx = this.detectContext();
    const locKey = `${ctx.spaceId}|${ctx.on ?? ""}|${ctx.cwd ?? ""}|${this.sourceMode}`;
    if (!checking() && locKey !== this.lastLocationKey) this.refresh(cx, false);

    const ch = this.changes;
    const repoKey = repoKeyOf(this.repo);
    const pendingComments = commentsForRepo(repoKey);
    const baseLabel = this.repo?.baseRef ? `vs ${this.repo.baseRef}` : "vs main";

    const segBtn = (id, label, active, action) => h_flex().id(id).flex_1().min_w(0).h(22).px(8).items_center().justify_center().rounded(5)
      .text_size(11.5).cursor_pointer().on_mouse_down("left", stop).on_click(action)
      .when(active, e => e.bg(t.selected).text_color(t.foreground).font_medium())
      .when(!active, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .child(label);

    const headerBtn = (id, iconName, tip, action) => h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .tooltip(tip).on_mouse_down("left", stop).on_click(action)
      .child(svg(`mods/studio-review/icons/${iconName}.svg`).size(13.5));

    let flatIdx = 0;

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
        .when(ch.files.length > 0, e => e.child(headerBtn("rev-all-diff", "layers", "Open all changes (Multibuffer)", () => this.openAllDiff(false))))
        .child(headerBtn("rev-refresh", "refresh", "Refresh", (_e, cx) => this.refresh(cx, true))))
      .child(v_flex().w_full().flex_none().px(10).pb(6).gap(6)
        .child(h_flex().w_full().h(28).flex_none().p(2).gap(2).items_center().rounded(7).bg(t.raised).border(1).border_color(t.border)
          .child(segBtn("rev-src-working", "Working", this.sourceMode === "working", (_e, cx) => this.setSourceMode("working", cx)))
          .child(segBtn("rev-src-branch", baseLabel, this.sourceMode === "branch", (_e, cx) => this.setSourceMode("branch", cx))))
        .when(Boolean(this.repo), el => el.child(h_flex().w_full().px(4).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/studio-review/icons/branch.svg").size(12))
          .child(div().flex_1().truncate().child(this.repo.branch || "HEAD"))
          .when(this.sourceMode === "branch" && ch.aheadCount > 0, e => e.child(div().text_color(t.accent).child(`↑${ch.aheadCount}`)))
          .when(this.sourceMode === "working" && ch.files.some(f => f.group !== "staged" && f.group !== "conflicts"), e => e.child(
            div().id("rev-stage-all").px(5).h(18).flex().items_center().rounded(4).bg(t.raised).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
              .on_mouse_down("left", stop).on_click((_e, cx) => this.runAction(() => stageAll(this.repo), cx))
              .child("Stage all")))
          .when(this.sourceMode === "working" && ch.files.some(f => f.group === "staged"), e => e.child(
            div().id("rev-unstage-all").px(5).h(18).flex().items_center().rounded(4).bg(t.raised).border(1).border_color(t.border)
              .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
              .on_mouse_down("left", stop).on_click((_e, cx) => this.runAction(() => unstageAll(this.repo), cx))
              .child("Unstage")))))
        .when(pendingComments.length > 0, el => el.child(h_flex().id("rev-send-banner").w_full().h(26).px(9).gap(6).items_center().rounded(7)
          .bg(t.accent + "1f").border(1).border_color(t.accent + "66")
          .child(svg("mods/studio-review/icons/comment.svg").size(12).text_color(t.accent))
          .child(div().flex_1().text_size(11.5).text_color(t.foreground)
            .child(`${pendingComments.length} comment${pendingComments.length === 1 ? "" : "s"}`))
          .child(div().id("rev-banner-send").px(7).h(18).flex().items_center().rounded(4).bg(t.accent).text_size(10.5).font_semibold()
            .text_color(t.accent_foreground).cursor_pointer().hover(s => s.opacity(0.9))
            .on_mouse_down("left", stop).on_click((_e, cx) => this.sendPendingComments(pendingComments, cx))
            .child("Send →")))))
      .child(v_flex().id("studio-review-list").flex_1().min_h(0).px(6).pb(8).gap(6)
        .overflow_y_scrollbar().mode("hover")
        .when(!this.repo && !this.loading, el => el.child(div().p(10).text_size(12).text_color(t.dim).child("Open a pane inside a Git repository")))
        .when(Boolean(this.error), el => el.child(div().p(10).text_size(11.5).text_color(t.dim).child(this.error)))
        .when(Boolean(this.repo) && !this.error && ch.files.length === 0, el => el.child(div().p(10).text_size(12).text_color(t.dim)
          .child(this.sourceMode === "branch" ? `No differences from ${this.repo.baseRef}` : "Working tree clean")))
        .children(ch.groups.map(group => v_flex().id(`rev-grp-${group.id}`).w_full().gap(2)
          .child(h_flex().px(6).pt(4).pb(2).items_center().justify_between()
            .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(group.label))
            .child(div().text_size(10.5).text_color(t.dim).child(String(group.items.length))))
          .children(group.items.map(f => this.fileRow(f, flatIdx++, t))))));
  }
}
