// Built-in syntax-highlighted code editor tab for Herdr Studio.
// Header & toolbar live in studio-pane (zero duplicate chrome); tab dirty dot syncs via shared().
import { View, div } from "gpui-kit";
import { Editor, EditorState, ScrollHandle, TextView, h_flex, v_flex } from "gpui-base";
import { checking, focused, home, nextCommand, notify, panes, props, setShared, settings, shared, spaces, theme, watchFolder } from "herdr";
import { detectLanguage, editorSyntaxColors, stripJsonc } from "./lang.js";
import { basename, dirname, lineColAt, loadFileText, offsetForLine, openInIdea, saveFileText } from "./io.js";
import { computeSmartBackspace, computeSmartEnter, computeSmartHome, computeSmartIndentStep } from "./smart-keys.js";
import { loadFileGitDiff } from "./git.js";

const EDITOR_META_KEY = "studio.editor.meta";
const EDITOR_CMD_KEY = "studio.editor.cmd";
const EDITOR_DRAFTS_KEY = "studio.editor.drafts";
const EDITOR_VIEW_STATE_STORAGE = "studio_editor.view_state";
const MAX_SAVED_FILES = 80;
const stop = (_e, cx) => cx.stop_propagation();

function loadAllViewStates() {
  try {
    const raw = localStorage.getItem(EDITOR_VIEW_STATE_STORAGE);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readViewState(fileKey) {
  if (!fileKey) return null;
  const all = loadAllViewStates();
  return all[fileKey] ?? null;
}

function writeViewState(fileKey, entry) {
  if (!fileKey) return;
  try {
    const all = loadAllViewStates();
    all[fileKey] = { ...entry, ts: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_SAVED_FILES) {
      keys.sort((a, b) => (all[b]?.ts ?? 0) - (all[a]?.ts ?? 0));
      for (const k of keys.slice(MAX_SAVED_FILES)) delete all[k];
    }
    localStorage.setItem(EDITOR_VIEW_STATE_STORAGE, JSON.stringify(all));
  } catch {}
}

function splitMarkdownBlocks(md) {
  const text = String(md ?? "");
  if (!text.trim()) return ["*(empty document)*"];
  const lines = text.split("\n");
  const blocks = [];
  let buf = [];
  let fence = null;

  const flush = () => {
    const joined = buf.join("\n").trim();
    if (joined) blocks.push(joined);
    buf = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (line.trim().startsWith(fence.repeat(3))) fence = null;
      buf.push(line);
      continue;
    }
    if (fence) {
      buf.push(line);
      continue;
    }
    if (/^\s*#{1,6}\s+/.test(line) && buf.length > 0) {
      flush();
      buf.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();
  return blocks.length ? blocks : ["*(empty document)*"];
}

function shortenPath(fullPath) {
  if (!fullPath) return "";
  const h = home();
  if (h && fullPath.startsWith(h + "/")) return "~" + fullPath.slice(h.length);
  return fullPath;
}

export default class StudioEditor extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.path = p.path ?? "";
    this.on = p.on ?? null;
    this.repo = p.repo ?? null;
    this.initialLine = p.line ? Number(p.line) : null;
    this.spaceId = p.space ?? spaces().find(s => s.active)?.id ?? null;
    this.fileKey = this.path ? `${this.on ?? ""}::${this.path}` : "";
    this.tabId = this.resolveTabId();

    const savedView = readViewState(this.fileKey);
    this.lang = detectLanguage(this.path);
    this.softWrap = localStorage.getItem("studio_editor.soft_wrap") === "true";
    this.tabSize = this.lang.tabSize;
    this.hardTabs = Boolean(this.lang.hardTabs);
    this.preview = this.lang.syntaxId === "markdown" && Boolean(savedView?.preview);
    this.previewText = "";
    this.previewBlocks = [];
    this.previewBotRatio = Number(savedView?.previewBotRatio) || 0;
    this.previewHasScroll = Number(savedView?.previewScrollY) > 10;
    this.previewScroll = ScrollHandle.new();

    this.savedText = "";
    this.lastText = "";
    this.gitDiff = null;
    this.diffMode = false;
    this.lineCount = 1;
    this.cursor = { line: 1, col: 1 };
    this.scrollY = Number(savedView?.scrollY) || 0;
    this.anchorLine = Number(savedView?.anchorLine) || 1;
    this.savedSel = savedView ? { start: Number(savedView.selStart) || 0, end: Number(savedView.selEnd) || 0 } : null;
    this.viewportH = 700;
    this.dirty = false;
    this.loading = false;
    this.saving = false;
    this.externalChanged = false;
    this.saveConflict = false;
    this.error = null;
    this.statusNote = "";
    this.suppressChange = false;
    this.lastCmdSeq = 0;
    this.lastPersistAt = 0;
    this.watcher = null;
    this.closed = false;

    const t = theme();
    const s = settings();
    this.editor = EditorState.new({
      language: this.lang.editorLang,
      value: "",
      readonly: false,
      line_numbers: true,
      folding: true,
      soft_wrap: this.softWrap,
      tab_size: this.tabSize,
      hard_tabs: this.hardTabs,
      font_family: s.font_family ?? "JetBrains Mono",
      font_size: s.font_size ?? 13,
      syntax: editorSyntaxColors(t),
    });

    this.editor.on("change", (_ev, cx2) => {
      if (this.suppressChange || this.closed) return;
      const prevText = this.lastText;
      let val = this.editor.value();
      try {
        const sel = this.editor.selected_range();
        if (sel) {
          const enterEdit = computeSmartEnter(prevText, val, sel, this.tabSize, this.hardTabs, this.lang.syntaxId);
          if (enterEdit) {
            this.suppressChange = true;
            try {
              this.editor.replace(enterEdit.insert);
              this.editor.set_selected_range({ start: enterEdit.cursorPos, end: enterEdit.cursorPos });
              val = this.editor.value();
            } finally {
              this.suppressChange = false;
            }
          } else {
            const bsEdit = computeSmartBackspace(prevText, val, sel, this.tabSize);
            if (bsEdit) {
              this.suppressChange = true;
              try {
                this.editor.set_selected_range(bsEdit);
                this.editor.replace("");
                val = this.editor.value();
              } finally {
                this.suppressChange = false;
              }
            }
          }
        }
      } catch {}

      this.lastText = val;
      this.dirty = val !== this.savedText;
      this.lineCount = val ? val.split("\n").length : 1;
      try {
        const sel = this.editor.selected_range();
        this.cursor = lineColAt(val, sel?.start ?? 0);
        this.savedSel = { start: sel?.start ?? 0, end: sel?.end ?? 0 };
        this.anchorLine = this.cursor.line;
      } catch {}
      this.statusNote = "";
      this.publishMeta();
      this.persistViewState(false);
      cx2.notify();
    });

    this.editor.on("blur", () => {
      if (this.closed) return;
      this.captureSelection();
      this.persistViewState(true);
    });

    if (checking()) return;
    this.publishMeta();
    if (this.path) {
      this.load(cx, true);
      this.startWatch(cx);
    }

    // Re-sync tabId on the next microtask after tab.new finishes activating the new tab
    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      await cx2.sleep(30);
      if (this.closed) return;
      const realId = this.resolveTabId();
      if (realId && realId !== this.tabId) {
        this.clearMeta();
        this.tabId = realId;
      }
      this.publishMeta();
      cx2.notify();
    });

    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "dispatch") this.consumeHeaderCmd(cx2);
        else if (cmd === "save") this.save(cx2, false);
        else if (cmd === "reload") this.load(cx2, false);
        else if (cmd === "focus") this.editor?.focus();
      }
    });
  }

  resolveTabId() {
    const fileKey = `${this.on ?? ""}::${this.path}`;
    const tabMap = shared("studio.editor.tabs") ?? {};
    if (this.spaceId && tabMap[this.spaceId]?.[fileKey]) {
      return tabMap[this.spaceId][fileKey];
    }
    for (const spMap of Object.values(tabMap)) {
      if (spMap && spMap[fileKey]) return spMap[fileKey];
    }

    const allPanes = panes();
    const focusedEd = allPanes.find(o => o.mod === "studio-editor" && o.focused);
    if (focusedEd) return focusedEd.tab;

    const myName = basename(this.path);
    const sp = spaces().find(s => s.id === this.spaceId) ?? spaces().find(s => s.active);
    if (sp) {
      const edTabIds = new Set(allPanes.filter(o => o.mod === "studio-editor").map(o => o.tab));
      const namedMatch = sp.tabs.find(t => edTabIds.has(t.id) && t.name === myName);
      if (namedMatch) return namedMatch.id;
      const activeTab = sp.tabs.find(t => t.active && edTabIds.has(t.id));
      if (activeTab) return activeTab.id;
    }
    return null;
  }

  publishMeta() {
    if (checking()) return;
    if (!this.tabId) this.tabId = this.resolveTabId();
    if (!this.tabId) return;
    const prev = shared(EDITOR_META_KEY) ?? {};
    const nextEntry = {
      path: this.path,
      name: basename(this.path) || "Untitled",
      dir: shortenPath(dirname(this.path)),
      on: this.on,
      dirty: this.dirty,
      saving: this.saving,
      loading: this.loading,
      externalChanged: this.externalChanged,
      saveConflict: this.saveConflict,
      syntaxId: this.lang.syntaxId,
      langLabel: this.lang.label,
      preview: this.preview,
      softWrap: this.softWrap,
      gitStatus: this.gitDiff?.status ?? null,
      gitAdd: this.gitDiff?.add ?? 0,
      gitDel: this.gitDiff?.del ?? 0,
      diffMode: Boolean(this.diffMode),
    };
    const cur = prev[this.tabId];
    if (cur && JSON.stringify(cur) === JSON.stringify(nextEntry)) return;
    setShared(EDITOR_META_KEY, { ...prev, [this.tabId]: nextEntry });
  }

  clearMeta() {
    if (!this.tabId) return;
    const prev = { ...(shared(EDITOR_META_KEY) ?? {}) };
    if (this.tabId in prev) {
      delete prev[this.tabId];
      setShared(EDITOR_META_KEY, prev);
    }
  }

  lineHeightPx() {
    const fontSize = settings().font_size ?? 14;
    return fontSize * 1.64;
  }

  captureSelection() {
    if (!this.editor) return;
    try {
      const sel = this.editor.selected_range();
      const val = this.editor.value();
      if (sel) {
        this.savedSel = { start: sel.start ?? 0, end: sel.end ?? 0 };
        this.cursor = lineColAt(val, sel.start ?? 0);
      }
    } catch {}
  }

  capturePreviewScroll() {
    if (!this.previewScroll) return;
    try {
      const off = this.previewScroll.offset();
      const cs = this.previewScroll.content_size();
      const vp = this.previewScroll.viewport_size();
      const y = off?.y ?? 0;
      const ch = cs?.height ?? 0;
      const vh = vp?.height ?? 0;
      if (ch > 0 && vh > 0) {
        this.previewHasScroll = y > 10;
        this.previewBotRatio = y > 10 ? Math.max(0, Math.min(1, (y + vh) / ch)) : 0;
        this.previewScrollY = Math.round(y);
      }
    } catch {}
  }

  scheduleRestorePreviewScroll(cx) {
    if (!this.preview || !this.previewHasScroll || !this.previewScroll || this.closed) return;
    const count = this.previewBlocks.length;
    if (count <= 1) return;
    const targetIdx = Math.max(0, Math.min(count - 1, Math.round(this.previewBotRatio * (count - 1))));
    if (targetIdx <= 0) return;
    cx.spawn(async cx2 => {
      await cx2.sleep(60);
      if (this.closed || !this.preview || !this.previewScroll) return;
      try { this.previewScroll.scroll_to_item(targetIdx); } catch {}
    });
  }

  persistViewState(immediate = false) {
    if (checking() || !this.fileKey) return;
    const now = Date.now();
    if (!immediate && now - this.lastPersistAt < 250) return;
    this.lastPersistAt = now;
    writeViewState(this.fileKey, {
      selStart: this.savedSel?.start ?? 0,
      selEnd: this.savedSel?.end ?? 0,
      scrollY: Math.round(this.scrollY || 0),
      anchorLine: Math.max(1, Math.min(this.lineCount || 1, Math.round(this.anchorLine || 1))),
      preview: Boolean(this.preview),
      previewScrollY: Math.round(this.previewScrollY || 0),
      previewBotRatio: Number(this.previewBotRatio || 0),
    });
  }

  saveDraft() {
    if (checking() || !this.fileKey || !this.editor) return;
    const prev = { ...(shared(EDITOR_DRAFTS_KEY) ?? {}) };
    if (this.dirty) {
      prev[this.fileKey] = { text: this.editor.value(), savedText: this.savedText };
      setShared(EDITOR_DRAFTS_KEY, prev);
    } else if (this.fileKey in prev) {
      delete prev[this.fileKey];
      setShared(EDITOR_DRAFTS_KEY, prev);
    }
  }

  close() {
    this.closed = true;
    this.captureSelection();
    if (this.preview) this.capturePreviewScroll();
    this.persistViewState(true);
    this.saveDraft();
    this.clearMeta();
    try { this.watcher?.cancel(); } catch {}
    try { this.previewScroll?.release(); } catch {}
    this.previewScroll = null;
    try { this.editor?.release(); } catch {}
    this.editor = null;
  }

  startWatch(cx) {
    if (this.on || !this.path) return;
    const dir = dirname(this.path);
    if (!dir) return;
    const fileName = basename(this.path);
    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      try {
        while (!this.closed) {
          this.watcher = watchFolder(dir);
          const changed = await this.watcher;
          if (this.closed) break;
          const hit = (changed ?? []).some(p => p === this.path || basename(p) === fileName);
          if (!hit || this.saving) continue;
          const disk = await loadFileText(this.path, this.on).catch(() => null);
          if (this.closed || disk === null) continue;
          if (disk === this.savedText) continue;
          if (!this.dirty) {
            this.applyLoadedText(disk, false);
            this.externalChanged = false;
            this.statusNote = "Reloaded from disk";
            this.publishMeta();
            cx2.notify();
          } else {
            this.externalChanged = true;
            this.publishMeta();
            cx2.notify();
          }
        }
      } catch {
        this.watcher = null;
      }
    });
  }

  scheduleRestorePosition(cx, text, jumpToInitialLine) {
    if (!this.editor || this.closed || this.preview) return;
    const len = text.length;
    const clamp = n => Math.max(0, Math.min(len, Number(n) || 0));
    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      await cx2.sleep(50);
      if (this.closed || !this.editor || this.preview) return;
      try {
        if (jumpToInitialLine && this.initialLine) {
          const off = offsetForLine(text, this.initialLine);
          this.editor.set_selected_range({ start: off, end: off });
          this.cursor = lineColAt(text, off);
          this.anchorLine = this.cursor.line;
          cx2.notify();
          return;
        }
        const targetAnchor = Math.max(1, Math.min(this.lineCount, Math.round(this.anchorLine || 1)));
        const selStart = clamp(this.savedSel?.start ?? 0);
        const selEnd = clamp(this.savedSel?.end ?? selStart);
        const selLine = lineColAt(text, selStart).line;

        if (targetAnchor > 1) {
          const visibleLines = Math.max(10, Math.floor((this.viewportH || 700) / this.lineHeightPx()));
          const bottomLine = Math.min(this.lineCount, targetAnchor + visibleLines - 3);
          const bottomOff = offsetForLine(text, bottomLine);
          this.editor.set_selected_range({ start: bottomOff, end: bottomOff });
          await cx2.sleep(25);
          if (this.closed || !this.editor || this.preview) return;
          if (selLine >= targetAnchor && selLine <= bottomLine) {
            this.editor.set_selected_range({ start: selStart, end: selEnd });
            this.cursor = lineColAt(text, selStart);
          } else {
            const topOff = offsetForLine(text, targetAnchor);
            this.editor.set_selected_range({ start: topOff, end: topOff });
            this.cursor = lineColAt(text, topOff);
          }
          cx2.notify();
        } else if (selStart > 0 || selEnd > 0) {
          this.editor.set_selected_range({ start: selStart, end: selEnd });
          this.cursor = lineColAt(text, selStart);
          cx2.notify();
        }
      } catch {}
    });
  }

  applyLoadedText(text, jumpToInitialLine, cx = null) {
    if (!this.editor) return;
    this.savedText = text;
    let displayText = text;
    let restoredDraft = false;
    if (jumpToInitialLine && this.fileKey) {
      const drafts = shared(EDITOR_DRAFTS_KEY) ?? {};
      const draft = drafts[this.fileKey];
      if (draft && draft.savedText === text && typeof draft.text === "string" && draft.text !== text) {
        displayText = draft.text;
        restoredDraft = true;
      }
    }
    this.previewText = displayText;
    this.lastText = displayText;
    this.previewBlocks = this.lang.syntaxId === "markdown" ? splitMarkdownBlocks(displayText) : [];
    this.dirty = restoredDraft;
    this.externalChanged = false;
    this.saveConflict = false;
    this.lineCount = displayText ? displayText.split("\n").length : 1;
    this.suppressChange = true;
    try {
      this.editor.set_value(displayText);
      if (jumpToInitialLine && this.initialLine) {
        const off = offsetForLine(displayText, this.initialLine);
        this.editor.set_selected_range({ start: off, end: off });
        this.cursor = lineColAt(displayText, off);
        this.anchorLine = this.cursor.line;
      } else if (this.savedSel && this.savedSel.start > 0) {
        const off = Math.min(displayText.length, this.savedSel.start);
        this.editor.set_selected_range({ start: off, end: Math.min(displayText.length, this.savedSel.end ?? off) });
        this.cursor = lineColAt(displayText, off);
      } else {
        this.cursor = { line: 1, col: 1 };
      }
    } finally {
      this.suppressChange = false;
    }
    if (cx) {
      if (this.preview) this.scheduleRestorePreviewScroll(cx);
      else this.scheduleRestorePosition(cx, displayText, jumpToInitialLine);
    }
    this.publishMeta();
  }

  load(cx, firstLoad = false) {
    if (!this.path || this.loading || this.closed) return;
    this.loading = true;
    this.error = null;
    this.publishMeta();
    cx.notify();
    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      try {
        const text = await loadFileText(this.path, this.on);
        if (this.closed) return;
        if (text === null) {
          this.error = "File does not exist on disk";
          return;
        }
        if (text.includes("\0")) {
          this.error = "Binary file cannot be edited as text";
          return;
        }
        this.applyLoadedText(text, firstLoad, cx2);
        if (firstLoad && !this.preview && !this.diffMode) this.editor?.focus();
        this.refreshGitDiff(cx2);
      } catch (e) {
        if (!this.closed) this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        this.publishMeta();
        cx2.notify();
      }
    });
  }

  save(cx, force = false) {
    if (!this.path || !this.editor || this.saving || this.loading || this.error) return;
    const text = this.editor.value();
    const expected = force ? null : this.savedText;
    this.saving = true;
    this.saveConflict = false;
    this.statusNote = "Saving…";
    this.publishMeta();
    cx.notify();

    cx.timer.every(1000, () => {
      if (this.closed || checking()) return;
      if (this.preview) {
        this.capturePreviewScroll();
        this.persistViewState(false);
      } else if (this.editor) {
        const prevStart = this.savedSel?.start ?? 0;
        this.captureSelection();
        if ((this.savedSel?.start ?? 0) !== prevStart) {
          this.anchorLine = this.cursor.line;
          this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
          this.persistViewState(false);
        }
      }
    });

    cx.spawn(async cx2 => {
      try {
        if (force && !this.on) {
          const latest = await loadFileText(this.path, null);
          await saveFileText(this.path, text, latest, null);
        } else {
          await saveFileText(this.path, text, expected, this.on);
        }
        if (this.closed) return;
        this.savedText = text;
        this.previewText = text;
        this.dirty = this.editor ? this.editor.value() !== text : false;
        this.externalChanged = false;
        this.saveConflict = false;
        this.statusNote = "Saved";
        this.refreshGitDiff(cx2);
      } catch (e) {
        if (this.closed) return;
        const msg = String(e?.message ?? e);
        if (/stale|changed|mismatch|expected/i.test(msg)) {
          this.saveConflict = true;
          this.externalChanged = true;
          this.statusNote = "File changed on disk";
          notify({ title: "Save conflict", body: `${basename(this.path)} changed on disk. Reload or Force Save.`, level: "warning", timeout: 4500 });
        } else {
          this.statusNote = "Save failed";
          notify({ title: "Save failed", body: msg, level: "error", timeout: 4500 });
        }
      } finally {
        this.saving = false;
        this.publishMeta();
        cx2.notify();
      }
    });
  }

  revert(cx) {
    if (!this.editor) return;
    this.applyLoadedText(this.savedText, false);
    this.statusNote = "Reverted";
    cx.notify();
  }

  formatJson(pretty, cx) {
    if (!this.editor || this.loading || this.error) return;
    const raw = this.editor.value();
    try {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = JSON.parse(stripJsonc(raw));
      }
      const formatted = pretty
        ? JSON.stringify(parsed, null, this.tabSize) + "\n"
        : JSON.stringify(parsed);
      if (formatted === raw) {
        this.statusNote = pretty ? "Already formatted" : "Already compact";
        cx.notify();
        return;
      }
      // Replace through selection so the edit lands in the native Ctrl+Z undo stack
      this.suppressChange = true;
      try {
        this.editor.set_selected_range({ start: 0, end: raw.length });
        this.editor.replace(formatted);
        this.editor.set_selected_range({ start: 0, end: 0 });
      } finally {
        this.suppressChange = false;
      }
      this.lastText = formatted;
      this.dirty = formatted !== this.savedText;
      this.lineCount = formatted ? formatted.split("\n").length : 1;
      this.cursor = { line: 1, col: 1 };
      this.statusNote = pretty ? "Formatted JSON" : "Minified JSON";
      this.publishMeta();
      cx.notify();
    } catch (e) {
      notify({ title: "Invalid JSON", body: String(e?.message ?? e), level: "error", timeout: 4000 });
    }
  }

  refreshGitDiff(cx) {
    if (checking() || this.closed || !this.path) return;
    const targetPath = this.path;
    const targetOn = this.on;
    cx.spawn(async cx2 => {
      try {
        const diff = await loadFileGitDiff(targetPath, targetOn);
        if (this.closed || this.path !== targetPath) return;
        this.gitDiff = diff;
        if (this.diffMode && (!diff || diff.status === "clean")) {
          this.diffMode = false;
        }
        this.publishMeta();
        cx2.notify();
      } catch {}
    });
  }

  toggleDiff(cx) {
    this.diffMode = !this.diffMode;
    if (this.diffMode) {
      this.preview = false;
      this.refreshGitDiff(cx);
    } else {
      this.editor?.focus();
    }
    this.publishMeta();
    cx.notify();
  }

  jumpToLineFromDiff(lineNum, cx) {
    this.diffMode = false;
    this.publishMeta();
    if (this.editor && lineNum > 0) {
      const text = this.editor.value();
      const off = offsetForLine(text, lineNum);
      this.savedSel = { start: off, end: off };
      this.cursor = lineColAt(text, off);
      this.anchorLine = lineNum;
      this.editor.focus();
      this.scheduleRestorePosition(cx, text, false);
    } else {
      this.editor?.focus();
    }
    cx.notify();
  }

  setPreview(on, cx) {
    if (this.lang.syntaxId !== "markdown") return;
    if (this.preview === on && !this.diffMode) return;
    if (this.preview) this.capturePreviewScroll();
    this.diffMode = false;
    if (on && this.editor) {
      this.previewText = this.editor.value();
      this.previewBlocks = splitMarkdownBlocks(this.previewText);
    }
    this.preview = on;
    this.publishMeta();
    this.persistViewState(true);
    if (on) {
      this.scheduleRestorePreviewScroll(cx);
    } else {
      this.editor?.focus();
      if (this.editor) this.scheduleRestorePosition(cx, this.editor.value(), false);
    }
    cx.notify();
  }

  toggleWrap(cx) {
    this.softWrap = !this.softWrap;
    localStorage.setItem("studio_editor.soft_wrap", String(this.softWrap));
    try { this.editor?.set_soft_wrap(this.softWrap); } catch {}
    this.publishMeta();
    cx.notify();
  }

  cycleTabSize(cx) {
    this.tabSize = this.tabSize === 4 ? 2 : 4;
    try { this.editor?.set_tab_size(this.tabSize, this.hardTabs); } catch {}
    cx.notify();
  }

  consumeHeaderCmd(cx) {
    const cmd = shared(EDITOR_CMD_KEY);
    if (!cmd || cmd.seq === this.lastCmdSeq) return;
    if (!this.tabId) this.tabId = this.resolveTabId();
    if (cmd.target !== this.tabId) return;
    this.lastCmdSeq = cmd.seq;

    switch (cmd.action) {
      case "save": this.save(cx, false); break;
      case "force-save": this.save(cx, true); break;
      case "revert": this.revert(cx); break;
      case "reload": this.load(cx, false); break;
      case "toggle-wrap": this.toggleWrap(cx); break;
      case "json-pretty": this.formatJson(true, cx); break;
      case "json-compact": this.formatJson(false, cx); break;
      case "preview-on": this.setPreview(true, cx); break;
      case "preview-off": this.setPreview(false, cx); break;
      case "toggle-diff": this.toggleDiff(cx); break;
      case "open-idea": this.openExternallyInIdea(cx); break;
    }
  }

  openExternallyInIdea(cx) {
    if (!this.path) return;
    const line = this.cursor?.line || 1;
    cx.spawn(async () => {
      try {
        await openInIdea(this.path, line, this.on);
      } catch (e) {
        notify({ title: "Open in IDEA failed", body: String(e?.message ?? e), level: "error", timeout: 4500 });
      }
    });
  }

  handleKeyDown(e, cx) {
    const key = (e?.key ?? "").toLowerCase();
    const mod = Boolean(e?.modifiers?.control || e?.modifiers?.platform);
    if (mod && key === "s") {
      cx.stop_propagation();
      this.save(cx, false);
    }
  }

  handleKeyUp(e, cx) {
    if (this.preview || !this.editor || this.closed) return;
    const key = (e?.key ?? "").toLowerCase();
    const mods = e?.modifiers ?? {};
    const shift = Boolean(mods.shift);
    const ctrl = Boolean(mods.control);
    const alt = Boolean(mods.alt);
    const platform = Boolean(mods.platform);

    const isSmartHome = key === "home" || (platform && !ctrl && !alt && key === "left");
    const isPlainLeft = !ctrl && !alt && !platform && (key === "left" || key === "arrowleft");
    const isPlainRight = !ctrl && !alt && !platform && (key === "right" || key === "arrowright");
    const isNav = isSmartHome || isPlainLeft || isPlainRight || key.startsWith("arrow") || key === "up" || key === "down" || key === "pageup" || key === "pagedown" || key === "end";
    if (!isNav) return;

    const prevSel = this.savedSel ? { ...this.savedSel } : null;
    try {
      const val = this.editor.value();
      let curSel = this.editor.selected_range();
      if (!curSel) return;

      let nextSel = null;
      if (isSmartHome) {
        nextSel = computeSmartHome(val, curSel, prevSel, shift);
      } else if (isPlainLeft) {
        nextSel = computeSmartIndentStep(val, curSel, prevSel, "left", this.tabSize, shift);
      } else if (isPlainRight) {
        nextSel = computeSmartIndentStep(val, curSel, prevSel, "right", this.tabSize, shift);
      }

      if (nextSel) {
        this.editor.set_selected_range(nextSel);
        curSel = nextSel;
      }
      this.savedSel = { start: curSel.start ?? 0, end: curSel.end ?? 0 };
      this.cursor = lineColAt(val, this.savedSel.start);
      this.anchorLine = this.cursor.line;
      this.scrollY = Math.max(0, (this.anchorLine - 1) * this.lineHeightPx());
      this.persistViewState(false);
      cx.notify();
    } catch {}
  }

  renderGitDiffView(t, s) {
    const mono = s.font_family ?? "JetBrains Mono";
    const fontSize = Math.max(11.5, (s.font_size ?? 14) - 1.5);
    const diff = this.gitDiff;
    const isUntracked = diff?.status === "untracked";
    const rows = isUntracked
      ? (this.editor?.value() ?? this.savedText ?? "").split("\n").map((line, i) => ({
          kind: "+", oldLine: null, newLine: i + 1, text: line,
        }))
      : (diff?.rows ?? []);

    return v_flex()
      .id("ed-git-diff")
      .flex_1()
      .min_h(0)
      .w_full()
      .overflow_y_scroll()
      .bg(t.background)
      .py(6)
      .when(!rows.length, el => el.child(
        div().p(16).text_size(12.5).text_color(t.dim).child("No uncommitted Git changes in this file")
      ))
      .children(rows.map((row, i) => {
        if (row.kind === "hunk") {
          return div().id(`ed-dh-${i}`).w_full().flex_none().px(14).py(3).my(2)
            .bg(t.raised).font_family(mono).text_size(11).text_color(t.dim).child(row.text);
        }
        const isAdd = row.kind === "+";
        const isDel = row.kind === "-";
        const gutterBg = isAdd ? (t.ansi2 + "2c") : isDel ? (t.ansi1 + "2c") : t.chrome;
        const gutterBar = isAdd ? t.ansi2 : isDel ? t.ansi1 : "#00000000";
        const numColor = isAdd ? t.ansi2 : isDel ? t.ansi1 : t.dim;
        const rowBg = isAdd ? (t.ansi2 + "18") : isDel ? (t.ansi1 + "1c") : "transparent";
        const sign = isAdd ? "+" : isDel ? "−" : " ";
        const textColor = isAdd || isDel ? t.foreground : t.muted;
        const targetLine = row.newLine ?? row.oldLine ?? 1;

        return h_flex()
          .id(`ed-dr-${i}`)
          .w_full()
          .min_h(21)
          .flex_none()
          .items_stretch()
          .cursor_pointer()
          .when(rowBg !== "transparent", e => e.bg(rowBg))
          .hover(st => st.bg(t.hover))
          .tooltip(`Click to edit at line ${targetLine}`)
          .on_click((_e, cx2) => this.jumpToLineFromDiff(targetLine, cx2))
          // Colored line-number gutter (green for added, red for deleted)
          .child(
            h_flex()
              .flex_none()
              .pl(8)
              .pr(6)
              .gap(6)
              .items_center()
              .bg(gutterBg)
              .border_l(2)
              .border_color(gutterBar)
              .child(div().w(36).flex_none().text_right().font_family(mono).text_size(11).text_color(numColor)
                .child(row.oldLine != null ? String(row.oldLine) : ""))
              .child(div().w(36).flex_none().text_right().font_family(mono).text_size(11).text_color(numColor)
                .child(row.newLine != null ? String(row.newLine) : ""))
              .child(div().w(12).flex_none().text_center().font_family(mono).text_size(12).font_semibold().text_color(numColor).child(sign))
          )
          // Full line content with tinted background
          .child(
            div().flex_1().min_w(0).pl(10).pr(12).overflow_hidden().whitespace_nowrap()
              .font_family(mono).text_size(fontSize).line_height("21px")
              .text_color(textColor).child(row.text || " ")
          );
      }));
  }

  render() {
    const t = theme();
    const s = settings();
    const hasGitDiff = Boolean(this.gitDiff && (this.gitDiff.add > 0 || this.gitDiff.del > 0 || this.gitDiff.status === "untracked"));

    return v_flex()
      .id("studio-editor-root")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .on_key_down((e, cx2) => this.handleKeyDown(e, cx2))
      .on_key_up((e, cx2) => this.handleKeyUp(e, cx2))
      // Editor, Git Diff, or Markdown GFM Preview surface
      .when(Boolean(this.error), el => el.child(v_flex().flex_1().min_h(0).items_center().justify_center().p(20).gap(8)
        .child(div().text_size(13).font_medium().text_color(t.ansi1).child(this.error))
        .child(div().text_size(11.5).text_color(t.dim).child(this.path))))
      .when(!this.error && this.diffMode, el => el.child(this.renderGitDiffView(t, s)))
      .when(!this.error && !this.diffMode && this.preview && this.lang.syntaxId === "markdown", el => el.child(
        v_flex()
          .id("ed-md-preview")
          .flex_1()
          .min_h(0)
          .w_full()
          .items_center()
          .overflow_y_scroll()
          .when(Boolean(this.previewScroll), e => e.track_scroll(this.previewScroll))
          .on_scroll_wheel(() => {
            this.capturePreviewScroll();
            this.persistViewState(false);
          })
          .px(28)
          .py(20)
          .gap(10)
          .bg(t.background)
          .children((this.previewBlocks.length ? this.previewBlocks : ["*(empty document)*"]).map((blk, i) =>
            div().id(`ed-md-blk-${i}`).w(780).max_w_full().flex_none()
              .child(TextView.markdown(`ed-md-v-${i}`, blk).selectable(true).scrollable(false))
          ))
      ))
      .when(!this.error && !this.diffMode && !this.preview && Boolean(this.editor), el => {
        const fontSize = s.font_size ?? 14;
        const digits = Math.max(3, String(Math.max(1, this.lineCount)).length);
        const extraDigits = Math.max(0, digits - 3);
        const nativeGutterW = Math.round(49 * (fontSize / 14) + extraDigits * (fontSize * 0.6));
        const padLeftGutter = 10;
        const padTextLeft = 8;
        const visualGutterW = padLeftGutter + nativeGutterW - padTextLeft;
        return el.child(
          v_flex()
            .id("ed-surface")
            .flex_1()
            .min_h(0)
            .w_full()
            .bg(t.background)
            .on_size_change((size) => {
              const zoom = settings().zoom || 1;
              if (size?.height > 0) this.viewportH = size.height / zoom;
            })
            .on_scroll_wheel((e) => {
              const dy = Number(e?.delta?.y ?? 0);
              if (!dy) return;
              const lh = this.lineHeightPx();
              const maxScroll = Math.max(0, (this.lineCount - 1) * lh);
              this.scrollY = Math.max(0, Math.min(maxScroll, (this.scrollY || 0) - dy));
              this.anchorLine = Math.max(1, Math.min(this.lineCount, Math.round(this.scrollY / lh) + 1));
              this.persistViewState(false);
            })
            .on_mouse_down("left", (_e, cx2) => {
              cx2.spawn(async cx3 => {
                await cx3.sleep(25);
                if (this.closed || !this.editor) return;
                this.captureSelection();
                this.persistViewState(false);
                cx3.notify();
              });
            })
            // Top padding strip (keeps gutter continuous to the header border)
            .child(
              h_flex().h(8).w_full().flex_none()
                .child(div().w(visualGutterW).h_full().flex_none().bg(t.chrome))
                .child(div().flex_1().h_full().bg(t.background))
            )
            // Editor row: seamless inner left gutter pad + native Editor + gutter-tail mask for text left gap
            .child(
              h_flex().flex_1().min_h(0).w_full().relative()
                .child(div().w(padLeftGutter).h_full().flex_none().bg(t.chrome))
                .child(
                  Editor.new(this.editor)
                    .font_family(s.font_family ?? "JetBrains Mono")
                    .text_size(fontSize)
                    .pr(12)
                    .flex_1()
                    .min_h(0)
                )
                .child(
                  div()
                    .absolute()
                    .top(0)
                    .bottom(0)
                    .left(visualGutterW)
                    .w(padTextLeft)
                    .bg(t.background)
                )
            )
            // Bottom padding strip (keeps gutter continuous to the status bar)
            .child(
              h_flex().h(8).w_full().flex_none()
                .child(div().w(visualGutterW).h_full().flex_none().bg(t.chrome))
                .child(div().flex_1().h_full().bg(t.background))
            )
        );
      })
      // Bottom status bar
      .child(h_flex().h(24).flex_none().px(12).gap(12).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().text_color(this.dirty ? t.ansi3 : this.statusNote === "Saved" ? t.ansi2 : t.dim)
          .child(this.loading ? "Loading…" : this.statusNote || (this.dirty ? "Modified · Ctrl+S to save" : "Saved")))
        .when(hasGitDiff, el => el.child(
          h_flex().id("ed-git-stat").px(6).h(17).gap(5).items_center().rounded(4).cursor_pointer()
            .when(this.diffMode, e => e.bg(t.selected).border(1).border_color(t.border))
            .when(!this.diffMode, e => e.hover(st => st.bg(t.hover)))
            .tooltip(this.diffMode ? "Back to editor" : "Show Git diff for this file")
            .on_mouse_down("left", stop)
            .on_click((_e, cx2) => this.toggleDiff(cx2))
            .when(this.gitDiff?.status === "untracked", e => e.child(div().text_color(t.ansi2).child("Untracked")))
            .when(this.gitDiff?.status !== "untracked" && this.gitDiff?.add > 0, e => e.child(div().text_color(t.ansi2).child(`+${this.gitDiff.add}`)))
            .when(this.gitDiff?.status !== "untracked" && this.gitDiff?.del > 0, e => e.child(div().text_color(t.ansi1).child(`−${this.gitDiff.del}`)))
        ))
        .child(div().flex_1())
        .when(!this.preview, el => el.child(div().child(`Ln ${this.cursor.line}, Col ${this.cursor.col}`)))
        .child(div().child(`${this.lineCount} lines`))
        .child(div().id("ed-tabsize").cursor_pointer().hover(st => st.text_color(t.foreground))
          .tooltip("Click to switch 2 / 4 spaces")
          .on_mouse_down("left", stop)
          .on_click((_e, cx2) => this.cycleTabSize(cx2))
          .child(this.hardTabs ? `Tabs: ${this.tabSize}` : `Spaces: ${this.tabSize}`))
        .child(div().id("ed-wrap-status").cursor_pointer().hover(st => st.text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_click((_e, cx2) => this.toggleWrap(cx2))
          .child(this.softWrap ? "Wrap: On" : "Wrap: Off"))
        .child(div().px(6).h(16).flex().items_center().rounded(4).bg(t.raised).text_color(t.muted).text_size(10.5).child(this.lang.label)));
  }
}
