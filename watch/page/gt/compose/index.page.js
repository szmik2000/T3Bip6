// Voice-first composer: independent Voice/Type capability checks, safe redo, Send always reachable.
// target: "thread" (reply), "new" (launch thread), "remote" (type into T3), "answer" (pending question)
import { BasePage } from "@zeppos/zml/base-page";
import * as router from "@zos/router";
import * as ui from "@zos/ui";
import { Column, C, CONTENT_W, CARD_PAD_X, W, u, parseParams, isTimeoutError, clampLines, chunkText, toast } from "../../../lib/ui";
import { composeKey, isInFlight, isUncertain, remainingTtlMs, markInFlight, markSucceeded, markFailed, clearUncertain, clearThreadUncertain, getLaunchId, subscribe, unsubscribe } from "../../../lib/sendlock";

function kbCaps() {
  const ok = typeof ui.createKeyboard === "function";
  const types = ui.inputType || {};
  return { voice: ok && types.VOICE !== undefined, text: ok && types.CHAR !== undefined, types };
}

Page(
  BasePage({
    state: {
      id: "", title: "", target: "thread", projectId: "", projectTitle: "",
      requestId: "", questionId: "", staged: false, mode: "voice", text: "",
      col: null, sending: false, expanded: false, paused: false, destroyed: false, kbFailed: false, note: "", noteIsError: false,
      ttlTimer: null,
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.id = p.id || "";
      this.state.title = p.title || "";
      this.state.target = p.target || "thread";
      this.state.projectId = p.projectId || "";
      this.state.projectTitle = p.projectTitle || "";
      this.state.requestId = p.requestId || "";
      this.state.questionId = p.questionId || "";
      this.state.staged = Boolean(p.staged);
      this.state.mode = p.mode || "voice";
    },

    lockKey(text) {
      return composeKey(this.state, text);
    },

    isDraftInFlight(text) {
      return Boolean(text && isInFlight(this.lockKey(text)));
    },

    isLocked(text) {
      return Boolean(text && isUncertain(this.lockKey(text)));
    },

    scheduleTtlRefresh() {
      clearTimeout(this.state.ttlTimer);
      this.state.ttlTimer = null;
      if (this.state.paused || this.state.destroyed || !this.state.text) return;
      const remain = remainingTtlMs(this.lockKey(this.state.text));
      if (remain < Infinity) {
        this.state.ttlTimer = setTimeout(() => {
          if (!this.state.destroyed && !this.state.paused) this.render();
        }, remain + 50);
      }
    },

    build() {
      this.state.col = new Column(u(14));
      this._onStoreChange = (evt) => {
        if (this.state.destroyed || this.state.paused || !this.state.text) return;
        const myKey = this.lockKey(this.state.text);
        if (evt && evt.key && evt.key !== myKey) return;
        if (evt && evt.type === "succeeded" && evt.key === myKey && !this.state.sending) {
          this.state.note = "Earlier send completed.";
          this.state.noteIsError = false;
        }
        if (evt && evt.type === "cleared") {
          this.state.note = "";
          this.state.noteIsError = false;
        }
        this.render();
      };
      subscribe(this._onStoreChange);
      const caps = kbCaps();
      // If requested mode isn't available but the other is, switch cleanly instead of failing.
      if (this.state.mode === "voice" && !caps.voice && caps.text) this.state.mode = "text";
      else if (this.state.mode === "text" && !caps.text && caps.voice) this.state.mode = "voice";
      this.render({ resetScroll: true });
      if (caps.voice || caps.text) this.openKeyboard(this.state.mode);
    },

    onResume() {
      this.state.paused = false;
      this.render();
    },

    onPause() {
      this.state.paused = true;
      clearTimeout(this.state.ttlTimer);
    },

    openKeyboard(mode) {
      if (this.state.sending) return;
      const caps = kbCaps();
      const wanted = mode === "voice" ? (caps.voice ? caps.types.VOICE : undefined) : (caps.text ? caps.types.CHAR : undefined);
      if (wanted === undefined) {
        this.state.note = mode === "voice" && caps.text ? "Voice unavailable — use Type." : "Keyboard unavailable on this watch.";
        this.state.noteIsError = false;
        this.render();
        return;
      }
      try {
        ui.createKeyboard({
          inputType: wanted,
          text: this.state.text,
          onComplete: (_kb, result) => {
            this.closeKeyboard();
            if (this.state.destroyed) return;
            const captured = String((result && result.data) || "").trim();
            if (captured) {
              this.state.text = captured;
              this.state.expanded = false;
              if (this.isDraftInFlight(captured)) {
                this.state.note = "Earlier send still in progress…";
                this.state.noteIsError = false;
              } else if (this.isLocked(captured)) {
                this.state.note = this.state.target === "remote"
                  ? "Earlier send uncertain — check Remote T3 or edit draft."
                  : "Earlier send uncertain — check thread or edit draft.";
                this.state.noteIsError = false;
              } else {
                this.state.note = "";
                this.state.noteIsError = false;
              }
            } else {
              this.state.note = this.state.text ? "Nothing captured — draft kept." : "Nothing captured — try again.";
              this.state.noteIsError = false;
            }
            this.render();
          },
          onCancel: () => {
            this.closeKeyboard();
            if (this.state.destroyed) return;
            this.render();
          },
        });
      } catch (e) {
        this.state.kbFailed = true;
        this.state.note = mode === "voice" ? "Voice unavailable here. Try Type." : "Keyboard unavailable.";
        this.state.noteIsError = false;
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
      if (this.isDraftInFlight(this.state.text) || this.isLocked(this.state.text)) return;
      if (this.state.target === "answer" && this.state.staged) {
        getApp()._options.globalData.stagedAnswer = {
          threadId: this.state.id,
          requestId: this.state.requestId,
          questionId: this.state.questionId,
          text: this.state.text,
        };
        toast("Answer saved");
        router.back();
        return;
      }
      const { target, text } = this.state;
      const key = this.lockKey(text);
      // Shared sendlock prevents duplicate dispatches across Compose reopens and Quick <-> Compose.
      markInFlight(key);
      this.state.sending = true;
      this.state.note = "";
      this.state.noteIsError = false;
      this.render();
      // Stable clientRequestId per uncertain launch; cleared on success so a later intentional launch starts fresh.
      const clientRequestId = target === "new" ? getLaunchId(key) : undefined;
      const call =
        target === "remote" ? { method: "remote.type", params: { text, submit, noImage: true } }
        : target === "new" ? { method: "thread.launch", params: { projectId: this.state.projectId || undefined, text, clientRequestId } }
        : target === "answer" ? { method: "thread.answer", params: { id: this.state.id, requestId: this.state.requestId, answers: { [this.state.questionId]: text } } }
        : { method: "thread.send", params: { id: this.state.id, text } };
      this.request(call)
        .then((res) => {
          markSucceeded(key);
          if (this.state.destroyed) return;
          const okMsg =
            target === "new" ? "Thread started"
            : target === "answer" ? "Answered"
            : target === "remote" && !submit ? "Inserted"
            : "Sent";
          toast(okMsg);
          if (target === "new" && res && res.id) {
            const go = router.replace || router.push;
            go({ url: "page/gt/thread/index.page", params: JSON.stringify({ id: res.id, title: res.title }) });
          } else {
            router.back();
          }
        })
        .catch((err) => {
          const uncertain = Boolean((err && err.uncertain) || (isTimeoutError(err) && !(err && err.beforeSend)));
          markFailed(key, { uncertain, lockUncertain: target !== "new" });
          if (this.state.destroyed) return;
          this.state.sending = false;
          if (err && err.beforeSend && isTimeoutError(err)) {
            this.state.note = "Connection timed out — tap to retry.";
            this.state.noteIsError = true;
          } else if (uncertain) {
            if (target === "new") {
              this.state.note = "Connection uncertain — tap Start thread to retry safely.";
              this.state.noteIsError = false;
            } else {
              this.state.note = target === "remote"
                ? "Send uncertain — check Remote T3 or edit draft."
                : "Send uncertain — check thread or edit draft.";
              this.state.noteIsError = false;
            }
          } else {
            this.state.note = (err && err.message) || "Send failed";
            this.state.noteIsError = true;
          }
          this.render();
        });
    },

    contextTitle() {
      const { target } = this.state;
      if (target === "new") return "New thread";
      if (target === "remote") return "Type into T3";
      if (target === "answer") return "Answer";
      return "Reply";
    },

    contextSub() {
      const { target, projectTitle, title } = this.state;
      if (target === "new") return projectTitle || "Scratch";
      if (target === "remote") return "Remote T3";
      return title || "";
    },

    renderSendControls(col) {
      const busy = this.state.sending || this.isDraftInFlight(this.state.text);
      const locked = this.isLocked(this.state.text);
      const caps = kbCaps();
      const sendLabel =
        busy ? "Sending…"
        : locked ? "Uncertain · check"
        : this.state.target === "new" ? "Start thread"
        : this.state.target === "answer" ? (this.state.staged ? "Use answer" : "Send answer")
        : this.state.target === "remote" ? "Send + Enter"
        : "Send";
      col.pills([{ label: sendLabel, variant: "ok", busy, disabled: busy || locked, onTap: () => this.send(true) }], { h: u(64), size: u(20), gapAfter: u(8) });

      if (this.state.note) {
        col.text(this.state.note, { size: u(17), color: this.state.noteIsError ? C.err : C.warn, alignH: ui.align.CENTER_H, gapAfter: u(8) });
      }

      if (locked && !busy && this.state.target !== "new") {
        col.pills([{
          label: "Checked · Unlock",
          variant: "secondary",
          onTap: () => {
            if (this.state.target === "thread") clearThreadUncertain(this.state.id);
            else clearUncertain(this.lockKey(this.state.text));
            this.state.note = "";
            this.state.noteIsError = false;
            this.render();
          },
        }], { h: u(48), size: u(17), gapAfter: u(8) });
      }

      if (this.state.target === "remote") {
        const row = [{ label: "Insert", variant: "secondary", disabled: busy || locked, onTap: () => this.send(false) }];
        if (caps.voice) row.push({ label: "Voice", variant: "secondary", disabled: busy, onTap: () => { this.state.mode = "voice"; this.openKeyboard("voice"); } });
        if (caps.text) row.push({ label: "Type", variant: "secondary", disabled: busy, onTap: () => { this.state.mode = "text"; this.openKeyboard("text"); } });
        col.pills(row, { h: u(52), size: u(18), gapAfter: u(10) });
      } else {
        const row = [];
        if ((this.state.mode === "voice" && caps.voice) || (this.state.mode === "text" && caps.text)) {
          row.push({ label: "Redo", variant: "secondary", disabled: busy, onTap: () => this.openKeyboard(this.state.mode) });
        }
        const alt = this.state.mode === "voice" ? "text" : "voice";
        if ((alt === "voice" && caps.voice) || (alt === "text" && caps.text)) {
          row.push({ label: alt === "voice" ? "Voice" : "Type", variant: "secondary", disabled: busy, onTap: () => { this.state.mode = alt; this.openKeyboard(alt); } });
        }
        if (row.length) col.pills(row, { h: u(54), size: u(19), gapAfter: u(10) });
      }
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      const caps = kbCaps();
      col.clear();
      col.header(this.contextTitle(), { back: true, color: C.text, sub: this.contextSub(), subColor: C.text3, gapAfter: u(10) });

      if (this.state.text) {
        const innerW = CONTENT_W - CARD_PAD_X * 2;
        const lines = [];
        let canExpand = false;
        if (this.state.expanded) {
          this.renderSendControls(col);
          for (const chunk of chunkText(this.state.text)) lines.push({ text: chunk, size: u(21) });
          lines.push({ text: "Tap to collapse", size: u(16), color: C.accent });
          col.card(lines, {
            color: C.youSurface,
            pressColor: C.youPress,
            onTap: this.state.sending ? undefined : () => { this.state.expanded = false; this.render({ resetScroll: true }); },
          });
        } else {
          const c = clampLines(this.state.text, 4, u(21), innerW);
          lines.push({ text: c.text, size: u(21) });
          if (c.clipped) {
            lines.push({ text: "Tap to view full draft", size: u(16), color: C.accent });
            canExpand = true;
          }
          col.card(lines, {
            color: C.youSurface,
            pressColor: C.youPress,
            gapAfter: u(10),
            onTap: canExpand && !this.state.sending ? () => { this.state.expanded = true; this.render({ resetScroll: true }); } : undefined,
          });
          this.renderSendControls(col);
        }
      } else if (!caps.voice && !caps.text) {
        col.gap(u(32));
        col.card([{ text: "No keyboard available on this watch.", color: C.warn, size: u(20), alignH: ui.align.CENTER_H }]);
        if (this.state.target === "thread" && this.state.id) {
          col.pills([{
            label: "Open Quick replies",
            variant: "primary",
            onTap: () => {
              const go = router.replace || router.push;
              go({ url: "page/gt/quick/index.page", params: JSON.stringify({ id: this.state.id, title: this.state.title }) });
            },
          }], { h: u(60), size: u(19) });
        } else {
          col.pills([{ label: "Back", variant: "secondary", onTap: () => router.back() }], { h: u(56), size: u(19) });
        }
      } else {
        // Circular native BUTTON guarantees hardware press feedback on all Zepp OS 4 firmware.
        const primaryMode = this.state.mode === "text" && caps.text ? "text" : caps.voice ? "voice" : "text";
        const altMode = primaryMode === "voice" ? "text" : "voice";
        const hasAlt = altMode === "voice" ? caps.voice : caps.text;
        const size = u(132);
        const top = Math.max(col.y + u(14), u(104));
        col.add(ui.widget.BUTTON, {
          x: Math.round((W - size) / 2), y: top, w: size, h: size, radius: Math.round(size / 2),
          text: primaryMode === "voice" ? "Voice" : "Type", text_size: u(24),
          color: C.onAccent, normal_color: C.accent, press_color: C.accentPress,
          click_func: () => { this.state.mode = primaryMode; this.openKeyboard(primaryMode); },
        });
        col.y = top + size + u(8);
        col.text(primaryMode === "voice" ? "Tap to speak" : "Tap to type", { size: u(17), color: C.text3, alignH: ui.align.CENTER_H, gapAfter: u(12) });
        if (hasAlt) {
          col.pills([{
            label: altMode === "voice" ? "Voice instead" : "Type instead",
            variant: "secondary",
            onTap: () => { this.state.mode = altMode; this.openKeyboard(altMode); },
          }], { h: u(54), size: u(18) });
        }
        if (this.state.note) {
          col.text(this.state.note, { size: u(17), color: this.state.noteIsError ? C.err : C.warn, alignH: ui.align.CENTER_H });
        }
        if (this.state.kbFailed && this.state.target === "thread" && this.state.id) {
          col.pills([{
            label: "Open Quick replies",
            variant: "secondary",
            onTap: () => {
              const go = router.replace || router.push;
              go({ url: "page/gt/quick/index.page", params: JSON.stringify({ id: this.state.id, title: this.state.title }) });
            },
          }], { h: u(54), size: u(18) });
        }
      }

      col.end({ resetScroll });
      this.scheduleTtlRefresh();
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.ttlTimer);
      if (this._onStoreChange) {
        unsubscribe(this._onStoreChange);
        this._onStoreChange = null;
      }
      this.closeKeyboard();
    },
  }),
);
