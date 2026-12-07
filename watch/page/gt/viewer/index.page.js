// Shows a rendered image / HTML page / video as watch-sized pictures.
// Image & HTML: tap the right half for the next page, left half for previous.
// Video: frames play as a slideshow; tap to pause / resume.
import { BasePage } from "@zeppos/zml/base-page";
import { createWidget, deleteWidget, widget, prop, event, align, text_style } from "@zos/ui";
import { setPageBrightTime, resetPageBrightTime } from "@zos/display";
import { W, H, C, u } from "../../../lib/ui";

Page(
  BasePage({
    state: {
      media: null, info: null, index: 0, img: null, status: null, tap: null,
      waiters: {}, playing: true, timer: null, prefetching: {}, destroyed: false,
    },

    onInit(params) {
      this.state.media = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
    },

    build() {
      try {
        setPageBrightTime({ brightTime: 120000 });
      } catch (e) {
        // optional
      }
      this.state.status = createWidget(widget.TEXT, {
        x: u(20), y: Math.round(H / 2) - u(60), w: W - u(40), h: u(120),
        text: `Rendering ${this.state.media.label || ""}…`, text_size: u(22), color: C.dim,
        align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.WRAP,
      });
      // Transparent layer that catches taps above the image.
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      this.state.tap.addEventListener(event.CLICK_UP, (e) => this.onTap(e));

      const kind = this.state.media.kind;
      const query = kind === "web" || kind === "html" ? "zoom=1" : "";
      this.request({ method: "media.info", params: { id: this.state.media.id, query } })
        .then((info) => {
          this.state.info = info;
          return this.show(0);
        })
        .catch((err) => this.setStatus((err && err.message) || "Could not render"));
    },

    setStatus(text) {
      if (this.state.status) this.state.status.setProperty(prop.TEXT, text);
    },

    imageKey(index) {
      return `${this.state.info.key}_${index}`;
    },

    /** Called by ZML when the side service starts sending us a file. */
    onReceivedFile(fileObj) {
      if (!fileObj) return;
      fileObj.on("change", (e) => {
        const ready = e && e.data && e.data.readyState;
        if (ready !== "transferred" && ready !== "error") return;
        let params = fileObj.params || {};
        if (typeof params === "string") {
          try {
            params = JSON.parse(params);
          } catch (err) {
            params = {};
          }
        }
        const k = `${params.key}_${params.index}`;
        const waiter = this.state.waiters[k];
        delete this.state.waiters[k];
        if (ready === "transferred") {
          const path = fileObj.filePath || `data://download/${fileObj.fileName}`;
          console.log("received", k, path);
          getApp()._options.globalData.images[k] = path;
          if (waiter) waiter.resolve(path);
        } else if (waiter) {
          waiter.reject(new Error("Transfer failed"));
        }
      });
    },

    fetchPage(index) {
      const k = this.imageKey(index);
      const cached = getApp()._options.globalData.images[k];
      if (cached) return Promise.resolve(cached);
      if (this.state.prefetching[k]) return this.state.prefetching[k];
      const p = new Promise((resolve, reject) => {
        this.state.waiters[k] = { resolve, reject };
        this.request({ method: "media.page", params: { key: this.state.info.key, index } }).catch((err) => {
          delete this.state.waiters[k];
          reject(err);
        });
      });
      this.state.prefetching[k] = p;
      p.catch(() => {}).then(() => delete this.state.prefetching[k]);
      return p;
    },

    show(index) {
      const info = this.state.info;
      if (!info || this.state.destroyed) return Promise.resolve();
      this.state.index = index;
      if (!getApp()._options.globalData.images[this.imageKey(index)]) {
        this.setStatus(`Loading ${index + 1}/${info.pages}…`);
      }
      return this.fetchPage(index)
        .then((path) => {
          if (this.state.destroyed || this.state.index !== index) return;
          this.drawImage(path);
          this.setStatus("");
          // Keep the next page coming while this one is viewed.
          if (index + 1 < info.pages) this.fetchPage(index + 1).catch(() => {});
          if (info.kind === "video" && this.state.playing) this.scheduleFrame();
        })
        .catch((err) => this.setStatus((err && err.message) || "Failed"));
    },

    drawImage(path) {
      if (this.state.img) {
        this.state.img.setProperty(prop.SRC, path);
        return;
      }
      this.state.img = createWidget(widget.IMG, { x: 0, y: 0, w: W, h: H, src: path, auto_scale: true });
      // Keep the tap layer and status text on top of the picture.
      deleteWidget(this.state.tap);
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      this.state.tap.addEventListener(event.CLICK_UP, (e) => this.onTap(e));
      deleteWidget(this.state.status);
      this.state.status = createWidget(widget.TEXT, {
        x: u(10), y: H - u(44), w: W - u(20), h: u(40), text: "", text_size: u(20), color: 0xffffff,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      });
    },

    scheduleFrame() {
      clearTimeout(this.state.timer);
      const info = this.state.info;
      this.state.timer = setTimeout(() => {
        if (!this.state.playing || this.state.destroyed) return;
        this.show((this.state.index + 1) % info.pages);
      }, Math.max(300, info.frameMs || 500));
    },

    onTap(e) {
      const info = this.state.info;
      if (!info) return;
      if (info.kind === "video") {
        this.state.playing = !this.state.playing;
        this.setStatus(this.state.playing ? "" : `Paused ${this.state.index + 1}/${info.pages}`);
        if (this.state.playing) this.scheduleFrame();
        return;
      }
      const x = e && typeof e.x === "number" ? e.x : W;
      const next = x < W / 3 ? this.state.index - 1 : this.state.index + 1;
      if (next < 0 || next >= info.pages) {
        this.setStatus(next < 0 ? "First page" : `Last page (${info.pages})`);
        return;
      }
      this.show(next);
    },

    onDestroy() {
      this.state.destroyed = true;
      clearTimeout(this.state.timer);
      try {
        resetPageBrightTime();
      } catch (e) {
        // optional
      }
    },
  }),
);
