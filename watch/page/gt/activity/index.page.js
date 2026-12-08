// Agent activity timeline: hairline rows, full-row scroll-safe tap to expand, unbounded cursor paging,
// pruned expansion state, in-place header/age updates, and rollback-safe non-jumping live updates.
import { BasePage } from "@zeppos/zml/base-page";
import { align, prop, text_style, widget } from "@zos/ui";
import { Column, C, CONTENT_W, PAD, u, parseParams, strHash, safeScrollTop, chunkText, clampLines, humanActivityStatus, textHeight, timeAgo, wirePress, toast, CARD_PAD_X } from "../../../lib/ui";

const STATUS_COLOR = { failed: C.err, error: C.err, running: C.accent, inProgress: C.accent, in_progress: C.accent, completed: C.text3 };
const PAGE_SIZE = 25;
const AGE_MS = 60000;

Page(
  BasePage({
    state: {
      id: "", title: "", col: null, data: null, byKey: {}, hasLoadedOlder: false, nextBeforePosition: null, emptyHighPos: null,
      pendingData: null, headerSubW: null, error: "", sig: "",
      timer: null, ageTimer: null, loading: false, loadingMore: false, wantMore: false, wantRefresh: false,
      paused: false, destroyed: false, expanded: {},
    },

    indexItems(items) {
      const map = Object.create(null);
      (items || []).forEach((it, i) => { map[this.itemKey(it, i)] = it; });
      this.state.byKey = map;
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.id = p.id || "";
      this.state.title = p.title || "";
      this.state.expanded = Object.create(null);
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
      }, AGE_MS);
    },

    itemKey(it, idx) {
      return String(it.id || `${it.at || ""}_${it.kind}_${idx}`);
    },

    pruneExpanded(items) {
      const live = Object.create(null);
      (items || []).forEach((it, i) => { live[this.itemKey(it, i)] = true; });
      const next = Object.create(null);
      Object.keys(this.state.expanded || {}).forEach((k) => {
        if (this.state.expanded[k] && live[k]) next[k] = true;
      });
      this.state.expanded = next;
    },

    isReadingLower() {
      return Object.keys(this.state.expanded || {}).some((k) => this.state.expanded[k]) || Math.abs(safeScrollTop()) > u(60);
    },

    /** Single source for the header subtitle (used by render and in-place poll updates). */
    headerSubMeta() {
      const status = (this.state.data && this.state.data.thread && this.state.data.thread.status) || "";
      const running = /running|starting|queued|preparing/.test(status);
      const failed = status === "failed";
      const offline = Boolean(this.state.error && this.state.data);
      if (offline) return { text: "Offline · tap to retry", color: C.err };
      if (this.state.pendingData) return { text: "New steps · tap to show", color: C.accent };
      const runLabel = running ? "Working" : failed ? "Failed" : "";
      return {
        text: [runLabel, this.state.title].filter(Boolean).join(" · "),
        color: running ? C.accent : failed ? C.err : C.text3,
      };
    },

    updateHeaderSubInPlace() {
      const w = this.state.headerSubW;
      if (!w) return;
      const { text, color } = this.headerSubMeta();
      try {
        w.setProperty(prop.TEXT, text);
        w.setProperty(prop.COLOR, color);
      } catch (e) {
        // widget gone
      }
    },

    mergeTopWithOlder(topData) {
      const fresh = (topData && topData.items) || [];
      const prior = (this.state.data && this.state.data.items) || [];
      const topNextBp = topData && topData.nextBeforePosition != null ? topData.nextBeforePosition : null;
      const topHasMore = Boolean(topData && topData.hasMore && topNextBp != null);
      const topPos = topData && typeof topData.topPosition === "number" ? topData.topPosition : null;
      const touchesEmptyStretch = this.state.emptyHighPos == null || topNextBp == null || topNextBp <= this.state.emptyHighPos + 1;
      if (!topData || !topHasMore || !this.state.hasLoadedOlder) {
        return {
          thread: topData && topData.thread,
          items: fresh,
          hasMore: topHasMore,
          nextBeforePosition: topNextBp,
          hasLoadedOlder: false,
          emptyHighPos: !fresh.length ? topPos : null,
        };
      }
      // Empty top scan keeps strictly older steps ONLY when the scan boundary connects contiguously (no unscanned gap above prior).
      if (!fresh.length) {
        const surviving = prior.filter((it) => typeof it.position !== "number" || it.position < topNextBp);
        const kept = surviving.length > 0;
        const maxPriorPos = prior.reduce(
          (mx, it) => (typeof it.position === "number" && (mx === null || it.position > mx) ? it.position : mx),
          null,
        );
        const priorConnected = kept && maxPriorPos != null && topNextBp <= maxPriorPos + 1;
        const emptyConnected = !prior.length && touchesEmptyStretch;
        if (!priorConnected && !emptyConnected) {
          return {
            thread: topData.thread,
            items: [],
            hasMore: topHasMore,
            nextBeforePosition: topNextBp,
            hasLoadedOlder: false,
            emptyHighPos: topPos,
          };
        }
        const prevAdvanced = this.state.nextBeforePosition == null || this.state.nextBeforePosition < topNextBp;
        const nextBeforePosition = (priorConnected || prevAdvanced) ? this.state.nextBeforePosition : topNextBp;
        const emptyHighPos = emptyConnected && prevAdvanced
          ? (topPos != null && this.state.emptyHighPos != null ? Math.max(this.state.emptyHighPos, topPos) : (topPos != null ? topPos : this.state.emptyHighPos))
          : (!priorConnected ? topPos : null);
        return {
          thread: topData.thread,
          items: priorConnected ? surviving : [],
          hasMore: nextBeforePosition != null,
          nextBeforePosition,
          hasLoadedOlder: priorConnected || prevAdvanced,
          emptyHighPos,
        };
      }
      if (!prior.length) {
        // Keep an advanced empty-stretch cursor ONLY when the top scan did not hit the PAGE_SIZE cap AND overlaps the known-empty stretch.
        const prevAdvanced = fresh.length < PAGE_SIZE && touchesEmptyStretch && this.state.hasLoadedOlder && (
          this.state.nextBeforePosition == null
          || topNextBp == null
          || this.state.nextBeforePosition < topNextBp
        );
        const nextBeforePosition = prevAdvanced ? this.state.nextBeforePosition : topNextBp;
        return {
          thread: topData.thread,
          items: fresh,
          hasMore: nextBeforePosition != null,
          nextBeforePosition,
          hasLoadedOlder: prevAdvanced,
          emptyHighPos: null,
        };
      }
      const seen = Object.create(null);
      const priorById = Object.create(null);
      prior.forEach((it) => { priorById[it.id] = true; });
      let oldestFreshPos = null;
      let overlapsPrior = false;
      fresh.forEach((it) => {
        seen[it.id] = true;
        if (priorById[it.id]) overlapsPrior = true;
        if (typeof it.position === "number" && (oldestFreshPos === null || it.position < oldestFreshPos)) oldestFreshPos = it.position;
      });
      // If 25+ brand-new steps arrived with zero overlap, reset to the fresh top page so older paging stays contiguous.
      if (!overlapsPrior) {
        return {
          thread: topData.thread,
          items: fresh,
          hasMore: topHasMore,
          nextBeforePosition: topNextBp,
          hasLoadedOlder: false,
        };
      }
      // Merge from ALL previously loaded items (incl. items pushed out of the top 25) so no mid-timeline gap ever forms.
      const survivingOlder = prior.filter((it) => {
        if (seen[it.id]) return false;
        if (oldestFreshPos !== null && typeof it.position === "number" && it.position >= oldestFreshPos) return false;
        return true;
      });
      const keptOlder = survivingOlder.length > 0;
      // Preserve an advanced older cursor even if the latest older chunk found only checkpoints.
      const prevAdvanced = this.state.hasLoadedOlder && (
        this.state.nextBeforePosition == null
        || topNextBp == null
        || this.state.nextBeforePosition < topNextBp
      );
      const nextBeforePosition = (keptOlder || prevAdvanced) ? this.state.nextBeforePosition : topNextBp;
      return {
        thread: topData.thread,
        items: fresh.concat(survivingOlder),
        hasMore: nextBeforePosition != null,
        nextBeforePosition,
        hasLoadedOlder: keptOlder || prevAdvanced,
      };
    },

    load(force) {
      if (this.state.destroyed || this.state.loading || this.state.loadingMore) return;
      this.state.loading = true;
      this.request({ method: "thread.activity", params: { id: this.state.id, limit: PAGE_SIZE } }, { timeout: 18000 })
        .then((raw) => {
          if (this.state.destroyed) return;
          this.state.error = "";
          const merged = this.mergeTopWithOlder(raw);
          // Don't yank the user's reading position when background steps arrive while scrolled/expanded.
          if (!force && this.state.data && this.isReadingLower()) {
            const nextSig = this.sigFor(merged, "");
            if (nextSig === this.sigFor(this.state.data, "")) {
              // Server matches what's already shown (including after a rollback): clear stale pendingData and update live timestamps.
              this.state.pendingData = null;
              this.state.data.items = merged.items;
              this.indexItems(merged.items);
              this.updateHeaderSubInPlace();
              if (this.state.col) this.state.col.refreshAges();
            } else {
              this.state.pendingData = merged;
              this.updateHeaderSubInPlace();
            }
            return;
          }
          this.state.pendingData = null;
          this.state.hasLoadedOlder = merged.hasLoadedOlder;
          this.state.nextBeforePosition = merged.nextBeforePosition;
          this.state.emptyHighPos = merged.emptyHighPos != null ? merged.emptyHighPos : null;
          this.state.data = { thread: merged.thread, items: merged.items, hasMore: merged.hasMore };
          this.indexItems(merged.items);
          this.pruneExpanded(merged.items);
        })
        .catch((err) => {
          if (this.state.destroyed) return;
          this.state.error = (err && err.message) || "Could not load";
          if (this.state.data) this.updateHeaderSubInPlace();
        })
        .finally(() => {
          this.state.loading = false;
          if (this.state.destroyed) return;
          if (this.state.wantMore) {
            this.state.wantMore = false;
            if (this.state.nextBeforePosition != null) {
              this.loadMore();
              return;
            }
            force = true;
          }
          const sig = this.signature();
          if (force || sig !== this.state.sig) {
            this.state.sig = sig;
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render({ resetScroll: !this.state.data }); });
          } else if (this.state.col) {
            this.state.col.refreshAges();
          }
          this.schedule();
        });
    },

    loadMore() {
      if (this.state.destroyed || this.state.loadingMore || this.state.nextBeforePosition == null) return;
      if (this.state.loading) {
        this.state.wantMore = true;
        this.render();
        return;
      }
      this.state.loadingMore = true;
      this.state.pendingData = null;
      this.render();
      // Automatically skip up to 2 extra checkpoint-only chunks so "Load older steps" surfaces real steps cleanly.
      const scanChunk = (bp, triesLeft) => this.request({
        method: "thread.activity",
        params: { id: this.state.id, limit: PAGE_SIZE, beforePosition: bp },
      }).then((page) => {
        if (this.state.destroyed) return null;
        const found = (page && page.items) || [];
        const nextBp = page && page.nextBeforePosition != null ? page.nextBeforePosition : null;
        if (!found.length && nextBp != null && nextBp < bp && triesLeft > 0) {
          return scanChunk(nextBp, triesLeft - 1);
        }
        return { page, found, nextBp };
      });
      scanChunk(this.state.nextBeforePosition, 2)
        .then((res) => {
          if (!res || this.state.destroyed) return;
          const seen = Object.create(null);
          const current = (this.state.data && this.state.data.items) || [];
          current.forEach((it) => { seen[it.id] = true; });
          const added = res.found.filter((it) => {
            if (seen[it.id]) return false;
            seen[it.id] = true;
            return true;
          });
          this.state.hasLoadedOlder = true;
          this.state.nextBeforePosition = res.nextBp;
          const combined = current.concat(added);
          this.state.data = {
            thread: (this.state.data && this.state.data.thread) || (res.page && res.page.thread),
            items: combined,
            hasMore: Boolean(res.page && res.page.hasMore && res.nextBp != null),
          };
          this.indexItems(combined);
          this.state.error = "";
          if (!added.length) toast(res.nextBp != null ? "Skipped checkpoints — tap again" : "No older steps");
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

    schedule() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      const src = this.state.pendingData || this.state.data;
      const status = (src && src.thread && src.thread.status) || "";
      const running = /running|starting|queued|preparing/.test(status);
      const delay = running ? 5000 : this.state.error ? 10000 : 20000;
      this.state.timer = setTimeout(() => this.load(false), delay);
    },

    sigFor(d, error) {
      if (!d) return `e:${error}:${this.state.loading}`;
      const rowSig = (d.items || []).map((it, i) => `${this.itemKey(it, i)}:${it.status}:${strHash(it.detail || it.text || "")}`).join(",");
      return [d.thread && d.thread.status, d.hasMore ? 1 : 0, rowSig, error].join("|");
    },

    signature() {
      return this.sigFor(this.state.data, this.state.error);
    },

    applyPendingOrRefresh() {
      if (this.state.error && this.state.data) {
        if (this.state.loading) {
          toast("Already refreshing");
          return;
        }
        toast("Retrying");
        this.load(true);
        return;
      }
      if (this.state.pendingData) {
        const p = this.state.pendingData;
        this.state.pendingData = null;
        this.state.hasLoadedOlder = Boolean(p.hasLoadedOlder);
        this.state.nextBeforePosition = p.nextBeforePosition != null ? p.nextBeforePosition : null;
        this.state.emptyHighPos = p.emptyHighPos != null ? p.emptyHighPos : null;
        this.state.data = { thread: p.thread, items: p.items || [], hasMore: Boolean(p.hasMore) };
        this.indexItems(this.state.data.items);
        this.pruneExpanded(this.state.data.items);
        this.state.sig = this.signature();
        this.render({ resetScroll: true });
        return;
      }
      if (this.state.loading) {
        toast("Already refreshing");
        return;
      }
      if (this.state.loadingMore) {
        this.state.wantRefresh = true;
        toast("Refreshing next…");
        return;
      }
      toast("Refreshing");
      this.load(true);
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      col.clear();
      // Status lives in the subtitle (same pattern as the thread header); the title stays a plain "Activity".
      const subMeta = this.headerSubMeta();
      const hdr = col.header("Activity", {
        back: true,
        color: C.text,
        sub: subMeta.text,
        subColor: subMeta.color,
        reserveSub: true,
        gapAfter: u(10),
        onTap: () => this.applyPendingOrRefresh(),
      });
      this.state.headerSubW = hdr.subW;

      if (this.state.error && !this.state.data) {
        col.errorCard("Can't load activity", this.state.error, {
          loading: this.state.loading,
          onRetry: () => { this.state.sig = ""; this.load(true); this.render(); },
        });
        col.end({ resetScroll: true });
        return;
      }

      const items = (this.state.data && this.state.data.items) || [];
      if (!this.state.data) {
        col.gap(u(80));
        col.text("Loading…", { color: C.text3, alignH: align.CENTER_H });
      } else if (!items.length) {
        col.gap(u(80));
        col.text(this.state.data.hasMore ? "Only checkpoints recently" : "No recent steps", { color: C.text3, alignH: align.CENTER_H });
      }

      items.forEach((it, idx) => {
        const dotColor = STATUS_COLOR[it.status] || C.text3; // unknown/empty status is neutral, not "running"
        const key = this.itemKey(it, idx);
        // Look up live item by key so quiet polls that bump updatedAt refresh row ages accurately.
        const metaFn = () => {
          const cur = (this.state.byKey && this.state.byKey[key]) || it;
          return [cur.kind, humanActivityStatus(cur.status), timeAgo(cur.at)].filter(Boolean).join(" · ");
        };
        const expanded = Boolean(this.state.expanded[key]);
        const bodyX = PAD + u(30);
        const bodyW = CONTENT_W - u(30) - CARD_PAD_X;
        const full = String(it.detail || it.text || "—");
        const clamped = clampLines(full, 2, u(19), bodyW);
        const canExpand = clamped.clipped;

        const chunks = expanded ? chunkText(full, 360) : [clamped.text];
        const chunkHeights = chunks.map((ch) => textHeight(ch, u(19), bodyW));
        const trimH = expanded && it.truncated ? u(20) : 0;
        const cueH = canExpand ? u(22) : 0;
        const rowH = u(12) + u(24) + u(4) + chunkHeights.reduce((a, b) => a + b, 0) + trimH + cueH + u(12);

        const top = col.y;
        const bg = col.add(widget.FILL_RECT, { x: PAD, y: top, w: CONTENT_W, h: rowH, radius: u(16), color: C.surface });
        const parts = [bg];
        parts.push(col.add(widget.CIRCLE, { center_x: PAD + u(16), center_y: top + u(24), radius: u(6), color: dotColor }));
        const metaW = col.add(widget.TEXT, {
          x: bodyX, y: top + u(12), w: bodyW, h: u(24), text: metaFn(), text_size: u(16),
          color: dotColor === C.err || dotColor === C.accent ? dotColor : C.text3,
          align_h: align.LEFT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        });
        col.trackAge(metaW, metaFn);
        parts.push(metaW);
        let cy = top + u(38);
        chunks.forEach((ch, ci) => {
          parts.push(col.add(widget.TEXT, {
            x: bodyX, y: cy, w: bodyW, h: chunkHeights[ci], text: ch, text_size: u(19), color: C.text,
            align_h: align.LEFT, align_v: align.TOP, text_style: text_style.WRAP,
          }));
          cy += chunkHeights[ci];
        });
        if (expanded && it.truncated) {
          parts.push(col.add(widget.TEXT, {
            x: bodyX, y: cy, w: bodyW, h: trimH, text: "Trimmed — full text in T3",
            text_size: u(16), color: C.text3, align_h: align.LEFT, align_v: align.CENTER_V,
          }));
          cy += trimH;
        }
        if (canExpand) {
          parts.push(col.add(widget.TEXT, {
            x: bodyX, y: cy, w: bodyW, h: cueH,
            text: expanded ? "Tap to collapse" : "Tap to expand",
            text_size: u(16), color: C.accent, align_h: align.LEFT, align_v: align.CENTER_V,
          }));
          wirePress(bg, parts, C.surface, C.surfacePress, () => {
            this.state.expanded[key] = !this.state.expanded[key];
            this.render();
          }, col);
        }

        col.y = top + rowH + u(8);
      });

      const hasMore = Boolean(this.state.data && this.state.data.hasMore && this.state.nextBeforePosition != null);
      if (hasMore) {
        const busy = Boolean(this.state.loadingMore || this.state.wantMore);
        col.gap(u(6));
        col.pills([{
          label: busy ? "Loading…" : "Load older steps",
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
