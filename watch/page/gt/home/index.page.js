// Thread inbox: triage-sorted (Needs you -> Working -> Failed -> Recent) with 1-tap Projects, Limits & Remote.
// Instant localStorage cache on open, 14s BLE wake retry, multi-page verification, and in-place age updates.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { localStorage } from "@zos/storage";
import { align, widget } from "@zos/ui";
import { Column, C, W, u, parseParams, isTimeoutError, safeScrollTop, humanStatus, statusColor, statusBarColor, triageRank, timeAgo, toast } from "../../../lib/ui";

const REFRESH_MS = 15000;
const AGE_MS = 60000;
const PAGE_SIZE = 20;
const API_MAX_PAGE = 100;
const READ_TIMEOUT_MS = 14000;
const HOME_CACHE_KEY = "t3_home_threads_v1";

function readHomeCache() {
  try {
    if (typeof localStorage === "undefined" || !localStorage || typeof localStorage.getItem !== "function") return null;
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.threads) || !parsed.threads.length) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function writeHomeCache(threads, nextCursor, direct) {
  try {
    if (typeof localStorage === "undefined" || !localStorage || typeof localStorage.setItem !== "function") return;
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({
      threads: (threads || []).slice(0, PAGE_SIZE),
      nextCursor: nextCursor != null ? nextCursor : null,
      direct: Boolean(direct),
      at: Date.now(),
    }));
  } catch (e) {
    // ignore storage quota errors
  }
}

Page(
  BasePage({
    state: {
      col: null, timer: null, ageTimer: null, loading: false, loadingMore: false, wantLoadMore: false, wantRefresh: false,
      gen: 0, paused: false, destroyed: false, direct: false, fromCache: false, wakeRetried: false,
      threads: [], byId: {}, nextCursor: null, limit: PAGE_SIZE, error: "", sig: "", projectId: "", projectTitle: "",
    },

    indexThreads(list) {
      const map = Object.create(null);
      (list || []).forEach((t) => { map[t.id] = t; });
      this.state.byId = map;
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.projectId = p.projectId || "";
      this.state.projectTitle = p.projectTitle || "";
    },

    build() {
      this.state.col = new Column(u(14));
      if (!this.state.projectId) {
        const cached = readHomeCache();
        if (cached) {
          this.state.threads = cached.threads;
          this.indexThreads(cached.threads);
          this.state.nextCursor = cached.nextCursor;
          this.state.direct = Boolean(cached.direct);
          this.state.fromCache = true;
        }
      }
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
      }, AGE_MS);
    },

    sortThreads(items) {
      return items.slice().sort(
        (a, b) => triageRank(a) - triageRank(b) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
      );
    },

    fetchPages(targetCount, gen, attempt = 0) {
      const OVERLAP = 10;
      const all = [];
      const seen = Object.create(null);
      let pages = 0;
      let lastReqCursor = 0;
      const verifyEarlier = (start, finalNextCursor, finalDirect) => {
        if (start >= lastReqCursor) return Promise.resolve({ items: all, nextCursor: finalNextCursor, direct: finalDirect });
        const checkLen = Math.min(API_MAX_PAGE, lastReqCursor - start);
        return this.request({
          method: "threads.list",
          params: { limit: checkLen, cursor: start || undefined, projectId: this.state.projectId || undefined },
        }, { timeout: READ_TIMEOUT_MS }).then((vData) => {
          if (this.state.destroyed || this.state.gen !== gen) return null;
          const vItems = (vData && vData.items) || [];
          let shifted = vItems.length < checkLen;
          for (let k = 0; !shifted && k < checkLen; k++) {
            const exp = all[start + k];
            const got = vItems[k];
            if (!got || !exp || got.id !== exp.id) shifted = true;
          }
          if (shifted) {
            if (attempt < 3) return this.fetchPages(targetCount, gen, attempt + 1);
            return Promise.reject(new Error("Thread list shifted during refresh"));
          }
          return verifyEarlier(start + checkLen, finalNextCursor, finalDirect);
        });
      };
      const step = (cursor) => {
        const remaining = targetCount - all.length;
        const useOverlap = cursor > 0 && all.length >= cursor;
        const reqCursor = useOverlap ? Math.max(0, cursor - OVERLAP) : cursor;
        const overlapCount = useOverlap ? cursor - reqCursor : 0;
        const pageLimit = Math.min(API_MAX_PAGE, Math.max(1, remaining + overlapCount));
        return this.request({
          method: "threads.list",
          params: { limit: pageLimit, cursor: reqCursor || undefined, projectId: this.state.projectId || undefined },
        }, { timeout: READ_TIMEOUT_MS }).then((data) => {
          if (this.state.destroyed || this.state.gen !== gen) return null;
          pages += 1;
          lastReqCursor = reqCursor;
          const items = (data && data.items) || [];
          // Compare the entire overlap slice AND detect cross-boundary swaps where an earlier-page row reappears past overlap.
          if (useOverlap && overlapCount > 0) {
            let shifted = items.length < overlapCount;
            for (let k = 0; !shifted && k < overlapCount; k++) {
              const exp = all[reqCursor + k];
              const got = items[k];
              if (!got || !exp || got.id !== exp.id) shifted = true;
            }
            for (let k = overlapCount; !shifted && k < items.length; k++) {
              if (items[k] && seen[items[k].id]) shifted = true;
            }
            if (shifted) {
              if (attempt < 3) return this.fetchPages(targetCount, gen, attempt + 1);
              return Promise.reject(new Error("Thread list shifted during refresh"));
            }
          }
          items.forEach((t) => {
            if (!seen[t.id]) {
              seen[t.id] = true;
              all.push(t);
            }
          });
          const nextCursor = data && data.nextCursor != null ? data.nextCursor : null;
          const direct = Boolean(data && data.direct);
          if (all.length < targetCount && nextCursor != null && items.length > 0 && nextCursor > cursor) {
            return step(nextCursor);
          }
          if (pages > 1 && lastReqCursor > 0) {
            return verifyEarlier(0, nextCursor, direct);
          }
          return { items: all, nextCursor, direct };
        });
      };
      return step(0);
    },

    load(force) {
      if (this.state.loading || this.state.loadingMore || this.state.destroyed) return;
      this.state.loading = true;
      const gen = ++this.state.gen;
      // Refresh the entire currently loaded range (paginating in 100-row chunks if >100) so rows
      // never drop at the 100-row boundary and deleted rows past 100 vanish immediately.
      this.fetchPages(this.state.limit, gen)
        .then((data) => {
          if (!data || this.state.destroyed || this.state.gen !== gen) return;
          const fresh = data.items || [];
          const freshCursor = data.nextCursor != null ? data.nextCursor : null;
          this.state.direct = Boolean(data.direct);
          const freshById = Object.create(null);
          fresh.forEach((t) => { freshById[t.id] = t; });
          const scrolled = Math.abs(safeScrollTop()) > u(40);

          if (scrolled && !force && this.state.threads.length) {
            const seen = Object.create(null);
            const promoted = [];
            const kept = [];
            this.state.threads.forEach((old) => {
              const cur = freshById[old.id];
              if (!cur) return;
              seen[cur.id] = true;
              if (cur.attention && !old.attention) promoted.push(cur);
              else kept.push(cur);
            });
            const added = fresh.filter((t) => !seen[t.id]);
            const addedUrgent = added.filter((t) => t.attention || t.active);
            const addedRest = added.filter((t) => !t.attention && !t.active);
            this.state.threads = this.sortThreads(promoted.concat(addedUrgent)).concat(kept).concat(addedRest);
          } else {
            this.state.threads = this.sortThreads(fresh);
          }
          this.indexThreads(this.state.threads);
          this.state.nextCursor = freshCursor;
          this.state.fromCache = false;
          this.state.wakeRetried = true;
          this.state.error = "";
          if (!this.state.projectId && this.state.threads.length) {
            writeHomeCache(this.state.threads, freshCursor, this.state.direct);
          }
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          // On cold start, a sleeping Zepp side-service can drop the first BLE packet; auto-retry once immediately instead of waiting 60s.
          if (!this.state.wakeRetried && isTimeoutError(err)) {
            this.state.wakeRetried = true;
            this.state.wantRefresh = true;
            return;
          }
          this.state.error = (err && err.message) || "Offline";
        })
        .finally(() => {
          this.state.loading = false;
          if (this.state.destroyed) return;
          if (this.state.wantRefresh) {
            this.state.wantRefresh = false;
            this.load(true);
            return;
          }
          if (this.state.wantLoadMore) {
            this.state.wantLoadMore = false;
            if (this.state.nextCursor != null) {
              this.loadMore();
              return;
            }
            // Cursor disappeared during poll; clear Loading… and resume polling cleanly.
            force = true;
          }
          const sig = this.signature();
          if (force || sig !== this.state.sig) {
            this.state.sig = sig;
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render({ resetScroll: !this.state.threads.length }); });
          } else if (this.state.col) {
            this.state.col.refreshAges();
          }
          this.schedule();
        });
    },

    loadMore() {
      if (this.state.loadingMore || this.state.nextCursor == null || this.state.destroyed) return;
      if (this.state.loading) {
        this.state.wantLoadMore = true;
        this.render();
        return;
      }
      this.state.loadingMore = true;
      const gen = ++this.state.gen;
      const nextTarget = this.state.threads.length + PAGE_SIZE;
      this.render();
      // Fetch 0..nextTarget with overlap shift-detection so rows promoted before Load more are never skipped.
      this.fetchPages(nextTarget, gen)
        .then((data) => {
          if (!data || this.state.destroyed || this.state.gen !== gen) return;
          const fresh = data.items || [];
          const freshById = Object.create(null);
          fresh.forEach((t) => { freshById[t.id] = t; });
          const seen = Object.create(null);
          const merged = [];
          this.state.threads.forEach((old) => {
            const cur = freshById[old.id];
            if (cur) {
              seen[cur.id] = true;
              merged.push(cur);
            }
          });
          fresh.forEach((t) => {
            if (!seen[t.id]) {
              seen[t.id] = true;
              merged.push(t);
            }
          });
          this.state.threads = merged;
          this.indexThreads(merged);
          this.state.limit = Math.max(this.state.limit, nextTarget, merged.length);
          this.state.nextCursor = data.nextCursor != null ? data.nextCursor : null;
          this.state.direct = Boolean(data.direct);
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
        this.state.error,
        this.state.nextCursor,
        this.state.direct ? 1 : 0,
        this.state.fromCache ? 1 : 0,
        this.state.threads.map((t) => `${t.id}:${t.title}:${t.project}:${t.status}:${t.attention ? 1 : 0}:${t.blockedOnThreadWait ? 1 : 0}`).join(","),
      ].join("|");
    },

    schedule() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      this.state.timer = setTimeout(() => this.load(), REFRESH_MS);
    },

    newThread(mode) {
      push({
        url: "page/gt/compose/index.page",
        params: JSON.stringify({ target: "new", mode, projectId: this.state.projectId, projectTitle: this.state.projectTitle }),
      });
    },

    headerMeta() {
      const offline = Boolean(this.state.error && this.state.threads.length);
      if (this.state.projectTitle) {
        return {
          title: this.state.projectTitle,
          color: C.text,
          sub: offline ? "Offline · tap to retry" : "",
          subColor: C.err,
        };
      }
      if (offline) {
        // Rendered as a tappable danger banner (see render) so retry reads as an action.
        return { title: "", offline: true };
      }
      const updating = Boolean(this.state.fromCache && this.state.loading);
      const need = this.state.threads.filter((t) => t.attention).length;
      if (need) return { title: `${need} need${need === 1 ? "s" : ""} you`, color: C.warn, sub: updating ? "Updating…" : "", subColor: C.text3 };
      const work = this.state.threads.filter((t) => t.active).length;
      if (work) return { title: `${work} working`, color: C.accent, sub: updating ? "Updating…" : "", subColor: C.text3 };
      // Calm inbox: no app-name title — the list starts right below the corner-safe nav row.
      return { title: "", color: C.text2, sub: "", subColor: C.text3 };
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      col.clear();
      const hdr = this.headerMeta();
      if (!hdr.title) {
        // Calm inbox: no app title. A quiet "Updating…" only while a cached list refreshes.
        if (this.state.fromCache && this.state.loading) {
          col.add(widget.TEXT, {
            x: u(100), y: u(8), w: W - u(200), h: u(24), text: "Updating…", text_size: u(16), color: C.text3,
            align_h: align.CENTER_H, align_v: align.CENTER_V,
          });
        }
        col.y = u(36);
      } else col.header(hdr.title, {
        back: Boolean(this.state.projectId),
        color: hdr.color,
        sub: hdr.sub,
        subColor: hdr.subColor,
        gapAfter: u(8),
        onTap: () => {
          if (this.state.loading) { toast("Already refreshing"); return; }
          if (this.state.loadingMore) { this.state.wantRefresh = true; toast("Refreshing next…"); return; }
          toast("Refreshing");
          this.load(true);
        },
      });

      if (this.state.projectId) {
        col.pills([
          { label: "+ Voice", variant: (this.state.error && !this.state.threads.length) ? "secondary" : "primary", w: 1.8, onTap: () => this.newThread("voice") },
          { label: "+ Type", variant: "secondary", w: 1, onTap: () => this.newThread("text") },
        ], { h: u(52), size: u(19), gapAfter: u(10) });
      } else {
        col.pills([
          { label: "Projects", variant: "secondary", w: 1.15, onTap: () => push({ url: "page/gt/projects/index.page" }) },
          { label: "Limits", variant: "secondary", w: 0.95, onTap: () => push({ url: "page/gt/usage/index.page" }) },
          {
            label: this.state.direct ? "PC off" : "Remote",
            variant: "secondary",
            w: 0.95,
            disabled: this.state.direct,
            onTap: () => push({ url: "page/gt/remote/index.page", params: "{}" }),
          },
        ], { h: u(46), size: u(17), gap: u(6), gapAfter: u(10) });
      }

      if (hdr.offline) {
        col.banner(this.state.loading ? "Retrying…" : "Offline · tap to retry", {
          tone: "danger",
          onTap: () => {
            if (this.state.loading) { toast("Already retrying"); return; }
            this.state.sig = "";
            this.load(true);
            this.render();
          },
          gapAfter: u(4),
        });
        col.text(this.state.error, { size: u(16), color: C.text3, alignH: align.CENTER_H, gapAfter: u(8) });
      }

      if (this.state.error && !this.state.threads.length) {
        col.errorCard("Can't reach T3", this.state.error, {
          loading: this.state.loading,
          onRetry: () => { this.state.sig = ""; this.load(true); this.render(); },
        });
      } else if (!this.state.threads.length) {
        col.gap(u(80));
        col.text(this.state.loading ? "Loading…" : "No threads", { color: C.text3, alignH: align.CENTER_H });
      }

      for (const t of this.state.threads) {
        const title = (t.title || "").trim() || "Untitled";
        const tid = t.id;
        // Look up the live thread object by id so quiet polls that only change updatedAt refresh ages accurately.
        const metaFn = () => {
          const cur = (this.state.byId && this.state.byId[tid]) || t;
          return [timeAgo(cur.updatedAt), this.state.projectId ? "" : cur.project].filter(Boolean).join(" · ");
        };
        col.listItem({
          title,
          metaLead: humanStatus(t),
          metaFn,
          metaColor: statusColor(t),
          barColor: statusBarColor(t),
          bgColor: t.attention ? C.warnSurface : C.surface,
          pressColor: t.attention ? C.warnPress : C.surfacePress,
          onTap: () => push({ url: "page/gt/thread/index.page", params: JSON.stringify({ id: t.id, title }) }),
        });
      }

      if (this.state.nextCursor != null) {
        const busy = this.state.loadingMore || this.state.wantLoadMore;
        col.gap(u(4));
        col.pills([{
          label: busy ? "Loading…" : "Load more",
          variant: "secondary",
          disabled: busy,
          onTap: () => this.loadMore(),
        }], { h: u(52), size: u(18) });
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
