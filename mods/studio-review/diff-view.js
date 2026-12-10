// Diff viewer tab: single-file + multibuffer, IDEA-style Javadoc/KDoc cards,
// comment folding, per-block hover toggle, lightweight syntax highlighting, and inline comments.
import { View, div, svg } from "gpui-kit";
import { Editor, EditorState, h_flex, v_flex } from "gpui-base";
import { checking, focused, notify, panes, props, setShared, settings, shared, spaces, theme, watchFolder, window } from "herdr";
import { basename, dirname, listChanges, loadFileDiff, readRepoFile, resolveRepo, saveRepoFile } from "./git.js";
import { buildDisplayItems } from "./doc-parser.js";
import {
  InlineCommentComposer, addComment, clearRepoComments, commentsForRepo, deleteComment,
  deliverCommentsToAgent, lineRangeLabel, pickDefaultAgent, repoKeyOf, spaceAgents, updateComment,
} from "./comments.js";
import { VIEW_KEY, openFileInEditor, openFileInIdea, openReview } from "./tabs.js";
import { editorSyntaxColors, langInfoForPath, tokenizeCode } from "./syntax.js";

const stop = (_e, cx) => cx.stop_propagation();
const monoFont = () => settings().font_family ?? "JetBrains Mono";
const POLL_MS = 10000;

function tokenizeInlineDoc(text, t) {
  const out = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\])/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), kind: "plain" });
    const tok = m[0];
    if (tok.startsWith("`")) out.push({ text: tok.slice(1, -1), kind: "code" });
    else if (tok.startsWith("**")) out.push({ text: tok.slice(2, -2), kind: "bold" });
    else if (tok.startsWith("*")) out.push({ text: tok.slice(1, -1), kind: "italic" });
    else out.push({ text: tok.slice(1, -1), kind: "link" });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "plain" });
  return out;
}

function renderInlineDoc(text, t) {
  const parts = tokenizeInlineDoc(text, t);
  return h_flex().flex_wrap().items_center().gap(3).text_size(12).line_height("18px")
    .children(parts.map(p => {
      if (p.kind === "code") {
        return div().px(3.5).rounded(3).bg(t.raised)
          .font_family(monoFont()).text_size(11).text_color(t.ansi4).child(p.text);
      }
      if (p.kind === "bold") return div().font_semibold().text_color(t.foreground).child(p.text);
      if (p.kind === "italic") return div().text_color(t.dim).child(p.text);
      if (p.kind === "link") return div().text_color(t.accent).child(p.text);
      return div().text_color(t.muted).child(p.text);
    }));
}

export class DiffView {
  init(cx) {
    const p = props() ?? {};
    this.handle = cx.focus_handle();
    this.pinned = Boolean(p.pinned);
    this.space = p.space ?? spaces().find(s => s.active)?.id ?? null;
    this.pinnedView = p.view ?? null;
    this.modeOverride = null;
    this.sourceOverride = null;

    this.docsRendered = localStorage.getItem("studio_review.docs_rendered") !== "false";
    this.hideComments = localStorage.getItem("studio_review.hide_comments") === "true";

    this.docOverrides = new Map();
    this.revealedGroups = new Set();
    this.collapsedFiles = new Set();
    this.expandedAutoFiles = new Set();

    this.loadedFiles = [];
    this.baseRef = null;
    this.branch = "";
    this.loading = false;
    this.sending = false;
    this.error = null;
    this.lastLoadSig = "";

    this.hoveredRowKey = null;
    this.hoveredCardKey = null;
    this.selAnchor = null;
    this.selRange = null;
    this.composingAnchor = null;
    this.composer = null;
    this.editCommentId = null;
    this.selectedAgent = localStorage.getItem("studio_review.last_agent") || null;

    this.editingFileKey = null;
    this.editingFile = null;
    this.inlineEditor = null;
    this.inlineSavedText = "";
    this.inlineDirty = false;
    this.inlineLoading = false;
    this.inlineSaving = false;
    this.inlineError = null;
    this.inlineSuppress = false;

    if (checking()) return;
    this.claim();
    cx.spawn(async cx2 => {
      await cx2.sleep(40);
      if (!this.closed) this.claim();
    });
    this.load(cx, true);
    cx.timer.every(POLL_MS, cx => {
      if (this.closed) return;
      if (window()?.visible === false) return;
      this.load(cx, false);
    });
  }

  close() {
    this.closed = true;
    try { this.watcher?.cancel(); } catch {}
    try { this.inlineEditor?.release(); } catch {}
    this.inlineEditor = null;
  }

  focus() {
    this.handle?.focus();
  }

  command(cmd, cx) {
    if (cmd === "diff.refresh") this.load(cx, true);
    else if (cmd === "diff.toggle-docs") this.toggleGlobalDocs(cx);
    else if (cmd === "diff.toggle-comments") this.toggleGlobalHideComments(cx);
  }

  claim() {
    if (this.pinned || !this.space) return;
    const all = shared(VIEW_KEY) ?? {};
    const entry = all[this.space];
    if (!entry) return;
    const sp = spaces().find(s => s.id === this.space);
    if (entry.tab && sp?.tabs.some(t => t.id === entry.tab)) return;

    const f = focused();
    const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
    if (pane?.mod === "studio-review" && sp?.tabs.some(t => t.id === pane.tab && t.name === "Review")) {
      setShared(VIEW_KEY, { ...all, [this.space]: { ...entry, tab: pane.tab } });
      return;
    }
    const reviewTabs = new Set(panes().filter(p => p.mod === "studio-review").map(p => p.tab));
    const match = sp?.tabs.find(t => reviewTabs.has(t.id) && t.name === "Review");
    if (match) {
      setShared(VIEW_KEY, { ...all, [this.space]: { ...entry, tab: match.id } });
    }
  }

  get view() {
    return this.pinned ? this.pinnedView : (shared(VIEW_KEY)?.[this.space]?.view ?? null);
  }

  get mode() {
    return this.modeOverride ?? this.view?.mode ?? "all";
  }

  get sourceMode() {
    return this.sourceOverride ?? this.view?.sourceMode ?? "working";
  }

  get stampedAt() {
    return this.pinned ? 0 : (shared(VIEW_KEY)?.[this.space]?.at ?? 0);
  }

  signature() {
    const v = this.view;
    return JSON.stringify([v?.repo?.root ?? null, v?.repo?.on ?? null, this.sourceMode, this.mode, v?.file?.group ?? null, v?.file?.path ?? null, this.stampedAt]);
  }

  ensureWatch(repo, cx) {
    if (!repo?.root || repo.on || this.watchedRoot === repo.root) return;
    try { this.watcher?.cancel(); } catch {}
    this.watchedRoot = repo.root;
    const targetRoot = repo.root;
    cx.spawn(async cx => {
      try {
        while (!this.closed && this.watchedRoot === targetRoot) {
          this.watcher = watchFolder(targetRoot);
          await this.watcher;
          if (this.closed || this.watchedRoot !== targetRoot) break;
          this.load(cx, false);
        }
      } catch {
        if (this.watchedRoot === targetRoot) this.watchedRoot = null;
      }
    });
  }

  load(cx, force = false) {
    if (checking() || this.closed) return;
    const sig = this.signature();
    if (this.loading && !force) return;
    this.loading = true;
    this.lastLoadSig = sig;
    const v = this.view;

    cx.spawn(async cx => {
      try {
        let repo = v?.repo ?? null;
        if (!repo?.root) {
          const sp = spaces().find(s => s.id === this.space) ?? spaces().find(s => s.active);
          if (sp?.folder) repo = await resolveRepo(sp.folder, sp.machine ?? null);
        } else {
          const fresh = await resolveRepo(repo.root, repo.on);
          if (fresh) repo = fresh;
        }
        if (this.closed) return;
        this.repo = repo;
        if (!repo) {
          this.loadedFiles = [];
          this.error = "Git repository not found";
          return;
        }
        this.baseRef = repo.baseRef;
        this.branch = repo.branch;
        this.ensureWatch(repo, cx);

        const ch = await listChanges(repo, this.sourceMode);
        if (this.closed) return;
        this.allChangesCount = ch.files.length;

        let targets = [];
        if (this.mode === "file" && v?.file?.path) {
          const hit = ch.files.find(f => f.path === v.file.path && (this.sourceMode === "branch" || f.group === v.file.group))
            ?? ch.files.find(f => f.path === v.file.path)
            ?? v.file;
          targets = [hit];
        } else {
          targets = ch.files.slice(0, 60);
        }

        const loaded = [];
        for (const f of targets) {
          const diff = await loadFileDiff(repo, f, this.sourceMode, ch.mergeBase);
          if (this.closed) return;
          loaded.push({
            ...diff,
            items: diff.binary ? [] : buildDisplayItems(diff.path, diff.rows),
          });
        }
        this.loadedFiles = loaded;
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

  toggleGlobalDocs(cx) {
    this.docsRendered = !this.docsRendered;
    localStorage.setItem("studio_review.docs_rendered", String(this.docsRendered));
    this.docOverrides.clear();
    cx.notify();
  }

  toggleGlobalHideComments(cx) {
    this.hideComments = !this.hideComments;
    localStorage.setItem("studio_review.hide_comments", String(this.hideComments));
    this.revealedGroups.clear();
    cx.notify();
  }

  toggleBlockDoc(blockKey, currentRendered, cx) {
    this.docOverrides.set(blockKey, !currentRendered);
    cx.notify();
  }

  closeInlineEdit(cx) {
    try { this.inlineEditor?.release(); } catch {}
    this.inlineEditor = null;
    this.editingFileKey = null;
    this.editingFile = null;
    this.inlineSavedText = "";
    this.inlineDirty = false;
    this.inlineLoading = false;
    this.inlineSaving = false;
    this.inlineError = null;
    this.handle?.focus();
    cx?.notify();
  }

  startInlineEdit(file, cx) {
    if (!this.repo || !file?.path) return;
    const fileKey = `${file.group}:${file.path}`;
    if (this.editingFileKey === fileKey) {
      this.closeInlineEdit(cx);
      return;
    }
    try { this.inlineEditor?.release(); } catch {}
    this.inlineEditor = null;
    this.editingFileKey = fileKey;
    this.editingFile = file;
    this.inlineDirty = false;
    this.inlineLoading = true;
    this.inlineSaving = false;
    this.inlineError = null;
    this.collapsedFiles.delete(fileKey);
    this.expandedAutoFiles.add(fileKey);
    cx.notify();

    cx.spawn(async cx2 => {
      try {
        const text = await readRepoFile(this.repo, file.path);
        if (this.closed || this.editingFileKey !== fileKey) return;
        if (text === null) {
          this.inlineError = "File does not exist on disk";
          return;
        }
        if (text.includes("\0")) {
          this.inlineError = "Binary file cannot be edited";
          return;
        }
        const lang = langInfoForPath(file.path);
        const s = settings();
        this.inlineSavedText = text;
        this.inlineEditor = EditorState.new({
          language: lang.editorLang,
          value: text,
          readonly: false,
          line_numbers: true,
          folding: true,
          tab_size: lang.tabSize,
          font_family: monoFont(),
          font_size: s.font_size ?? 13,
          syntax: editorSyntaxColors(theme()),
        });
        this.inlineEditor.on("change", (_ev, cx3) => {
          if (this.inlineSuppress || this.closed || !this.inlineEditor) return;
          this.inlineDirty = this.inlineEditor.value() !== this.inlineSavedText;
          cx3.notify();
        });
        this.inlineEditor.focus();
      } catch (e) {
        if (!this.closed && this.editingFileKey === fileKey) {
          this.inlineError = String(e?.message ?? e);
        }
      } finally {
        if (this.editingFileKey === fileKey) this.inlineLoading = false;
        cx2.notify();
      }
    });
  }

  saveInlineEdit(cx) {
    if (!this.repo || !this.editingFile || !this.inlineEditor || this.inlineSaving) return;
    const file = this.editingFile;
    const text = this.inlineEditor.value();
    const expected = this.inlineSavedText;
    this.inlineSaving = true;
    this.inlineError = null;
    cx.notify();

    cx.spawn(async cx2 => {
      try {
        await saveRepoFile(this.repo, file.path, text, expected);
        if (this.closed) return;
        this.inlineSavedText = text;
        this.inlineDirty = this.inlineEditor ? this.inlineEditor.value() !== text : false;
        notify({ title: "Saved", body: file.path, level: "info", timeout: 2200 });
        this.load(cx2, true);
      } catch (e) {
        if (!this.closed) {
          this.inlineError = String(e?.message ?? e);
          notify({ title: "Save failed", body: this.inlineError, level: "error", timeout: 4500 });
        }
      } finally {
        this.inlineSaving = false;
        cx2.notify();
      }
    });
  }

  openComposer(anchor, cx, initialText = "", editId = null) {
    this.composingAnchor = anchor;
    this.editCommentId = editId;
    const repoKey = repoKeyOf(this.repo);
    this.composer = cx.new(InlineCommentComposer, {
      anchor,
      initialText,
      editId,
      onCancel: cx2 => {
        this.composingAnchor = null;
        this.composer = null;
        this.editCommentId = null;
        this.handle.focus();
        cx2.notify();
      },
      onSave: (text, cx2) => {
        if (this.editCommentId) {
          updateComment(this.editCommentId, text);
        } else {
          addComment({
            repoKey,
            file: anchor.file,
            startLine: anchor.startLine,
            endLine: anchor.endLine,
            side: anchor.side,
            snippet: anchor.snippet,
            text,
          });
        }
        this.composingAnchor = null;
        this.composer = null;
        this.editCommentId = null;
        this.selAnchor = null;
        this.selRange = null;
        this.handle.focus();
        cx2.notify();
      },
    });
    cx.notify();
  }

  handleRowClick(file, row, shift, cx) {
    const side = row.kind === "-" ? "old" : "new";
    const line = side === "old" ? row.oldLine : row.newLine;
    if (!line) return;

    if (shift && this.selAnchor && this.selAnchor.file === file.path && this.selAnchor.side === side) {
      const a = Math.min(this.selAnchor.line, line);
      const b = Math.max(this.selAnchor.line, line);
      const snippet = file.rows
        .filter(r => {
          const rSide = r.kind === "-" ? "old" : "new";
          const rLn = rSide === "old" ? r.oldLine : r.newLine;
          return rSide === side && rLn >= a && rLn <= b;
        })
        .map(r => r.text)
        .join("\n");
      this.selRange = { file: file.path, side, startLine: a, endLine: b, snippet };
    } else {
      this.selAnchor = { file: file.path, side, line, snippet: row.text };
      this.selRange = { file: file.path, side, startLine: line, endLine: line, snippet: row.text };
    }
    cx.notify();
  }

  rowSelected(file, row) {
    if (!this.selRange || this.selRange.file !== file.path) return false;
    const side = row.kind === "-" ? "old" : "new";
    const line = side === "old" ? row.oldLine : row.newLine;
    return side === this.selRange.side && line >= this.selRange.startLine && line <= this.selRange.endLine;
  }

  sendComments(notes, agentAddress, cx) {
    if (this.sending || !notes.length || !agentAddress) return;
    this.sending = true;
    localStorage.setItem("studio_review.last_agent", agentAddress);
    this.selectedAgent = agentAddress;
    cx.spawn(async cx => {
      try {
        await deliverCommentsToAgent(notes, agentAddress);
      } catch (e) {
        notify({ title: "hc send failed", body: String(e?.message ?? e), level: "error", timeout: 5000 });
      } finally {
        this.sending = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  renderCommentCards(notes, fileKey, anchorKey, t, cx) {
    if (!notes.length) return [];
    const list = spaceAgents(this.space);
    const target = pickDefaultAgent(list, this.selectedAgent);
    return notes.map(n => v_flex().id(`saved-cmt-${n.id}`).w_full().my(3).p(8).gap(5)
      .rounded(7).bg(t.raised).border(1).border_color(t.border)
      .child(h_flex().items_center().gap(6)
        .child(svg("mods/studio-review/icons/comment.svg").size(12).text_color(t.accent))
        .child(div().text_size(11).font_medium().text_color(t.accent).child(lineRangeLabel(n)))
        .child(div().flex_1())
        .when(Boolean(target), el => el.child(h_flex().id(`cmt-send-${n.id}`).h(20).px(7).gap(4).items_center().rounded(4)
          .bg(t.accent + "24").text_size(10.5).text_color(t.accent).hover(s => s.bg(t.accent + "38")).cursor_pointer()
          .on_mouse_down("left", stop).on_click((_e, cx2) => this.sendComments([n], target, cx2))
          .child(svg("mods/studio-review/icons/send.svg").size(10.5)).child("Send")))
        .child(div().id(`cmt-edit-${n.id}`).px(6).h(20).flex().items_center().rounded(4).text_size(10.5).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_mouse_down("left", stop).on_click((_e, cx2) => this.openComposer({
            key: `${fileKey}:${anchorKey}`, file: n.file, startLine: n.startLine, endLine: n.endLine, side: n.side, snippet: n.snippet,
          }, cx2, n.text, n.id)).child("Edit"))
        .child(div().id(`cmt-del-${n.id}`).size(20).flex().items_center().justify_center().rounded(4).text_color(t.dim)
          .hover(s => s.bg(t.ansi1 + "24").text_color(t.ansi1)).cursor_pointer()
          .on_mouse_down("left", stop).on_click((_e, cx2) => { deleteComment(n.id); cx2.notify(); })
          .child(svg("mods/studio-review/icons/trash.svg").size(11))))
      .child(div().text_size(12).line_height("17px").text_color(t.foreground).child(n.text)));
  }

  renderDocCard(file, fi, block, blockKey, repoComments, t, cx) {
    const p = block.parsed;
    const isHovered = this.hoveredCardKey === blockKey;
    const rowBg = block.diffKind === "added" ? (t.ansi2 + "18")
      : block.diffKind === "deleted" ? (t.ansi1 + "18")
      : block.diffKind === "edited" ? (t.ansi3 + "10")
      : "transparent";
    const tintBg = block.diffKind === "added" ? (t.ansi2 + "12")
      : block.diffKind === "deleted" ? (t.ansi1 + "12")
      : block.diffKind === "edited" ? (t.ansi3 + "12")
      : t.surface;
    const accentBar = block.diffKind === "added" ? (t.ansi2 + "77")
      : block.diffKind === "deleted" ? (t.ansi1 + "77")
      : block.diffKind === "edited" ? (t.ansi3 + "77")
      : t.border;
    const sign = block.diffKind === "added" ? "+"
      : block.diffKind === "deleted" ? "−"
      : block.diffKind === "edited" ? "~"
      : " ";
    const signColor = block.diffKind === "added" ? t.ansi2
      : block.diffKind === "deleted" ? t.ansi1
      : block.diffKind === "edited" ? t.ansi3
      : t.dim;

    const firstRow = block.rawRows?.[0]?.row ?? {};
    const leadMatch = String(firstRow.text ?? "").match(/^(\s*)/);
    const indentCols = leadMatch ? leadMatch[1].replace(/\t/g, "    ").length : 0;
    const indentPx = Math.round(indentCols * 7.2);

    const matchingComments = repoComments.filter(c =>
      c.file === file.path && c.side === block.side && c.startLine === block.startLine && c.endLine === block.endLine
    );
    const docAnchor = {
      key: blockKey,
      file: file.path,
      startLine: block.startLine,
      endLine: block.endLine,
      side: block.side,
      snippet: block.rawRows.map(x => x.row.text).join("\n"),
    };
    const composerHere = this.composingAnchor?.key === blockKey && this.composer;

    const tagSection = (title, items, color = t.accent) => {
      if (!items?.length) return null;
      return v_flex().w_full().gap(2).pt(2)
        .child(div().text_size(10.5).font_medium().text_color(t.dim).child(title))
        .children(items.map(item => h_flex().w_full().gap(6).items_start().pl(6)
          .when(Boolean(item.name), el => el.child(div().flex_none().font_family(monoFont()).text_size(11).text_color(color).child(item.name)))
          .child(div().flex_1().min_w(0).child(renderInlineDoc(item.desc ?? item, t)))));
    };

    const gutterBg = block.diffKind === "added" ? (t.ansi2 + "2c")
      : block.diffKind === "deleted" ? (t.ansi1 + "2c")
      : block.diffKind === "edited" ? (t.ansi3 + "24")
      : "transparent";
    const gutterBar = block.diffKind === "added" ? t.ansi2
      : block.diffKind === "deleted" ? t.ansi1
      : block.diffKind === "edited" ? t.ansi3
      : "#00000000";
    const numColor = block.diffKind === "added" ? t.ansi2
      : block.diffKind === "deleted" ? t.ansi1
      : block.diffKind === "edited" ? t.ansi3
      : t.dim;

    return v_flex().id(`doc-card-${fi}-${block.id}`).w_full().flex_none()
      .child(h_flex().w_full().items_stretch()
        .when(rowBg !== "transparent", el => el.bg(rowBg))
        .on_hover((over, cx2) => {
          if (over) this.hoveredCardKey = blockKey;
          else if (this.hoveredCardKey === blockKey) this.hoveredCardKey = null;
          cx2.notify();
        })
        // Left gutter block (matches renderCodeRow 1:1)
        .child(h_flex().flex_none().pl(4).pr(4).py(2).gap(4).items_start()
          .when(gutterBg !== "transparent", el => el.bg(gutterBg))
          .border_l(2).border_color(gutterBar)
          .child(h_flex().w(22).pt(3).flex_none().items_center().justify_center()
            .when(isHovered || matchingComments.length > 0, el => el.child(
              div().id(`doc-cmt-${fi}-${block.id}`).size(17).flex().items_center().justify_center().rounded(4)
                .bg(matchingComments.length > 0 ? t.accent : t.raised)
                .text_color(matchingComments.length > 0 ? t.accent_foreground : t.accent)
                .text_size(10).font_semibold().cursor_pointer()
                .tooltip(`Comment on ${lineRangeLabel(block)}`)
                .on_mouse_down("left", stop).on_click((_e, cx2) => this.openComposer(docAnchor, cx2))
                .child(matchingComments.length > 0 ? String(matchingComments.length) : svg("mods/studio-review/icons/plus.svg").size(11)))))
          .child(div().w(36).pt(4).flex_none().text_right().font_family(monoFont()).text_size(11).text_color(numColor)
            .child(firstRow.oldLine != null ? String(firstRow.oldLine) : ""))
          .child(div().w(36).pt(4).flex_none().text_right().font_family(monoFont()).text_size(11).text_color(numColor)
            .child(firstRow.newLine != null ? String(firstRow.newLine) : ""))
          .child(div().w(14).pt(3).flex_none().text_center().font_family(monoFont()).text_size(12).font_semibold().text_color(signColor).child(sign)))
        // Inline rendered doc body aligned to code indentation
        .child(div().flex_1().min_w(0).py(2).pl(6 + indentPx).pr(8)
          .child(h_flex().w_full().items_start().gap(6).px(10).py(4).rounded(5).bg(tintBg).border_l(2).border_color(accentBar)
            .child(v_flex().flex_1().min_w(0).gap(3)
              .when(p.tags.deprecated.length > 0, el => el.child(v_flex().px(6).py(3).rounded(4).bg(t.ansi3 + "18")
                .child(div().text_size(10.5).font_semibold().text_color(t.ansi3).child("Deprecated"))
                .children(p.tags.deprecated.map(d => renderInlineDoc(d, t)))))
              .children(p.blocks.map(b => {
                if (b.type === "paragraph") return renderInlineDoc(b.text, t);
                if (b.type === "list") {
                  return v_flex().gap(1).pl(6).children(b.items.map(it => h_flex().gap(5).items_start()
                    .child(div().text_size(11.5).text_color(t.dim).child("•"))
                    .child(div().flex_1().min_w(0).child(renderInlineDoc(it, t)))));
                }
                if (b.type === "code") {
                  return v_flex().px(8).py(5).rounded(4).bg(t.canvas)
                    .font_family(monoFont()).text_size(11.5).text_color(t.foreground).child(b.code);
                }
                return null;
              }))
              .when(p.tags.params.length > 0, el => el.child(tagSection("Parameters", p.tags.params, t.accent)))
              .when(p.tags.properties.length > 0, el => el.child(tagSection("Properties", p.tags.properties, t.accent)))
              .when(p.tags.returns.length > 0, el => el.child(tagSection("Returns", p.tags.returns.map(r => ({ desc: r })), t.ansi2)))
              .when(p.tags.throws.length > 0, el => el.child(tagSection("Throws", p.tags.throws, t.ansi1)))
              .when(p.tags.see.length > 0, el => el.child(tagSection("See also", p.tags.see.map(s => ({ desc: s })), t.muted))))
            .when(isHovered, el => el.child(
              h_flex().id(`doc-raw-${fi}-${block.id}`).h(18).px(5).gap(3).flex_none().items_center().rounded(4)
                .bg(t.raised).text_size(10).text_color(t.dim)
                .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
                .tooltip(`Show raw ${block.flavor === "kdoc" ? "KDoc" : "Javadoc"} (${lineRangeLabel(block)})`)
                .on_mouse_down("left", stop).on_click((_e, cx2) => this.toggleBlockDoc(blockKey, true, cx2))
                .child(svg("mods/studio-review/icons/code.svg").size(10.5)).child("Raw"))))))
      .children(this.renderCommentCards(matchingComments, `${file.group}:${file.path}`, blockKey, t, cx))
      .when(Boolean(composerHere), el => el.child(this.composer));
  }

  renderCodeRow(file, fi, row, idx, repoComments, t, cx, docToggleBlockKey = null) {
    const side = row.kind === "-" ? "old" : "new";
    const lineNum = side === "old" ? row.oldLine : row.newLine;
    const rowKey = `${file.group}:${file.path}:${fi}:${idx}`;
    const hovered = this.hoveredRowKey === rowKey;
    const selected = this.rowSelected(file, row);
    const isAdd = row.kind === "+";
    const isDel = row.kind === "-";
    const rowBg = selected ? (t.accent + "28")
      : isAdd ? (t.ansi2 + "18")
      : isDel ? (t.ansi1 + "1c")
      : "transparent";
    const gutterBg = selected ? (t.accent + "34")
      : isAdd ? (t.ansi2 + "2c")
      : isDel ? (t.ansi1 + "2c")
      : "transparent";
    const gutterBar = selected ? t.accent : isAdd ? t.ansi2 : isDel ? t.ansi1 : "#00000000";
    const numColor = isAdd ? t.ansi2 : isDel ? t.ansi1 : t.dim;

    const lineComments = lineNum ? repoComments.filter(c => c.file === file.path && c.side === side && c.endLine === lineNum) : [];
    const totalHere = lineNum ? repoComments.filter(c => c.file === file.path && c.side === side && lineNum >= c.startLine && lineNum <= c.endLine).length : 0;

    const anchorForRow = () => {
      if (selected && this.selRange) return { key: rowKey, ...this.selRange };
      return { key: rowKey, file: file.path, startLine: lineNum, endLine: lineNum, side, snippet: row.text };
    };
    const composerHere = this.composingAnchor?.key === rowKey && this.composer;
    const tokens = tokenizeCode(row.text, file.path, t);
    const sign = isAdd ? "+" : isDel ? "−" : " ";
    const signColor = isAdd ? t.ansi2 : isDel ? t.ansi1 : t.dim;

    return v_flex().id(`diff-row-wrap-${fi}-${idx}`).w_full().flex_none()
      .child(h_flex().id(`diff-row-${fi}-${idx}`).w_full().min_h(20).items_stretch()
        .when(rowBg !== "transparent", el => el.bg(rowBg))
        .on_hover((over, cx2) => {
          if (over) this.hoveredRowKey = rowKey;
          else if (this.hoveredRowKey === rowKey) this.hoveredRowKey = null;
          cx2.notify();
        })
        .on_mouse_down("left", (e, cx2) => this.handleRowClick(file, row, Boolean(e.modifiers?.shift), cx2))
        .child(h_flex().flex_none().pl(4).pr(4).gap(4).items_center()
          .when(gutterBg !== "transparent", el => el.bg(gutterBg))
          .border_l(2).border_color(gutterBar)
          .child(h_flex().w(22).flex_none().items_center().justify_center()
            .when(Boolean(lineNum) && (hovered || totalHere > 0), el => el.child(
              div().id(`row-cmt-${fi}-${idx}`).size(17).flex().items_center().justify_center().rounded(4)
                .bg(totalHere > 0 ? t.accent : t.raised).text_color(totalHere > 0 ? t.accent_foreground : t.accent)
                .text_size(10).font_semibold().cursor_pointer()
                .tooltip(selected && this.selRange?.endLine > this.selRange?.startLine ? `Comment on ${lineRangeLabel(this.selRange)}` : `Comment on line ${lineNum}`)
                .on_mouse_down("left", stop).on_click((_e, cx2) => this.openComposer(anchorForRow(), cx2))
                .child(totalHere > 0 ? String(totalHere) : svg("mods/studio-review/icons/plus.svg").size(11)))))
          .child(div().w(36).flex_none().text_right().font_family(monoFont()).text_size(11).text_color(numColor)
            .child(row.oldLine != null ? String(row.oldLine) : ""))
          .child(div().w(36).flex_none().text_right().font_family(monoFont()).text_size(11).text_color(numColor)
            .child(row.newLine != null ? String(row.newLine) : ""))
          .child(div().w(14).flex_none().text_center().font_family(monoFont()).text_size(12).font_semibold().text_color(signColor).child(sign)))
        .child(h_flex().flex_1().min_w(0).pl(6).pr(8).overflow_hidden().whitespace_nowrap().font_family(monoFont()).text_size(12).line_height("20px")
          .children(tokens.map(tok => div().flex_none().text_color(tok.color).child(tok.text)))))
      .children(this.renderCommentCards(lineComments, `${file.group}:${file.path}`, rowKey, t, cx))
      .when(Boolean(composerHere), el => el.child(this.composer));
  }

  renderFileBlock(file, fi, repoComments, t, cx) {
    const fileKey = `${file.group}:${file.path}`;
    const autoCollapse = (file.isLock || file.tooLarge) && !this.expandedAutoFiles.has(fileKey);
    const isEditingHere = this.editingFileKey === fileKey;
    const collapsed = !isEditingHere && (this.collapsedFiles.has(fileKey) || autoCollapse);
    const isSingle = this.loadedFiles.length === 1;
    const canEdit = file.status !== "D" && !file.binary;

    const toggleFile = cx2 => {
      if (autoCollapse) { this.expandedAutoFiles.add(fileKey); this.collapsedFiles.delete(fileKey); }
      else if (collapsed) this.collapsedFiles.delete(fileKey);
      else this.collapsedFiles.add(fileKey);
      cx2.notify();
    };

    const fileHeader = h_flex().id(`diff-file-hdr-${fi}`).w_full().h(32).px(10).gap(7).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border).cursor_pointer()
      .on_click((_e, cx2) => toggleFile(cx2))
      .child(svg(`mods/studio-review/icons/chevron-${collapsed ? "right" : "down"}.svg`).size(13).text_color(t.dim))
      .child(div().font_medium().text_size(12.5).text_color(t.foreground).child(basename(file.path)))
      .when(isEditingHere && this.inlineDirty, el => el.child(div().size(6).flex_none().rounded(3).bg(t.ansi3)))
      .when(Boolean(dirname(file.path)), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dirname(file.path))))
      .when(!dirname(file.path), el => el.child(div().flex_1()))
      .when(file.isLock, el => el.child(div().px(5).h(17).flex().items_center().rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child("lock")))
      .when(file.tooLarge, el => el.child(div().px(5).h(17).flex().items_center().rounded(4).bg(t.ansi3 + "22").text_size(10).text_color(t.ansi3).child(`${file.rows.length} lines`)))
      .when(file.add > 0, el => el.child(div().text_size(11).text_color(t.ansi2).child(`+${file.add}`)))
      .when(file.del > 0, el => el.child(div().text_size(11).text_color(t.ansi1).child(`−${file.del}`)))
      .when(canEdit, el => el.child(h_flex().id(`diff-edit-f-${fi}`).h(20).px(6).gap(4).flex_none().items_center().rounded(4)
        .bg(isEditingHere ? t.accent + "28" : t.raised)
        .border(1).border_color(isEditingHere ? t.accent : t.border)
        .text_size(10.5).text_color(isEditingHere ? t.accent : t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .tooltip(isEditingHere ? "Return to diff view" : "Edit file inline")
        .on_mouse_down("left", stop)
        .on_click((_e, cx2) => this.startInlineEdit(file, cx2))
        .child(svg("mods/studio-review/icons/edit.svg").size(11))
        .child(isEditingHere ? "Diff" : "Edit")))
      .when(canEdit, el => {
        const firstChangedLine = file.rows?.find(r => r.kind === "+" && r.newLine != null)?.newLine ?? 1;
        return el.child(h_flex().id(`diff-idea-f-${fi}`).h(20).px(6).gap(3).flex_none().items_center().rounded(4)
          .bg(t.raised).border(1).border_color(t.border).text_size(10.5).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .tooltip(`Open in IntelliJ IDEA at line ${firstChangedLine}`)
          .on_mouse_down("left", stop)
          .on_click(() => openFileInIdea(this.repo, file.path, firstChangedLine))
          .child(svg("mods/studio-review/icons/external.svg").size(10.5))
          .child("IDEA"));
      })
      .when(canEdit, el => el.child(div().id(`diff-open-f-${fi}`).size(22).flex().items_center().justify_center().rounded(4)
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .tooltip("Open file in editor tab")
        .on_mouse_down("left", stop)
        .on_click(() => openFileInEditor(this.repo, file.path))
        .child(svg("mods/studio-review/icons/external.svg").size(12))))
      .when(!isSingle, el => el.child(div().id(`diff-pin-f-${fi}`).size(22).flex().items_center().justify_center().rounded(4)
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Pin file in its own tab")
        .on_mouse_down("left", stop)
        .on_click(() => openReview({ repo: this.repo, sourceMode: this.sourceMode, mergeBase: null, mode: "file", file }, { pinned: true }))
        .child(svg("mods/studio-review/icons/pin.svg").size(12))));

    const renderStub = (id, label, accent, onClick) => h_flex().id(id).w_full().h(24).px(14).gap(8).items_center()
      .bg(t.surface).border_y(1).border_color(t.border).cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", stop).on_click(onClick)
      .child(div().text_size(11).font_family(monoFont()).text_color(accent ?? t.dim).child(`⋯ ${label}`))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).child("expand"));

    const s = settings();
    return v_flex().id(`diff-file-${fi}`).w_full().flex_none().rounded(8).overflow_hidden().border(1).border_color(isEditingHere ? t.accent + "88" : t.border).bg(t.background)
      .child(fileHeader)
      .when(isEditingHere, el => el.child(v_flex().w_full().flex_none()
        .child(h_flex().h(28).px(10).gap(6).items_center().bg(t.surface).border_b(1).border_color(t.border)
          .child(div().text_size(11).text_color(this.inlineDirty ? t.ansi3 : t.dim)
            .child(this.inlineLoading ? "Loading file…" : this.inlineDirty ? "Modified · Ctrl+S to save" : "Inline editor"))
          .when(Boolean(this.inlineError), e2 => e2.child(div().text_size(11).text_color(t.ansi1).child(this.inlineError)))
          .child(div().flex_1())
          .child(h_flex().id(`diff-inline-save-${fi}`).h(20).px(8).gap(4).items_center().rounded(4).cursor_pointer()
            .when(this.inlineDirty, e2 => e2.bg(t.accent).text_color(t.accent_foreground).font_semibold())
            .when(!this.inlineDirty, e2 => e2.bg(t.raised).border(1).border_color(t.border).text_color(t.muted))
            .text_size(10.5).on_mouse_down("left", stop).on_click((_e, cx2) => this.saveInlineEdit(cx2))
            .child(this.inlineSaving ? "Saving…" : "Save"))
          .child(h_flex().id(`diff-inline-close-${fi}`).h(20).px(7).items_center().rounded(4).cursor_pointer()
            .bg(t.raised).border(1).border_color(t.border).text_size(10.5).text_color(t.muted)
            .hover(st => st.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop).on_click((_e, cx2) => this.closeInlineEdit(cx2))
            .child("Done")))
        .when(Boolean(this.inlineEditor), e2 => e2.child(
          div().w_full().h(isSingle ? 560 : 420).flex().flex_col()
            .child(Editor.new(this.inlineEditor).font_family(monoFont()).text_size(s.font_size ?? 13).flex_1().min_h(0))
        ))))
      .when(!isEditingHere && file.binary, el => el.child(div().p(12).text_size(12).text_color(t.dim).child("Binary file — diff hidden")))
      .when(!isEditingHere && !file.binary && collapsed, el => el.child(div().px(12).py(8).text_size(11.5).text_color(t.dim).cursor_pointer()
        .on_click((_e, cx2) => toggleFile(cx2))
        .child(autoCollapse ? "Auto-collapsed (lock or large diff) — click to expand" : "Collapsed — click to expand")))
      .when(!isEditingHere && !file.binary && !collapsed && file.items.length === 0, el => el.child(div().p(12).text_size(12).text_color(t.dim).child("No changes to view")))
      .when(!isEditingHere && !file.binary && !collapsed && file.items.length > 0, el => el.child(v_flex().w_full().py(4)
        .children(file.items.flatMap(item => {
          if (item.type === "hunk") {
            return [div().id(`hunk-${fi}-${item.idx}`).w_full().px(12).py(3).my(2).bg(t.raised)
              .font_family(monoFont()).text_size(11).text_color(t.dim).child(item.row.text)];
          }
          if (item.type === "doc-block") {
            const bKey = `${fileKey}#${item.id}`;
            if (this.hideComments && !this.revealedGroups.has(bKey)) {
              const badge = item.diffKind !== "context" ? ` [${item.diffKind}]` : "";
              const accent = item.diffKind === "added" ? t.ansi2 : item.diffKind === "edited" ? t.ansi3 : item.diffKind === "deleted" ? t.ansi1 : t.dim;
              return [renderStub(`stub-doc-${fi}-${item.id}`, `${item.flavor === "kdoc" ? "KDoc" : "Javadoc"} (${item.lineCount} lines)${badge}`, accent,
                (_e, cx2) => { this.revealedGroups.add(bKey); cx2.notify(); })];
            }
            const isRendered = this.docOverrides.has(bKey) ? this.docOverrides.get(bKey) : (this.docsRendered && item.defaultRendered);
            if (isRendered) return [this.renderDocCard(file, fi, item, bKey, repoComments, t, cx)];
            const rawHovered = this.hoveredCardKey === bKey;
            return [
              v_flex().id(`doc-raw-wrap-${fi}-${item.id}`).w_full().flex_none().relative()
                .on_hover((over, cx2) => {
                  if (over) this.hoveredCardKey = bKey;
                  else if (this.hoveredCardKey === bKey) this.hoveredCardKey = null;
                  cx2.notify();
                })
                .children(item.rawRows.map(entry => this.renderCodeRow(file, fi, entry.row, entry.idx, repoComments, t, cx)))
                .when(rawHovered, el => el.child(
                  h_flex().id(`doc-to-render-${fi}-${item.id}`).absolute().top(2).right(18).h(18).px(5).gap(3).flex_none().items_center().rounded(4)
                    .bg(t.raised).border(1).border_color(t.border).text_size(10).text_color(t.dim)
                    .hover(st => st.bg(t.hover).text_color(t.foreground)).cursor_pointer()
                    .tooltip(`Render ${item.flavor === "kdoc" ? "KDoc" : "Javadoc"}`)
                    .on_mouse_down("left", stop).on_click((_e, cx2) => this.toggleBlockDoc(bKey, false, cx2))
                    .child(svg("mods/studio-review/icons/book.svg").size(10.5)).child("Render")
                )),
            ];
          }
          if (item.type === "comment-group") {
            const gKey = `${fileKey}#${item.id}`;
            if (this.hideComments && !this.revealedGroups.has(gKey)) {
              return [renderStub(`stub-cmt-${fi}-${item.id}`, item.label, item.hasChanges ? t.ansi3 : t.dim,
                (_e, cx2) => { this.revealedGroups.add(gKey); cx2.notify(); })];
            }
            return item.rawRows.map(entry => this.renderCodeRow(file, fi, entry.row, entry.idx, repoComments, t, cx));
          }
          return [this.renderCodeRow(file, fi, item.row, item.idx, repoComments, t, cx)];
        }))));
  }

  render(cx) {
    const t = theme();
    if (!checking() && this.signature() !== this.lastLoadSig) this.load(cx, false);

    const repoKey = repoKeyOf(this.repo);
    const repoComments = commentsForRepo(repoKey);
    const agentList = spaceAgents(this.space);
    const activeTarget = pickDefaultAgent(agentList, this.selectedAgent);
    const baseLabel = this.baseRef ? `vs ${this.baseRef}` : "vs main";

    const pillBtn = (id, label, iconName, active, tip, action) => h_flex().id(id).h(24).px(8).gap(5).flex_none().items_center().rounded(6)
      .bg(active ? t.accent + "24" : t.raised)
      .border(1).border_color(active ? t.accent : t.border)
      .text_size(11.5).text_color(active ? t.accent : t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .tooltip(tip).on_mouse_down("left", stop).on_click(action)
      .when(Boolean(iconName), el => el.child(svg(`mods/studio-review/icons/${iconName}.svg`).size(12.5)))
      .child(label);

    return v_flex().id("studio-review-diff").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e, cx2) => {
        const key = (e?.key ?? "").toLowerCase();
        const mod = Boolean(e?.modifiers?.control || e?.modifiers?.platform);
        if (this.editingFileKey && mod && key === "s") {
          cx2.stop_propagation();
          this.saveInlineEdit(cx2);
          return;
        }
        if (!this.editingFileKey && key === "r" && !e.modifiers?.control && !e.modifiers?.alt) {
          this.load(cx2, true);
        }
      })
      .child(h_flex().h(38).flex_none().px(12).gap(7).items_center().border_b(1).border_color(t.border).bg(t.chrome)
        .child(h_flex().h(24).p(1).rounded(6).bg(t.raised).border(1).border_color(t.border)
          .child(h_flex().id("diff-mode-file").h(20).px(8).items_center().rounded(5).text_size(11).cursor_pointer()
            .when(this.mode === "file", e => e.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.mode !== "file", e => e.text_color(t.dim))
            .on_mouse_down("left", stop).on_click((_e, cx2) => { this.modeOverride = "file"; this.load(cx2, true); }).child("File"))
          .child(h_flex().id("diff-mode-all").h(20).px(8).items_center().rounded(5).text_size(11).cursor_pointer()
            .when(this.mode === "all", e => e.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.mode !== "all", e => e.text_color(t.dim))
            .on_mouse_down("left", stop).on_click((_e, cx2) => { this.modeOverride = "all"; this.load(cx2, true); })
            .child(this.allChangesCount != null ? `All (${this.allChangesCount})` : "All")))
        .child(h_flex().h(24).p(1).rounded(6).bg(t.raised).border(1).border_color(t.border)
          .child(h_flex().id("diff-src-work").h(20).px(8).items_center().rounded(5).text_size(11).cursor_pointer()
            .when(this.sourceMode === "working", e => e.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.sourceMode !== "working", e => e.text_color(t.dim))
            .on_mouse_down("left", stop).on_click((_e, cx2) => { this.sourceOverride = "working"; this.load(cx2, true); }).child("Working"))
          .child(h_flex().id("diff-src-br").h(20).px(8).items_center().rounded(5).text_size(11).cursor_pointer()
            .when(this.sourceMode === "branch", e => e.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.sourceMode !== "branch", e => e.text_color(t.dim))
            .on_mouse_down("left", stop).on_click((_e, cx2) => { this.sourceOverride = "branch"; this.load(cx2, true); }).child(baseLabel)))
        .child(div().flex_1())
        .child(pillBtn("diff-toggle-docs", this.docsRendered ? "Docs: IDEA" : "Docs: Raw",
          this.docsRendered ? "book" : "code", this.docsRendered,
          "Toggle Javadoc/KDoc render (IDEA ↔ Raw)", (_e, cx2) => this.toggleGlobalDocs(cx2)))
        .child(pillBtn("diff-toggle-hide-cmt", this.hideComments ? "Comments: Hidden" : "Comments",
          this.hideComments ? "eye-off" : "eye", this.hideComments,
          "Hide/show comments in diff", (_e, cx2) => this.toggleGlobalHideComments(cx2)))
        .when(!this.pinned && this.mode === "file" && this.loadedFiles[0], el => el.child(
          pillBtn("diff-pin-tab", "Pin", "pin", false, "Pin file in its own tab",
            () => openReview({ repo: this.repo, sourceMode: this.sourceMode, mergeBase: null, mode: "file", file: this.loadedFiles[0] }, { pinned: true }))))
        .child(div().id("diff-refresh").size(24).flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Refresh (r)")
          .on_mouse_down("left", stop).on_click((_e, cx2) => this.load(cx2, true))
          .child(svg("mods/studio-review/icons/refresh.svg").size(13))))
      .when(repoComments.length > 0, el => el.child(h_flex().flex_none().px(12).py(6).gap(6).items_center()
        .bg(t.surface).border_b(1).border_color(t.border)
        .child(svg("mods/studio-review/icons/comment.svg").size(13).text_color(t.accent))
        .child(div().text_size(11.5).font_medium().text_color(t.foreground).child(`Comments: ${repoComments.length}`))
        .child(div().flex_1().min_w(0).overflow_x_scrollbar().child(h_flex().gap(4).items_center()
          .when(agentList.length === 0, el2 => el2.child(div().text_size(11).text_color(t.dim).child("No open agents in this space")))
          .children(agentList.map(ag => {
            const sel = ag.address === activeTarget;
            const stColor = ag.status === "idle" || ag.status === "done" ? t.ansi2 : ag.status === "blocked" ? t.ansi3 : t.ansi4;
            return h_flex().id(`diff-ag-${ag.address}`).h(22).px(7).gap(4).flex_none().items_center().rounded(5)
              .bg(sel ? t.accent + "24" : t.raised).border(1).border_color(sel ? t.accent : t.border)
              .text_size(11).text_color(sel ? t.foreground : t.muted).cursor_pointer()
              .on_mouse_down("left", stop).on_click((_e, cx2) => { this.selectedAgent = ag.address; cx2.notify(); })
              .child(div().size(5).rounded_full().bg(stColor))
              .child(`${ag.program?.name ?? ag.app ?? "Agent"} · ${ag.address}`);
          }))))
        .when(Boolean(activeTarget), el2 => el2.child(h_flex().id("diff-send-all").h(24).px(10).gap(5).flex_none().items_center().rounded(6)
          .bg(t.accent).text_size(11.5).font_semibold().text_color(t.accent_foreground).cursor_pointer()
          .hover(s => s.opacity(0.9)).on_mouse_down("left", stop)
          .on_click((_e, cx2) => this.sendComments(repoComments, activeTarget, cx2))
          .child(svg("mods/studio-review/icons/send.svg").size(11.5))
          .child(this.sending ? "Sending…" : `Send ${repoComments.length}`)))
        .child(div().id("diff-clear-cmt").h(24).px(8).flex().items_center().rounded(6)
          .bg(t.raised).border(1).border_color(t.border).text_size(11).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_mouse_down("left", stop).on_click((_e, cx2) => { clearRepoComments(repoKey); cx2.notify(); })
          .child("Clear"))))
      .child(v_flex().id("diff-scroll-body").flex_1().min_h(0).p(10).gap(10).overflow_y_scroll()
        .when(Boolean(this.error), e => e.child(div().p(12).rounded(8).bg(t.surface).border(1).border_color(t.border).text_size(12).text_color(t.muted).child(this.error)))
        .when(!this.error && this.loadedFiles.length === 0 && !this.loading, e => e.child(div().p(14).text_size(12.5).text_color(t.dim).child("No changes to view")))
        .children(this.loadedFiles.map((file, fi) => this.renderFileBlock(file, fi, repoComments, t, cx))));
  }
}
