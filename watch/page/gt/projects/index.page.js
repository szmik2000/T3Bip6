// Projects, most recently used first. Tap to see that project's threads.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, timeAgo } from "../../../lib/ui";

Page(
  BasePage({
    state: { col: null, items: [], error: "", loading: true },

    build() {
      this.state.col = new Column(u(16));
      this.render();
      this.request({ method: "projects.list", params: {} })
        .then((data) => {
          this.state.items = (data && data.items) || [];
        })
        .catch((err) => {
          this.state.error = (err && err.message) || "Could not load projects";
        })
        .finally(() => {
          this.state.loading = false;
          this.render();
        });
    },

    render() {
      const col = this.state.col;
      col.clear();
      col.text("Projects", { size: u(30), color: C.accent, alignH: align.CENTER_H, gapAfter: u(10) });
      if (this.state.error) col.card([{ text: this.state.error, color: C.err, size: u(20) }]);
      if (this.state.loading) col.text("Loading…", { color: C.dim, alignH: align.CENTER_H });
      for (const p of this.state.items) {
        col.card(
          [
            { text: `${p.pinned ? "★ " : ""}${p.title}`, size: u(23) },
            { text: p.lastUsed ? `active ${timeAgo(p.lastUsed)} ago` : "", size: u(17), color: C.dim },
          ],
          { onTap: () => push({ url: "page/gt/home/index.page", params: JSON.stringify({ projectId: p.id, projectTitle: p.title }) }) },
        );
      }
      col.end();
    },
  }),
);
