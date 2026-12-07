// Remote T3: the real T3 web UI, mirrored from headless Chrome on the PC.
//   tap          -> tap at that spot in T3
//   swipe up/down-> scroll
//   swipe left   -> toolbar (type, voice, Enter, back, home, reload, zoom, exit)
//   swipe right  -> leave (system back)
import { BasePage } from "@zeppos/zml/base-page";
import { back, push } from "@zos/router";
import { createWidget, deleteWidget, widget, prop, event, align, text_style } from "@zos/ui";
import { onGesture, offGesture, GESTURE_UP, GESTURE_DOWN, GESTURE_LEFT } from "@zos/interaction";
import { setPageBrightTime, resetPageBrightTime } from "@zos/display";
import { W, H, C, u, toast } from "../../../lib/ui";
import { cachedImage, handleReceivedFile, waitForImage } from "../../../lib/files";

const POLL_MS = 4000;

Page(
  BasePage({
    state: {
      threadId: "", key: "", img: null, tap: null, status: null, busy: false,
      toolbar: [], zoom: 1, timer: null, destroyed: false, paused: false,
    },

    onInit(params) {
      const p = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
      this.state.threadId = p.threadId || "";
    },

    onReceivedFile(fileObj) {
      handleReceivedFile(fileObj);
    },

    build() {
      try {
        setPageBrightTime({ brightTime: 300000 });
      } catch (e) {
        // optional
      }
      this.state.status = createWidget(widget.TEXT, {
        x: u(20), y: Math.round(H / 2) - u(60), w: W - u(40), h: u(120),
        text: "Opening T3…", text_size: u(22), color: C.dim,
        align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.WRAP,
      });
      this.addTapLayer();
      onGesture({
        callback: (g) => {
          if (g === GESTURE_UP) this.act("remote.scroll", { dy: Math.round(H * 0.7) });
          else if (g === GESTURE_DOWN) this.act("remote.scroll", { dy: -Math.round(H * 0.7) });
          else if (g === GESTURE_LEFT) this.toggleToolbar();
          else return false; // right swipe: normal back
          return true;
        },
      });
      this.act("remote.open", { threadId: this.state.threadId, zoom: this.state.zoom });
    },

    onResume() {
      this.state.paused = false;
      if (this.state.key) this.act("remote.frame", {}, { quiet: true });
    },

    onPause() {
      this.state.paused = true;
    },

    addTapLayer() {
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      this.state.tap.addEventListener(event.CLICK_UP, (e) => {
        if (this.state.toolbar.length) return;
        const x = e && typeof e.x === "number" ? e.x : W / 2;
        const y = e && typeof e.y === "number" ? e.y : H / 2;
        this.act("remote.tap", { x, y, w: W, h: H });
      });
    },

    setStatus(text) {
      if (this.state.status) this.state.status.setProperty(prop.TEXT, text);
    },

    /** Sends an action to the bridge and shows the screenshot that comes back. */
    act(method, params, { quiet } = {}) {
      if (this.state.busy) {
        if (!quiet) toast("Busy…");
        return Promise.resolve();
      }
      this.state.busy = true;
      if (!quiet && this.state.img) this.setStatus("…");
      clearTimeout(this.state.timer);
      const have = this.state.key;
      return this.request({ method, params: { ...params, have } })
        .then((frame) => {
          if (!frame || !frame.key) throw new Error("No screen from the bridge");
          if (frame.key === have) return null;
          return cachedImage(frame.key, 0) ? Promise.resolve(cachedImage(frame.key, 0)).then((p) => ({ frame, p }))
            : waitForImage(frame.key, 0).then((p) => ({ frame, p }));
        })
        .then((got) => {
          if (got && !this.state.destroyed) {
            this.state.key = got.frame.key;
            this.draw(got.p);
          }
          this.setStatus("");
        })
        .catch((err) => this.setStatus((err && err.message) || "Failed"))
        .finally(() => {
          this.state.busy = false;
          this.schedulePoll();
        });
    },

    schedulePoll() {
      clearTimeout(this.state.timer);
      if (this.state.destroyed) return;
      this.state.timer = setTimeout(() => {
        if (this.state.paused || this.state.toolbar.length) return this.schedulePoll();
        this.act("remote.frame", {}, { quiet: true });
      }, POLL_MS);
    },

    draw(path) {
      if (this.state.img) {
        this.state.img.setProperty(prop.SRC, path);
        return;
      }
      this.state.img = createWidget(widget.IMG, { x: 0, y: 0, w: W, h: H, src: path, auto_scale: true });
      deleteWidget(this.state.tap);
      this.addTapLayer();
      deleteWidget(this.state.status);
      this.state.status = createWidget(widget.TEXT, {
        x: W - u(70), y: u(4), w: u(60), h: u(34), text: "", text_size: u(24), color: C.accent,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      });
    },

    toggleToolbar() {
      if (this.state.toolbar.length) return this.closeToolbar();
      const items = [
        [{ label: "Type", fn: () => this.compose("text") }, { label: "Voice", fn: () => this.compose("voice") }],
        [{ label: "Enter", fn: () => this.act("remote.key", { key: "Enter" }) }, { label: "Esc", fn: () => this.act("remote.key", { key: "Escape" }) }],
        [{ label: "Back", fn: () => this.act("remote.key", { key: "Back" }) }, { label: "Home", fn: () => this.act("remote.key", { key: "Home" }) }],
        [
          { label: this.state.zoom === 1 ? "Zoom out" : "Zoom in", fn: () => {
            this.state.zoom = this.state.zoom === 1 ? 1.5 : 1;
            this.act("remote.open", { zoom: this.state.zoom });
          } },
          { label: "Reload", fn: () => this.act("remote.key", { key: "Reload" }) },
        ],
        [{ label: "Exit remote", fn: () => back() }],
      ];
      const t = this.state.toolbar;
      t.push(createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 215 }));
      const pad = u(16);
      const gap = u(10);
      const rowH = Math.floor((H - pad * 2 - gap * (items.length - 1)) / items.length);
      items.forEach((row, r) => {
        const bw = Math.floor((W - pad * 2 - gap * (row.length - 1)) / row.length);
        row.forEach((it, i) => {
          t.push(createWidget(widget.BUTTON, {
            x: pad + i * (bw + gap), y: pad + r * (rowH + gap), w: bw, h: rowH, radius: u(16),
            text: it.label, text_size: u(22), color: C.text,
            normal_color: it.label === "Exit remote" ? 0x3a1414 : C.card, press_color: C.accent2,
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
      // Text goes into whatever field is focused in T3 (tap the message box first).
      push({ url: "page/gt/compose/index.page", params: JSON.stringify({ target: "remote", mode }) });
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.timer);
      try {
        offGesture();
      } catch (e) {
        // optional
      }
      try {
        resetPageBrightTime();
      } catch (e) {
        // optional
      }
    },
  }),
);
