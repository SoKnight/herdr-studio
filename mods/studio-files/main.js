// Lazy file browser for Herdr Studio that opens files directly in studio-editor tabs
import { View, div, svg } from "gpui-kit";
import { ScrollHandle, h_flex, v_flex } from "gpui-base";
import { checking, exec, focused, panes, props, run, setShared, settings, shared, spaces, theme, watchFolder, window } from "herdr";

const EDITOR_TABS_KEY = "studio.editor.tabs";
const EDITOR_META_KEY = "studio.editor.meta";
const FILES_TREE_STORAGE = "studio_files.tree_state";
const FILES_SPACE_CWD_STORAGE = "studio_files.space_cwd";
const MAX_SAVED_ROOTS = 30;
const ROW_STRIDE_PX = 26;
const PER_FOLDER = 500;
const TOTAL = 5000;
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

function readTreeState(rootKey) {
  if (!rootKey) return null;
  return readJsonStorage(FILES_TREE_STORAGE)[rootKey] ?? null;
}

function writeTreeState(rootKey, patch) {
  if (!rootKey) return;
  try {
    const all = readJsonStorage(FILES_TREE_STORAGE);
    const cur = all[rootKey] ?? {};
    all[rootKey] = { ...cur, ...patch, ts: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_SAVED_ROOTS) {
      keys.sort((a, b) => (all[b]?.ts ?? 0) - (all[a]?.ts ?? 0));
      for (const k of keys.slice(MAX_SAVED_ROOTS)) delete all[k];
    }
    localStorage.setItem(FILES_TREE_STORAGE, JSON.stringify(all));
  } catch {}
}

function readSpaceCwd(spaceId) {
  if (!spaceId) return null;
  return readJsonStorage(FILES_SPACE_CWD_STORAGE)[spaceId] ?? null;
}

function writeSpaceCwd(spaceId, cwd, on) {
  if (!spaceId || !cwd) return;
  try {
    const all = readJsonStorage(FILES_SPACE_CWD_STORAGE);
    if (all[spaceId]?.cwd === cwd && (all[spaceId]?.on ?? null) === (on ?? null)) return;
    all[spaceId] = { cwd, on: on ?? null };
    localStorage.setItem(FILES_SPACE_CWD_STORAGE, JSON.stringify(all));
  } catch {}
}

const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const basename = p => String(p ?? "").split(/[\\/]/).pop() || String(p ?? "");
const rootKeyOf = (cwd, on) => (cwd ? `${on ?? ""}::${cwd}` : "");

function location() {
  const space = spaces().find(s => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : (space?.machine ?? null);
  const liveCwd = pane?.cwd || f?.cwd || null;
  if (liveCwd && space?.id) writeSpaceCwd(space.id, liveCwd, on);
  const savedSpace = !liveCwd && space?.id ? readSpaceCwd(space.id) : null;
  const cwd = liveCwd || savedSpace?.cwd || space?.folder || null;
  const effOn = liveCwd ? on : (savedSpace?.on ?? on);
  return { cwd, on: effOn, space: space?.id };
}

const locKey = () => JSON.stringify(location());

function openFileInEditor(fullPath, on) {
  const space = spaces().find(s => s.active);
  if (!space || !fullPath) return;

  const meta = shared(EDITOR_META_KEY) ?? {};
  const byMeta = space.tabs.find(t => {
    const m = meta[t.id];
    return m && m.path === fullPath && (m.on ?? null) === (on ?? null);
  });
  if (byMeta) {
    run("tab.select", { id: byMeta.id });
    return;
  }

  const existingIds = new Set(space.tabs.map(t => t.id));
  const key = `${on ?? ""}::${fullPath}`;
  const all = { ...(shared(EDITOR_TABS_KEY) ?? {}) };
  const map = { ...(all[space.id] ?? {}) };

  for (const [k, tid] of Object.entries(map)) {
    if (!existingIds.has(tid)) delete map[k];
  }

  if (map[key] && existingIds.has(map[key])) {
    all[space.id] = map;
    setShared(EDITOR_TABS_KEY, all);
    run("tab.select", { id: map[key] });
    return;
  }

  const before = new Set(space.tabs.map(t => t.id));
  run("tab.new", {
    space: space.id,
    name: basename(fullPath),
    mod: "studio-editor",
    props: { path: fullPath, on: on ?? null, space: space.id },
  });

  const afterSpace = spaces().find(s => s.id === space.id);
  const created = afterSpace?.tabs.find(t => !before.has(t.id))?.id ?? null;
  if (created) {
    map[key] = created;
    all[space.id] = map;
    setShared(EDITOR_TABS_KEY, all);
  }
}

const JVM_SRC_RE = /(?:^|\/)src\/[^/]+\/(?:java|kotlin|groovy|scala)(?:\/|$)/;
const isInsideJvmSource = relPath => JVM_SRC_RE.test(String(relPath ?? ""));

async function listDirectory(path, on, compactPackages = false) {
  const script = compactPackages
    ? [
        'n=0',
        'for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
        '  [ -e "$p" ] || [ -L "$p" ] || continue',
        '  name=${p##*/}; [ "$name" = .git ] && continue',
        '  if [ -d "$p" ]; then',
        '    cur="$p"; rel="$name"; depth=0',
        '    while [ "$depth" -lt 16 ]; do',
        '      cnt=0; only=""; only_dir=0',
        '      for c in "$cur"/* "$cur"/.[!.]* "$cur"/..?*; do',
        '        [ -e "$c" ] || [ -L "$c" ] || continue',
        '        cn=${c##*/}; [ "$cn" = .git ] && continue',
        '        cnt=$((cnt+1))',
        '        if [ "$cnt" -gt 1 ]; then break; fi',
        '        only="$c"; [ -d "$c" ] && only_dir=1',
        '      done',
        '      if [ "$cnt" -eq 1 ] && [ "$only_dir" -eq 1 ]; then',
        '        cur="$only"; rel="$rel/${only##*/}"; depth=$((depth+1))',
        '      else',
        '        break',
        '      fi',
        '    done',
        '    printf "p\\0%s\\0" "$rel"',
        '  else',
        '    printf "f\\0%s\\0" "$name"',
        '  fi',
        '  n=$((n+1)); [ "$n" -gt 500 ] && break',
        'done',
        'test -d "$1"',
      ].join("\n")
    : 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "files", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const kind = fields[i];
    const relName = fields[i + 1];
    const isPackage = kind === "p";
    out.push({
      name: isPackage ? relName.replaceAll("/", ".") : relName,
      relName,
      dir: kind === "d" || isPackage,
      isPackage,
    });
  }
  return out;
}

export default class StudioFiles extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map();
    this.folders = new Set();
    this.pending = new Set();
    this.marks = {};
    this.context = null;
    this.root = null;
    this.on = null;
    this.error = null;
    this.limited = false;
    this.loading = false;
    this.closed = false;
    this.lastScrollSaveAt = 0;
    this.pendingScrollIndex = null;
    this.scroll = ScrollHandle.new();

    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(1500, cx2 => this.refreshIfDue(cx2));
  }

  currentScrollIndex() {
    try {
      const y = this.scroll?.offset()?.y ?? 0;
      return Math.max(0, Math.floor(y / ROW_STRIDE_PX));
    } catch {
      return 0;
    }
  }

  persistTreeState(includeScroll = true) {
    if (checking() || !this.root) return;
    const rk = rootKeyOf(this.root, this.on);
    const patch = { folders: [...this.folders] };
    if (includeScroll) patch.scrollIndex = this.currentScrollIndex();
    writeTreeState(rk, patch);
  }

  persistScrollDebounced() {
    if (checking() || !this.root) return;
    const now = Date.now();
    if (now - this.lastScrollSaveAt < 250) return;
    this.lastScrollSaveAt = now;
    writeTreeState(rootKeyOf(this.root, this.on), { scrollIndex: this.currentScrollIndex() });
  }

  close() {
    this.closed = true;
    this.persistTreeState(true);
    try { this.context?.watch?.pending?.cancel(); } catch {}
    try { this.scroll?.release(); } catch {}
    this.scroll = null;
  }

  current(context) {
    return !this.closed && this.context === context && locKey() === context.key;
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false;
    const context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context || this.closed) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) {
      this.refresh(cx, false);
    }
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    try { context.watch?.pending?.cancel(); } catch {}
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx2 => {
      try {
        while (this.context === context && context.watch === watch && !this.closed) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths?.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx2);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const fullDir = path ? under(root, path) : root;
    const compactPackages = isInsideJvmSource(path) || isInsideJvmSource(fullDir);
    const entries = await listDirectory(fullDir, on, compactPackages);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const sorted = entries
      .slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    this.entries.set(path, sorted);
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx, force = false) {
    if (checking() || this.closed) return;
    const { cwd, on } = location();
    const next = locKey();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.persistTreeState(true);
        this.saved.set(this.context.key, { folders: new Set(this.folders) });
        try { this.context.watch?.pending?.cancel(); } catch {}
      }
      const rk = rootKeyOf(cwd, on);
      const persisted = readTreeState(rk);
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0, pollAt: 0, watchAt: 0, catchUp: false };
      this.root = cwd;
      this.on = on;
      this.entries = new Map();
      const restoredFolders = saved?.folders ?? (Array.isArray(persisted?.folders) ? persisted.folders : []);
      this.folders = new Set(restoredFolders);
      this.pendingScrollIndex = Number(persisted?.scrollIndex) > 0 ? Number(persisted.scrollIndex) : null;
      this.pending = new Set();
      this.marks = {};
      this.error = null;
      this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading && !force) return;
    context.catchUp = false;
    context.pollAt = now + 10000;
    context.watchAt = now + 400;
    this.loading = true;
    this.limited = false;

    cx.spawn(async cx2 => {
      try {
        this.watch(cwd, context, cx2);
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        if (top?.code === 0) {
          const gitRoot = top.stdout.trim();
          const st = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: gitRoot, on }).catch(() => null);
          if (!this.current(context)) return;
          if (st?.code === 0) {
            for (const entry of st.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
              const xy = entry.slice(0, 2);
              marks[under(gitRoot, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
            }
          }
        }
        if (!this.current(context)) return;
        context.dirtyAt = 0;
        this.marks = marks;
        this.error = null;
      } catch (e) {
        if (this.current(context)) this.error = String(e?.message ?? e);
      } finally {
        if (this.context === context) this.loading = false;
        const targetIdx = this.pendingScrollIndex;
        if (targetIdx !== null && this.context === context) {
          this.pendingScrollIndex = null;
          cx2.spawn(async cx3 => {
            await cx3.sleep(35);
            if (this.closed || this.context !== context || !this.scroll) return;
            try { this.scroll.scroll_to_item(targetIdx); } catch {}
          });
        }
        cx2.notify();
      }
    });
    if (force) cx.notify();
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) {
        if (folder === path || folder.startsWith(path + "/")) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx2 => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e?.message ?? e); }
          finally {
            if (this.context === context) this.pending.delete(path);
            cx2.notify();
          }
        });
      }
    }
    this.persistTreeState(true);
    cx.notify();
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const seg = entry.relName ?? entry.name;
      const rel = prefix ? `${prefix}/${seg}` : seg;
      const fullPath = under(this.root, rel);
      const open = this.folders.has(rel);
      const mark = this.marks[fullPath];
      const iconName = entry.isPackage ? "package" : entry.dir ? "folder" : "file";
      const iconColor = entry.isPackage ? t.ansi4 : entry.dir ? t.accent : t.muted;
      out.push(
        h_flex()
          .id(`sfile-${rel}`)
          .h(25)
          .flex_none()
          .pl(8 + depth * 15)
          .pr(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .hover(s => s.bg(t.hover))
          .tooltip(entry.dir ? rel : `Open ${rel} in editor tab`)
          .on_click((_e, cx) => {
            if (entry.dir) this.toggle(rel, cx);
            else {
              this.persistTreeState(true);
              openFileInEditor(fullPath, this.on);
            }
          })
          .child(entry.dir
            ? svg(`mods/studio-files/icons/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)
            : div().w(12).flex_none())
          .child(svg(`mods/studio-files/icons/${iconName}.svg`).size(13.5).flex_none().text_color(iconColor))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(entry.name))
          .when(Boolean(mark), el => el.child(div().text_size(10.5).font_semibold()
            .text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.ansi4)
            .child(mark)))
      );
      if (entry.dir && open) this.rows(rel, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (!checking()) {
      if (locKey() !== this.context?.key) this.refresh(cx, false);
      else this.refreshIfDue(cx);
    }
    const t = theme();
    const bare = props()?.bare === true;
    const rootName = this.root ? basename(this.root) : "";

    return v_flex()
      .id("studio-files")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(12).gap(6).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11.5).text_color(t.dim).child(rootName))
        .child(h_flex().id("sfiles-refresh").size(22).flex_none().items_center().justify_center().rounded(5)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .tooltip("Refresh").on_mouse_down("left", stop).on_click((_e, cx2) => this.refresh(cx2, true))
          .child(svg("mods/studio-files/icons/refresh.svg").size(13))))
      .child(v_flex().id("sfiles-tree").flex_1().min_h(0).overflow_y_scroll().p(6).gap(1)
        .when(Boolean(this.scroll), el => el.track_scroll(this.scroll))
        .on_scroll_wheel(() => this.persistScrollDebounced())
        .children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(
          div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))
        ))
        .when(this.limited, el => el.child(
          div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")
        )));
  }
}
