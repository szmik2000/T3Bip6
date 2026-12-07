// One thread: reply buttons on top, then the newest messages first, with
// buttons for any images / HTML / videos the agent produced.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, chunkText, statusColor, statusLabel, timeAgo, toast } from "../../../lib/ui";

const KIND_LABEL = { image: "Image", html: "Page", web: "Web", video: "Video" };

Page(
  BasePage({
    state: { id: "", title: "", col: null, data: null, error: "", limit: 6, timer: null, sig: "", loading: false },

    onInit(params) {
      try {
        const p = typeof params === "string" ? JSON.parse(params) : params || {};
        this.state.id = p.id;
        this.state.title = p.title || "";
      } catch (e) {
        this.state.error = "Bad thread id";
      }
    },

    build() {
      this.state.col = new Column(u(12));
      this.render();
      this.load();
    },

    onResume() {
      this.load();
    },

    load(force) {
      if (this.state.loading || !this.state.id) return;
      this.state.loading = true;
      this.request({ method: "thread.get", params: { id: this.state.id, limit: this.state.limit } })
        .then((data) => {
          this.state.data = data;
          this.state.error = "";
        })
        .catch((err) => {
          this.state.error = (err && err.message) || "Could not load";
        })
        .finally(() => {
          this.state.loading = false;
          const sig = this.signature();
          if (force || sig !== this.state.sig) {
            this.state.sig = sig;
            this.render();
          }
          this.schedule();
        });
    },

    signature() {
      const d = this.state.data;
      if (!d) return `e:${this.state.error}`;
      const last = d.messages[d.messages.length - 1];
      return [d.thread.status, d.thread.attention, d.messages.length, last && last.at, last && last.text.length, d.questions.length, this.state.error].join("|");
    },

    schedule() {
      clearTimeout(this.state.timer);
      const active = this.state.data && (this.state.data.thread.active || this.state.data.thread.attention);
      this.state.timer = setTimeout(() => this.load(), active ? 4000 : 20000);
    },

    openCompose(mode) {
      push({ url: "page/gt/compose/index.page", params: JSON.stringify({ id: this.state.id, mode }) });
    },

    stop() {
      toast("Stopping…");
      this.request({ method: "thread.stop", params: { id: this.state.id } })
        .then(() => {
          toast("Stopped");
          this.load(true);
        })
        .catch((err) => toast((err && err.message) || "Stop failed"));
    },

    answer(q, option) {
      toast("Sending answer…");
      this.request({
        method: "thread.answer",
        params: { id: this.state.id, requestId: q.requestId, answers: { [q.id]: option.value } },
      })
        .then(() => {
          toast("Answered");
          this.load(true);
        })
        .catch((err) => toast((err && err.message) || "Failed"));
    },

    render() {
      const col = this.state.col;
      const d = this.state.data;
      col.clear();
      const title = (d && d.thread.title) || this.state.title || "Thread";
      col.text(title, { size: u(24), color: C.accent, alignH: align.CENTER_H, gapAfter: u(2) });
      if (d) {
        const meta = [statusLabel(d.thread), timeAgo(d.thread.updatedAt), d.thread.project].filter(Boolean).join(" · ");
        col.text(meta, { size: u(18), color: statusColor(d.thread), alignH: align.CENTER_H, gapAfter: u(10) });
      }

      col.buttons([
        { label: "Voice", color: 0x23305a, onTap: () => this.openCompose("voice") },
        { label: "Type", onTap: () => this.openCompose("text") },
        { label: "Quick", onTap: () => push({ url: "page/gt/quick/index.page", params: JSON.stringify({ id: this.state.id }) }) },
      ], { size: u(21) });

      const tools = [
        { label: "Activity", onTap: () => push({ url: "page/gt/activity/index.page", params: JSON.stringify({ id: this.state.id, title }) }) },
        { label: "Remote", color: 0x23305a, onTap: () => push({ url: "page/gt/remote/index.page", params: JSON.stringify({ threadId: this.state.id }) }) },
      ];
      if (d && d.thread.active) tools.unshift({ label: "Stop", color: 0x5a1a1a, onTap: () => this.stop() });
      col.buttons(tools, { size: u(19), h: u(54) });

      if (this.state.error) {
        col.card([{ text: this.state.error, color: C.err, size: u(20) }]);
      }
      if (!d) {
        col.text("Loading…", { color: C.dim, alignH: align.CENTER_H });
        col.end();
        return;
      }

      // Questions the agent is waiting on.
      for (const q of d.questions) {
        col.card([
          { text: q.header || "Question", color: C.warn, size: u(19) },
          { text: q.question, size: u(22) },
        ], { color: 0x2a1d0c });
        for (const o of q.options) col.buttons([{ label: o.label, color: 0x3a2a12, onTap: () => this.answer(q, o) }], { h: u(56), size: u(20) });
        if (q.custom) col.buttons([{ label: "Other (voice)", onTap: () => this.openCompose("voice") }], { h: u(52), size: u(19) });
      }
      if (d.thread.attention && !d.questions.length) {
        col.card([{ text: "Waiting for an approval — approve it in T3 on your phone or PC.", color: C.warn, size: u(20) }]);
      }

      // Newest first.
      const msgs = d.messages.slice().reverse();
      for (const m of msgs) {
        const who = m.role === "you" ? "YOU" : m.role === "plan" ? "PLAN" : "AGENT";
        const lines = [{ text: `${who} · ${timeAgo(m.at)}`, size: u(17), color: m.role === "you" ? C.you : C.accent }];
        for (const chunk of chunkText(m.text)) lines.push({ text: chunk, size: u(21) });
        if (m.truncated) lines.push({ text: "(trimmed — full text in T3)", size: u(16), color: C.dim });
        col.card(lines, { color: m.role === "you" ? 0x1d1830 : C.card });
        for (const media of m.media) {
          col.buttons([{
            label: `${KIND_LABEL[media.kind] || "Open"}: ${media.label}`,
            color: 0x14324a,
            onTap: () => push({ url: "page/gt/viewer/index.page", params: JSON.stringify(media) }),
          }], { h: u(54), size: u(18) });
        }
      }

      col.buttons([{
        label: "Show older",
        onTap: () => {
          this.state.limit += 6;
          toast("Loading older…");
          this.load(true);
        },
      }], { h: u(54), size: u(19) });
      col.end();
    },

    onDestroy() {
      clearTimeout(this.state.timer);
    },
  }),
);
