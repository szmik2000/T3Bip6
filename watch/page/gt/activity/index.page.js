// What the agent has been doing: commands, edits, tool calls (newest first).
import { BasePage } from "@zeppos/zml/base-page";
import { align } from "@zos/ui";
import { Column, C, u, timeAgo } from "../../../lib/ui";

const STATUS_COLOR = { failed: C.err, running: C.accent, inProgress: C.accent, in_progress: C.accent, completed: C.dim };

Page(
  BasePage({
    state: { id: "", title: "", col: null, data: null, error: "", timer: null },

    onInit(params) {
      const p = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
      this.state.id = p.id;
      this.state.title = p.title || "";
    },

    build() {
      this.state.col = new Column(u(16));
      this.render();
      this.load();
    },

    load() {
      this.request({ method: "thread.activity", params: { id: this.state.id, limit: 25 } })
        .then((data) => {
          this.state.data = data;
          this.state.error = "";
        })
        .catch((err) => {
          this.state.error = (err && err.message) || "Could not load";
        })
        .finally(() => {
          this.render();
          clearTimeout(this.state.timer);
          const running = this.state.data && /running|starting|queued|preparing/.test(this.state.data.thread.status || "");
          if (running) this.state.timer = setTimeout(() => this.load(), 5000);
        });
    },

    render() {
      const col = this.state.col;
      col.clear();
      col.text("Activity", { size: u(28), color: C.accent, alignH: align.CENTER_H, gapAfter: u(2) });
      if (this.state.title) col.text(this.state.title, { size: u(18), color: C.dim, alignH: align.CENTER_H, gapAfter: u(10) });
      if (this.state.error) col.card([{ text: this.state.error, color: C.err, size: u(20) }]);
      const items = (this.state.data && this.state.data.items) || [];
      if (!this.state.data && !this.state.error) col.text("Loading…", { color: C.dim, alignH: align.CENTER_H });
      for (const it of items) {
        col.card(
          [
            { text: `${it.kind}${it.status && it.status !== "completed" ? ` · ${it.status}` : ""} · ${timeAgo(it.at)}`, size: u(16), color: STATUS_COLOR[it.status] || C.accent },
            { text: it.text || "—", size: u(19) },
          ],
          { padding: u(10), gapAfter: u(6) },
        );
      }
      col.end();
    },

    onDestroy() {
      clearTimeout(this.state.timer);
    },
  }),
);
