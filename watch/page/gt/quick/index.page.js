// One-tap replies for when talking or typing isn't practical.
import { BasePage } from "@zeppos/zml/base-page";
import { back } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, toast } from "../../../lib/ui";

const REPLIES = [
  "Yes, go ahead",
  "No",
  "Continue",
  "Looks good, commit it",
  "Run the tests and fix failures",
  "Give me a 3-line status update",
  "Explain that more simply",
  "Undo the last change",
  "Stop and wait for me",
];

Page(
  BasePage({
    state: { id: "", sending: false, col: null },

    onInit(params) {
      const p = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
      this.state.id = p.id;
    },

    build() {
      this.state.col = new Column(u(20));
      this.render(REPLIES);
      // Replies set in the Zepp app settings page replace the defaults.
      this.request({ method: "config.get", params: {} })
        .then((cfg) => {
          if (cfg && cfg.quickReplies && cfg.quickReplies.length) this.render(cfg.quickReplies);
        })
        .catch(() => {});
    },

    render(replies) {
      const col = this.state.col;
      col.clear();
      col.text("Quick reply", { size: u(26), color: C.accent, alignH: align.CENTER_H, gapAfter: u(12) });
      for (const text of replies) {
        col.card([{ text, size: u(22) }], { onTap: () => this.send(text) });
      }
      col.end();
    },

    send(text) {
      if (this.state.sending) return;
      this.state.sending = true;
      toast("Sending…");
      this.request({ method: "thread.send", params: { id: this.state.id, text } })
        .then(() => {
          toast("Sent");
          back();
        })
        .catch((err) => {
          this.state.sending = false;
          toast((err && err.message) || "Send failed");
        });
    },
  }),
);
