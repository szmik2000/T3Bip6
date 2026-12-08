// One-tap replies: wrapped full-text cards, live-synced presets with explicit sync-failure notice, safe retry.
import { BasePage } from "@zeppos/zml/base-page";
import { back } from "@zos/router";
import { align } from "@zos/ui";
import { Column, C, u, parseParams, isTimeoutError, toast } from "../../../lib/ui";
import { replyKey, isInFlight, isUncertain, isUncertainTimeout, remainingTtlMs, markInFlight, markSucceeded, markFailed, clearThreadUncertain, subscribe, unsubscribe } from "../../../lib/sendlock";

const DEFAULT_REPLIES = [
  "Continue",
  "Yes, go ahead",
  "No",
  "Run the tests",
  "3-line status update",
  "Explain more simply",
];

const CACHE_FRESH_MS = 5 * 60 * 1000;

function sameList(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

Page(
  BasePage({
    state: {
      id: "", title: "", replies: null, ready: false, syncing: false, syncFailed: false, usingCached: false,
      sendingText: "", failedText: "", failedUncertain: false, failedTimedOut: false, error: "", col: null, ttlTimer: null, paused: false, destroyed: false,
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.id = p.id || "";
      this.state.title = p.title || "";
    },

    lockKey(text) {
      return replyKey(this.state.id, text);
    },

    isPresetInFlight(text) {
      return isInFlight(this.lockKey(text));
    },

    isTimedOut(text) {
      return isUncertain(this.lockKey(text));
    },

    clearThreadLocks() {
      clearThreadUncertain(this.state.id);
    },

    scheduleTtlRefresh() {
      clearTimeout(this.state.ttlTimer);
      this.state.ttlTimer = null;
      if (this.state.paused || this.state.destroyed || !this.state.replies) return;
      let earliestRemain = Infinity;
      this.state.replies.forEach((text) => {
        const rem = remainingTtlMs(this.lockKey(text));
        if (rem < earliestRemain) earliestRemain = rem;
      });
      if (earliestRemain < Infinity) {
        this.state.ttlTimer = setTimeout(() => {
          if (!this.state.destroyed && !this.state.paused && this.state.col) {
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
          }
        }, earliestRemain + 50);
      }
    },

    build() {
      this.state.col = new Column(u(14));
      this._onLockChange = (evt) => {
        if (this.state.destroyed || this.state.paused || !this.state.col) return;
        const prefix = `thread\0${this.state.id || ""}\0\0\0`;
        if (evt && evt.key && evt.key.indexOf(prefix) !== 0) return;
        if (evt && evt.threadId && evt.threadId !== this.state.id) return;
        this.state.col.whenIdle(() => { if (!this.state.destroyed && !this.state.paused) this.render(); });
      };
      subscribe(this._onLockChange);
      const gd = getApp()._options.globalData;
      if (gd && gd.quickReplies) {
        this.state.replies = gd.quickReplies;
        this.state.usingCached = true;
        // Keep recently synced cached presets immediately tappable for 1-tap UX; refresh in background via whenIdle.
        this.state.ready = Date.now() - (gd.quickRepliesAt || 0) < CACHE_FRESH_MS;
      }
      this.render({ resetScroll: true });
      this.syncConfig();
    },

    onResume() {
      this.state.paused = false;
      this.render();
    },

    onPause() {
      this.state.paused = true;
      clearTimeout(this.state.ttlTimer);
    },

    syncConfig({ manual = false } = {}) {
      const gd = getApp()._options.globalData;
      const wasFailed = this.state.syncFailed;
      this.state.syncing = true;
      this.state.syncFailed = false;
      if (manual) toast("Syncing…");
      if (!this.state.ready) this.render();
      this.request({ method: "config.get", params: {} })
        .then((cfg) => {
          if (this.state.destroyed) return;
          const list = (cfg && cfg.quickReplies && cfg.quickReplies.length) ? cfg.quickReplies : DEFAULT_REPLIES;
          const changed = !this.state.ready || !sameList(this.state.replies, list) || wasFailed;
          gd.quickReplies = list;
          gd.quickRepliesAt = Date.now();
          this.state.replies = list;
          this.state.usingCached = false;
          this.state.syncFailed = false;
          this.state.syncing = false;
          this.state.ready = true;
          if (changed && !this.state.sendingText) {
            this.state.col.whenIdle(() => { if (!this.state.destroyed && !this.state.sendingText) this.render(); });
          }
        })
        .catch(() => {
          if (this.state.destroyed) return;
          if (!this.state.replies) this.state.replies = DEFAULT_REPLIES;
          this.state.syncFailed = true;
          this.state.syncing = false;
          this.state.ready = true;
          if (!this.state.sendingText) {
            this.state.col.whenIdle(() => { if (!this.state.destroyed && !this.state.sendingText) this.render(); });
          }
        });
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      col.clear();
      col.header("Quick reply", {
        back: true,
        color: C.text,
        sub: !this.state.ready ? "Syncing presets…" : "Tap a reply to send it",
        subColor: C.text3,
        gapAfter: u(10),
      });

      if (this.state.syncFailed) {
        col.banner(this.state.usingCached ? "Sync failed · cached · retry" : "Sync failed · defaults · retry", {
          tone: "warn",
          onTap: () => this.syncConfig({ manual: true }),
        });
      }

      const busy = Boolean(this.state.sendingText);
      const retryingFailed = Boolean(busy && this.state.failedText && this.state.sendingText === this.state.failedText);

      if (this.state.error && this.state.failedText) {
        const cardTitle = this.state.failedTimedOut ? "Timed out" : this.state.failedUncertain ? "Send uncertain" : "Send failed";
        col.card([
          { text: cardTitle, color: this.state.failedUncertain ? C.warn : C.err, size: u(17) },
          { text: `"${this.state.failedText}"`, color: C.text, size: u(18) },
          { text: this.state.error, color: C.text2, size: u(16) },
        ], { color: this.state.failedUncertain ? C.warnSurface : C.errSurface, gapAfter: u(8) });
        if (!this.state.failedUncertain) {
          col.pills([{
            label: retryingFailed ? "Sending…" : "Retry",
            variant: "primary",
            busy: retryingFailed,
            disabled: busy,
            onTap: () => this.send(this.state.failedText),
          }], { h: u(52), size: u(18), gapAfter: u(12) });
        }
      }

      if (!this.state.replies) {
        col.gap(u(80));
        col.text("Loading…", { color: C.text3, alignH: align.CENTER_H });
        col.end({ resetScroll: true });
        return;
      }

      const locked = !this.state.ready || busy;
      let anyUncertain = false;
      this.state.replies.forEach((text) => {
        const isSending = Boolean((this.state.sendingText && this.state.sendingText === text) || this.isPresetInFlight(text));
        const wasUncertain = !isSending && this.isTimedOut(text);
        const wasTimeout = wasUncertain && isUncertainTimeout(this.lockKey(text));
        if (wasUncertain) anyUncertain = true;
        const rowLocked = locked || isSending || wasUncertain;
        const label = isSending ? `Sending… ${text}` : wasTimeout ? `Timed out · ${text}` : wasUncertain ? `Uncertain · ${text}` : text;
        col.card(
          [{ text: label, size: u(20), color: isSending ? C.onOk : rowLocked ? C.text3 : C.text }],
          {
            color: isSending ? C.ok : C.surface,
            pressColor: isSending ? C.okPress : C.surfacePress,
            minHeight: u(60),
            padding: u(14),
            gapAfter: u(8),
            trailing: rowLocked ? null : { text: "Send", color: C.accent, size: u(17) },
            onTap: rowLocked ? undefined : () => this.send(text),
          },
        );
      });
      if (anyUncertain) {
        col.gap(u(4));
        col.pills([{
          label: "Checked thread · Unlock",
          variant: "secondary",
          disabled: busy,
          onTap: () => {
            this.clearThreadLocks();
            this.state.error = "";
            this.state.failedText = "";
            this.state.failedUncertain = false;
            this.state.failedTimedOut = false;
            this.render();
          },
        }], { h: u(48), size: u(17) });
      }
      col.end({ resetScroll });
      this.scheduleTtlRefresh();
    },

    send(text) {
      if (!this.state.ready || this.state.sendingText || this.isPresetInFlight(text) || this.isTimedOut(text)) return;
      const key = this.lockKey(text);
      this.state.sendingText = text;
      markInFlight(key);
      // Keep error/failedText visible while retrying a failed preset so the list doesn't jump and Retry shows "Sending…".
      if (this.state.failedText !== text) {
        this.state.error = "";
        this.state.failedText = "";
        this.state.failedUncertain = false;
        this.state.failedTimedOut = false;
      }
      this.render();
      this.request({ method: "thread.send", params: { id: this.state.id, text } })
        .then(() => {
          markSucceeded(key);
          if (this.state.destroyed) return;
          this.state.failedText = "";
          this.state.error = "";
          toast("Sent");
          back();
        })
        .catch((err) => {
          const timedOut = isTimeoutError(err);
          const uncertain = Boolean((err && err.uncertain) || (timedOut && !(err && err.beforeSend)));
          // Persist the uncertain-send lock even if the user left Quick before the failure returned.
          markFailed(key, { uncertain, lockUncertain: true, timedOut: uncertain && timedOut });
          if (this.state.destroyed) return;
          this.state.sendingText = "";
          this.state.failedText = text;
          this.state.failedUncertain = uncertain;
          this.state.failedTimedOut = uncertain && timedOut;
          this.state.error = uncertain
            ? "May have been sent — check thread first."
            : timedOut
              ? "Connection timed out — tap Retry."
              : (err && err.message) || "Send failed";
          this.render({ resetScroll: true });
        });
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.ttlTimer);
      if (this._onLockChange) {
        unsubscribe(this._onLockChange);
        this._onLockChange = null;
      }
    },
  }),
);
