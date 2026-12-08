// Thread reader: compact header + balanced 1-row reply bar, latest message in full, in-place age ticks.
// Persists staged multi-question answers across Zepp back() rebuilds; handles direct/bridge modes cleanly.
import { BasePage } from "@zeppos/zml/base-page";
import { push } from "@zos/router";
import { align, prop } from "@zos/ui";
import { Column, C, CONTENT_W, CARD_PAD_X, PAD, u, parseParams, strHash, isTimeoutError, safeScrollTop, chunkText, clampLines, humanStatus, statusColor, timeAgo, toast } from "../../../lib/ui";

const KIND_LABEL = { image: "Image", html: "Page", web: "Web", video: "Video" };
const PAGE_SIZE = 6;
const OLDER_PAGE = 8;
const AGE_MS = 60000;

function stagedStore(threadId) {
  const gd = getApp()._options.globalData;
  if (!gd.stagedByThread) gd.stagedByThread = {};
  if (!gd.stagedByThread[threadId]) gd.stagedByThread[threadId] = {};
  return gd.stagedByThread[threadId];
}

Page(
  BasePage({
    state: {
      id: "", title: "", col: null, data: null, msgByKey: {}, pendingData: null, headerSubW: null, error: "",
      hasLoadedOlder: false, nextBeforePosition: null, emptyHighPos: null,
      timer: null, ageTimer: null, sig: "", gen: 0, loading: false, loadingOlder: false, wantOlder: false, wantReload: false,
      answering: false, answeringKey: "", answeredIds: {},
      paused: false, destroyed: false, expanded: {}, staged: {},
    },

    indexMessages(messages) {
      const map = Object.create(null);
      (messages || []).forEach((m, i) => { map[this.msgKey(m, i)] = m; });
      this.state.msgByKey = map;
    },

    msgKey(m, idx) {
      return String(m.id || `${m.role}_${m.at || idx}`);
    },

    pruneExpanded(messages) {
      const live = Object.create(null);
      (messages || []).forEach((m, i) => { live[this.msgKey(m, i)] = true; });
      const next = Object.create(null);
      Object.keys(this.state.expanded || {}).forEach((k) => {
        if (this.state.expanded[k] && live[k]) next[k] = true;
      });
      this.state.expanded = next;
    },

    isReadingOlder() {
      return Math.abs(safeScrollTop()) > u(60) || Object.keys(this.state.expanded || {}).some((k) => this.state.expanded[k]);
    },

    updateHeaderSubInPlace() {
      const w = this.state.headerSubW;
      if (!w) return;
      const d = this.state.data;
      const pending = this.state.pendingData;
      let text = "";
      let color = C.text3;
      if (this.state.error && d) {
        text = "Offline · tap to retry";
        color = C.err;
      } else if (pending) {
        const hadQ = Boolean(d && d.questions && d.questions.length);
        const hasNewQ = Boolean(pending.questions && pending.questions.length && !hadQ);
        text = hasNewQ ? "Question waiting · tap" : "New update · tap to show";
        color = hasNewQ ? C.warn : C.accent;
      } else if (d) {
        text = [humanStatus(d.thread), timeAgo(d.thread.updatedAt)].filter(Boolean).join(" · ");
        color = statusColor(d.thread);
      }
      try {
        w.setProperty(prop.TEXT, text);
        w.setProperty(prop.COLOR, color);
      } catch (e) {
        // widget gone
      }
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.id = p.id || "";
      this.state.title = p.title || "";
      if (!this.state.id) this.state.error = "Bad thread id";
      else this.state.staged = stagedStore(this.state.id);
    },

    consumeStagedAnswer() {
      const gd = getApp()._options.globalData;
      if (gd && gd.stagedAnswer && gd.stagedAnswer.threadId === this.state.id) {
        const a = gd.stagedAnswer;
        gd.stagedAnswer = null;
        const store = stagedStore(this.state.id);
        if (!store[a.requestId]) store[a.requestId] = {};
        store[a.requestId][a.questionId] = a.text;
        this.state.staged = store;
        return true;
      }
      return false;
    },

    build() {
      this.state.col = new Column(u(14));
      // Zepp back() rebuilds this page via onInit/build, so restore staged custom answers here too.
      this.consumeStagedAnswer();
      this.load(true);
      this.render({ resetScroll: true });
      this.startAgeTicker();
    },

    onResume() {
      this.state.paused = false;
      this.startAgeTicker();
      if (this.consumeStagedAnswer()) this.render();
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

    mergeTopWithOlder(topData) {
      const fresh = (topData && topData.messages) || [];
      const prior = (this.state.data && this.state.data.messages) || [];
      const topNextBp = topData && topData.nextBeforePosition != null ? topData.nextBeforePosition : null;
      const topHasMore = Boolean(topData && topData.hasMore && topNextBp != null);
      const topPos = topData && typeof topData.topPosition === "number" ? topData.topPosition : null;
      const touchesEmptyStretch = this.state.emptyHighPos == null || topNextBp == null || topNextBp <= this.state.emptyHighPos + 1;
      if (!topData || !topHasMore || !this.state.hasLoadedOlder) {
        return Object.assign({}, topData, {
          messages: fresh,
          hasMore: topHasMore,
          nextBeforePosition: topNextBp,
          hasLoadedOlder: false,
          emptyHighPos: !fresh.length ? topPos : null,
        });
      }
      // Empty top scan keeps strictly older messages ONLY when the scan boundary connects contiguously (no unscanned gap above prior).
      if (!fresh.length) {
        const surviving = prior.filter((m) => typeof m.position !== "number" || m.position < topNextBp);
        const kept = surviving.length > 0;
        const maxPriorPos = prior.reduce(
          (mx, m) => (typeof m.position === "number" && (mx === null || m.position > mx) ? m.position : mx),
          null,
        );
        const priorConnected = kept && maxPriorPos != null && topNextBp <= maxPriorPos + 1;
        const emptyConnected = !prior.length && touchesEmptyStretch;
        if (!priorConnected && !emptyConnected) {
          return Object.assign({}, topData, {
            messages: [],
            hasMore: topHasMore,
            nextBeforePosition: topNextBp,
            hasLoadedOlder: false,
            emptyHighPos: topPos,
          });
        }
        const prevAdvanced = this.state.nextBeforePosition == null || this.state.nextBeforePosition < topNextBp;
        const nextBeforePosition = (priorConnected || prevAdvanced) ? this.state.nextBeforePosition : topNextBp;
        const emptyHighPos = emptyConnected && prevAdvanced
          ? (topPos != null && this.state.emptyHighPos != null ? Math.max(this.state.emptyHighPos, topPos) : (topPos != null ? topPos : this.state.emptyHighPos))
          : (!priorConnected ? topPos : null);
        return Object.assign({}, topData, {
          messages: priorConnected ? surviving : [],
          hasMore: nextBeforePosition != null,
          nextBeforePosition,
          hasLoadedOlder: priorConnected || prevAdvanced,
          emptyHighPos,
        });
      }
      if (!prior.length) {
        // Keep an advanced empty-stretch cursor ONLY when the top scan did not hit the PAGE_SIZE cap AND overlaps the known-empty stretch.
        const prevAdvanced = fresh.length < PAGE_SIZE && touchesEmptyStretch && this.state.hasLoadedOlder && (
          this.state.nextBeforePosition == null
          || topNextBp == null
          || this.state.nextBeforePosition < topNextBp
        );
        const nextBeforePosition = prevAdvanced ? this.state.nextBeforePosition : topNextBp;
        return Object.assign({}, topData, {
          messages: fresh,
          hasMore: nextBeforePosition != null,
          nextBeforePosition,
          hasLoadedOlder: prevAdvanced,
          emptyHighPos: null,
        });
      }
      const seen = Object.create(null);
      const priorById = Object.create(null);
      prior.forEach((m, i) => { priorById[this.msgKey(m, i)] = true; });
      let oldestFreshPos = null;
      let overlapsPrior = false;
      fresh.forEach((m, i) => {
        const k = this.msgKey(m, i);
        seen[k] = true;
        if (priorById[k]) overlapsPrior = true;
        if (typeof m.position === "number" && (oldestFreshPos === null || m.position < oldestFreshPos)) oldestFreshPos = m.position;
      });
      if (!overlapsPrior) {
        return Object.assign({}, topData, {
          messages: fresh,
          hasMore: topHasMore,
          nextBeforePosition: topNextBp,
          hasLoadedOlder: false,
        });
      }
      const survivingOlder = prior.filter((m, i) => {
        if (seen[this.msgKey(m, i)]) return false;
        if (oldestFreshPos !== null && typeof m.position === "number" && m.position >= oldestFreshPos) return false;
        return true;
      });
      const keptOlder = survivingOlder.length > 0;
      // Preserve an advanced older cursor (e.g., scanned past a long tool-only stretch) even if no older message was found yet.
      const prevAdvanced = this.state.hasLoadedOlder && (
        this.state.nextBeforePosition == null
        || topNextBp == null
        || this.state.nextBeforePosition < topNextBp
      );
      const nextBeforePosition = (keptOlder || prevAdvanced) ? this.state.nextBeforePosition : topNextBp;
      return Object.assign({}, topData, {
        messages: survivingOlder.concat(fresh),
        hasMore: nextBeforePosition != null,
        nextBeforePosition,
        hasLoadedOlder: keptOlder || prevAdvanced,
      });
    },

    load(force) {
      if (!this.state.id || this.state.destroyed || this.state.loading || this.state.loadingOlder) return;
      this.state.loading = true;
      const gen = ++this.state.gen;
      this.request({ method: "thread.get", params: { id: this.state.id, limit: PAGE_SIZE } }, { timeout: 18000 })
        .then((raw) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          if (raw && raw.questions) {
            raw.questions = raw.questions.filter((q) => !this.state.answeredIds[q.requestId]);
          }
          const data = this.mergeTopWithOlder(raw);
          this.state.error = "";
          // Don't yank reading position when a live reply arrives while user is scrolled down or reading an expanded older message.
          if (!force && this.state.data && this.isReadingOlder()) {
            const nextSig = this.sigFor(data, "");
            if (nextSig === this.sigFor(this.state.data, "")) {
              this.state.pendingData = null;
              if (data && data.thread && this.state.data.thread) this.state.data.thread.updatedAt = data.thread.updatedAt;
              if (data && data.messages) this.state.data.messages = data.messages;
              this.indexMessages(this.state.data && this.state.data.messages);
              this.updateHeaderSubInPlace();
              if (this.state.col) this.state.col.refreshAges();
            } else {
              this.state.pendingData = data;
              this.updateHeaderSubInPlace();
            }
            return;
          }
          this.state.pendingData = null;
          this.state.hasLoadedOlder = Boolean(data && data.hasLoadedOlder);
          this.state.nextBeforePosition = data && data.nextBeforePosition != null ? data.nextBeforePosition : null;
          this.state.emptyHighPos = data && data.emptyHighPos != null ? data.emptyHighPos : null;
          this.state.data = data;
          this.indexMessages(data && data.messages);
          this.pruneExpanded(data && data.messages);
          // Only prune staged answers when questions were fetched cleanly (never wipe on questionsError).
          if (data && !data.questionsError) {
            const live = Object.create(null);
            (data.questions || []).forEach((q) => { live[q.requestId] = true; });
            Object.keys(this.state.staged).forEach((rid) => { if (!live[rid]) delete this.state.staged[rid]; });
          }
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          this.state.error = (err && err.message) || "Could not load";
          if (this.state.data) this.updateHeaderSubInPlace();
        })
        .finally(() => {
          this.state.loading = false;
          if (this.state.destroyed) return;
          if (this.state.wantOlder) {
            this.state.wantOlder = false;
            if (this.state.nextBeforePosition != null) {
              this.loadOlder();
              return;
            }
            force = true;
          }
          if (this.state.wantReload) {
            this.state.wantReload = false;
            this.load(true);
            return;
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

    loadOlder() {
      if (!this.state.id || this.state.destroyed || this.state.loadingOlder || this.state.nextBeforePosition == null) return;
      if (this.state.loading) {
        this.state.wantOlder = true;
        this.render();
        return;
      }
      this.state.loadingOlder = true;
      this.state.pendingData = null;
      const gen = ++this.state.gen;
      this.render();
      // Cursor-based older paging walks past arbitrarily long tool-call runs without repeating earlier scans.
      const scanChunk = (bp, triesLeft) => this.request({
        method: "thread.get",
        params: { id: this.state.id, limit: OLDER_PAGE, beforePosition: bp },
      }).then((page) => {
        if (this.state.destroyed || this.state.gen !== gen) return null;
        const found = (page && page.messages) || [];
        const nextBp = page && page.nextBeforePosition != null ? page.nextBeforePosition : null;
        if (!found.length && nextBp != null && nextBp < bp && triesLeft > 0) {
          return scanChunk(nextBp, triesLeft - 1);
        }
        return { page, found, nextBp };
      });
      scanChunk(this.state.nextBeforePosition, 2)
        .then((res) => {
          if (!res || this.state.destroyed || this.state.gen !== gen) return;
          const current = (this.state.data && this.state.data.messages) || [];
          const seen = Object.create(null);
          current.forEach((m, i) => { seen[this.msgKey(m, i)] = true; });
          const added = res.found.filter((m, i) => {
            const k = this.msgKey(m, i);
            if (seen[k]) return false;
            seen[k] = true;
            return true;
          });
          const combined = added.concat(current);
          this.state.hasLoadedOlder = true;
          this.state.nextBeforePosition = res.nextBp;
          this.state.data = Object.assign({}, this.state.data || res.page, {
            messages: combined,
            hasMore: Boolean(res.page && res.page.hasMore && res.nextBp != null),
          });
          this.indexMessages(combined);
          this.state.error = "";
        })
        .catch((err) => {
          if (!this.state.destroyed) toast((err && err.message) || "Load failed");
        })
        .finally(() => {
          this.state.loadingOlder = false;
          if (!this.state.destroyed) {
            if (this.state.wantReload) {
              this.state.wantReload = false;
              this.load(true);
              return;
            }
            this.state.sig = this.signature();
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
            this.schedule();
          }
        });
    },

    sigFor(d, error) {
      if (!d) return `e:${error}:${this.state.loading}`;
      const msgSig = d.messages.map((m, i) =>
        `${this.msgKey(m, i)}:${strHash(m.text)}:${(m.media || []).map((x) => `${x.id}:${x.label}`).join(";")}`,
      ).join(",");
      const qSig = (d.questions || []).map((q) =>
        `${q.requestId}:${q.id}:${strHash(q.question)}:${(q.options || []).map((o) => `${o.value}:${o.label}`).join(";")}`,
      ).join(",");
      return [
        d.thread.title, d.thread.status, d.thread.attention ? 1 : 0, d.thread.blockedOnThreadWait ? 1 : 0,
        d.thread.pendingRequestCount || 0, d.thread.activeRunId || "",
        d.direct ? 1 : 0, d.questionsError ? 1 : 0, d.hasMore ? 1 : 0, msgSig, qSig, error,
      ].join("|");
    },

    signature() {
      return this.sigFor(this.state.data, this.state.error);
    },

    schedule() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      const src = this.state.pendingData || this.state.data;
      const active = src && (src.thread.active || src.thread.attention || src.thread.blockedOnThreadWait);
      this.state.timer = setTimeout(() => this.load(), active ? 4000 : 20000);
    },

    openCompose(mode, extra) {
      const title = (this.state.data && this.state.data.thread.title) || this.state.title || "";
      push({
        url: "page/gt/compose/index.page",
        params: JSON.stringify(Object.assign({ id: this.state.id, title, mode }, extra || {})),
      });
    },

    canStop(t) {
      return Boolean(t && (t.active || (t.status === "waiting" && t.blockedOnThreadWait)));
    },

    openActions() {
      const d = this.state.data;
      const title = (d && d.thread.title) || this.state.title || "Thread";
      push({
        url: "page/gt/actions/index.page",
        params: JSON.stringify({
          id: this.state.id,
          title,
          active: this.canStop(d && d.thread),
          runId: (d && d.thread && d.thread.activeRunId) || "",
          direct: Boolean(d && d.direct),
        }),
      });
    },

    submitRequest(requestId, answers, optionKey) {
      if (this.state.answering) return;
      this.state.answering = true;
      this.state.answeringKey = optionKey || requestId;
      this.render();
      this.request({ method: "thread.answer", params: { id: this.state.id, requestId, answers } })
        .then(() => {
          if (this.state.destroyed) return;
          this.state.answeredIds[requestId] = true;
          delete this.state.staged[requestId];
          if (this.state.data && this.state.data.questions) {
            this.state.data.questions = this.state.data.questions.filter((q) => q.requestId !== requestId);
          }
          if (this.state.pendingData && this.state.pendingData.questions) {
            this.state.pendingData.questions = this.state.pendingData.questions.filter((q) => q.requestId !== requestId);
          }
          this.state.gen += 1;
          toast("Answered");
          this.state.answering = false;
          this.state.answeringKey = "";
          this.state.sig = this.signature();
          this.render();
          if (this.state.loading) this.state.wantReload = true;
          else this.load(true);
        })
        .catch((err) => {
          if (this.state.destroyed) return;
          this.state.answering = false;
          this.state.answeringKey = "";
          toast(isTimeoutError(err) ? "Timed out — check thread" : (err && err.message) || "Answer failed");
          this.render();
        });
    },

    pickOption(group, q, value) {
      if (this.state.answering) return;
      if (group.length === 1) {
        this.submitRequest(q.requestId, { [q.id]: value }, `${q.requestId}:${q.id}:${value}`);
        return;
      }
      if (!this.state.staged[q.requestId]) this.state.staged[q.requestId] = {};
      this.state.staged[q.requestId][q.id] = value;
      this.render();
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      const d = this.state.data;
      col.clear();

      const title = (d && d.thread.title) || this.state.title || "Thread";
      const pending = this.state.pendingData;
      const hadQ = Boolean(d && d.questions && d.questions.length);
      const hasNewQ = Boolean(pending && pending.questions && pending.questions.length && !hadQ);
      const subFn = !d || this.state.error
        ? null
        : () => {
            const cur = this.state.data || d;
            if (this.state.pendingData) {
              const curHadQ = Boolean(cur && cur.questions && cur.questions.length);
              const pq = Boolean(this.state.pendingData.questions && this.state.pendingData.questions.length && !curHadQ);
              return pq ? "Question waiting · tap" : "New update · tap to show";
            }
            return [humanStatus(cur.thread), timeAgo(cur.thread.updatedAt)].filter(Boolean).join(" · ");
          };
      const sub = !d
        ? (this.state.error ? "Offline" : "")
        : this.state.error
          ? "Offline · tap to retry"
          : "";
      const subColor = this.state.error ? C.err : pending ? (hasNewQ ? C.warn : C.accent) : d ? statusColor(d.thread) : C.text3;

      const hdr = col.header(title, {
        back: true,
        color: C.text,
        sub,
        subFn,
        subColor,
        reserveSub: Boolean(d),
        gapAfter: u(8),
        onTap: () => {
          if (this.state.error) {
            toast("Retrying");
            this.load(true);
            return;
          }
          if (this.state.pendingData) {
            const p = this.state.pendingData;
            if (p && p.questions) {
              p.questions = p.questions.filter((q) => !this.state.answeredIds[q.requestId]);
            }
            this.state.data = p;
            this.state.pendingData = null;
            this.state.hasLoadedOlder = Boolean(p && p.hasLoadedOlder);
            this.state.nextBeforePosition = p && p.nextBeforePosition != null ? p.nextBeforePosition : null;
            this.state.emptyHighPos = p && p.emptyHighPos != null ? p.emptyHighPos : null;
            this.indexMessages(this.state.data && this.state.data.messages);
            this.pruneExpanded(this.state.data && this.state.data.messages);
            this.state.sig = this.signature();
            this.render({ resetScroll: true });
            return;
          }
          toast(title);
        },
      });
      this.state.headerSubW = hdr.subW;

      const questions = (d && d.questions) || [];
      const hasQuestions = questions.length > 0;

      if (d && d.questionsError) {
        col.banner("Questions failed · tap to retry", {
          tone: "danger",
          onTap: () => {
            if (this.state.loading) { toast("Already retrying"); return; }
            toast("Retrying");
            this.load(true);
          },
        });
      } else if (d && !hasQuestions && (d.thread.pendingRequestCount || 0) > 0) {
        if (d.direct) {
          col.card([{ text: "Approval needed — open T3 on phone or PC (Remote needs PC bridge).", color: C.warn, size: u(18) }], { color: C.warnSurface, gapAfter: u(10) });
        } else {
          col.banner("Approval needed · Remote ›", {
            tone: "warn",
            onTap: () => push({ url: "page/gt/remote/index.page", params: JSON.stringify({ threadId: this.state.id }) }),
          });
        }
      } else if (d && !hasQuestions && d.thread.status === "waiting" && !d.thread.blockedOnThreadWait) {
        if (d.direct) {
          col.card([{ text: "Thread is waiting — open T3 on phone or PC to check.", color: C.warn, size: u(18) }], { color: C.warnSurface, gapAfter: u(10) });
        } else {
          col.banner("Waiting · Remote ›", {
            tone: "warn",
            onTap: () => push({ url: "page/gt/remote/index.page", params: JSON.stringify({ threadId: this.state.id }) }),
          });
        }
      }

      if (!hasQuestions) {
        col.pills([
          { label: "Voice", variant: (this.state.error && !d) ? "secondary" : "primary", w: 1.6, // Retry stays the only accent fill on the error screen
          onTap: () => this.openCompose("voice") },
          { label: "Type", variant: "secondary", w: 1.15, onTap: () => this.openCompose("text") },
          { label: "Quick", variant: "secondary", w: 1.35, onTap: () => push({ url: "page/gt/quick/index.page", params: JSON.stringify({ id: this.state.id, title }) }) },
          { label: "•••", variant: "secondary", w: 0.9, onTap: () => this.openActions() },
        ], { h: u(58), size: u(18), gap: u(6), gapAfter: u(10) });
      }

      if (this.state.error && !d) {
        col.errorCard("Can't load thread", this.state.error, {
          loading: this.state.loading,
          onRetry: () => { this.state.sig = ""; this.load(true); this.render(); },
        });
        col.end({ resetScroll: true });
        return;
      }
      if (!d) {
        col.gap(u(80));
        col.text("Loading…", { color: C.text3, alignH: align.CENTER_H });
        col.end({ resetScroll: true });
        return;
      }

      if (hasQuestions) {
        const order = [];
        const groups = {};
        for (const q of questions) {
          if (!groups[q.requestId]) {
            groups[q.requestId] = [];
            order.push(q.requestId);
          }
          groups[q.requestId].push(q);
        }
        for (const rid of order) {
          const group = groups[rid];
          const staged = this.state.staged[rid] || {};
          group.forEach((q, qi) => {
            const chosen = staged[q.id];
            const header = group.length > 1
              ? `${q.header || "Question"} (${qi + 1}/${group.length})`
              : (q.header || "Question");
            col.card([
              { text: header, color: C.warn, size: u(16) },
              { text: q.question, size: u(20) },
            ], { color: C.warnSurface, gapAfter: u(8) });

            for (const o of q.options) {
              const optKey = `${rid}:${q.id}:${o.value}`;
              const isSendingThis = this.state.answering && this.state.answeringKey === optKey;
              const selected = isSendingThis || chosen === o.value;
              col.card(
                [{ text: isSendingThis ? `Sending… ${o.label}` : o.label, size: u(19), color: selected ? C.onOk : this.state.answering ? C.text3 : C.text }],
                {
                  color: selected ? C.ok : C.warnSurface,
                  pressColor: selected ? C.okPress : C.warnPress,
                  borderColor: selected ? C.ok : C.warn,
                  padding: u(12),
                  minHeight: u(54),
                  gapAfter: u(6),
                  onTap: this.state.answering ? undefined : () => this.pickOption(group, q, o.value),
                },
              );
            }

            if (q.custom) {
              const isCustom = chosen && !q.options.some((o) => o.value === chosen);
              const extra = { target: "answer", requestId: rid, questionId: q.id, staged: group.length > 1 };
              col.pills([
                {
                  label: isCustom ? `Custom: ${chosen}` : "Voice answer",
                  variant: isCustom ? "ok" : "secondary",
                  w: 2.1,
                  disabled: this.state.answering,
                  onTap: () => this.openCompose("voice", extra),
                },
                {
                  label: "Type",
                  variant: "secondary",
                  w: 1,
                  disabled: this.state.answering,
                  onTap: () => this.openCompose("text", extra),
                },
              ], { h: u(52), size: u(18), gapAfter: u(10) });
            }
          });

          if (group.length > 1) {
            const answeredCount = group.filter((q) => Boolean(staged[q.id])).length;
            const ready = answeredCount === group.length;
            const sendingGroup = this.state.answering && this.state.answeringKey === rid;
            col.pills([{
              label: sendingGroup ? "Sending…" : ready ? `Submit (${answeredCount}/${group.length})` : `Choose all (${answeredCount}/${group.length})`,
              variant: ready ? "ok" : "secondary",
              busy: sendingGroup,
              disabled: !ready || this.state.answering,
              onTap: () => this.submitRequest(rid, staged, rid),
            }], { h: u(58), size: u(19), gapAfter: u(10) });
          }
        }
      }
      // In question mode the free-form Message / Actions row sits below the latest message (context first).
      const questionTools = () => col.pills([
        { label: "Message", variant: "secondary", w: 1.2, onTap: () => this.openCompose("voice") },
        { label: "Actions •••", variant: "secondary", w: 1.5, onTap: () => this.openActions() },
      ], { h: u(52), size: u(18), gapAfter: u(12) });

      const msgs = d.messages.slice().reverse();
      if (!msgs.length && hasQuestions) questionTools();
      if (!msgs.length) {
        col.gap(u(40));
        col.text(d.hasMore ? "Only tool calls recently" : "No messages yet", { color: C.text3, alignH: align.CENTER_H });
      }
      msgs.forEach((m, idx) => {
        const isLatest = idx === 0;
        const isYou = m.role === "you";
        const isPlan = m.role === "plan";
        // Use chronological index matching pruneExpanded/sigFor so fallback keys never diverge.
        const origIdx = d.messages.length - 1 - idx;
        const key = this.msgKey(m, origIdx);
        const expanded = isLatest || Boolean(this.state.expanded[key]);
        const cardX = isYou ? PAD + u(24) : PAD;
        const cardW = isYou ? CONTENT_W - u(24) : CONTENT_W;
        const innerW = cardW - CARD_PAD_X * 2;

        const liveAt = () => {
          const cur = (this.state.msgByKey && this.state.msgByKey[key]) || m;
          return cur.at;
        };
        const lines = [];
        if (isYou) {
          const fn = m.at ? () => `You · ${timeAgo(liveAt())}` : null;
          lines.push({ text: fn ? fn() : "You", ageFn: fn, size: u(16), color: C.you });
        } else if (isPlan) {
          const fn = m.at ? () => `Plan · ${timeAgo(liveAt())}` : null;
          lines.push({ text: fn ? fn() : "Plan", ageFn: fn, size: u(16), color: C.accent });
        } else if (!isLatest && m.at) {
          const fn = () => timeAgo(liveAt());
          lines.push({ text: fn(), ageFn: fn, size: u(16), color: C.text3 });
        }

        let canToggle = false;
        if (expanded) {
          for (const chunk of chunkText(m.text)) lines.push({ text: chunk, size: u(21), color: C.text });
          if (m.truncated) lines.push({ text: "Trimmed — full text in T3", size: u(16), color: C.text3 });
          if (!isLatest && this.state.expanded[key]) {
            lines.push({ text: "Tap to collapse", size: u(16), color: C.accent });
            canToggle = true;
          }
        } else {
          const c = clampLines(m.text, 4, u(21), innerW);
          lines.push({ text: c.text, size: u(21), color: C.text2 });
          if (c.clipped) {
            lines.push({ text: "Tap to expand", size: u(16), color: C.accent });
            canToggle = true;
          }
        }

        col.card(lines, {
          x: cardX,
          w: cardW,
          color: isYou ? C.youSurface : C.surface,
          pressColor: isYou ? C.youPress : C.surfacePress,
          gapAfter: m.media && m.media.length ? u(6) : u(10),
          onTap: canToggle ? () => {
            this.state.expanded[key] = !this.state.expanded[key];
            this.render();
          } : undefined,
        });

        // Attachments hug their message (6 px) and keep a 12 px gap before the next message.
        (m.media || []).forEach((media, mi, list) => {
          col.pills([{
            label: `${KIND_LABEL[media.kind] || "Open"} · ${media.label}`,
            variant: "media",
            onTap: () => push({ url: "page/gt/viewer/index.page", params: JSON.stringify(media) }),
          }], { h: u(48), size: u(18), gapAfter: mi === list.length - 1 ? u(12) : u(6) });
        });
        if (isLatest && hasQuestions) questionTools();
      });

      if (d.hasMore && this.state.nextBeforePosition != null) {
        const busy = this.state.loadingOlder || this.state.wantOlder;
        col.gap(u(4));
        col.pills([{
          label: busy ? "Loading older…" : "Earlier messages",
          variant: "secondary",
          disabled: busy,
          onTap: () => this.loadOlder(),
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
