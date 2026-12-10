import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, nextCommand, props, run, settings, shared, theme } from "herdr";
import { agoText, cacheColor, clockStr, fmtDuration, fmtMinSec, fmtTokens, leftColor, paceInfo, pctWidth } from "./model.js";

const monoFont = () => settings().font_family ?? "JetBrains Mono";
const stop = (_e, cx) => cx.stop_propagation();

export default class StudioUsage extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.compact = localStorage.getItem("studio_usage.compact") === "true";
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "focus") this.handle.focus();
      }
    });
  }

  close() {
    this.closed = true;
  }

  toggleCompact(val, cx) {
    this.compact = val;
    localStorage.setItem("studio_usage.compact", String(val));
    cx.notify();
  }

  providerIcon(icon, tint, size, t) {
    return tint
      ? svg(icon).size(size).flex_none().text_color(t.foreground)
      : image(icon).size(size).flex_none();
  }

  pill(t, text, color, bgAlpha = "22") {
    return h_flex().flex_none().h(18).px(6).items_center().rounded(5)
      .bg(color + bgAlpha).text_color(color).text_size(10.5).font_medium()
      .child(text);
  }

  isolationBadge(iso, t) {
    if (!iso) return null;
    if (!iso.up) {
      return h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(5)
        .bg(t.ansi1 + "24").text_color(t.ansi1).text_size(10.5)
        .child(div().size(5).rounded_full().bg(t.ansi1))
        .child("Proxy off");
    }
    const ping = iso.delay > 0 ? ` ${iso.delay}ms` : "";
    const node = iso.node ? `${iso.node}${ping}` : (iso.profile || "Proxy");
    return h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(5)
      .bg(t.raised).border(1).border_color(t.border)
      .text_color(t.muted).text_size(10.5)
      .child(div().size(5).rounded_full().bg(t.ansi2))
      .child(div().max_w(130).truncate().child(node));
  }

  groupDotColor(group, t) {
    if (group === "gemini") return t.ansi4 ?? "#89b4fa";
    if (group === "3p") return "#fab387";
    return t.accent;
  }

  renderWindow(w, t, stale, grouped = false) {
    const color = leftColor(w.leftPct, t);
    const pace = paceInfo(w, t);
    const reset = w.resetsInSec !== null && w.resetsInSec !== undefined
      ? fmtDuration(w.resetsInSec)
      : (w.leftPct >= 99.9 ? "ready" : "—");
    const tagW = grouped ? 24 : 36;

    if (this.compact) {
      return h_flex().w_full().h(20).gap(7).items_center().when(stale, e => e.opacity(0.6))
        .child(div().w(tagW).flex_none().whitespace_nowrap().font_family(monoFont()).text_size(11).text_color(t.muted).child(w.label))
        .child(div().flex_1().min_w(12).h(5).rounded(2.5).bg(color + "26").overflow_hidden()
          .child(div().h_full().w(pctWidth(w.leftPct)).rounded(2.5).bg(color)))
        .child(div().min_w(34).flex_none().whitespace_nowrap().text_right().text_size(11).font_medium().text_color(color).child(`${Math.round(w.leftPct)}%`))
        .child(div().min_w(52).flex_none().whitespace_nowrap().text_right().text_size(10.5).text_color(t.dim).child(reset));
    }

    return v_flex().w_full().flex_none().gap(3).when(stale, e => e.opacity(0.6))
      .child(h_flex().w_full().h(18).gap(7).items_center()
        .child(div().w(tagW).flex_none().whitespace_nowrap().font_family(monoFont()).text_size(11).font_medium().text_color(t.muted).child(w.label))
        .child(div().flex_1().min_w(12).h(6).rounded(3).bg(color + "26").overflow_hidden()
          .child(div().h_full().w(pctWidth(w.leftPct)).rounded(3).bg(color)))
        .child(div().min_w(56).flex_none().whitespace_nowrap().text_right().text_size(11.5).font_medium().text_color(color).child(`${Math.round(w.leftPct)}% left`))
        .child(div().min_w(52).flex_none().whitespace_nowrap().text_right().text_size(10.5).text_color(t.dim).child(reset)))
      .when(Boolean(pace), e => e.child(h_flex().pl(tagW + 7).items_center().justify_between()
        .child(div().text_size(10.5).text_color(pace.color).child(pace.text))
        .when(w.elapsedPct !== null && w.elapsedPct !== undefined, el => el.child(div().text_size(10.5).text_color(t.dim).child(`${Math.round(w.elapsedPct)}% elapsed`)))));
  }

  groupWindows(windows) {
    const hasGroups = windows.some(w => Boolean(w.group));
    if (!hasGroups) return null;
    const out = [];
    const byKey = new Map();
    for (const w of windows) {
      const k = w.group || "other";
      if (!byKey.has(k)) {
        const entry = { key: k, label: w.groupLabel || "Quota", sub: w.groupSub || "", windows: [] };
        byKey.set(k, entry);
        out.push(entry);
      }
      byKey.get(k).windows.push(w);
    }
    return out;
  }

  renderWindowsSection(p, t, stale) {
    const groups = this.groupWindows(p.windows);
    if (!groups) {
      return v_flex().w_full().flex_none().gap(this.compact ? 4 : 7)
        .children(p.windows.map(w => this.renderWindow(w, t, stale, false)));
    }

    if (this.compact) {
      return v_flex().w_full().flex_none().gap(5)
        .children(groups.map(grp => h_flex().id(`usage-grp-cmp-${p.id}-${grp.key}`).w_full().h(20).gap(6).items_center()
          .when(stale, e => e.opacity(0.6))
          .child(div().size(6).flex_none().rounded_full().bg(this.groupDotColor(grp.key, t)))
          .child(div().w(76).flex_none().truncate().text_size(11.5).font_medium().text_color(t.foreground).child(grp.label))
          .child(h_flex().flex_1().min_w(0).gap(10).items_center().justify_end()
            .children(grp.windows.map(w => {
              const c = leftColor(w.leftPct, t);
              return h_flex().gap(4).flex_none().items_center()
                .child(div().font_family(monoFont()).text_size(10.5).text_color(t.dim).child(w.label))
                .child(div().font_family(monoFont()).text_size(11).font_medium().text_color(c).child(`${Math.round(w.leftPct)}%`));
            })))));
    }

    return v_flex().w_full().flex_none().gap(7)
      .children(groups.map(grp => v_flex().id(`usage-grp-${p.id}-${grp.key}`).w_full().flex_none().px(9).py(7).gap(6)
        .rounded(7).bg(t.raised).border(1).border_color(t.border)
        .child(h_flex().w_full().gap(6).items_center()
          .child(div().size(6).flex_none().rounded_full().bg(this.groupDotColor(grp.key, t)))
          .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(grp.label))
          .when(Boolean(grp.sub), el => el.child(div().text_size(10.5).text_color(t.dim).child(grp.sub))))
        .child(v_flex().w_full().flex_none().gap(6)
          .children(grp.windows.map(w => this.renderWindow(w, t, stale, true))))));
  }

  renderProvider(p, t) {
    const stale = p.status === "stale";
    const metaRight = p.plan ? `${p.plan}${p.identity ? ` · ${p.identity}` : ""}` : p.identity;
    const badge = this.isolationBadge(p.isolation, t);
    return v_flex().id(`usage-prov-${p.id}`).w_full().flex_none().p(10).gap(8).rounded(9)
      .bg(t.surface).border(1).border_color(t.border)
      .child(h_flex().w_full().gap(6).items_center()
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(this.providerIcon(p.icon, Boolean(p.iconTint), 16, t))
          .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(p.label))
          .when(Boolean(p.plan), el => el.child(h_flex().min_w(0).h(18).px(6).items_center().rounded(5)
            .bg(t.accent + "22").text_color(t.accent).text_size(10.5).font_medium().tooltip(p.plan)
            .child(div().min_w(0).truncate().child(p.plan)))))
        .when(Boolean(badge), el => el.child(badge)))
      .when(Boolean(metaRight) && !this.compact && !p.plan, el => el.child(div().text_size(11).text_color(t.dim).truncate().child(metaRight)))
      .when(Boolean(p.identity) && !this.compact && Boolean(p.plan), el => el.child(div().text_size(11).text_color(t.dim).truncate().child(p.identity)))
      .when(p.status === "no-data", el => el.child(div().p(8).rounded(6).bg(t.raised).border(1).border_color(t.border)
        .text_size(11.5).line_height("17px").text_color(t.muted).child(p.hint || "No data")))
      .when(p.windows.length > 0, el => el.child(this.renderWindowsSection(p, t, stale)))
      .when(p.windows.length > 0 && !this.compact, el => el.child(h_flex().w_full().items_center().justify_between().pt(2)
        .child(div().text_size(10.5).text_color(stale ? t.ansi3 : t.dim)
          .child(stale ? `stale ~${p.staleMinutes}m · ${p.source}` : `${p.source} · ${agoText(p.updatedAtMs)}`))
        .when(Boolean(p.isolation?.tz), e2 => e2.child(div().text_size(10.5).text_color(t.dim).child(p.isolation.tz)))));
  }

  renderSession(s, t) {
    const pct = s.contextPct !== null && s.contextPct !== undefined ? s.contextPct : 0;
    const ctxColor = pct >= 85 ? t.ansi1 : pct >= 65 ? t.ansi3 : t.accent;
    const hasCache = s.cacheHitPct !== null && s.cacheHitPct !== undefined;
    const cColor = cacheColor(s.cacheBand, t);
    let cacheTtl = "";
    if (s.cacheTtlSec !== null && s.cacheTtlSec !== undefined) {
      const est = s.cacheTtlEstimated ? "~" : "";
      cacheTtl = s.cacheWarm ? ` · warm ${est}${fmtMinSec(s.cacheTtlSec)}` : " · cold";
    }
    const ctxLabel = s.windowTokens
      ? `${fmtTokens(s.contextTokens)} / ${fmtTokens(s.windowTokens)} (${Math.round(pct)}%)`
      : fmtTokens(s.contextTokens);

    const sessMachine = s.paneId?.includes("/") ? s.paneId.split("/")[0] : null;
    const sessIcon = s.agent === "agy"
      ? this.providerIcon("icons/antigravity.svg", false, 13, t)
      : s.agent === "grok"
        ? this.providerIcon("icons/grok.svg", true, 13, t)
        : this.providerIcon("icons/claude.svg", false, 13, t);

    return v_flex().id(`usage-sess-${s.paneId}`).w_full().flex_none().p(9).gap(6).rounded(8)
      .bg(t.raised).border(1).border_color(t.border)
      .child(h_flex().w_full().gap(6).items_center()
        .child(sessIcon)
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(s.label))
        .when(Boolean(sessMachine), el => el.child(this.pill(t, sessMachine, t.muted, "18")))
        .when(Boolean(s.model), el => el.child(h_flex().flex_none().h(18).px(7).items_center().rounded(5)
          .bg(t.accent + "1f").border(1).border_color(t.accent + "44")
          .text_size(10.5).font_medium().text_color(t.accent)
          .child(div().max_w(140).truncate().child(s.model)))))
      .child(h_flex().w_full().gap(8).items_center()
        .child(div().flex_1().h(4).rounded(2).bg(ctxColor + "26").overflow_hidden()
          .child(div().h_full().w(pctWidth(pct)).rounded(2).bg(ctxColor)))
        .child(div().flex_none().font_family(monoFont()).text_size(10.5).text_color(t.muted).child(ctxLabel)))
      .when(hasCache || Boolean(cacheTtl), el => el.child(h_flex().w_full().gap(6).items_center()
        .child(div().size(5).rounded_full().bg(s.cacheWarm === false && s.cacheTtlSec !== null ? t.dim : cColor))
        .child(div().text_size(10.5).text_color(cColor).child(hasCache ? `cache ${s.cacheHitPct.toFixed(1)}%` : "cache"))
        .when(Boolean(cacheTtl), e2 => e2.child(div().text_size(10.5).text_color(s.cacheWarm ? t.muted : t.dim).child(cacheTtl)))));
  }

  render(_cx) {
    const t = theme();
    const bare = props()?.bare === true;
    const report = shared("studio.usage");
    const busyInfo = shared("studio.usage.busy") ?? {};
    const providers = report?.providers ?? [];
    const sessions = report?.sessions ?? [];

    const segBtn = (id, label, active, action) => h_flex().id(id).h(20).px(7).items_center().rounded(5)
      .text_size(11).cursor_pointer().on_mouse_down("left", stop).on_click(action)
      .when(active, e => e.bg(t.selected).text_color(t.foreground).font_medium())
      .when(!active, e => e.text_color(t.dim).hover(s => s.text_color(t.foreground)))
      .child(label);

    return v_flex().id("studio-usage").size_full().min_h(0).overflow_hidden()
      .text_color(t.foreground).text_size(13)
      .when(!bare, e => e.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, _cx) => {
        if (e.key === "r" && !e.modifiers?.control && !e.modifiers?.alt) {
          run("studio-tabs.refresh-usage");
        }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(12).gap(8).items_center()
        .when(bare, e => e.text_size(12.5))
        .when(!bare, e => e.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Usage"))
        .child(div().flex_1())
        .child(h_flex().h(22).p(1).rounded(6).bg(t.raised).border(1).border_color(t.border)
          .child(segBtn("usage-full", "Full", !this.compact, (_e, cx) => this.toggleCompact(false, cx)))
          .child(segBtn("usage-compact", "Compact", this.compact, (_e, cx) => this.toggleCompact(true, cx)))))
      .child(v_flex().id("studio-usage-scroll").flex_1().min_h(0).px(10).py(6).gap(10)
        .overflow_y_scrollbar().mode("hover")
        .when(Boolean(busyInfo.error), el => el.child(div().p(8).rounded(7).bg(t.ansi1 + "20").border(1).border_color(t.ansi1 + "66")
          .text_size(11.5).text_color(t.ansi1).child(`Collection error: ${busyInfo.error}`)))
        .when(!report && !busyInfo.error, el => el.child(div().p(10).text_size(12).text_color(t.dim).child("Collecting metrics…")))
        .children(providers.map(p => this.renderProvider(p, t)))
        .when(sessions.length > 0, el => el.child(v_flex().w_full().flex_none().gap(6).pt(2)
          .child(h_flex().px(2).items_center().justify_between()
            .child(div().text_size(11).font_medium().text_color(t.dim).child("Active sessions"))
            .child(div().text_size(11).text_color(t.dim).child(String(sessions.length))))
          .children(sessions.map(s => this.renderSession(s, t))))))
      .child(h_flex().h(32).flex_none().px(12).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().truncate().text_size(11).text_color(t.dim)
          .child(busyInfo.busy ? "Updating…" : `Updated ${clockStr(report?.generatedAtMs)} · 15s`))
        .child(h_flex().id("usage-refresh").h(22).px(8).gap(5).items_center().rounded(6)
          .bg(t.raised).border(1).border_color(t.border).text_size(11).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .tooltip("Refresh (r)")
          .on_mouse_down("left", stop)
          .on_click(() => run("studio-tabs.refresh-usage"))
          .child(svg("mods/studio-usage/refresh.svg").size(11.5))
          .child("Refresh")));
  }
}
