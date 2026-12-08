// Role router for studio-review (changes sidebar panel and diff viewer tab)
import { View } from "gpui-kit";
import { checking, nextCommand, props } from "herdr";
import { ReviewPanel } from "./panel.js";
import { DiffView } from "./diff-view.js";

export default class StudioReview extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.role = role === "diff" ? "diff" : "panel";
    this.part = this.role === "diff" ? new DiffView() : new ReviewPanel();
    this.part.init(cx);

    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "focus") this.part.focus?.();
        else this.part.command?.(cmd, cx);
      }
    });
  }

  close(cx) {
    this.closed = true;
    return this.part.close?.(cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
