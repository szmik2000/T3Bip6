// Media viewer: corner-safe image / HTML / video (y: 26..396) + zero-overlap controls bar (y: 396..436).
// Generation guards (incl. on Pause), targetIndex stepping, swipe paging, and high-contrast controls.
import { BasePage } from "@zeppos/zml/base-page";
import { createWidget, deleteWidget, widget, prop, event, align, text_style } from "@zos/ui";
import { onGesture, offGesture, GESTURE_UP, GESTURE_DOWN } from "@zos/interaction";
import { setPageBrightTime, resetPageBrightTime } from "@zos/display";
import { W, H, C, u, clip, parseParams, setStatusBar, backButton, spinner } from "../../../lib/ui";
import { cachedImage, evictKey, waitForImage } from "../../../lib/files";

const TAP_SLOP = u(12);

Page(
  BasePage({
    state: {
      media: null, info: null, displayed: -1, targetIndex: 0, failedIndex: -1, cacheEvicted: false, gen: 0,
      img: null, status: null, tap: null, barWidgets: [], barVisible: false, barLabel: null, barPlayBtn: null,
      pillBg: null, pillTxt: null, playing: true, gesturesBound: false, paused: false,
      timer: null, barTimer: null, pillTimer: null, loadPillTimer: null,
      inflight: {}, error: false, destroyed: false,
    },

    onInit(params) {
      this.state.media = parseParams(params);
    },

    bindGestures() {
      if (this.state.gesturesBound) return;
      this.state.gesturesBound = true;
      onGesture({
        callback: (g) => {
          const info = this.state.info;
          if (!info || info.kind === "video" || info.pages <= 1) return false;
          if (g === GESTURE_UP) { this.step(1); return true; }
          if (g === GESTURE_DOWN) { this.step(-1); return true; }
          return false; // swipe right: system back
        },
      });
    },

    unbindGestures() {
      if (!this.state.gesturesBound) return;
      this.state.gesturesBound = false;
      try {
        offGesture();
      } catch (e) {
        // optional
      }
    },

    build() {
      setStatusBar(false);
      try {
        setPageBrightTime({ brightTime: 120000 });
      } catch (e) {
        // optional
      }
      this.state.status = createWidget(widget.TEXT, {
        // Loading/error label sits just under the spinner (optically centred group); errors reuse this anchor.
        x: u(32), y: Math.round(H / 2) + u(2), w: W - u(64), h: u(60),
        text: (this.state.media.label ? `Rendering ${this.state.media.label}…` : "Rendering…"), text_size: u(21), color: C.text2,
        align_h: align.CENTER_H, align_v: align.TOP, text_style: text_style.WRAP,
      });
      this.state.spin = spinner();
      this.addTapLayer();
      this.addBack();
      this.bindGestures();
      this.start();
    },

    onResume() {
      this.state.paused = false;
      this.bindGestures();
      const info = this.state.info;
      if (!info) {
        if (!this.state.error) this.start();
        return;
      }
      if (!this.state.error && this.state.displayed !== this.state.targetIndex && (info.kind !== "video" || this.state.playing || this.state.displayed < 0)) {
        this.show(this.state.targetIndex);
        return;
      }
      if (info.kind === "video" && info.pages > 1 && this.state.playing && !this.state.error && this.state.displayed >= 0) {
        this.scheduleFrame();
      }
    },

    onPause() {
      this.state.paused = true;
      this.state.gen += 1;
      this.unbindGestures();
      clearTimeout(this.state.timer);
      clearTimeout(this.state.loadPillTimer);
    },

    start(resumeIndex = 0, allowReRender = true) {
      if (this.state.destroyed || this.state.paused) return;
      const gen = ++this.state.gen;
      this.state.error = false;
      this.state.cacheEvicted = false;
      this.state.failedIndex = -1;
      this.state.targetIndex = resumeIndex;
      if (this.state.img) this.showPill("Re-rendering…", { sticky: true });
      else this.setStatus((this.state.media.label ? `Rendering ${this.state.media.label}…` : "Rendering…"));
      this.request({ method: "media.info", params: { id: this.state.media.id } })
        .then((info) => {
          if (this.state.destroyed || this.state.paused || this.state.gen !== gen) return;
          if (!info || !info.pages || info.pages < 1) throw new Error("No pages to display");
          this.state.info = info;
          const idx = Math.max(0, Math.min(resumeIndex, info.pages - 1));
          return this.show(idx, allowReRender);
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.paused || this.state.gen !== gen) return;
          this.state.error = true;
          this.state.cacheEvicted = true;
          this.state.failedIndex = resumeIndex;
          this.state.targetIndex = this.state.displayed >= 0 ? this.state.displayed : resumeIndex;
          if (this.state.info && this.state.info.kind === "video") {
            this.state.playing = false;
            this.updateBarLabel();
            if (this.state.img) this.setBarVisible(true, { sticky: true });
          }
          if (this.state.img) this.showPill("Failed · tap to retry", { sticky: true });
          else this.setStatus((err && err.message) || "Could not render", { failed: true });
        });
    },

    addTapLayer() {
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      let down = false;
      let sx = 0;
      let sy = 0;
      this.state.tap.addEventListener(event.CLICK_DOWN, (e) => {
        down = true;
        sx = e && typeof e.x === "number" ? e.x : 0;
        sy = e && typeof e.y === "number" ? e.y : 0;
      });
      this.state.tap.addEventListener(event.MOVE, (e) => {
        if (!down || !e || typeof e.x !== "number" || typeof e.y !== "number") return;
        if (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP) down = false;
      });
      if (event.MOVE_OUT !== undefined) {
        this.state.tap.addEventListener(event.MOVE_OUT, () => { down = false; });
      }
      this.state.tap.addEventListener(event.CLICK_UP, (e) => {
        if (!down) return;
        down = false;
        if (e && typeof e.x === "number" && typeof e.y === "number") {
          if (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP) return;
        }
        this.onTap(e);
      });
    },

    /**
     * Loading label (under the spinner) or, with { failed: true }, the app's error grammar:
     * title + quiet reason + Retry pill, centred in the safe area. Whole-screen tap still retries.
     */
    setStatus(text, { failed = false } = {}) {
      if (this.state.status) {
        try {
          if (!failed) this.state.status.setProperty(prop.TEXT, text);
          this.state.status.setProperty(prop.VISIBLE, !failed);
        } catch (e) { /* gone */ }
      }
      if (this.state.spin) {
        if (failed) this.state.spin.stop();
        else this.state.spin.start();
      }
      if (!failed) {
        this.clearRetryBtn();
        return;
      }
      if (!this.state.status) return;
      if (!this.state.errTitleW) {
        this.state.errTitleW = createWidget(widget.TEXT, {
          x: u(32), y: u(156), w: W - u(64), h: u(34), text: "Can't show media", text_size: u(21), color: C.errText,
          align_h: align.CENTER_H, align_v: align.CENTER_V,
        });
      }
      if (!this.state.reasonW) {
        this.state.reasonW = createWidget(widget.TEXT, {
          x: u(32), y: u(196), w: W - u(64), h: u(52), text: "", text_size: u(17), color: C.text2,
          align_h: align.CENTER_H, align_v: align.TOP, text_style: text_style.WRAP,
        });
      }
      try { this.state.reasonW.setProperty(prop.TEXT, String(text || "")); } catch (e) { /* gone */ }
      if (!this.state.retryBtn) {
        this.state.retryBtn = createWidget(widget.BUTTON, {
          x: u(72), y: u(264), w: W - u(144), h: u(52), radius: u(26),
          text: "Retry", text_size: u(19), color: C.onAccent, normal_color: C.accent, press_color: C.accentPress,
          click_func: () => this.retryFromStatus(),
        });
      }
    },

    clearRetryBtn() {
      for (const k of ["retryBtn", "reasonW", "errTitleW"]) {
        if (!this.state[k]) continue;
        try { deleteWidget(this.state[k]); } catch (e) { /* gone */ }
        this.state[k] = null;
      }
    },

    retryFromStatus() {
      this.clearRetryBtn();
      this.onTap({ x: W / 2, y: H / 2 });
    },

    showPill(text, { sticky = false } = {}) {
      if (!this.state.pillBg || !this.state.pillTxt) return;
      clearTimeout(this.state.pillTimer);
      this.state.pillTxt.setProperty(prop.TEXT, clip(text, 24));
      this.state.pillBg.setProperty(prop.VISIBLE, true);
      this.state.pillTxt.setProperty(prop.VISIBLE, true);
      if (!sticky) {
        this.state.pillTimer = setTimeout(() => this.hidePill(), 1800);
      }
    },

    hidePill() {
      clearTimeout(this.state.pillTimer);
      clearTimeout(this.state.loadPillTimer);
      if (!this.state.pillBg || !this.state.pillTxt) return;
      this.state.pillBg.setProperty(prop.VISIBLE, false);
      this.state.pillTxt.setProperty(prop.VISIBLE, false);
    },

    setBarVisible(show, { sticky = false } = {}) {
      clearTimeout(this.state.barTimer);
      this.state.barVisible = Boolean(show);
      for (const w of this.state.barWidgets) {
        try {
          w.setProperty(prop.VISIBLE, this.state.barVisible);
        } catch (e) {
          // ignore
        }
      }
      if (this.state.barVisible && !sticky) {
        this.state.barTimer = setTimeout(() => {
          if (!this.state.destroyed) this.setBarVisible(false);
        }, 3000);
      }
    },

    updateBarLabel() {
      const info = this.state.info;
      if (!info || this.state.displayed < 0) return;
      if (this.state.barLabel) {
        const suffix = info.truncated && this.state.displayed === info.pages - 1 ? "+" : "";
        this.state.barLabel.setProperty(prop.TEXT, `${this.state.displayed + 1} / ${info.pages}${suffix}`);
      }
      if (this.state.barPlayBtn) {
        this.state.barPlayBtn.setProperty(prop.TEXT, this.state.playing ? "Pause" : "Play");
      }
    },

    /** Deduplicated page fetch with 90s arrival budget and immediate waiter cancellation if RPC fails. */
    fetchPage(index) {
      const key = this.state.info.key;
      const have = cachedImage(key, index);
      if (have) return Promise.resolve(have);
      const id = `${key}_${index}`;
      if (this.state.inflight[id]) return this.state.inflight[id];
      const arrived = waitForImage(key, index, 90000);
      arrived.catch(() => {});
      const p = this.request({ method: "media.page", params: { key, index } })
        .then(
          () => arrived,
          (err) => {
            if (typeof arrived.cancel === "function") arrived.cancel();
            throw err;
          },
        )
        .finally(() => {
          delete this.state.inflight[id];
        });
      this.state.inflight[id] = p;
      return p;
    },

    prefetchVideo(from) {
      const info = this.state.info;
      if (!info || info.pages <= 1 || this.state.paused || this.state.destroyed) return;
      for (let d = 1; d <= 3; d++) {
        const next = (from + d) % info.pages;
        if (!cachedImage(info.key, next)) this.fetchPage(next).catch(() => {});
      }
    },

    show(index, allowReRender = true) {
      const info = this.state.info;
      if (!info || this.state.destroyed || this.state.paused) return Promise.resolve();
      const gen = ++this.state.gen;
      this.state.targetIndex = index;
      this.state.error = false;
      this.state.cacheEvicted = false;
      this.state.failedIndex = -1;
      clearTimeout(this.state.loadPillTimer);
      if (!cachedImage(info.key, index)) {
        if (this.state.img) {
          const delay = info.kind === "video" ? 400 : 0;
          if (delay) {
            this.state.loadPillTimer = setTimeout(() => {
              if (!this.state.destroyed && !this.state.paused && this.state.gen === gen) this.showPill("Buffering…", { sticky: true });
            }, delay);
          } else {
            this.showPill(`Loading ${index + 1}/${info.pages}…`, { sticky: true });
          }
        } else {
          this.setStatus(`Loading ${index + 1}/${info.pages}…`);
        }
      }
      return this.fetchPage(index)
        .then((path) => {
          if (this.state.destroyed || this.state.paused || this.state.gen !== gen) return;
          this.state.displayed = index;
          this.state.error = false;
          this.state.failedIndex = -1;
          this.drawImage(path);
          this.hidePill();
          this.updateBarLabel();
          if (info.pages <= 1) {
            const name = this.state.media.label ? clip(this.state.media.label, 14) : "1 / 1";
            this.showPill(`${name} · swipe →`);
          } else if (info.kind === "video") {
            if (!this.state.playing) this.setBarVisible(true, { sticky: true });
            else if (index === 0) this.setBarVisible(true);
            this.prefetchVideo(index);
            if (this.state.playing) this.scheduleFrame();
          } else {
            this.setBarVisible(true);
            if (info.truncated && index === info.pages - 1) this.showPill(`Trimmed at ${info.pages} pages`);
            if (index + 1 < info.pages && !cachedImage(info.key, index + 1)) this.fetchPage(index + 1).catch(() => {});
          }
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.paused || this.state.gen !== gen) return;
          clearTimeout(this.state.loadPillTimer);
          const evicted = /\b404\b|not rendered|not found/i.test(String(err && err.message));
          if (evicted && allowReRender) {
            evictKey(info.key, this.state.displayed);
            this.start(index, false);
            return;
          }
          this.state.error = true;
          this.state.cacheEvicted = evicted;
          this.state.failedIndex = index;
          this.state.targetIndex = this.state.displayed >= 0 ? this.state.displayed : index;
          if (info.kind === "video") {
            this.state.playing = false;
            this.updateBarLabel();
            if (this.state.img) this.setBarVisible(true, { sticky: true });
          }
          const msg = (err && err.message) || "Load failed";
          if (this.state.img) this.showPill("Load failed · tap to retry", { sticky: true });
          else this.setStatus(msg, { failed: true });
        });
    },

    /** On-screen back button, kept above the full-screen tap layer (re-raised whenever that layer is rebuilt). */
    addBack(alpha = 255) {
      (this.state.backW || []).forEach((w) => { try { deleteWidget(w); } catch (e) { /* gone */ } });
      this.state.backW = backButton({ alpha });
    },

    drawImage(path) {
      if (this.state.img) {
        this.state.img.setProperty(prop.SRC, path);
        return;
      }
      const info = this.state.info;
      this.state.img = createWidget(widget.IMG, { x: 0, y: 0, w: W, h: H, src: path, auto_scale: true });
      deleteWidget(this.state.tap);
      this.addTapLayer();
      this.addBack(200);
      if (this.state.status) {
        deleteWidget(this.state.status);
        this.state.status = null;
      }
      if (this.state.spin) {
        this.state.spin.destroy();
        this.state.spin = null;
      }
      this.clearRetryBtn();

      // Top-center transient pill in the top margin (y: 2..24, clear of 86px corners and media y>=26).
      const pw = u(220);
      const ph = u(24);
      const px = Math.round((W - pw) / 2);
      this.state.pillBg = createWidget(widget.FILL_RECT, { x: px, y: u(2), w: pw, h: ph, radius: u(12), color: 0x000000, alpha: 215 });
      this.state.pillTxt = createWidget(widget.TEXT, {
        x: px + u(6), y: u(2), w: pw - u(12), h: ph, text: "", text_size: u(16), color: C.text,
        align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
      });
      this.hidePill();

      // Dedicated bottom controls bar in the bottom margin (y: 398..438), zero overlap with media (y: 26..396).
      if (info && info.pages > 1) {
        // 50px bar / 46px buttons: comfortably above the 44px tap-target minimum.
        const bw = u(256);
        const bh = u(50);
        const bx = Math.round((W - bw) / 2);
        const by = H - u(56);
        const bg = createWidget(widget.FILL_RECT, { x: bx, y: by, w: bw, h: bh, radius: Math.round(bh / 2), color: C.surface, alpha: 225 });
        this.state.barWidgets = [bg];

        if (info.kind === "video") {
          const playBtn = createWidget(widget.BUTTON, {
            x: bx + u(2), y: by + u(2), w: u(100), h: bh - u(4), radius: u(23),
            text: "Pause", text_size: u(17), color: C.onAccent, normal_color: C.accent, press_color: C.accentPress,
            click_func: () => this.togglePlay(),
          });
          const lbl = createWidget(widget.TEXT, {
            x: bx + u(106), y: by, w: bw - u(114), h: bh, text: "", text_size: u(17), color: C.text,
            align_h: align.CENTER_H, align_v: align.CENTER_V,
          });
          this.state.barPlayBtn = playBtn;
          this.state.barLabel = lbl;
          this.state.barWidgets.push(playBtn, lbl);
        } else {
          // High-contrast Prev (white on surfacePress -> dark surface on press, >11:1) & Next (onAccent on accent).
          const prevBtn = createWidget(widget.BUTTON, {
            x: bx + u(2), y: by + u(2), w: u(80), h: bh - u(4), radius: u(23),
            text: "Prev", text_size: u(16), color: C.text, normal_color: C.surfacePress, press_color: C.bg,
            click_func: () => this.step(-1),
          });
          const lbl = createWidget(widget.TEXT, {
            x: bx + u(84), y: by, w: bw - u(168), h: bh, text: "", text_size: u(17), color: C.text,
            align_h: align.CENTER_H, align_v: align.CENTER_V,
          });
          const nextBtn = createWidget(widget.BUTTON, {
            x: bx + bw - u(82), y: by + u(2), w: u(80), h: bh - u(4), radius: u(23),
            text: "Next", text_size: u(16), color: C.onAccent, normal_color: C.accent, press_color: C.accentPress,
            click_func: () => this.step(1),
          });
          this.state.barLabel = lbl;
          this.state.barWidgets.push(prevBtn, lbl, nextBtn);
        }
        this.setBarVisible(false);
      }
    },

    togglePlay() {
      const info = this.state.info;
      if (!info) return;
      this.state.playing = !this.state.playing;
      this.updateBarLabel();
      if (this.state.playing) {
        const retryIdx = this.state.failedIndex;
        const evicted = this.state.cacheEvicted;
        this.state.error = false;
        this.state.cacheEvicted = false;
        this.state.failedIndex = -1;
        this.setBarVisible(true);
        if (retryIdx >= 0) {
          if (evicted) {
            evictKey(info.key, this.state.displayed);
            this.start(retryIdx, false);
          } else this.show(retryIdx);
        } else if (this.state.displayed >= 0) this.scheduleFrame();
      } else {
        // Only invalidate an in-flight transfer when a frame is already displayed; while loading frame 0,
        // let frame 0 finish drawing and land cleanly in the paused state instead of sticking on "Loading 1/N…".
        if (this.state.displayed >= 0) {
          this.state.gen += 1;
          this.state.targetIndex = this.state.displayed;
          this.hidePill();
          this.setBarVisible(true, { sticky: true });
        }
        this.state.error = false;
        this.state.failedIndex = -1;
        clearTimeout(this.state.timer);
      }
    },

    step(delta) {
      const info = this.state.info;
      if (!info || info.pages <= 1) return;
      const next = this.state.targetIndex + delta;
      if (next < 0 || next >= info.pages) {
        const msg = next < 0 ? "First page" : info.truncated ? `Last (${info.pages} · trimmed)` : `Last (${info.pages}/${info.pages})`;
        this.showPill(msg);
        return;
      }
      this.show(next);
    },

    scheduleFrame() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      const info = this.state.info;
      this.state.timer = setTimeout(() => {
        if (!this.state.playing || this.state.paused || this.state.destroyed) return;
        const base = this.state.displayed >= 0 ? this.state.displayed : 0;
        this.show((base + 1) % info.pages);
      }, Math.max(300, info.frameMs || 500));
    },

    onTap(e) {
      const x = e && typeof e.x === "number" ? e.x : W / 2;
      if (this.state.error) {
        // On error, left-third lets you page back to cached frames; center/right retries the failed page.
        if (this.state.info && this.state.info.pages > 1 && x < W / 3 && this.state.displayed > 0) {
          this.state.error = false;
          this.show(this.state.displayed - 1);
          return;
        }
        if (this.state.info && this.state.failedIndex >= 0) {
          if (this.state.cacheEvicted) {
            evictKey(this.state.info.key, this.state.displayed);
            this.start(this.state.failedIndex, false);
          } else this.show(this.state.failedIndex);
        } else this.start();
        return;
      }
      const info = this.state.info;
      if (!info) return;
      if (info.kind === "video") {
        this.togglePlay();
        return;
      }
      if (info.pages <= 1) {
        const name = this.state.media.label ? clip(this.state.media.label, 14) : "1 / 1";
        this.showPill(`${name} · swipe →`);
        return;
      }
      if (x < W / 3) {
        this.step(-1);
      } else if (x > (W * 2) / 3) {
        this.step(1);
      } else {
        const nextVis = !this.state.barVisible;
        this.setBarVisible(nextVis);
        if (nextVis && this.state.media.label) this.showPill(this.state.media.label);
      }
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.timer);
      clearTimeout(this.state.barTimer);
      clearTimeout(this.state.pillTimer);
      clearTimeout(this.state.loadPillTimer);
      this.unbindGestures();
      setStatusBar(true);
      try {
        resetPageBrightTime();
      } catch (e) {
        // optional
      }
    },
  }),
);
