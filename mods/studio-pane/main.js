// Pane header for Herdr Studio: native sheet-pane behavior for terminals/mods,
// plus integrated filename, dirty dot, path, and action toolbar for studio-editor panes.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { home, panes, props, run, setShared, shared, spaces, theme } from "herdr";

const EDITOR_META_KEY = "studio.editor.meta";
const EDITOR_CMD_KEY = "studio.editor.cmd";
const stop = (_e, cx) => cx.stop_propagation();

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(t, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...t, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

function dispatchEditorCmd(tabId, action) {
  setShared(EDITOR_CMD_KEY, { target: tabId, action, seq: Date.now() + Math.random() });
  run("studio-editor.dispatch");
}

export default class StudioPane extends View {
  init() {
    this.hovered = false;
  }

  paneButton(t, id, iconName, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(14));
  }

  renderEditorHeader(p, all, pane, t) {
    const allMeta = shared(EDITOR_META_KEY) ?? {};
    let meta = allMeta[p.tab] ?? null;
    if (!meta) {
      const tabObj = spaces().flatMap(s => s.tabs).find(tb => tb.id === p.tab);
      if (tabObj?.name) {
        meta = Object.values(allMeta).find(m => m?.name === tabObj.name) ?? null;
      }
    }
    const fileName = meta?.name || p.name || "Editor";
    const dirPath = meta?.dir || "";
    const isJson = meta?.syntaxId === "json";
    const isMd = meta?.syntaxId === "markdown";
    const hasDiff = Boolean((meta?.gitAdd ?? 0) > 0 || (meta?.gitDel ?? 0) > 0 || meta?.gitStatus === "untracked");
    const diffOn = Boolean(meta?.diffMode);

    const toolBtn = (id, iconName, label, active, tip, action, accent = false) => h_flex()
      .id(id).h(21).px(label ? 7 : 5).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
      .text_size(11)
      .when(accent, el => el.bg(t.accent).text_color(t.accent_foreground).font_semibold().hover(st => st.opacity(0.9)))
      .when(!accent && active, el => el.bg(t.selected).text_color(t.foreground).border(1).border_color(t.border))
      .when(!accent && !active, el => el.text_color(t.muted).hover(st => st.bg(t.hover).text_color(t.foreground)))
      .tooltip(tip)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); dispatchEditorCmd(p.tab, action); })
      .when(Boolean(iconName), el => el.child(svg(`mods/studio-editor/icons/${iconName}.svg`).size(12)))
      .when(Boolean(label), el => el.child(label));

    return h_flex()
      .id(`ph-ed-${pane}`)
      .size_full()
      .px(12)
      .gap(7)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .text_size(12.5)
      .on_click(() => run("pane.focus", { pane }))
      .child(svg("mods/studio-editor/icons/file.svg").size(13.5).flex_none().text_color(t.accent))
      .child(div().flex_none().truncate().max_w(240).font_medium().text_color(t.foreground).child(fileName))
      .when(Boolean(meta?.dirty), el => el.child(div().size(7).flex_none().rounded(4).bg(t.ansi3).tooltip("Unsaved changes (Ctrl+S to save)")))
      .when(Boolean(dirPath), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dirPath)))
      .when(!dirPath, el => el.child(div().flex_1()))
      .when(Boolean(meta?.on), el => el.child(div().px(5).h(17).flex().items_center().rounded(4).bg(t.raised).border(1).border_color(t.border)
        .text_size(10.5).text_color(t.muted).child(meta.on)))
      .when(Boolean(meta?.externalChanged), el => el.child(h_flex().gap(4).flex_none().items_center()
        .child(div().px(5).h(19).flex().items_center().rounded(4).bg(t.ansi3 + "22").border(1).border_color(t.ansi3 + "66")
          .text_size(10.5).text_color(t.ansi3).child("Changed on disk"))
        .when(Boolean(meta?.saveConflict), e => e.child(toolBtn(`ed-fs-${pane}`, "save", "Force Save", false, "Overwrite external changes", "force-save", true)))))
      .when(hasDiff, el => el.child(
        h_flex().id(`ed-diff-${pane}`).h(21).px(7).gap(5).flex_none().items_center().rounded(5).cursor_pointer()
          .text_size(10.5)
          .when(diffOn, e => e.bg(t.selected).border(1).border_color(t.accent + "88").text_color(t.foreground).font_medium())
          .when(!diffOn, e => e.bg(t.raised).border(1).border_color(t.border).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
          .tooltip(diffOn ? "Return to code editor" : "Show Git diff for this file")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); dispatchEditorCmd(p.tab, "toggle-diff"); })
          .child("Diff")
          .when(meta?.gitStatus === "untracked", e => e.child(div().text_color(t.ansi2).child("new")))
          .when(meta?.gitStatus !== "untracked" && (meta?.gitAdd ?? 0) > 0, e => e.child(div().text_color(t.ansi2).child(`+${meta.gitAdd}`)))
          .when(meta?.gitStatus !== "untracked" && (meta?.gitDel ?? 0) > 0, e => e.child(div().text_color(t.ansi1).child(`−${meta.gitDel}`)))
      ))
      .when(isJson, el => el.child(h_flex().gap(3).flex_none().items_center()
        .child(toolBtn(`ed-jp-${pane}`, "", "Pretty", false, "Pretty-print JSON", "json-pretty"))
        .child(toolBtn(`ed-jc-${pane}`, "", "Minify", false, "Compact single-line JSON", "json-compact"))))
      .when(isMd, el => el.child(h_flex().h(21).p(1).gap(1).flex_none().items_center().rounded(5).bg(t.raised).border(1).border_color(t.border)
        .child(h_flex().id(`ed-md-txt-${pane}`).h(17).px(6).items_center().rounded(4).text_size(10.5).cursor_pointer()
          .when(!meta?.preview, e => e.bg(t.selected).text_color(t.foreground).font_medium())
          .when(Boolean(meta?.preview), e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); dispatchEditorCmd(p.tab, "preview-off"); })
          .child("Text"))
        .child(h_flex().id(`ed-md-prv-${pane}`).h(17).px(6).items_center().rounded(4).text_size(10.5).cursor_pointer()
          .when(Boolean(meta?.preview), e => e.bg(t.selected).text_color(t.accent).font_medium())
          .when(!meta?.preview, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); dispatchEditorCmd(p.tab, "preview-on"); })
          .child("Preview"))))
      .child(toolBtn(`ed-idea-${pane}`, "external", "IDEA", false, "Open in IntelliJ IDEA at current line", "open-idea"))
      .child(toolBtn(`ed-wrp-${pane}`, "wrap", "", Boolean(meta?.softWrap), `Soft wrap: ${meta?.softWrap ? "On" : "Off"}`, "toggle-wrap"))
      .child(toolBtn(`ed-rld-${pane}`, "refresh", "", false, "Reload from disk", "reload"));
  }

  render() {
    const pane = props()?.pane;
    if (!pane) return div();
    const all = panes();
    const p = all.find(o => o.pane === pane);
    if (!p) return div();

    const baseTheme = theme();
    if (p.mod === "studio-editor") {
      return this.renderEditorHeader(p, all, pane, baseTheme);
    }

    const background = p.program_background;
    const t = background ? programInk(baseTheme, background) : baseTheme;
    const st = p.status;
    const name = p.name || p.program?.name || p.title || "Terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.muted);

    return h_flex()
      .id(`ph-${pane}`)
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), el => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.paneButton(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.paneButton(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.paneButton(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.paneButton(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
