import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { closeOverlay, exec, notify, openOverlay, props, readTextFile, settings } from "herdr";

const stop = (_e, cx) => cx.stop_propagation();
const monoFont = () => settings().font_family ?? "JetBrains Mono";
const escHtml = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function copyTextToClipboard(text, title = "Copied", machine = null, _cx = null) {
  const payload = String(text ?? "");
  const runCopy = () => exec("sh", [
    "-c",
    'if command -v wl-copy >/dev/null 2>&1; then printf "%s" "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf "%s" "$1" | xclip -selection clipboard; elif command -v pbcopy >/dev/null 2>&1; then printf "%s" "$1" | pbcopy; else exit 1; fi',
    "_",
    payload,
  ], { on: machine ?? null, timeout: 4000 });

  runCopy().then(res => {
    if (res.code === 0) {
      const preview = payload.split("\n")[0].slice(0, 72);
      notify({ title, body: preview || "Copied to clipboard", level: "info" });
    } else {
      notify({ title: "Clipboard unavailable", body: "wl-copy / xclip not found", level: "warning" });
    }
  }).catch(e => {
    notify({ title: "Copy failed", body: String(e?.message ?? e), level: "error" });
  });
}

export function openFileJumpOverlay(ref, issue, repo, machine) {
  if (!ref?.path) return;
  openOverlay({
    mod: "studio-runner",
    kind: "dialog",
    width: 0.74,
    height: 0.76,
    props: {
      fileJump: {
        path: ref.path,
        displayPath: ref.displayPath || ref.path,
        line: Number(ref.line) || 1,
        column: ref.column ? Number(ref.column) : null,
        message: issue?.title || "",
        detail: issue?.detail || "",
        severity: issue?.severity || "error",
        kind: issue?.kind || "",
        repo: repo || null,
        machine: machine ?? null,
      },
    },
  });
}

export function loadFileJump(view, cx) {
  const fj = view.fileJump;
  if (!fj?.path) return;
  view.jumpData = { loading: true, lines: [], startLine: 1, targetIdx: -1, error: null };
  cx.spawn(async cx => {
    try {
      const text = await readTextFile(fj.path, { on: fj.machine ?? null });
      if (view.closed) return;
      if (text === null) {
        view.jumpData = { loading: false, lines: [], startLine: 1, targetIdx: -1, error: `File not found: ${fj.path}` };
        cx.notify();
        return;
      }
      if (text.includes("\0")) {
        view.jumpData = { loading: false, lines: [], startLine: 1, targetIdx: -1, error: "Binary file cannot be previewed." };
        cx.notify();
        return;
      }
      const allLines = text.split("\n");
      const lineNum = Math.max(1, Math.min(allLines.length, Number(fj.line) || 1));
      let startLine = 1;
      let slice = allLines;
      if (allLines.length > 600) {
        startLine = Math.max(1, lineNum - 150);
        const endLine = Math.min(allLines.length, lineNum + 150);
        slice = allLines.slice(startLine - 1, endLine);
      }
      const targetIdx = lineNum - startLine;
      view.jumpData = { loading: false, lines: slice, startLine, targetIdx, error: null };
      if (targetIdx >= 0) {
        view.jumpScroll.scroll_to_item(Math.max(0, targetIdx - 7));
      }
    } catch (e) {
      if (view.closed) return;
      view.jumpData = { loading: false, lines: [], startLine: 1, targetIdx: -1, error: String(e?.message ?? e) };
    }
    cx.notify();
  });
}

function copyReference(fj, cx) {
  const refText = `${fj.path}:${fj.line}${fj.column ? `:${fj.column}` : ""}`;
  copyTextToClipboard(refText, "Copied reference", fj.machine ?? null, cx);
}

function openInExternalEditor(fj, cx) {
  const line = Number(fj.line) || 1;
  const col = Number(fj.column) || 1;
  cx.spawn(async () => {
    try {
      const script = [
        'for c in idea-ultimate idea "$HOME/.local/share/JetBrains/Toolbox/scripts/idea"; do',
        '  if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then nohup "$c" --line "$2" "$1" >/dev/null 2>&1 & echo "IntelliJ IDEA"; exit 0; fi',
        "done",
        'if command -v code >/dev/null 2>&1; then nohup code -g "$1:$2:$3" >/dev/null 2>&1 & echo "VS Code"; exit 0; fi',
        'if command -v cursor >/dev/null 2>&1; then nohup cursor -g "$1:$2:$3" >/dev/null 2>&1 & echo "Cursor"; exit 0; fi',
        'if command -v zed >/dev/null 2>&1; then nohup zed "$1:$2:$3" >/dev/null 2>&1 & echo "Zed"; exit 0; fi',
        'if command -v xdg-open >/dev/null 2>&1; then nohup xdg-open "$1" >/dev/null 2>&1 & echo "System handler"; exit 0; fi',
        "exit 1",
      ].join("\n");
      const res = await exec("sh", ["-c", script, "_", fj.path, String(line), String(col)], { on: fj.machine ?? null, timeout: 5000 });
      if (res.code === 0) {
        const ed = (res.stdout || "").trim() || "Editor";
        notify({ title: `Opened in ${ed}`, body: `${fj.displayPath}:${line}`, level: "info" });
      } else {
        notify({ title: "No GUI editor found", body: "Installed JetBrains/VS Code/Zed CLI not detected in PATH.", level: "warning" });
      }
    } catch (e) {
      notify({ title: "Open failed", body: String(e?.message ?? e), level: "error" });
    }
  });
}

export function renderFileJumpDialog(view, t, cx) {
  const fj = view.fileJump;
  const data = view.jumpData ?? { loading: true, lines: [], startLine: 1, targetIdx: -1, error: null };
  const sevColor = fj.severity === "warning" ? t.ansi3 : t.ansi1;
  const locSuffix = `:${fj.line}${fj.column ? `:${fj.column}` : ""}`;
  const closeSelf = () => {
    const ov = props()?.overlay;
    if (ov) closeOverlay(ov);
  };

  const actionPill = (id, label, color, onClick) => h_flex().id(id).h(24).px(9).flex_none().items_center()
    .rounded(6).cursor_pointer().bg(t.raised).border(1).border_color(color ? color + "48" : t.border)
    .text_size(11).font_medium().text_color(color || t.foreground)
    .hover(s => s.bg(t.hover).border_color(color || t.accent))
    .on_mouse_down("left", stop)
    .on_click(onClick)
    .child(label);

  const codeRows = [];
  for (let idx = 0; idx < data.lines.length; idx++) {
    const lineNum = data.startLine + idx;
    const isTarget = lineNum === fj.line;
    const rawLine = data.lines[idx] ?? "";
    codeRows.push(
      h_flex().id(`fj-ln-${lineNum}`).w_full().min_h(20).flex_none().items_center().gap(10).pr(12)
        .border_l(3)
        .when(isTarget, el => el.bg(sevColor + "20").border_color(sevColor))
        .when(!isTarget, el => el.border_color("#00000000"))
        .child(div().w(46).flex_none().text_right().font_family(monoFont()).text_size(11)
          .when(isTarget, el => el.font_semibold().text_color(sevColor))
          .when(!isTarget, el => el.text_color(t.dim))
          .child(String(lineNum)))
        .child(div().flex_1().min_w(0).font_family(monoFont()).text_size(12)
          .text_color(isTarget ? t.foreground : t.muted)
          .child(TextView.html(`fj-txt-${lineNum}`, `<span>${escHtml(rawLine || " ")}</span>`).selectable(true)))
    );
    if (isTarget && fj.message) {
      const col = Number(fj.column) || 0;
      const caret = col > 1 ? `${" ".repeat(Math.min(col - 1, 96))}^ ${fj.message}` : fj.message;
      const firstDetail = fj.detail ? fj.detail.split("\n")[0] : "";
      codeRows.push(
        h_flex().id("fj-inline-diag").w_full().flex_none().py(5).pr(12).gap(10)
          .bg(sevColor + "14").border_l(3).border_color(sevColor)
          .child(div().w(46).flex_none().text_right().font_family(monoFont()).text_size(10.5)
            .font_semibold().text_color(sevColor).child(fj.severity === "warning" ? "WARN" : "ERR"))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().font_family(monoFont()).text_size(11.5).font_medium().text_color(sevColor).child(caret))
            .when(Boolean(firstDetail), el => el.child(div().font_family(monoFont()).text_size(11).text_color(t.muted).child(firstDetail))))
      );
    }
  }

  return v_flex().id("runner-file-jump").size_full().min_h(0).rounded(10).overflow_hidden()
    .bg(t.background).border(1).border_color(t.border).text_color(t.foreground)
    .child(h_flex().w_full().h(42).px(12).gap(8).flex_none().items_center().justify_between()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).gap(7).items_center()
        .child(svg("mods/files/file.svg").size(14).flex_none().text_color(t.accent))
        .child(div().min_w(0).truncate().font_family(monoFont()).text_size(12).font_medium().text_color(t.foreground).child(fj.displayPath))
        .child(div().px(6).h(19).flex().items_center().flex_none().rounded(5)
          .bg(sevColor + "22").border(1).border_color(sevColor + "48")
          .font_family(monoFont()).text_size(11).font_medium().text_color(sevColor).child(locSuffix)))
      .child(h_flex().gap(6).flex_none().items_center()
        .child(actionPill("fj-copy", "Copy ref", null, () => copyReference(fj, cx)))
        .child(actionPill("fj-open", "Open in Editor", t.accent, () => openInExternalEditor(fj, cx)))
        .child(div().id("fj-close").size(24).flex_none().flex().items_center().justify_center()
          .rounded(6).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .accessibility_label("Close").on_mouse_down("left", stop).on_click(closeSelf)
          .child(svg("mods/studio-runner/icons/close.svg").size(13)))))
    .when(Boolean(fj.message), el => el.child(h_flex().w_full().flex_none().px(12).py(7).gap(8).items_center()
      .bg(sevColor + "12").border_b(1).border_color(sevColor + "33")
      .child(div().px(5).h(18).flex().items_center().flex_none().rounded(4).bg(sevColor + "24")
        .text_size(10).font_semibold().text_color(sevColor).child((fj.kind || fj.severity || "ERROR").toUpperCase()))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(fj.message))))
    .when(data.loading, el => el.child(v_flex().flex_1().items_center().justify_center().text_size(12).text_color(t.dim)
      .child("Loading source file…")))
    .when(!data.loading && Boolean(data.error), el => el.child(v_flex().flex_1().items_center().justify_center().px(20).gap(6)
      .child(div().text_size(12.5).font_medium().text_color(t.ansi1).child(data.error))
      .child(div().font_family(monoFont()).text_size(11).text_color(t.dim).child(`${fj.path}:${fj.line}`))))
    .when(!data.loading && !data.error, el => el.child(div().relative().flex_1().w_full().min_h(0)
      .child(v_flex().id("fj-code-scroll").absolute().inset_0().py(8).pr(10)
        .overflow_y_scrollbar().mode("hover").track_scroll(view.jumpScroll)
        .children(codeRows))));
}
