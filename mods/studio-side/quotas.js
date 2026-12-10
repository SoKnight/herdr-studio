// Fully static Quotas block pinned to the bottom of the left sidebar (always visible, natural height).
// Displays provider limits only (Claude, Antigravity, Grok); session metrics live inside Space cards.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, settings, shared } from "herdr";

const monoFont = () => settings().font_family ?? "JetBrains Mono";
const stop = (_e, cx) => cx.stop_propagation();

function leftColor(pct, t) {
  if (pct === null || pct === undefined) return t.dim;
  if (pct < 15) return t.ansi1;
  if (pct < 35) return t.ansi3;
  return t.ansi2;
}

function pctWidth(pct) {
  const n = Math.max(0, Math.min(100, Number(pct) || 0));
  return `${Math.round(n * 10) / 10}%`;
}

function fmtDuration(sec) {
  if (sec === null || sec === undefined) return "";
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 48) return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

function agoText(ms) {
  if (!ms) return "";
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return "just now";
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

function paceInfo(w, t) {
  if (!w || w.paceState === "unknown" || w.paceRatio === null || w.paceRatio === undefined) return null;
  if (w.paceState === "fast") {
    const empty = w.emptyInSec ? ` · ~${fmtDuration(w.emptyInSec)}` : "";
    return { text: `${w.paceRatio}x fast${empty}`, color: t.ansi1 };
  }
  if (w.paceState === "warm") return { text: `${w.paceRatio}x pace`, color: t.ansi3 };
  return { text: `${w.paceRatio}x ok`, color: t.ansi2 };
}

function groupDotColor(group, t) {
  if (group === "gemini") return t.ansi4 ?? "#89b4fa";
  if (group === "3p") return "#fab387";
  return t.accent;
}

function groupWindows(windows) {
  if (!windows?.some(w => Boolean(w.group))) return null;
  const out = [];
  const byKey = new Map();
  for (const w of windows) {
    const k = w.group || "other";
    if (!byKey.has(k)) {
      const entry = { key: k, label: w.groupLabel || "Quota", windows: [] };
      byKey.set(k, entry);
      out.push(entry);
    }
    byKey.get(k).windows.push(w);
  }
  return out;
}

export class QuotasSection {
  constructor() {
    this.expandedProviders = new Set();
  }

  toggleProvider(id, cx) {
    if (this.expandedProviders.has(id)) this.expandedProviders.delete(id);
    else this.expandedProviders.add(id);
    cx?.notify();
  }

  providerIcon(iconPath, tint, size, t) {
    return tint
      ? svg(iconPath).size(size).flex_none().text_color(t.foreground)
      : image(iconPath).size(size).flex_none();
  }

  renderCompactBar(w, t, stale) {
    const color = leftColor(w.leftPct, t);
    const reset = w.resetsInSec !== null && w.resetsInSec !== undefined
      ? fmtDuration(w.resetsInSec)
      : (w.leftPct >= 99.9 ? "ready" : "—");
    return h_flex().w_full().h(20).gap(7).items_center().when(stale, e => e.opacity(0.6))
      .child(div().w(24).flex_none().whitespace_nowrap().font_family(monoFont()).text_size(11.5).text_color(t.muted).child(w.label))
      .child(div().flex_1().min_w(12).h(5).rounded(2.5).bg(color + "26").overflow_hidden()
        .child(div().h_full().w(pctWidth(w.leftPct)).rounded(2.5).bg(color)))
      .child(div().min_w(34).flex_none().whitespace_nowrap().text_right().font_family(monoFont()).text_size(12).font_medium().text_color(color).child(`${Math.round(w.leftPct)}%`))
      .child(div().min_w(52).flex_none().whitespace_nowrap().text_right().text_size(11).text_color(t.dim).child(reset));
  }

  renderDetailedBar(w, t, stale) {
    const color = leftColor(w.leftPct, t);
    const pace = paceInfo(w, t);
    const reset = w.resetsInSec !== null && w.resetsInSec !== undefined
      ? fmtDuration(w.resetsInSec)
      : (w.leftPct >= 99.9 ? "ready" : "—");
    return v_flex().w_full().flex_none().gap(3).when(stale, e => e.opacity(0.6))
      .child(h_flex().w_full().h(20).gap(7).items_center()
        .child(div().w(24).flex_none().whitespace_nowrap().font_family(monoFont()).text_size(11.5).font_medium().text_color(t.muted).child(w.label))
        .child(div().flex_1().min_w(12).h(6).rounded(3).bg(color + "26").overflow_hidden()
          .child(div().h_full().w(pctWidth(w.leftPct)).rounded(3).bg(color)))
        .child(div().min_w(34).flex_none().whitespace_nowrap().text_right().font_family(monoFont()).text_size(12).font_medium().text_color(color).child(`${Math.round(w.leftPct)}%`))
        .child(div().min_w(52).flex_none().whitespace_nowrap().text_right().text_size(11).text_color(t.dim).child(reset)))
      .when(Boolean(pace), e => e.child(h_flex().pl(31).items_center().justify_between()
        .child(div().text_size(11).text_color(pace.color).child(pace.text))
        .when(w.elapsedPct !== null && w.elapsedPct !== undefined, el => el.child(div().text_size(11).text_color(t.dim).child(`${Math.round(w.elapsedPct)}% elapsed`)))));
  }

  renderProvider(p, t) {
    const stale = p.status === "stale";
    const expanded = this.expandedProviders.has(p.id);
    const groups = groupWindows(p.windows);
    const iso = p.isolation;
    const proxyTip = iso
      ? (iso.up ? `${iso.node || "Proxy"}${iso.delay > 0 ? ` · ${iso.delay}ms` : ""}` : "Proxy off")
      : "";

    return v_flex()
      .id(`sb-quota-${p.id}`)
      .w_full()
      .flex_none()
      .px(10)
      .py(8)
      .gap(6)
      .rounded(8)
      .bg(t.surface)
      .border(1)
      .border_color(expanded ? t.accent + "66" : t.border)
      .hover(s => s.border_color(t.accent + "55"))
      .cursor_pointer()
      .on_click((_e, cx) => this.toggleProvider(p.id, cx))
      .child(h_flex().w_full().gap(6).items_center()
        .child(this.providerIcon(p.icon, Boolean(p.iconTint), 16, t))
        .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(p.label))
        .when(Boolean(p.plan), el => el.child(h_flex().min_w(0).h(18).px(6).items_center().rounded(5)
          .bg(t.accent + "20").text_color(t.accent).text_size(11).font_medium().tooltip(p.plan)
          .child(div().min_w(0).truncate().child(p.plan))))
        .child(div().flex_1())
        .when(Boolean(iso), el => el.child(div().size(7).flex_none().rounded_full()
          .bg(iso.up ? t.ansi2 : t.ansi1).tooltip(proxyTip))))
      .when(p.status === "no-data", el => el.child(div().text_size(11.5).text_color(t.dim).child(p.hint || "No data")))
      .when(p.windows?.length > 0 && !groups, el => el.child(v_flex().w_full().gap(expanded ? 6 : 4)
        .children(p.windows.map(w => expanded ? this.renderDetailedBar(w, t, stale) : this.renderCompactBar(w, t, stale)))))
      .when(p.windows?.length > 0 && Boolean(groups) && !expanded, el => el.child(v_flex().w_full().gap(4)
        .children(groups.map(grp => h_flex().w_full().h(20).gap(6).items_center().when(stale, e => e.opacity(0.6))
          .child(div().size(6).flex_none().rounded_full().bg(groupDotColor(grp.key, t)))
          .child(div().w(74).flex_none().truncate().text_size(12).font_medium().text_color(t.muted).child(grp.label))
          .child(h_flex().flex_1().min_w(0).gap(9).items_center().justify_end()
            .children(grp.windows.map(w => {
              const c = leftColor(w.leftPct, t);
              return h_flex().gap(4).flex_none().items_center()
                .child(div().font_family(monoFont()).text_size(11).text_color(t.dim).child(w.label))
                .child(div().font_family(monoFont()).text_size(12).font_medium().text_color(c).child(`${Math.round(w.leftPct)}%`));
            })))))))
      .when(p.windows?.length > 0 && Boolean(groups) && expanded, el => el.child(v_flex().w_full().gap(6)
        .children(groups.map(grp => v_flex().w_full().gap(4).p(7).rounded(6).bg(t.raised)
          .child(h_flex().gap(6).items_center()
            .child(div().size(6).flex_none().rounded_full().bg(groupDotColor(grp.key, t)))
            .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(grp.label)))
          .children(grp.windows.map(w => this.renderDetailedBar(w, t, stale)))))))
      .when(expanded, el => el.child(h_flex().w_full().pt(2).items_center().justify_between().text_size(11).text_color(t.dim)
        .child(stale ? `stale ~${p.staleMinutes}m` : agoText(p.updatedAtMs))
        .when(Boolean(iso?.node), e2 => e2.child(div().max_w(145).truncate().child(`${iso.node}${iso.delay > 0 ? ` ${iso.delay}ms` : ""}`)))));
  }

  render(t, narrow, onExpandSidebar) {
    const report = shared("studio.usage");
    const busy = Boolean(shared("studio.usage.busy")?.busy);
    const providers = report?.providers ?? [];
    const minLeft = report?.summary?.minLeftPct;
    const minColor = leftColor(minLeft, t);

    if (narrow) {
      return h_flex().w_full().h(36).flex_none().items_center().justify_center().border_t(1).border_color(t.border)
        .child(h_flex().id("sb-quotas-rail").w(36).h(24).items_center().justify_center().rounded(6)
          .bg(minLeft != null ? minColor + "22" : t.raised)
          .text_size(11).font_semibold().text_color(minLeft != null ? minColor : t.dim)
          .hover(s => s.bg(t.hover)).cursor_pointer()
          .tooltip(minLeft != null ? `Lowest quota: ${Math.round(minLeft)}%` : "Quotas")
          .on_click(onExpandSidebar)
          .child(minLeft != null ? `${Math.round(minLeft)}%` : "—"));
    }

    return v_flex().id("sb-quotas-root").w_full().flex_none().border_t(1).border_color(t.border)
      .child(h_flex().id("sb-quotas-hdr").h(32).flex_none().px(10).gap(7).items_center()
        .child(div().text_size(12).font_semibold().text_color(t.muted).child("QUOTAS"))
        .when(minLeft !== null && minLeft !== undefined, el => el.child(h_flex().h(18).px(6).items_center().rounded(5)
          .bg(minColor + "22").font_family(monoFont()).text_size(11.5).font_medium().text_color(minColor)
          .child(`${Math.round(minLeft)}%`)))
        .child(div().flex_1())
        .child(h_flex().id("sb-quotas-refresh").size(22).flex_none().items_center().justify_center().rounded(5)
          .text_color(t.muted).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
          .tooltip("Refresh quotas")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("studio-tabs.refresh-usage"); })
          .child(svg("mods/studio-usage/refresh.svg").size(13).when(busy, s => s.spin(900)))))
      .child(v_flex().id("sb-quotas-list").w_full().flex_none().px(8).pb(8).gap(6)
        .when(providers.length === 0, e2 => e2.child(div().px(6).py(6).text_size(12).text_color(t.dim).child(busy ? "Loading quotas…" : "Waiting for agent usage…")))
        .children(providers.map(p => this.renderProvider(p, t))));
  }
}
