// Secondary thread actions: Activity, Remote T3, and live-polled Stop run (with runId check + 4s confirm + Cancel).
import { BasePage } from "@zeppos/zml/base-page";
import { back, push } from "@zos/router";
import { Column, C, u, parseParams, isTimeoutError, toast } from "../../../lib/ui";

const POLL_MS = 5000;
const STOPPING_POLL_MS = 1500;
const MAX_STOP_POLL_FAILS = 4;
const MAX_STOP_WAIT_MS = 30000;

function isStoppable(t) {
  return Boolean(t && (t.active || (t.status === "waiting" && t.blockedOnThreadWait)));
}

Page(
  BasePage({
    state: {
      id: "", title: "", active: false, runId: "", confirmRunId: "", direct: false,
      confirmStop: false, stopping: false, stopRequested: false, stopRequestedAt: 0, stopPollFails: 0,
      paused: false, statusGen: 0,
      pollTimer: null, confirmTimer: null, stopDeadlineTimer: null, destroyed: false, col: null,
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.id = p.id || "";
      this.state.title = p.title || "";
      this.state.active = Boolean(p.active);
      this.state.runId = p.runId || "";
      this.state.direct = Boolean(p.direct);
    },

    build() {
      this.state.col = new Column(u(14));
      this.render();
      this.refreshStatus();
    },

    onResume() {
      this.state.paused = false;
      if (this.state.stopRequested && Date.now() - this.state.stopRequestedAt >= MAX_STOP_WAIT_MS) {
        this.clearStopRequested("Still stopping — check thread");
      } else if (this.state.stopRequested) {
        this.armStopDeadline();
      }
      // Always redraw on resume so state transitions completed while paused never leave stale/disabled buttons.
      this.render();
      this.refreshStatus();
    },

    onPause() {
      this.state.paused = true;
      this.state.statusGen += 1;
      clearTimeout(this.state.pollTimer);
      clearTimeout(this.state.stopDeadlineTimer);
    },

    clearStopRequested(msg) {
      clearTimeout(this.state.stopDeadlineTimer);
      this.state.stopDeadlineTimer = null;
      this.state.stopRequested = false;
      this.state.stopRequestedAt = 0;
      this.state.stopPollFails = 0;
      if (msg && !this.state.paused && !this.state.destroyed) {
        toast(msg);
        this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
      }
    },

    armStopDeadline() {
      clearTimeout(this.state.stopDeadlineTimer);
      const remain = Math.max(50, MAX_STOP_WAIT_MS - (Date.now() - this.state.stopRequestedAt));
      this.state.stopDeadlineTimer = setTimeout(() => {
        if (this.state.destroyed || this.state.paused || !this.state.stopRequested) return;
        // Hard wall-clock deadline fires even if a thread.status request is stalled in flight.
        this.state.statusGen += 1;
        this.clearStopRequested("Still stopping — check thread");
        this.schedulePoll();
      }, remain);
    },

    schedulePoll() {
      clearTimeout(this.state.pollTimer);
      if (this.state.paused || this.state.destroyed) return;
      this.state.pollTimer = setTimeout(() => this.refreshStatus(), this.state.stopRequested ? STOPPING_POLL_MS : POLL_MS);
    },

    refreshStatus() {
      if (!this.state.id || this.state.stopping || this.state.paused || this.state.destroyed) return;
      const gen = ++this.state.statusGen;
      this.request({ method: "thread.status", params: { id: this.state.id } })
        .then((d) => {
          if (this.state.destroyed || this.state.paused || this.state.stopping || this.state.statusGen !== gen || !d || !d.thread) return;
          this.state.stopPollFails = 0;
          const nextActive = isStoppable(d.thread);
          const nextRunId = d.thread.activeRunId || "";
          const nextDirect = Boolean(d.direct);
          // Treat unknown ("") -> concrete runId as a run change while Stop is armed so a replacement run is never stopped blindly.
          const runChanged = Boolean(nextRunId && nextRunId !== this.state.runId && (this.state.runId || this.state.confirmStop || this.state.stopRequested));
          const changed = nextActive !== this.state.active || nextRunId !== this.state.runId || nextDirect !== this.state.direct;
          this.state.active = nextActive;
          this.state.runId = nextRunId;
          this.state.direct = nextDirect;
          if (!nextActive) {
            const wasStopping = this.state.stopRequested;
            this.clearStopRequested("");
            clearTimeout(this.state.confirmTimer);
            this.state.confirmStop = false;
            this.state.confirmRunId = "";
            if (wasStopping) {
              toast("Stopped");
              back();
              return;
            }
            if (changed) this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
          } else if (runChanged && (this.state.confirmStop || this.state.stopRequested)) {
            clearTimeout(this.state.confirmTimer);
            this.state.confirmStop = false;
            this.state.confirmRunId = "";
            this.clearStopRequested("");
            toast("New run started");
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
          } else if (this.state.stopRequested && Date.now() - this.state.stopRequestedAt >= MAX_STOP_WAIT_MS) {
            this.clearStopRequested("Still stopping — check thread");
          } else if (changed) {
            this.state.col.whenIdle(() => { if (!this.state.destroyed) this.render(); });
          }
        })
        .catch(() => {
          if (this.state.destroyed || this.state.paused || this.state.statusGen !== gen) return;
          if (this.state.stopRequested) {
            this.state.stopPollFails += 1;
            if (this.state.stopPollFails >= MAX_STOP_POLL_FAILS || Date.now() - this.state.stopRequestedAt >= MAX_STOP_WAIT_MS) {
              this.clearStopRequested("Couldn't verify stop — check thread");
            }
          }
        })
        .finally(() => {
          if (!this.state.destroyed && !this.state.paused) this.schedulePoll();
        });
    },

    clearConfirm() {
      clearTimeout(this.state.confirmTimer);
      this.state.confirmTimer = null;
      this.state.confirmRunId = "";
      if (this.state.confirmStop) {
        this.state.confirmStop = false;
        if (!this.state.destroyed) this.render();
      }
    },

    armStop() {
      if (this.state.stopping || this.state.stopRequested) return;
      this.state.confirmStop = true;
      this.state.confirmRunId = this.state.runId;
      clearTimeout(this.state.confirmTimer);
      this.state.confirmTimer = setTimeout(() => this.clearConfirm(), 4000);
      this.render();
    },

    confirmAndStop(armedRunId) {
      if (this.state.stopping || this.state.stopRequested) return;
      // Triple guard: if a poll disarmed confirmStop while the user held the button, or the run changed (incl. "" -> runId), never stop the new run.
      const expectedRunId = armedRunId !== undefined ? armedRunId : this.state.confirmRunId;
      if (!this.state.confirmStop || (this.state.runId && this.state.runId !== expectedRunId)) {
        this.clearConfirm();
        toast("New run started — tap again to stop it");
        return;
      }
      clearTimeout(this.state.confirmTimer);
      clearTimeout(this.state.pollTimer);
      this.state.statusGen += 1;
      this.state.stopping = true;
      this.render();
      let stopSent = false;
      this.request({ method: "thread.status", params: { id: this.state.id } })
        .then((d) => {
          if (this.state.destroyed) return;
          const t = d && d.thread;
          if (!isStoppable(t)) {
            this.state.active = false;
            this.state.stopping = false;
            this.state.confirmStop = false;
            this.state.confirmRunId = "";
            if (!this.state.paused) {
              toast("Already finished");
              back();
            }
            return;
          }
          // Never issue an unscoped interrupt without a verified runId; require a known runId matching the armed run.
          if (!t.activeRunId) {
            this.state.stopping = false;
            this.state.confirmStop = false;
            this.state.confirmRunId = "";
            if (!this.state.paused) {
              toast("Run starting — tap again");
              this.render();
              this.schedulePoll();
            }
            return;
          }
          if (t.activeRunId !== expectedRunId) {
            this.state.runId = t.activeRunId;
            this.state.stopping = false;
            this.state.confirmStop = false;
            this.state.confirmRunId = "";
            if (!this.state.paused) {
              toast("New run started — tap again to stop it");
              this.render();
              this.schedulePoll();
            }
            return;
          }
          const runId = t.activeRunId;
          stopSent = true;
          return this.request({ method: "thread.stop", params: { id: this.state.id, runId } }).then((res) => {
            if (this.state.destroyed) return;
            const st = String((res && ((res.result && res.result.status) || res.status)) || "").toLowerCase();
            const alreadyDone = st === "no_active_run" || st === "completed" || st === "idle" || st === "already_completed" || st === "not_running";
            const stoppedNow = st === "stopped" || st === "interrupted" || st === "cancelled" || st === "canceled";
            if (alreadyDone) {
              this.state.active = false;
              this.state.stopping = false;
              this.state.confirmStop = false;
              this.state.confirmRunId = "";
              if (!this.state.paused) {
                toast("Already finished");
                back();
              }
            } else if (stoppedNow) {
              this.state.active = false;
              this.state.stopping = false;
              this.state.confirmStop = false;
              this.state.confirmRunId = "";
              if (!this.state.paused) {
                toast("Stopped");
                back();
              }
            } else {
              // interrupt_requested / stopping: stay truthful and confirm via bounded fast status polling + wall-clock timer.
              this.state.stopping = false;
              this.state.confirmStop = false;
              this.state.confirmRunId = "";
              this.state.stopRequested = true;
              this.state.stopRequestedAt = Date.now();
              this.state.stopPollFails = 0;
              if (!this.state.paused) {
                this.armStopDeadline();
                toast("Stop requested…");
                this.render();
                this.schedulePoll();
              }
            }
          });
        })
        .catch((err) => {
          if (this.state.destroyed) return;
          this.state.stopping = false;
          this.state.confirmStop = false;
          this.state.confirmRunId = "";
          const uncertain = stopSent && ((err && err.uncertain) || (isTimeoutError(err) && !(err && err.beforeSend)));
          if (uncertain) {
            this.state.stopRequested = true;
            this.state.stopRequestedAt = Date.now();
            this.state.stopPollFails = 0;
          }
          if (this.state.paused) return;
          if (uncertain) {
            this.armStopDeadline();
            toast(isTimeoutError(err) ? "Timed out — checking if stopped…" : "Stop uncertain — checking…");
            this.render();
            this.refreshStatus();
          } else {
            toast((err && err.message) || "Stop failed");
            this.render();
            this.schedulePoll();
          }
        });
    },

    openSub(url, params) {
      this.clearConfirm();
      push({ url, params: JSON.stringify(params) });
    },

    render() {
      const col = this.state.col;
      col.clear();
      col.header("Actions", { back: true, color: C.text, sub: this.state.title, subColor: C.text3, gapAfter: u(14) });

      col.pills([{
        label: "Activity",
        variant: "secondary",
        disabled: this.state.stopping,
        onTap: () => this.openSub("page/gt/activity/index.page", { id: this.state.id, title: this.state.title }),
      }], { h: u(62), size: u(20), gapAfter: u(12) });

      col.pills([{
        label: this.state.direct ? "Remote (needs PC)" : "Remote T3",
        variant: "secondary",
        disabled: this.state.stopping || this.state.direct,
        onTap: () => this.openSub("page/gt/remote/index.page", { threadId: this.state.id }),
      }], { h: u(62), size: u(20), gapAfter: u(12) });

      if (this.state.active) {
        if (this.state.stopRequested) {
          col.pills([{ label: "Stopping…", variant: "danger", busy: true, disabled: true }], { h: u(62), size: u(20), gapAfter: u(12) });
        } else if (this.state.confirmStop) {
          const armedRunId = this.state.confirmRunId;
          col.pills([
            {
              label: this.state.stopping ? "Stopping…" : "Confirm stop",
              variant: "dangerSolid",
              w: 1.7,
              busy: this.state.stopping,
              disabled: this.state.stopping,
              onTap: () => this.confirmAndStop(armedRunId),
            },
            { label: "Cancel", variant: "secondary", w: 1, disabled: this.state.stopping, onTap: () => this.clearConfirm() },
          ], { h: u(62), size: u(19), gapAfter: u(12) });
        } else {
          col.pills([{ label: "Stop run", variant: "danger", onTap: () => this.armStop() }], { h: u(62), size: u(20), gapAfter: u(12) });
        }
      }

      col.end({ resetScroll: true });
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.pollTimer);
      clearTimeout(this.state.confirmTimer);
      clearTimeout(this.state.stopDeadlineTimer);
    },
  }),
);
