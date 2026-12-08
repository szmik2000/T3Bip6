// Provider usage limits: scannable AMOLED quota bars (lowest remaining % first), live reset countdowns,
// in-place 60s age/countdown ticks, and cached fallback when away from home without Tailscale.
import { BasePage } from "@zeppos/zml/base-page";
import { align, prop, text_style, widget } from "@zos/ui";
import { Column, C, CONTENT_W, PAD, u, safeScrollTop, timeAgo, toast } from "../../../lib/ui";

const REFRESH_MS = 30000;
const AGE_MS = 60000;

function timeUntil(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return "reset";
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d}d ${rh}h` : `${d}d`;
}

function quotaColor(left) {
  if (left < 20) return C.err;
  if (left < 50) return C.warn;
  return C.ok;
}

Page(
  BasePage({
    state: {
      col: null, data: null, pendingData: null, headerSubW: null, winByKey: {}, error: "", sig: "",
      loading: false, paused: false, destroyed: false, gen: 0, timer: null, ageTimer: null,
    },

    indexWindows(data) {
      const map = Object.create(null);
      ((data && data.providers) || []).forEach((p) => {
        (p.windows || []).forEach((w) => {
          map[`${p.id}\0${w.id}`] = w;
        });
      });
      this.state.winByKey = map;
    },

    headerSubText(cur) {
      if (this.state.error && cur) return "Offline · tap to retry";
      if (this.state.pendingData) return "Updated · tap to show";
      if (!cur) return "";
      if (cur.cached) {
        const ago = cur.cachedAt ? timeAgo(new Date(cur.cachedAt).toISOString()) : "";
        const why = cur.staleReason || "PC off";
        return ago ? `Cached · ${ago} · ${why}` : `Cached · ${why}`;
      }
      const ago = cur.checkedAt ? timeAgo(cur.checkedAt) : "";
      return ago ? `Live · ${ago}` : "Live";
    },

    updateHeaderSubInPlace() {
      const w = this.state.headerSubW;
      if (!w) return;
      const cur = this.state.data;
      const color = (this.state.error && cur) ? C.err
        : this.state.pendingData ? C.accent
        : (cur && cur.cached) ? C.warn
        : C.text3;
      try {
        w.setProperty(prop.TEXT, this.headerSubText(cur));
        w.setProperty(prop.COLOR, color);
      } catch (e) {
        // widget gone
      }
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

    schedule() {
      clearTimeout(this.state.timer);
      if (this.state.paused || this.state.destroyed) return;
      this.state.timer = setTimeout(() => this.load(false), REFRESH_MS);
    },

    load(force) {
      if (this.state.loading || this.state.destroyed) return;
      this.state.loading = true;
      const gen = ++this.state.gen;
      this.request({ method: "usage.get", params: {} })
        .then((data) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          this.state.error = "";
          // When scrolled down on a background refresh, buffer layout/content changes instead of shifting cards under the viewport.
          if (!force && this.state.data && Math.abs(safeScrollTop()) > u(40)) {
            const nextSig = this.sigFor(data, "");
            if (nextSig === this.sigFor(this.state.data, "")) {
              this.state.pendingData = null;
              this.state.data = data;
              this.indexWindows(data);
              this.updateHeaderSubInPlace();
              if (this.state.col) this.state.col.refreshAges();
            } else {
              this.state.pendingData = data;
              this.updateHeaderSubInPlace();
            }
            return;
          }
          this.state.pendingData = null;
          this.state.data = data;
          this.indexWindows(data);
        })
        .catch((err) => {
          if (this.state.destroyed || this.state.gen !== gen) return;
          this.state.error = (err && err.message) || "Could not load usage limits";
          if (this.state.data) this.updateHeaderSubInPlace();
        })
        .finally(() => {
          this.state.loading = false;
          if (this.state.destroyed) return;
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

    sigFor(d, error) {
      if (!d) return `e:${error}:${this.state.loading}`;
      const pSig = (d.providers || []).map((p) =>
        `${p.id}:${p.name}:${p.resetCredits || 0}:${(p.windows || []).map((w) => `${w.id}:${w.label}:${w.left}:${Boolean(w.resetsAt)}`).join(";")}`,
      ).join(",");
      const oSig = (d.other || []).map((o) => `${o.id}:${o.name}:${o.note}`).join(",");
      return [d.cached ? 1 : 0, d.staleReason || "", pSig, oSig, error].join("|");
    },

    signature() {
      return this.sigFor(this.state.data, this.state.error);
    },

    renderProviderCard(col, p) {
      const pad = u(14);
      const padL = u(24); // leaves room for the low-quota status bar, same text edge as list rows
      const innerW = CONTENT_W - padL - pad;
      const windows = p.windows || [];
      const hdrH = u(28);
      const winH = u(42);
      const totalH = pad + hdrH + u(8) + windows.length * winH + pad - u(4);
      const top = col.y;
      const low = p.minLeft < 20;

      col.add(widget.FILL_RECT, {
        x: PAD, y: top, w: CONTENT_W, h: totalH, radius: u(18), color: C.surface,
      });
      // Low quota: status bar on the left (same language as list rows) instead of tinting the whole card.
      if (low) {
        col.add(widget.FILL_RECT, { x: PAD + u(10), y: top + u(14), w: u(5), h: totalH - u(28), radius: u(3), color: C.err });
      }

      const credits = p.resetCredits > 0 ? `+${p.resetCredits} reset${p.resetCredits === 1 ? "" : "s"}` : "";
      const credW = credits ? u(96) : 0;
      col.add(widget.TEXT, {
        x: PAD + padL, y: top + pad, w: innerW - credW, h: hdrH,
        text: p.name, text_size: u(21), color: C.text,
        align_h: align.LEFT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
      });
      if (credits) {
        col.add(widget.TEXT, {
          x: PAD + padL + innerW - credW, y: top + pad, w: credW, h: hdrH,
          text: credits, text_size: u(16), color: C.accent,
          align_h: align.RIGHT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        });
      }

      let wy = top + pad + hdrH + u(8);
      windows.forEach((w) => {
        const wKey = `${p.id}\0${w.id}`;
        const colColor = quotaColor(w.left);
        const rightW = u(176);
        const labelW = innerW - rightW - u(4);

        col.add(widget.TEXT, {
          x: PAD + padL, y: wy, w: labelW, h: u(24),
          text: w.label, text_size: u(17), color: C.text2,
          align_h: align.LEFT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        });

        const rightFn = () => {
          const cur = (this.state.winByKey && this.state.winByKey[wKey]) || w;
          const reset = cur.resetsAt ? timeUntil(cur.resetsAt) : "";
          return reset ? `${cur.left}% left · ${reset}` : `${cur.left}% left`;
        };
        const rightWgt = col.add(widget.TEXT, {
          x: PAD + padL + innerW - rightW, y: wy, w: rightW, h: u(24),
          text: rightFn(), text_size: u(17), color: colColor,
          align_h: align.RIGHT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        });
        col.trackAge(rightWgt, rightFn);

        // Progress bar: remaining % filled on dark track.
        const barY = wy + u(28);
        const barH = u(7);
        col.add(widget.FILL_RECT, { x: PAD + padL, y: barY, w: innerW, h: barH, radius: u(4), color: 0x2e2e3a });
        const fillW = Math.round((innerW * Math.max(0, Math.min(100, w.left))) / 100);
        if (fillW > 0) {
          col.add(widget.FILL_RECT, {
            x: PAD + padL, y: barY, w: Math.max(u(8), fillW), h: barH, radius: u(4), color: colColor,
          });
        }
        wy += winH;
      });

      col.y = top + totalH + u(10);
    },

    render({ resetScroll = false } = {}) {
      const col = this.state.col;
      const d = this.state.data;
      col.clear();

      const offline = Boolean(this.state.error && d);
      const subFn = !d || offline
        ? null
        : () => this.headerSubText(this.state.data || d);
      const hdr = col.header("Usage limits", {
        back: true,
        color: C.text,
        sub: offline ? "Offline · tap to retry" : "",
        subFn,
        subColor: offline ? C.err : this.state.pendingData ? C.accent : (d && d.cached ? C.warn : C.text3),
        reserveSub: Boolean(d),
        gapAfter: u(10),
        onTap: () => {
          if (this.state.error) {
            if (this.state.loading) { toast("Already refreshing"); return; }
            toast("Retrying");
            this.load(true);
            return;
          }
          if (this.state.pendingData) {
            this.state.data = this.state.pendingData;
            this.state.pendingData = null;
            this.indexWindows(this.state.data);
            this.state.sig = this.signature();
            this.render({ resetScroll: true });
            return;
          }
          if (this.state.loading) { toast("Already refreshing"); return; }
          toast("Refreshing");
          this.load(true);
        },
      });
      this.state.headerSubW = hdr.subW;

      if (this.state.error && !d) {
        col.errorCard("Usage unavailable", this.state.error, {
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

      const providers = d.providers || [];
      if (!providers.length) {
        col.gap(u(48));
        col.text("No provider limits reported", { color: C.text3, alignH: align.CENTER_H });
      } else {
        providers.forEach((p) => this.renderProviderCard(col, p));
      }

      const other = d.other || [];
      if (other.length) {
        const lines = other.map((o) => `${o.name}: ${o.note}`).join(" · ");
        col.text(lines, { size: u(16), color: C.text3, alignH: align.CENTER_H });
      }
      if (d.cached) {
        const reason = d.staleReason || "";
        const hint = reason === "T3 unavailable"
          ? "Open T3 Code on the PC for live refresh"
          : reason === "Slow refresh"
            ? "T3 usage timed out · tap header to retry"
            : reason === "Re-pair bridge"
              ? "Re-pair with the PC bridge in Zepp settings"
              : reason === "Not paired"
                ? "Pair with the PC bridge in Zepp settings"
                : "Connect PC bridge or Tailscale for live refresh";
        col.text(hint, { size: u(16), color: C.text3, alignH: align.CENTER_H });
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
