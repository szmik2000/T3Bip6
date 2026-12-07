// Shows a rendered image / HTML page / video as watch-sized pictures.
// Image & HTML: tap the right side for the next page, the left third for previous.
// Video: frames play as a slideshow; tap to pause / resume.
import { BasePage } from "@zeppos/zml/base-page";
import { createWidget, deleteWidget, widget, prop, event, align, text_style } from "@zos/ui";
import { setPageBrightTime, resetPageBrightTime } from "@zos/display";
import { W, H, C, u } from "../../../lib/ui";
import { cachedImage, handleReceivedFile, waitForImage } from "../../../lib/files";

Page(
  BasePage({
    state: { media: null, info: null, index: 0, img: null, status: null, tap: null, playing: true, timer: null, destroyed: false },

    onInit(params) {
      this.state.media = typeof params === "string" ? JSON.parse(params || "{}") : params || {};
    },

    onReceivedFile(fileObj) {
      handleReceivedFile(fileObj);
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
      this.addTapLayer();
      this.request({ method: "media.info", params: { id: this.state.media.id } })
        .then((info) => {
          this.state.info = info;
          return this.show(0);
        })
        .catch((err) => this.setStatus((err && err.message) || "Could not render"));
    },

    addTapLayer() {
      this.state.tap = createWidget(widget.FILL_RECT, { x: 0, y: 0, w: W, h: H, color: 0x000000, alpha: 0 });
      this.state.tap.addEventListener(event.CLICK_UP, (e) => this.onTap(e));
    },

    setStatus(text) {
      if (this.state.status) this.state.status.setProperty(prop.TEXT, text);
    },

    fetchPage(index) {
      const key = this.state.info.key;
      if (cachedImage(key, index)) return Promise.resolve(cachedImage(key, index));
      const arrived = waitForImage(key, index);
      return this.request({ method: "media.page", params: { key, index } }).then(() => arrived);
    },

    show(index) {
      const info = this.state.info;
      if (!info || this.state.destroyed) return Promise.resolve();
      this.state.index = index;
      if (!cachedImage(info.key, index)) this.setStatus(`Loading ${index + 1}/${info.pages}…`);
      return this.fetchPage(index)
        .then((path) => {
          if (this.state.destroyed || this.state.index !== index) return;
          this.drawImage(path);
          this.setStatus("");
          // Keep the next page coming while this one is viewed.
          if (index + 1 < info.pages && !cachedImage(info.key, index + 1)) this.fetchPage(index + 1).catch(() => {});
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
      this.addTapLayer();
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
