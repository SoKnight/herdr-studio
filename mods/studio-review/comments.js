// Inline comments on lines/ranges/Javadoc blocks and batch delivery via `hc send`
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { agents, checking, hc, notify, setShared, shared, theme } from "herdr";

export const COMMENTS_KEY = "studio.review.comments";
const stop = (_e, cx) => cx.stop_propagation();

export const repoKeyOf = repo => (repo?.root ? `${repo.on ?? "local"}::${repo.root}` : "");

export function allComments() {
  const raw = shared(COMMENTS_KEY);
  return Array.isArray(raw) ? raw : [];
}

export const commentsForRepo = repoKey => (repoKey ? allComments().filter(c => c.repoKey === repoKey) : []);

export function addComment(entry) {
  const id = `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const next = [...allComments(), { id, createdAt: Date.now(), ...entry }];
  setShared(COMMENTS_KEY, next);
  return id;
}

export function updateComment(id, text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;
  setShared(COMMENTS_KEY, allComments().map(c => (c.id === id ? { ...c, text: trimmed, updatedAt: Date.now() } : c)));
  return true;
}

export function deleteComment(id) {
  setShared(COMMENTS_KEY, allComments().filter(c => c.id !== id));
}

export function clearRepoComments(repoKey) {
  setShared(COMMENTS_KEY, allComments().filter(c => c.repoKey !== repoKey));
}

export const lineRangeLabel = c => (c.endLine && c.endLine > c.startLine ? `L${c.startLine}-L${c.endLine}` : `L${c.startLine}`);

export function spaceAgents(spaceId) {
  const list = agents().filter(a => !spaceId || a.space === spaceId);
  const rank = { idle: 4, done: 3, blocked: 2, working: 1 };
  return [...list].sort((a, b) => (rank[b.status] ?? 0) - (rank[a.status] ?? 0) || (b.seq ?? 0) - (a.seq ?? 0));
}

export function pickDefaultAgent(list, preferred) {
  if (preferred && list.some(a => a.address === preferred)) return preferred;
  const ready = list.filter(a => a.status === "idle" || a.status === "done");
  if (ready.length === 1) return ready[0].address;
  return ready[0]?.address ?? list[0]?.address ?? null;
}

export function formatReviewBatch(notes) {
  const header = notes.length === 1
    ? "Please address this code review comment:"
    : `Please address these ${notes.length} code review comments:`;
  const blocks = notes.map((n, idx) => {
    const loc = `${n.file}:${lineRangeLabel(n)}${n.side === "old" ? " (old)" : ""}`;
    const snippet = n.snippet ? `\n\`\`\`\n${n.snippet}\n\`\`\`` : "";
    return `${idx + 1}. \`${loc}\`${snippet}\nReview note: ${n.text}`;
  });
  return `${header}\n\n${blocks.join("\n\n")}`;
}

function readableHcError(res) {
  const raw = `${res?.stderr ?? ""}${res?.stdout ?? ""}`.trim();
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return String(parsed.error.message);
  } catch { /* non-JSON stderr */ }
  return raw || `hc exited with code ${res?.code ?? 1}`;
}

const isDoneMismatch = res => {
  const raw = `${res?.stderr ?? ""}${res?.stdout ?? ""}`;
  return /"kind"\s*:\s*"status_mismatch"/.test(raw) && /\bis done\b/.test(raw);
};

export async function deliverCommentsToAgent(notes, targetAddress) {
  if (!notes?.length || !targetAddress) throw new Error("No agent selected or no comments");
  const message = formatReviewBatch(notes);
  const agent = agents().find(a => a.address === targetAddress);

  // Guard idle targets with --if idle; retry without it when core still reports `done`
  let res = agent?.status === "idle"
    ? await hc(["send", "--if", "idle", targetAddress, message])
    : await hc(["send", targetAddress, message]);
  if (agent?.status === "idle" && res.code !== 0 && isDoneMismatch(res)) {
    res = await hc(["send", targetAddress, message]);
  }
  if (res.code !== 0) throw new Error(readableHcError(res));

  const sentIds = new Set(notes.map(n => n.id));
  setShared(COMMENTS_KEY, allComments().filter(c => !sentIds.has(c.id)));
  const name = agent?.program?.name ?? agent?.app ?? targetAddress;
  notify({
    title: `Sent ${notes.length} comment${notes.length === 1 ? "" : "s"}`,
    body: `${name} (${targetAddress})`,
    level: "success",
    timeout: 3500,
  });
}

export class InlineCommentComposer extends View {
  init(p, cx) {
    this.opts = p ?? {};
    this.handle = cx.focus_handle();
    this.state = TextareaState.new({
      placeholder: "Write a review note… (Ctrl+Enter to save)",
      value: this.opts.initialText ?? "",
      rows: 3,
    });
    if (!checking()) {
      this.state.on("change", (_e, cx) => cx.notify());
      this.state.focus();
    }
  }

  submit(cx) {
    const text = this.state.value().trim();
    if (!text) return;
    this.opts.onSave?.(text, cx);
  }

  render() {
    const t = theme();
    const anchor = this.opts.anchor;
    const valid = Boolean(this.state.value().trim());
    return v_flex().id(`composer-${anchor?.key ?? "inline"}`).w_full().my(4).p(9).gap(7)
      .rounded(8).bg(t.raised).border(1).border_color(t.accent)
      .track_focus(this.handle)
      .on_mouse_down("left", stop)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.opts.onCancel?.(cx); }
        else if (e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform)) {
          cx.stop_propagation();
          this.submit(cx);
        }
      })
      .child(h_flex().items_center().gap(6)
        .child(svg("mods/studio-review/icons/comment.svg").size(12).text_color(t.accent))
        .child(div().flex_1().truncate().text_size(11).font_medium().text_color(t.foreground)
          .child(`${anchor?.file ?? ""}:${lineRangeLabel(anchor ?? {})}`))
        .child(div().text_size(10.5).text_color(t.dim).child("Ctrl+Enter")))
      .child(div().w_full().rounded(6).bg(t.surface).border(1).border_color(t.border).p(4)
        .child(Textarea.new(this.state).w_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().justify_end().gap(6)
        .child(div().id("composer-cancel").h(24).px(9).flex().items_center().rounded(5)
          .bg(t.surface).border(1).border_color(t.border).text_size(11).text_color(t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.opts.onCancel?.(cx); })
          .child("Cancel"))
        .child(div().id("composer-save").h(24).px(10).flex().items_center().rounded(5)
          .bg(valid ? t.accent : t.surface).border(1).border_color(valid ? t.accent : t.border)
          .text_size(11).font_medium().text_color(valid ? t.accent_foreground : t.dim)
          .when(valid, el => el.cursor_pointer().hover(s => s.opacity(0.9))
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.submit(cx); }))
          .child(this.opts.editId ? "Update" : "Save")));
  }
}
