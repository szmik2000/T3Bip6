// Small layout kit for vertically scrolling watch pages.
import { createWidget, deleteWidget, widget, align, text_style, event, prop, getTextLayout } from "@zos/ui";
import { getDeviceInfo } from "@zos/device";
import { showToast } from "@zos/interaction";

export const { width: W, height: H, screenShape } = getDeviceInfo();
const ROUND = screenShape === 1 || W === H;

/** Scales a size designed for the 390px-wide Bip 6 screen. */
export const u = (n) => Math.round((n * W) / 390);

export const PAD = ROUND ? u(48) : u(16);
export const CONTENT_W = W - PAD * 2;

export const C = {
  bg: 0x000000,
  card: 0x1c1c22,
  cardAlt: 0x14202c,
  text: 0xffffff,
  dim: 0x9a9aa6,
  accent: 0x2bb3ff,
  accent2: 0x7c5cff,
  ok: 0x3ddc84,
  warn: 0xffa53d,
  err: 0xff5c5c,
  you: 0x7c5cff,
};

export function statusColor(t) {
  if (t.attention) return C.warn;
  if (t.active) return C.accent;
  if (t.status === "completed") return C.ok;
  if (t.status === "failed") return C.err;
  return C.dim;
}

export function statusLabel(t) {
  if (t.attention) return "needs you";
  return t.status;
}

export function timeAgo(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms >= 0)) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function textHeight(text, size, width) {
  try {
    const l = getTextLayout(text || " ", { text_size: size, text_width: width, wrapped: 1 });
    return Math.ceil(l.height) + u(6);
  } catch (e) {
    // Rough fallback: average glyph is ~0.55em wide.
    const perLine = Math.max(1, Math.floor(width / (size * 0.55)));
    const lines = String(text || " ").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
    return lines * Math.round(size * 1.35) + u(6);
  }
}

/** Splits long text at paragraph/sentence boundaries so no TEXT widget gets huge. */
export function chunkText(text, max = 450) {
  const out = [];
  let rest = String(text || "");
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.4) cut = rest.lastIndexOf(". ", max) + 1;
    if (cut < max * 0.4) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.4) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest) out.push(rest);
  return out;
}

/** A column of widgets that grows downward; the page scrolls when it overflows. */
export class Column {
  constructor(top = 0) {
    this.top = top;
    this.y = top;
    this.widgets = [];
  }

  add(type, opts) {
    const w = createWidget(type, opts);
    this.widgets.push(w);
    return w;
  }

  gap(n) {
    this.y += n;
  }

  clear() {
    for (const w of this.widgets) {
      try {
        deleteWidget(w);
      } catch (e) {
        // already gone
      }
    }
    this.widgets = [];
    this.y = this.top;
  }

  text(str, { size = u(22), color = C.text, x = PAD, w = CONTENT_W, alignH = align.LEFT, gapAfter = u(4) } = {}) {
    const h = textHeight(str, size, w);
    const t = this.add(widget.TEXT, {
      x, y: this.y, w, h, text: str, text_size: size, color,
      align_h: alignH, align_v: align.TOP, text_style: text_style.WRAP,
    });
    this.y += h + gapAfter;
    return t;
  }

  /** Text on a rounded card; the whole card is tappable when onTap is set. */
  card(lines, { color = C.card, onTap, padding = u(12), radius = u(14), gapAfter = u(8) } = {}) {
    const innerW = CONTENT_W - padding * 2;
    const heights = lines.map((l) => textHeight(l.text, l.size || u(22), innerW));
    const total = heights.reduce((a, b) => a + b, 0) + padding * 2;
    const top = this.y;
    const bg = this.add(widget.FILL_RECT, { x: PAD, y: top, w: CONTENT_W, h: total, radius, color });
    const parts = [bg];
    let y = top + padding;
    lines.forEach((l, i) => {
      parts.push(this.add(widget.TEXT, {
        x: PAD + padding, y, w: innerW, h: heights[i], text: l.text,
        text_size: l.size || u(22), color: l.color || C.text,
        align_h: l.alignH || align.LEFT, align_v: align.TOP, text_style: text_style.WRAP,
      }));
      y += heights[i];
    });
    if (onTap) for (const p of parts) p.addEventListener(event.CLICK_UP, onTap);
    this.y = top + total + gapAfter;
    return bg;
  }

  /** A row of equal-width buttons. items: [{label, onTap, color}] */
  buttons(items, { h = u(64), gapAfter = u(10), size = u(24) } = {}) {
    const gap = u(8);
    const bw = Math.floor((CONTENT_W - gap * (items.length - 1)) / items.length);
    items.forEach((it, i) => {
      this.add(widget.BUTTON, {
        x: PAD + i * (bw + gap), y: this.y, w: bw, h, radius: Math.round(h / 2),
        text: it.label, text_size: size, color: C.text,
        normal_color: it.color || C.card, press_color: C.accent2,
        click_func: () => it.onTap(),
      });
    });
    this.y += h + gapAfter;
  }

  /** Spacer so the last item can scroll above the bottom edge. */
  end() {
    this.add(widget.FILL_RECT, { x: 0, y: this.y, w: W, h: u(60), color: C.bg });
    this.y += u(60);
  }
}

export function toast(text) {
  try {
    showToast({ content: String(text) });
  } catch (e) {
    console.log("toast:", text);
  }
}

export { widget, align, prop, event, createWidget, deleteWidget };
