// Remote T3: corner-safe mirrored T3 web UI (y: 26..398) + dedicated Tools bar below (y: 406..438).
// Priority user FIFO queue (quiet polls never block/drop taps), downKey stale-tap guard,
// pause-safe gesture lifecycle, clear "Working…" pill, and idle poll backoff.
import { BasePage } from "@zeppos/zml/base-page";
import { back, push } from "@zos/router";
import { createWidget, deleteWidget, widget, prop, event, align, text_style } from "@zos/ui";
import { onGesture, offGesture, GESTURE_UP, GESTURE_DOWN, GESTURE_LEFT } from "@zos/interaction";
import { setPageBrightTime, resetPageBrightTime } from "@zos/display";
import { W, H, C, u, parseParams, setStatusBar, wirePress, wireTap, backButton, spinner, toast } from "../../../lib/ui";
import { cachedImage, waitForImage } from "../../../lib/files";

const POLL_ACTIVE_MS = 4000;
const POLL_IDLE_MS = 12000;
const IDLE_AFTER_MS = 60000;
const TAP_SLOP = u(14);
const MAX_QUEUE = 8;
// Must match bridge/src/remote.js inner viewport bounds (PAD_X=26, PAD_TOP=26, PAD_BOTTOM=52).
const INSET_X = u(26);
const INSET_TOP = u(26);
const INSET_BOTTOM = u(52);

Page(
  BasePage({
    state: {
      threadId: "", key: "", img: null, tap: null, status: null, busyBg: null, busyTxt: null,
      tapDot: null, tapDotTimer: null, toolsBg: null, toolsTxt: null, bannerBg: null, bannerTxt: null,
      userInFlight: false, pollInFlight: false, pollGen: 0, queue: [], pollFails: 0, lastInteract: 0,
      toolbar: [], zoom: null, timer: null, gesturesBound: false, destroyed: false, paused: false,
    },

    onInit(params) {
      const p = parseParams(params);
      this.state.threadId = p.threadId || "";
      this.state.lastInteract = Date.now();
    },

    bindGestures() {
      if (this.state.gesturesBound) return;
      this.state.gesturesBound = true;
      onGesture({
        callback: (g) => {
          if (g === GESTURE_LEFT) {
            if (!this.state.img) return false;
            this.toggleToolbar();
            return true;
          }
          // Ignore vertical scroll swipes while the Tools overlay is open or before the initial screen has loaded.
          if (this.state.toolbar.length) return g === GESTURE_UP || g === GESTURE_DOWN;
          if (!this.state.img) return false;
          if (g === GESTURE_UP) {
            this.enqueue("remote.scroll", { dy: Math.round(H * 0.7) });
            return true;
          }
          if (g === GESTURE_DOWN) {
            this.enqueue("remote.scroll", { dy: -Math.round(H * 0.7) });
            return true;
          }
          return false; // right swipe: system back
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
        setPageBrightTime({ brightTime: 300000 });
      } catch (e) {
        // optional
      }
      this.state.status = createWidget(widget.TEXT, {
        // Loading/error label sits just under the spinner (optically centred group); errors reuse this anchor.
        x: u(32), y: Math.round(H / 2) + u(2), w: W - u(64), h: u(60),
        text: "Opening Remote T3…", text_size: u(21), color: C.text2,
        align_h: align.CENTER_H, align_v: align.TOP, text_style: text_style.WRAP,
      });
      this.state.spin = spinner();
      this.addTapLayer();
      // On-screen back while connecting (the mirror takes the whole screen once frames arrive; Tools → Exit then).
      this.state.loadBack = backButton({});
      this.bindGestures();
      const gd = getApp()._options.globalData;
      if (!gd.remoteHint) {
        gd.remoteHint = true;
        toast("Swipe ↕ scroll · Tap Tools");
      }
      this.enqueue("remote.open", { threadId: this.state.threadId });
    },

    onResume() {
      this.state.paused = false;
      this.state.lastInteract = Date.now();
      this.bindGestures();
      if (this.state.key) this.runPoll();
      else if (!this.state.userInFlight) this.enqueue("remote.open", { threadId: this.state.threadId });
      else this.schedulePoll();
    },

    onPause() {
      this.state.paused = true;
      clearTimeout(this.state.timer);
      this.state.queue = [];
      this.setBusy(false);
      this.unbindGestures();
    },

    inViewport(x, y) {
      return x >= INSET_X && x <= W - INSET_X && y >= INSET_TOP && y <= H - INSET_BOTTOM;
    },

    flashTapDot(x, y) {
      if (!this.state.img || !this.state.tapDot) return;
      clearTimeout(this.state.tapDotTimer);
      try {
        this.state.tapDot.setProperty(prop.CENTER_X, Math.round(x));
        this.state.tapDot.setProperty(prop.CENTER_Y, Math.round(y));
        this.state.tapDot.setProperty(prop.VISIBLE, true);
      } catch (e) {
        // ignore
      }
      this.state.tapDotTimer = setTimeout(() => {
        if (this.state.tapDot) {
          try { this.state.tapDot.setProperty(prop.VISIBLE, false); } catch (e) { /* gone */ }
        }
      }, 450);
    },

    addTapLayer() {
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      let down = false;
      let sx = 0;
      let sy = 0;
      let downKey = "";
      this.state.tap.addEventListener(event.CLICK_DOWN, (e) => {
        if (!e || typeof e.x !== "number" || typeof e.y !== "number") return;
        down = true;
        sx = e.x;
        sy = e.y;
        downKey = this.state.key;
      });
      this.state.tap.addEventListener(event.MOVE, (e) => {
        if (!down || !e || typeof e.x !== "number" || typeof e.y !== "number") return;
        if (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP) down = false;
      });
      if (event.MOVE_OUT !== undefined) {
        this.state.tap.addEventListener(event.MOVE_OUT, () => { down = false; });
      }
      this.state.tap.addEventListener(event.CLICK_UP, (e) => {
        if (!down || this.state.toolbar.length) {
          down = false;
          return;
        }
        down = false;
        if (!e || typeof e.x !== "number" || typeof e.y !== "number") return;
        if (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP) return;
        if (!this.state.img) {
          // Only retry opening if not already opening.
          if (!this.state.userInFlight) this.retryFromStatus();
          return;
        }
        if (!this.inViewport(e.x, e.y)) return;
        if (this.state.userInFlight && this.state.queue.length >= MAX_QUEUE) {
          toast("Wait a moment");
          return;
        }
        this.flashTapDot(e.x, e.y);
        // Forward the frame key the user saw at touch-down; the bridge verifies the local 64×48 patch + DOM target.
        this.enqueue("remote.tap", { x: e.x, y: e.y, w: W, h: H, baseKey: downKey });
      });
    },

    setBusy(on) {
      if (!this.state.busyBg || !this.state.busyTxt) return;
      this.state.busyBg.setProperty(prop.VISIBLE, Boolean(on));
      this.state.busyTxt.setProperty(prop.VISIBLE, Boolean(on));
    },

    setReconnectBanner(show) {
      if (!this.state.bannerBg || !this.state.bannerTxt) return;
      this.state.bannerBg.setProperty(prop.VISIBLE, Boolean(show));
      this.state.bannerTxt.setProperty(prop.VISIBLE, Boolean(show));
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
          x: u(32), y: u(156), w: W - u(64), h: u(34), text: "Can't open Remote", text_size: u(21), color: C.errText,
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
      if (!this.state.userInFlight) this.enqueue("remote.open", { threadId: this.state.threadId });
    },

    /** Priority FIFO user queue: invalidates any in-flight quiet poll so taps execute immediately without stale rejections. */
    enqueue(method, params) {
      if (this.state.destroyed || this.state.paused) return;
      if (!this.state.img && method !== "remote.open") return;
      this.state.lastInteract = Date.now();
      // Cancel any in-flight quiet poll result so it never races or invalidates this user action.
      this.state.pollGen += 1;
      clearTimeout(this.state.timer);
      if (this.state.userInFlight) {
        if (this.state.queue.length >= MAX_QUEUE) {
          toast("Wait a moment");
          return;
        }
        this.state.queue.push({ method, params });
        if (this.state.img) this.setBusy(true);
        return;
      }
      this.runUser(method, params);
    },

    runUser(method, params) {
      if (this.state.destroyed || this.state.paused || (!this.state.img && method !== "remote.open")) {
        this.setBusy(false);
        return;
      }
      this.state.userInFlight = true;
      if (this.state.img) this.setBusy(true);
      else this.setStatus("Opening Remote T3…"); // (re)connecting: spinner back, error block cleared
      clearTimeout(this.state.timer);
      const have = this.state.key;
      const sendParams = { ...params, have };
      // Pass the frame key the user tapped to the bridge so Chrome verifies the local target before tapping.
      if (method === "remote.tap" && params.baseKey) sendParams.expectedKey = params.baseKey;
      delete sendParams.baseKey;

      this.request({ method, params: sendParams })
        .then((frame) => {
          if (this.state.destroyed || this.state.paused) return null;
          if (!frame || !frame.key) throw new Error("No screen from bridge");
          if (frame.zoom) this.state.zoom = frame.zoom;
          if (frame.stale) toast("Screen updated — tap again");
          if (frame.key === have) return null;
          return cachedImage(frame.key, 0) ? Promise.resolve(cachedImage(frame.key, 0)).then((p) => ({ frame, p }))
            : waitForImage(frame.key, 0).then((p) => ({ frame, p }));
        })
        .then((got) => {
          if (this.state.destroyed || this.state.paused) return;
          this.state.pollFails = 0;
          this.setReconnectBanner(false);
          if (got) {
            this.state.key = got.frame.key;
            this.draw(got.p);
          }
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.paused) return;
          const msg = (err && err.message) || "Connection lost";
          if (!this.state.img) this.setStatus(msg, { failed: true });
          else toast(msg);
        })
        .finally(() => {
          this.state.userInFlight = false;
          if (this.state.destroyed || this.state.paused) {
            this.setBusy(false);
            return;
          }
          this.drainQueue();
        });
    },

    runPoll() {
      // Never poll remote.frame before initial remote.open succeeds (otherwise a failed thread open would show the wrong page).
      if (this.state.destroyed || this.state.paused || !this.state.img || this.state.userInFlight || this.state.pollInFlight) return;
      this.state.pollInFlight = true;
      const pollGen = ++this.state.pollGen;
      const have = this.state.key;
      this.request({ method: "remote.frame", params: { have } })
        .then((frame) => {
          if (this.state.destroyed || this.state.paused || this.state.pollGen !== pollGen || this.state.userInFlight) return null;
          if (!frame || !frame.key) throw new Error("No screen from bridge");
          if (frame.zoom) this.state.zoom = frame.zoom;
          if (frame.key === have) return null;
          return cachedImage(frame.key, 0) ? Promise.resolve(cachedImage(frame.key, 0)).then((p) => ({ frame, p }))
            : waitForImage(frame.key, 0).then((p) => ({ frame, p }));
        })
        .then((got) => {
          if (this.state.destroyed || this.state.paused || this.state.pollGen !== pollGen || this.state.userInFlight) return;
          this.state.pollFails = 0;
          this.setReconnectBanner(false);
          if (got) {
            this.state.key = got.frame.key;
            this.draw(got.p);
          }
        })
        .catch(() => {
          if (this.state.destroyed || this.state.paused || this.state.pollGen !== pollGen || this.state.userInFlight) return;
          this.state.pollFails += 1;
          if (this.state.pollFails >= 2) this.setReconnectBanner(true);
        })
        .finally(() => {
          this.state.pollInFlight = false;
          if (!this.state.destroyed && !this.state.paused && !this.state.userInFlight) this.schedulePoll();
        });
    },

    drainQueue() {
      if (this.state.destroyed || this.state.paused) {
        this.setBusy(false);
        return;
      }
      if (this.state.queue.length) {
        const next = this.state.queue.shift();
        this.runUser(next.method, next.params);
        return;
      }
      this.setBusy(false);
      this.schedulePoll();
    },

    schedulePoll() {
      clearTimeout(this.state.timer);
      if (this.state.destroyed || this.state.paused || !this.state.img) return;
      const delay = Date.now() - this.state.lastInteract > IDLE_AFTER_MS ? POLL_IDLE_MS : POLL_ACTIVE_MS;
      this.state.timer = setTimeout(() => {
        if (this.state.toolbar.length || this.state.userInFlight || this.state.pollInFlight) return this.schedulePoll();
        this.runPoll();
      }, delay);
    },

    draw(path) {
      if (this.state.img) {
        this.state.img.setProperty(prop.SRC, path);
        return;
      }
      // If Tools was opened via swipe-left before the first frame arrived, re-raise it above the newly created mirror layers.
      const hadToolbar = this.state.toolbar.length > 0;
      if (hadToolbar) this.closeToolbar();

      this.state.img = createWidget(widget.IMG, { x: 0, y: 0, w: W, h: H, src: path, auto_scale: true });
      // Create tapDot BELOW the transparent tap layer so quick repeat taps on the same spot are never swallowed.
      this.state.tapDot = createWidget(widget.CIRCLE, { center_x: Math.round(W / 2), center_y: Math.round(H / 2), radius: u(8), color: C.accent, alpha: 220 });
      try { this.state.tapDot.setProperty(prop.VISIBLE, false); } catch (e) { /* ignore */ }
      deleteWidget(this.state.tap);
      this.addTapLayer();
      if (this.state.status) {
        deleteWidget(this.state.status);
        this.state.status = null;
      }
      if (this.state.spin) {
        this.state.spin.destroy();
        this.state.spin = null;
      }
      this.clearRetryBtn();
      (this.state.loadBack || []).forEach((w) => { try { deleteWidget(w); } catch (e) { /* gone */ } });
      this.state.loadBack = null;
      // Top-center "Working…" pill in top margin (y: 2..24, clear of 86px corners and mirror y>=26).
      const ww = u(104);
      const wh = u(24);
      const wx = Math.round((W - ww) / 2);
      this.state.busyBg = createWidget(widget.FILL_RECT, { x: wx, y: u(2), w: ww, h: wh, radius: u(11), color: C.accent, alpha: 230 });
      this.state.busyTxt = createWidget(widget.TEXT, {
        x: wx, y: u(2), w: ww, h: wh, text: "Working…", text_size: u(16), color: C.onAccent,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      });
      this.setBusy(false);

      // Reconnect banner (shown only after consecutive quiet poll failures).
      const bw = u(240);
      const bh = u(44);
      const bx = Math.round((W - bw) / 2);
      const by = u(30);
      this.state.bannerBg = createWidget(widget.FILL_RECT, { x: bx, y: by, w: bw, h: bh, radius: Math.round(bh / 2), color: C.errSurface, alpha: 235 });
      this.state.bannerTxt = createWidget(widget.TEXT, {
        x: bx, y: by, w: bw, h: bh, text: "Offline · tap to reconnect", text_size: u(17), color: C.errText,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      });
      wirePress(this.state.bannerBg, [this.state.bannerBg, this.state.bannerTxt], C.errSurface, C.errPress, () => {
        this.setReconnectBanner(false);
        // Once a frame has been shown, reconnect without threadId so we stay on whichever T3 page the user navigated to.
        this.enqueue("remote.frame", {});
      });
      this.setReconnectBanner(false);

      // Dedicated 44px bottom Tools pill in the bottom margin (y: 402..446), zero overlap with T3 mirror (y: 26..398).
      const tw = u(124);
      const th = u(44);
      const tx = Math.round((W - tw) / 2);
      const ty = H - u(48);
      this.state.toolsBg = createWidget(widget.FILL_RECT, { x: tx, y: ty, w: tw, h: th, radius: Math.round(th / 2), color: C.surface, alpha: 220 });
      this.state.toolsTxt = createWidget(widget.TEXT, {
        x: tx, y: ty, w: tw, h: th, text: "Tools", text_size: u(18), color: C.text,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      });
      wirePress(this.state.toolsBg, [this.state.toolsBg, this.state.toolsTxt], C.surface, C.surfacePress, () => this.toggleToolbar());
      if (hadToolbar) this.toggleToolbar();
    },

    toggleToolbar() {
      if (this.state.toolbar.length) return this.closeToolbar();
      const items = [
        [
          { label: "Voice", primary: true, fn: () => this.compose("voice") },
          { label: "Type", fn: () => this.compose("text") },
        ],
        [
          { label: "Enter", fn: () => this.enqueue("remote.key", { key: "Enter" }) },
          { label: "Page back", fn: () => this.enqueue("remote.key", { key: "Back" }) },
        ],
        [
          { label: "Esc", fn: () => this.enqueue("remote.key", { key: "Escape" }) },
          { label: "Home", fn: () => this.enqueue("remote.key", { key: "Home" }) },
        ],
        [
          {
            label: (this.state.zoom || 1) === 1 ? "Zoom out" : "Zoom in",
            fn: () => {
              this.state.zoom = (this.state.zoom || 1) === 1 ? 1.5 : 1;
              this.enqueue("remote.open", { zoom: this.state.zoom });
            },
          },
          { label: "Reload", fn: () => this.enqueue("remote.key", { key: "Reload" }) },
        ],
        [{ label: "‹  Exit Remote", fn: () => back() }],
      ];
      const t = this.state.toolbar;
      const backdrop = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 225 });
      wireTap([backdrop], () => this.closeToolbar());
      t.push(backdrop);

      const padX = u(28);
      const topY = u(52);
      const availH = H - topY * 2;
      const gap = u(10);
      const rowH = Math.floor((availH - gap * (items.length - 1)) / items.length);
      items.forEach((row, r) => {
        const bw = Math.floor((W - padX * 2 - gap * (row.length - 1)) / row.length);
        row.forEach((it, i) => {
          t.push(createWidget(widget.BUTTON, {
            x: padX + i * (bw + gap), y: topY + r * (rowH + gap), w: bw, h: rowH, radius: u(20),
            text: it.label, text_size: u(20),
            color: it.primary ? C.onAccent : C.text,
            normal_color: it.primary ? C.accent : C.surface,
            press_color: it.primary ? C.accentPress : C.surfacePress,
            click_func: () => {
              this.closeToolbar();
              it.fn();
            },
          }));
        });
      });
    },

    closeToolbar() {
      for (const w of this.state.toolbar) {
        try {
          deleteWidget(w);
        } catch (e) {
          // gone
        }
      }
      this.state.toolbar = [];
    },

    compose(mode) {
      push({ url: "page/gt/compose/index.page", params: JSON.stringify({ target: "remote", mode }) });
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.timer);
      clearTimeout(this.state.tapDotTimer);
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
