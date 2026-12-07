// Dictate or type a reply, check it, send it.
import { BasePage } from "@zeppos/zml/base-page";
import * as router from "@zos/router";
import * as ui from "@zos/ui";
import { Column, C, u, toast } from "../../../lib/ui";

Page(
  BasePage({
    // target: "thread" (reply), "new" (start a thread in projectId), "remote" (type into the remote T3 view)
    state: { id: "", target: "thread", projectId: "", projectTitle: "", mode: "voice", text: "", col: null, sending: false, note: "" },

    onInit(params) {
      const p = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
      this.state.id = p.id;
      this.state.target = p.target || "thread";
      this.state.projectId = p.projectId || "";
      this.state.projectTitle = p.projectTitle || "";
      this.state.mode = p.mode || "voice";
    },

    build() {
      this.state.col = new Column(u(20));
      this.render();
      this.openKeyboard(this.state.mode);
    },

    openKeyboard(mode) {
      const types = ui.inputType || {};
      const wanted = mode === "voice" ? types.VOICE : types.CHAR;
      if (typeof ui.createKeyboard !== "function" || wanted === undefined) {
        this.state.note = "This watch has no keyboard for apps. Use Quick replies.";
        this.render();
        return;
      }
      try {
        ui.createKeyboard({
          inputType: wanted,
          text: this.state.text,
          onComplete: (_kb, result) => {
            this.closeKeyboard();
            this.state.text = String((result && result.data) || "").trim();
            this.state.note = this.state.text ? "" : "Nothing captured.";
            this.render();
          },
          onCancel: () => {
            this.closeKeyboard();
            if (!this.state.text) router.back();
            else this.render();
          },
        });
      } catch (e) {
        this.state.note = mode === "voice" ? "Voice input not available here. Try Type." : "Keyboard not available.";
        this.render();
      }
    },

    closeKeyboard() {
      try {
        ui.deleteKeyboard();
      } catch (e) {
        // already closed
      }
    },

    send(submit = true) {
      if (this.state.sending || !this.state.text) return;
      this.state.sending = true;
      this.render();
      const { target, text } = this.state;
      const call =
        target === "remote" ? { method: "remote.type", params: { text, submit } }
        : target === "new" ? { method: "thread.launch", params: { projectId: this.state.projectId, text } }
        : { method: "thread.send", params: { id: this.state.id, text } };
      this.request(call)
        .then((res) => {
          toast(target === "new" ? "Thread started" : "Sent");
          if (target === "new" && res && res.id) {
            const go = router.replace || router.push;
            go({ url: "page/gt/thread/index.page", params: JSON.stringify({ id: res.id, title: res.title }) });
          } else {
            router.back();
          }
        })
        .catch((err) => {
          this.state.sending = false;
          this.state.note = (err && err.message) || "Send failed";
          this.render();
        });
    },

    render() {
      const col = this.state.col;
      col.clear();
      const heading =
        this.state.target === "new" ? `New thread${this.state.projectTitle ? ` · ${this.state.projectTitle}` : ""}`
        : this.state.target === "remote" ? "Type into T3"
        : this.state.mode === "voice" ? "Voice reply" : "Typed reply";
      col.text(heading, { size: u(26), color: C.accent, alignH: ui.align.CENTER_H, gapAfter: u(10) });
      if (this.state.text) {
        col.card([{ text: this.state.text, size: u(22) }], { color: 0x1d1830 });
        col.buttons([{ label: this.state.sending ? "Sending…" : this.state.target === "new" ? "Start" : "Send", color: 0x1f6f43, onTap: () => this.send(true) }]);
        if (this.state.target === "remote") col.buttons([{ label: "Insert only", onTap: () => this.send(false) }], { h: u(54), size: u(20) });
        col.buttons([
          { label: "Redo", onTap: () => this.openKeyboard(this.state.mode) },
          { label: this.state.mode === "voice" ? "Type" : "Voice", onTap: () => { this.state.mode = this.state.mode === "voice" ? "text" : "voice"; this.openKeyboard(this.state.mode); } },
        ], { size: u(21) });
      } else {
        col.buttons([
          { label: "Voice", color: 0x23305a, onTap: () => { this.state.mode = "voice"; this.openKeyboard("voice"); } },
          { label: "Type", onTap: () => { this.state.mode = "text"; this.openKeyboard("text"); } },
        ], { size: u(21) });
      }
      if (this.state.note) col.text(this.state.note, { size: u(19), color: C.warn, alignH: ui.align.CENTER_H });
      col.buttons([{ label: "Cancel", color: 0x2a1212, onTap: () => router.back() }], { h: u(54), size: u(20) });
      col.end();
    },

    onDestroy() {
      this.closeKeyboard();
    },
  }),
);
