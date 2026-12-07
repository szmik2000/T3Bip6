// Thread list: newest first, coloured by status. Tap a thread to open it.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, statusColor, statusLabel, timeAgo, toast } from "../../../lib/ui";

const REFRESH_MS = 15000;

Page(
  BasePage({
    state: { col: null, timer: null, loading: false, threads: [], error: "" },

    build() {
      this.state.col = new Column(u(16));
      this.render();
      this.load();
    },

    onResume() {
      // Coming back from a thread: refresh so statuses are current.
      this.load();
    },

    load() {
      if (this.state.loading) return;
      this.state.loading = true;
      this.request({ method: "threads.list", params: { limit: 20 } })
        .then((data) => {
          this.state.threads = (data && data.items) || [];
          this.state.error = "";
        })
        .catch((err) => {
          this.state.error = (err && err.message) || "Could not reach the phone";
        })
        .finally(() => {
          this.state.loading = false;
          this.render();
          this.schedule();
        });
    },

    schedule() {
      clearTimeout(this.state.timer);
      this.state.timer = setTimeout(() => this.load(), REFRESH_MS);
    },

    render() {
      const col = this.state.col;
      col.clear();
      col.text("T3 sessions", { size: u(30), color: C.accent, alignH: align.CENTER_H, gapAfter: u(10) });

      if (this.state.error) {
        col.card([
          { text: "Can't load threads", color: C.err, size: u(24) },
          { text: this.state.error, color: C.dim, size: u(20) },
        ]);
      }

      if (!this.state.threads.length && !this.state.error) {
        col.text(this.state.loading ? "Loading…" : "No threads", { color: C.dim, alignH: align.CENTER_H });
      }

      for (const t of this.state.threads) {
        const meta = [statusLabel(t), timeAgo(t.updatedAt), t.project].filter(Boolean).join(" · ");
        col.card(
          [
            { text: `● ${t.title}`, size: u(23), color: C.text },
            { text: meta, size: u(18), color: statusColor(t) },
          ],
          {
            color: t.attention ? 0x2a1d0c : C.card,
            onTap: () => push({ url: "page/gt/thread/index.page", params: JSON.stringify({ id: t.id, title: t.title }) }),
          },
        );
      }

      col.buttons([{ label: this.state.loading ? "…" : "Refresh", onTap: () => { toast("Refreshing"); this.load(); } }]);
      col.end();
    },

    onDestroy() {
      clearTimeout(this.state.timer);
    },
  }),
);
