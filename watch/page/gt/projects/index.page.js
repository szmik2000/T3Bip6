// Projects: live attention + working badges (distinct violet pinned bar), 15s live poll, paged beyond 60, in-place 60s age ticks.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, safeScrollTop, timeAgo, toast } from "../../../lib/ui";

const AGE_TICK_MS = 60000;
const REFRESH_MS = 15000;
const PAGE_SIZE = 40;

Page(
  BasePage({
    state: {
      col: null, items: [], byId: {}, total: 0, nextOffset: null, limit: PAGE_SIZE,
      countsUnavailable: false, countsPartial: false,
      loaded: false, loading: false, loadingMore: false, wantMore: false, wantRefresh: false,
      paused: false, timer: null, ageTimer: null, gen: 0, error: "", sig: "", destroyed: false,
    },

    indexProjects(list) {
      const map = Object.create(null);
      (list || []).forEach((p) => { map[p.id] = p; });
      this.state.byId = map;
    },

    build() {
      this.state.col = new Column(u(14));
      this.load(true);
      this.render({ resetScroll: true });
      this.startAgeTicker();
    },

    onResume() {
      this.state.paused = false;
      this.startAgeTicker();
      this.load(true);
    },

    onPause() {
      this.state.paused = true;
      clearTimeout(this.state.timer);
      clearInterval(this.state.ageTimer);
    },

    startAgeTicker() {
      clearInterval(this.state.ageTimer);
      this.state.ageTimer = setInterval(() => {
        if (!this.state.paused && !this.state.destroyed && this.state.col) this.state.col.refreshAges();
      }, AGE_TICK_MS);
    },

    schedule() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      this.state.timer = setTimeout(() => this.load(false), REFRESH_MS);
    },

    fetchRange(targetLimit, gen) {
      const API_MAX = 5000;
      const all = [];
      const seen = Object.create(null);
      const step = (offset) => {
        const remaining = targetLimit - all.length;
        const limit = Math.min(API_MAX, Math.max(1, remaining));
        return this.request({ method: "projects.list", params: { offset, limit } }, { timeout: 18000 }).then((data) => {
          if (this.state.destroyed || this.state.gen !== gen) return null;
          const chunk = (data && data.items) || [];
          chunk.forEach((p) => {
            if (!seen[p.id]) {
              seen[p.id] = true;
              all.push(p);
            }
          });
          const nextOffset = data && data.nextOffset != null ? data.nextOffset : null;
          if (all.length < targetLimit && nextOffset != null && nextOffset > offset && chunk.length > 0) {
            return step(nextOffset);
          }
          return {
            items: all,
            total: (data && data.total) || all.length,
            nextOffset,
            countsUnavailable: Boolean(data && data.countsUnavailable),
            countsPartial: Boolean(data && data.countsPartial),
          };
        });
      };
      return step(0);
    },

    load(force) {
      if (this.state.loading || this.state.loadingMore || this.state.destroyed) return;
      this.state.loading = true;
      const gen = ++this.state.gen;
      if (force && this.state.error && !this.state.items.length) this.render();
      this.fetchRange(this.state.limit, gen)
        .then((data) => {
          if (!data || this.state.destroyed || this.state.gen !== gen) return;
          const fresh = (data && data.items) || [];
          const scrolled = Math.abs(safeScrollTop()) > u(40);
          if (scrolled && !force && this.state.items.length) {
            // Keep row positions stable while scrolled so a project starting work never shifts rows under the user's finger.
            const freshById = Object.create(null);
            fresh.forEach((p) => { freshById[p.id] = p; });
            const seen = Object.create(null);
            const promoted = [];
            const kept = [];
            this.state.items.forEach((old) => {
              const cur = freshById[old.id];
              if (!cur) return;
              seen[cur.id] = true;
              if ((cur.attentionCount || 0) > 0 && !(old.attentionCount > 0)) promoted.push(cur);
              else kept.push(cur);
            });
            const added = fresh.filter((p) => !seen[p.id]);
            const addedUrgent = added.filter((p) => (p.attentionCount || 0) > 0);
            const addedRest = added.filter((p) => !(p.attentionCount > 0));
            this.state.items = promoted.concat(addedUrgent).concat(kept).concat(addedRest);
          } else {
            this.state.items = fresh;
          }
          this.indexProjects(this.state.items);
          this.state.total = (data && data.total) || this.state.items.length;
          this.state.nextOffset = data && data.nextOffset != null ? data.nextOffset : null;
          this.state.countsUnavailable = Boolean(data && data.countsUnavailable);
          this.state.countsPartial = Boolean(data && data.countsPartial);
          this.state.loaded = true;
          this.state.error = "";
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          this.state.error = (err && err.message) || "Could not load projects";
        })
        .finally(() => {
          this.state.loading = false;
          if (this.state.destroyed) return;
          if (this.state.wantMore) {
            this.state.wantMore = false;
            if (this.state.nextOffset != null) {
              this.loadMore();
              return;
            }
            force = true;
          }
          const sig = this.signature();
          if (force || sig !== this.state.sig) {
            this.state.sig = sig;
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render({ resetScroll: !this.state.items.length }); });
          } else if (this.state.col) {
            this.state.col.refreshAges();
          }
          this.schedule();
        });
    },

    loadMore() {
      if (this.state.loadingMore || this.state.nextOffset == null || this.state.destroyed) return;
      if (this.state.loading) {
        this.state.wantMore = true;
        this.render();
        return;
      }
      this.state.loadingMore = true;
      const gen = ++this.state.gen;
      const nextLimit = this.state.items.length + PAGE_SIZE;
      this.render();
      // Fetch 0..nextLimit in <=5,000-row chunks so promotions never skip rows AND >5,000 projects still paginate cleanly.
      this.fetchRange(nextLimit, gen)
        .then((data) => {
          if (!data || this.state.destroyed || this.state.gen !== gen) return;
          const fresh = (data && data.items) || [];
          const freshById = Object.create(null);
          fresh.forEach((p) => { freshById[p.id] = p; });
          const seen = Object.create(null);
          const merged = [];
          this.state.items.forEach((old) => {
            const cur = freshById[old.id];
            if (cur) {
              seen[cur.id] = true;
              merged.push(cur);
            }
          });
          fresh.forEach((p) => {
            if (!seen[p.id]) {
              seen[p.id] = true;
              merged.push(p);
            }
          });
          this.state.items = merged;
          this.indexProjects(merged);
          this.state.limit = Math.max(this.state.limit, nextLimit, merged.length);
          this.state.total = (data && data.total) || merged.length;
          this.state.nextOffset = data && data.nextOffset != null ? data.nextOffset : null;
          this.state.countsUnavailable = Boolean(data && data.countsUnavailable);
          this.state.countsPartial = Boolean(data && data.countsPartial);
          this.state.error = "";
        })
        .catch((err) => {
          if (!this.state.destroyed) toast((err && err.message) || "Load failed");
        })
        .finally(() => {
          this.state.loadingMore = false;
          if (!this.state.destroyed) {
            if (this.state.wantRefresh) {
              this.state.wantRefresh = false;
              this.load(true);
              return;
            }
            this.state.sig = this.signature();
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
            this.schedule();
          }
        });
    },

    signature() {
      return [
        this.state.loaded, this.state.nextOffset, this.state.total, this.state.countsUnavailable, this.state.countsPartial, this.state.error,
        this.state.items.map((p) => `${p.id}:${p.title}:${p.pinned}:${p.attentionCount || 0}:${p.activeCount || 0}:${p.lastUsed ? 1 : 0}`).join(","),
      ].join("|");
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      col.clear();
      const offline = Boolean(this.state.error && this.state.items.length);
      const sub = offline ? "Offline · tap to retry" : this.state.countsUnavailable ? "Live counts unavailable" : "";
      col.header("Projects", {
        back: true,
        color: C.text,
        sub,
        subColor: offline ? C.err : C.warn,
        gapAfter: u(8),
        onTap: () => {
          if (this.state.loading) { toast("Already refreshing"); return; }
          if (this.state.loadingMore) { this.state.wantRefresh = true; toast("Refreshing next…"); return; }
          toast("Refreshing");
          this.load(true);
        },
      });

      col.pills([{
        label: "+ New scratch thread",
        variant: (this.state.error && !this.state.items.length) ? "secondary" : "primary", // one primary: Retry
        onTap: () => push({ url: "page/gt/compose/index.page", params: JSON.stringify({ target: "new", mode: "voice" }) }),
      }], { h: u(52), size: u(18), gapAfter: u(10) });

      if (this.state.error && !this.state.items.length) {
        col.errorCard("Can't load projects", this.state.error, {
          loading: this.state.loading,
          onRetry: () => { this.state.sig = ""; this.load(true); this.render(); },
        });
      } else if (!this.state.loaded && this.state.loading) {
        col.gap(u(80));
        col.text("Loading…", { color: C.text3, alignH: align.CENTER_H });
      } else if (!this.state.items.length) {
        col.gap(u(80));
        col.text("No projects", { color: C.text3, alignH: align.CENTER_H });
      } else {
        for (const p of this.state.items) {
          const need = p.attentionCount || 0;
          const work = p.activeCount || 0;
          const statusParts = [];
          if (need) statusParts.push(`${need} need${need === 1 ? "s" : ""} you`);
          if (work) statusParts.push(`${work} working`);
          if (!statusParts.length && p.pinned) statusParts.push("Pinned");
          const statusMeta = statusParts.join(" · ");
          // Two statuses: "N needs you" (warn) · "N working" (accent) with a muted separator.
          const split = need && work;
          const pid = p.id;
          // Look up the live project object by id so quiet polls that update lastUsed refresh ages accurately.
          const rightFn = p.lastUsed ? () => {
            const cur = (this.state.byId && this.state.byId[pid]) || p;
            return cur.lastUsed ? timeAgo(cur.lastUsed) : "";
          } : null;
          // The left bar is status only (warn = needs you, accent = working), matching Home.
          const barColor = need ? C.warn : work ? C.accent : null;
          col.listItem({
            title: p.title || "Untitled",
            meta: split ? statusParts[1] : statusMeta,
            metaLead: split ? statusParts[0] : "",
            metaRestColor: C.accent,
            metaColor: need ? C.warn : work ? C.accent : C.text3,
            rightFn,
            barColor,
            bgColor: need ? C.warnSurface : C.surface,
            pressColor: need ? C.warnPress : C.surfacePress,
            height: statusMeta ? u(76) : u(64),
            wrapTitle: false, // project names are identifiers: one line + ellipsis, never a clipped wrap
            gapAfter: u(8),
            onTap: () => push({ url: "page/gt/home/index.page", params: JSON.stringify({ projectId: p.id, projectTitle: p.title }) }),
          });
        }
        if (this.state.nextOffset != null) {
          const busy = this.state.loadingMore || this.state.wantMore;
          const remaining = Math.max(0, this.state.total - this.state.items.length);
          col.gap(u(4));
          col.pills([{
            label: busy ? "Loading…" : remaining ? `Load more (${remaining} left)` : "Load more",
            variant: "secondary",
            disabled: busy,
            onTap: () => this.loadMore(),
          }], { h: u(52), size: u(18), gapAfter: u(6) });
        }
        if (this.state.countsPartial) {
          col.text("Badges from newest 100 threads", { size: u(16), color: C.text3, alignH: align.CENTER_H });
        }
      }
      col.end({ resetScroll });
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.timer);
      clearInterval(this.state.ageTimer);
    },
  }),
);
