// AMOLED watch layout kit for Amazfit Bip 6 (390×450, 86px corner radius).
import { createWidget, deleteWidget, widget, align, text_style, event, prop, getTextLayout, setStatusBarVisible } from "@zos/ui";
import { scrollTo, getScrollTop } from "@zos/page";
import { back as routerBack } from "@zos/router";
import { getDeviceInfo } from "@zos/device";
import { showToast } from "@zos/interaction";

export const { width: W, height: H, screenShape } = getDeviceInfo();
export const ROUND = screenShape === 1 || W === H;

/** Scales a size designed for the 390px-wide Bip 6 screen. */
export const u = (n) => Math.round((n * W) / 390);

// At R=86: y=14 needs x>=38 (header x=60..330); y>=44 needs x>=14 (content x=22..368).
export const PAD = ROUND ? u(48) : u(22);
export const CONTENT_W = W - PAD * 2;
export const HEADER_W = W - u(120);
export const HEADER_X = Math.round((W - HEADER_W) / 2);
// Shared horizontal text inset for cards (list rows use u(24) after their status-bar slot).
export const CARD_PAD_X = u(20);

export const C = {
  bg: 0x000000,
  surface: 0x16161c,
  surfacePress: 0x2a2a36,
  raised: 0x24242e, // nav chrome (back button) — visible against pure black
  raisedPress: 0x34343f,
  line: 0x262630,
  text: 0xffffff,
  text2: 0xc2c2cf,
  text3: 0x8e8ea0, // >= 5.5:1 contrast on C.surface
  accent: 0x2bb3ff,
  accentPress: 0x1a8fd1,
  onAccent: 0x001520,
  ok: 0x3ddc84,
  okPress: 0x2bb569,
  onOk: 0x002410,
  warn: 0xffa53d,
  warnSurface: 0x2a1d0c,
  warnPress: 0x3d2a12,
  err: 0xff5c5c,
  errSurface: 0x381414,
  errPress: 0x4f1c1c,
  errText: 0xff9494,
  you: 0x9b84ff,
  youSurface: 0x18152c,
  youPress: 0x252042,
  media: 0x132c42,
  mediaPress: 0x1d405e,
};

export function parseParams(params) {
  if (!params) return {};
  if (typeof params === "object") return params;
  try {
    return JSON.parse(params) || {};
  } catch (e) {
    return {};
  }
}

/** Fast deterministic string hash for full-content diff signatures. */
export function strHash(str) {
  const s = String(str || "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function isTimeoutError(err) {
  return /timed out|timeout/i.test(String((err && err.message) || err || ""));
}

export function setStatusBar(visible) {
  try {
    if (typeof setStatusBarVisible === "function") setStatusBarVisible(Boolean(visible));
  } catch (e) {
    // optional on devices without a status bar API
  }
}

function needsYou(t) {
  return Boolean(t && (t.attention || (Number(t.pendingRequestCount) || 0) > 0));
}

export function humanStatus(t) {
  if (!t) return "";
  if (needsYou(t)) return "Needs you";
  if (t.status === "waiting" && t.blockedOnThreadWait) return "Waiting";
  if (t.active) return "Working";
  if (t.status === "failed") return "Failed";
  if (t.status === "completed") return "Done";
  return "Idle";
}

export function humanActivityStatus(status) {
  if (!status || status === "completed") return "";
  if (status === "inProgress" || status === "in_progress" || status === "running") return "Running";
  if (status === "failed" || status === "error") return "Failed";
  return status.replace(/_/g, " ");
}

export function statusColor(t) {
  if (!t) return C.text3;
  if (needsYou(t)) return C.warn;
  if (t.active || (t.status === "waiting" && t.blockedOnThreadWait)) return C.accent;
  if (t.status === "failed") return C.err;
  return C.text3;
}

export function statusBarColor(t) {
  if (!t) return null;
  if (t.attention) return C.warn;
  if (t.active || (t.status === "waiting" && t.blockedOnThreadWait)) return C.accent;
  if (t.status === "failed") return C.err;
  return null;
}

export function triageRank(t) {
  if (t.attention) return 0;
  if (t.active || (t.status === "waiting" && t.blockedOnThreadWait)) return 1;
  if (t.status === "failed") return 2;
  return 3;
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

export function clip(str, maxChars) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function textWidth(text, size) {
  try {
    const l = getTextLayout(text || " ", { text_size: size, text_width: 0, wrapped: 0 });
    return Math.ceil(l.width || 0);
  } catch (e) {
    return Math.ceil(String(text || "").length * size * 0.56);
  }
}

export function fitLabel(text, size, maxWidth) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s || textWidth(s, size) <= maxWidth) return s;
  let lo = 1;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(`${s.slice(0, mid).trimEnd()}…`, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo).trimEnd()}…`;
}

export function textHeight(text, size, width) {
  try {
    const l = getTextLayout(text || " ", { text_size: size, text_width: width, wrapped: 1 });
    return Math.ceil(l.height) + u(4);
  } catch (e) {
    const perLine = Math.max(1, Math.floor(width / (size * 0.55)));
    const lines = String(text || " ").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
    return lines * Math.round(size * 1.32) + u(4);
  }
}

/** Clamps text cleanly to `maxLines` lines measured with getTextLayout when available. */
export function clampLines(text, maxLines, size, width) {
  const raw = String(text || "").trim();
  const maxH = Math.round(size * 1.36 * maxLines) + u(6);
  if (textHeight(raw, size, width) <= maxH) return { text: raw, clipped: false };
  let lo = 8;
  let hi = raw.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textHeight(`${raw.slice(0, mid).trimEnd()}…`, size, width) <= maxH) lo = mid;
    else hi = mid - 1;
  }
  let cut = raw.slice(0, lo).trimEnd();
  const sp = cut.lastIndexOf(" ");
  if (sp > lo * 0.7) cut = cut.slice(0, sp).trimEnd();
  return { text: `${cut}…`, clipped: true };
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

const PILL_VARIANT = {
  primary: { bg: C.accent, press: C.accentPress, text: C.onAccent },
  ok: { bg: C.ok, press: C.okPress, text: C.onOk },
  danger: { bg: C.errSurface, press: C.errPress, text: C.errText },
  dangerSolid: { bg: C.err, press: 0xd94444, text: 0x200000 }, // armed destructive confirm
  warn: { bg: C.warnSurface, press: C.warnPress, text: C.warn },
  media: { bg: C.media, press: C.mediaPress, text: C.text },
  secondary: { bg: C.surface, press: C.surfacePress, text: C.text },
};

const TAP_SLOP = u(12);

/**
 * Scroll-safe tap handler with optional press color highlight.
 * Ignores tiny finger jitter (<=12px), cancels on drag/MOVE_OUT, allows slow deliberate holds,
 * and notifies optional `state` so background polls never rebuild widgets mid-press.
 */
export function wirePress(bg, parts, normalColor, pressColor, onTap, col) {
  if (!onTap) return;
  let down = false;
  let sx = 0;
  let sy = 0;
  let fadeTimer = null;
  const setBg = (color) => {
    if (!bg || color == null) return;
    try {
      bg.setProperty(prop.COLOR, color);
    } catch (e) {
      // widget gone
    }
  };
  const clearFade = () => {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
  };
  const cancel = () => {
    clearFade();
    if (!down) return;
    down = false;
    if (col) col._pressRelease();
    setBg(normalColor);
  };
  for (const p of parts) {
    p.addEventListener(event.CLICK_DOWN, (e) => {
      if (!down && col) col._pressDown();
      down = true;
      sx = e && typeof e.x === "number" ? e.x : 0;
      sy = e && typeof e.y === "number" ? e.y : 0;
      setBg(pressColor);
      clearFade();
      // Safety net: if the OS drops CLICK_UP after a fling scroll, release press state after 2.5 s so polls never freeze.
      fadeTimer = setTimeout(cancel, 2500);
      if (col) col.timers.push(fadeTimer);
    });
    p.addEventListener(event.MOVE, (e) => {
      if (!down) return;
      if (e && typeof e.x === "number" && typeof e.y === "number") {
        if (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP) cancel();
      }
    });
    if (event.MOVE_OUT !== undefined) {
      p.addEventListener(event.MOVE_OUT, cancel);
    }
    p.addEventListener(event.CLICK_UP, (e) => {
      const moved = down && e && typeof e.x === "number" && typeof e.y === "number"
        && (Math.abs(e.x - sx) > TAP_SLOP || Math.abs(e.y - sy) > TAP_SLOP);
      const ok = down && !moved;
      cancel();
      if (ok) onTap();
    });
  }
}

export function wireTap(parts, onTap, col) {
  wirePress(null, parts, null, null, onTap, col);
}

export function safeScrollTop() {
  try {
    return typeof getScrollTop === "function" ? Number(getScrollTop()) || 0 : 0;
  } catch (e) {
    return 0;
  }
}

export function safeScrollTo(y) {
  try {
    if (typeof scrollTo === "function") scrollTo({ y });
  } catch (e) {
    // optional
  }
}

export const BACK_R = u(24);
export const BACK_CX = u(64);
export const BACK_CY = u(36);

/**
 * Circular "‹" back button for the top-left corner-safe slot (r=24 at (64,36) stays inside the R=86 arc).
 * Used by Column.header and by the full-screen Remote/Viewer pages. Returns the created widgets.
 */
export function backButton({ cx = BACK_CX, cy = BACK_CY, r = BACK_R, onTap, col = null, alpha = 255, make = createWidget } = {}) {
  const bg = make(widget.CIRCLE, { center_x: cx, center_y: cy, radius: r, color: C.raised, alpha });
  const chevron = make(widget.TEXT, {
    x: cx - r - u(2), y: cy - r - u(4), w: r * 2, h: r * 2,
    text: "‹", text_size: u(40), color: C.text,
    align_h: align.CENTER_H, align_v: align.CENTER_V,
  });
  wirePress(bg, [bg, chevron], C.raised, C.raisedPress, onTap || (() => routerBack()), col);
  return [bg, chevron];
}

/**
 * Lightweight ARC loading spinner (dim full ring + rotating 90° accent arc) for full-screen loading states.
 * Call stop() to freeze/hide it (e.g. on an error that asks the user to tap retry) and destroy() to remove it.
 */
export function spinner({ cx = Math.round(W / 2), cy = Math.round(H / 2) - u(44), r = u(22), color = C.accent } = {}) {
  const box = { x: cx - r, y: cy - r, w: r * 2, h: r * 2 };
  const lw = u(5);
  let track = null;
  let arc = null;
  try {
    track = createWidget(widget.ARC, { ...box, start_angle: 0, end_angle: 360, color: C.raised, line_width: lw });
    arc = createWidget(widget.ARC, { ...box, start_angle: -90, end_angle: 0, color, line_width: lw });
  } catch (e) {
    // ARC unsupported: degrade to text-only loading
  }
  let angle = -90;
  let timer = null;
  const setVisible = (v) => {
    for (const w of [track, arc]) {
      if (!w) continue;
      try { w.setProperty(prop.VISIBLE, v); } catch (e) { /* gone */ }
    }
  };
  const tick = () => {
    angle = (angle + 30) % 360;
    try {
      if (arc) arc.setProperty(prop.MORE, { ...box, start_angle: angle, end_angle: angle + 90, color, line_width: lw });
    } catch (e) {
      // widget gone
    }
    timer = setTimeout(tick, 100);
  };
  const api = {
    start() { if (!timer && arc) { setVisible(true); timer = setTimeout(tick, 100); } },
    stop() { clearTimeout(timer); timer = null; setVisible(false); },
    destroy() {
      api.stop();
      for (const w of [track, arc]) {
        if (!w) continue;
        try { deleteWidget(w); } catch (e) { /* gone */ }
      }
      track = null;
      arc = null;
    },
  };
  api.start();
  return api;
}

/** A column of widgets that grows downward; the page scrolls when it overflows. */
export class Column {
  constructor(top = u(14)) {
    this.top = top;
    this.y = top;
    this.widgets = [];
    this.timers = [];
    this.ageNodes = [];
    this._pressDepth = 0;
    this._afterRelease = null;
  }

  /** Registers a TEXT widget for lightweight in-place age updates (no full-page rebuild). */
  trackAge(w, renderFn) {
    if (w && renderFn) this.ageNodes.push({ w, renderFn });
  }

  /** Updates all tracked relative-time labels in place without deleting or recreating widgets. */
  refreshAges() {
    for (const n of this.ageNodes) {
      try {
        n.w.setProperty(prop.TEXT, n.renderFn());
      } catch (e) {
        // widget gone
      }
    }
  }

  _pressDown() {
    this._pressDepth += 1;
  }

  _pressRelease() {
    this._pressDepth = Math.max(0, this._pressDepth - 1);
    if (this._pressDepth === 0 && this._afterRelease) {
      const fn = this._afterRelease;
      this._afterRelease = null;
      setTimeout(fn, 0);
    }
  }

  /** True while a finger is actively pressing a widget in this column. */
  isPressed() {
    return this._pressDepth > 0;
  }

  /** Runs `fn` now unless a finger is down; enforces a 2.5 s max wait so updates never freeze. */
  whenIdle(fn) {
    if (this._pressDepth <= 0) {
      fn();
      return;
    }
    this._afterRelease = fn;
    const t = setTimeout(() => {
      if (this._afterRelease === fn) {
        this._pressDepth = 0;
        this._afterRelease = null;
        fn();
      }
    }, 2500);
    this.timers.push(t);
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
    this._pressDepth = 0;
    this._afterRelease = null;
    this.ageNodes = [];
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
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

  /**
   * Compact safe-zone centered header (clear of the Bip 6 86px top corners) with press feedback.
   * `back: true` (or a function) adds a 48px circular back button in the top-left corner-safe slot;
   * the title then narrows symmetrically so it stays optically centered.
   */
  header(title, { color = C.text, sub = "", subFn = null, subColor = C.text3, reserveSub = false, onTap, back = false, gapAfter = u(8) } = {}) {
    const top = this.y;
    const th = u(28);
    const subText = subFn ? subFn() : sub;
    const showSub = Boolean(subText || reserveSub);
    const sh = showSub ? u(22) : 0;
    const totalH = th + sh;
    const parts = [];
    let bg = null;
    let subW = null;
    // With a back button the title left-aligns beside it (one nav unit) and runs to the corner-safe right edge.
    const hx = back ? BACK_CX + BACK_R + u(8) : HEADER_X;
    const hw = back ? W - hx - u(40) : HEADER_W;
    const hAlign = back ? align.LEFT : align.CENTER_H;
    // Single-line titles drop to the back button's centre line so the two read as one row.
    const backCy = showSub ? top + Math.round(totalH / 2) - u(2) : top + u(22);
    const ty = back && !showSub ? backCy - Math.round(th / 2) : top;
    if (back) {
      const cy = backCy;
      backButton({ cy, onTap: typeof back === "function" ? back : undefined, col: this, make: (t, o) => this.add(t, o) });
    }
    if (onTap) {
      // Tap-to-refresh hit area is at least 44 px tall even for single-line headers.
      const hitH = Math.max(u(44), totalH + u(4));
      const hitY = Math.max(u(8), ty + Math.round((totalH - hitH) / 2));
      bg = this.add(widget.FILL_RECT, { x: hx - u(6), y: hitY, w: hw + u(12), h: hitH, radius: u(14), color: C.bg });
      parts.push(bg);
    }
    parts.push(this.add(widget.TEXT, {
      x: hx, y: ty, w: hw, h: th,
      text: title, text_size: u(22), color,
      align_h: hAlign, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
    }));
    if (showSub) {
      subW = this.add(widget.TEXT, {
        x: hx, y: top + th, w: hw, h: sh,
        text: subText || "", text_size: u(17), color: subColor,
        align_h: hAlign, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
      });
      parts.push(subW);
      if (subFn) this.trackAge(subW, subFn);
    }
    if (onTap) wirePress(bg, parts, C.bg, C.surfacePress, onTap, this);
    const bottom = back ? Math.max(ty + totalH, backCy + BACK_R) : top + totalH;
    this.y = bottom + gapAfter;
    return { subW };
  }

  text(str, { size = u(21), color = C.text, x = PAD, w = CONTENT_W, alignH = align.LEFT, gapAfter = u(6) } = {}) {
    const h = textHeight(str, size, w);
    const t = this.add(widget.TEXT, {
      x, y: this.y, w, h, text: str, text_size: size, color,
      align_h: alignH, align_v: align.TOP, text_style: text_style.WRAP,
    });
    this.y += h + gapAfter;
    return t;
  }

  /** Scannable list row (80px default) with optional left status bar, right label, 2-line wrap, and press feedback. */
  listItem({
    title, meta = "", metaFn = null, metaColor = C.text3, metaLead = "", metaRestColor = C.text3, right = "", rightFn = null,
    barColor = null, bgColor = C.surface, pressColor = C.surfacePress,
    height = u(80), wrapTitle = false, gapAfter = u(8), onTap,
  }) {
    const top = this.y;
    const restText = metaFn ? metaFn() : meta;
    const metaText = metaLead ? [metaLead, restText].filter(Boolean).join(" · ") : restText;
    const rightText = rightFn ? rightFn() : right;
    // One text edge for every row, with or without a status bar.
    const inset = u(24);
    const rightW = rightText ? Math.min(u(76), Math.max(u(34), textWidth(rightText, u(17)) + u(8))) : 0;
    const textW = CONTENT_W - inset - u(14) - (rightW ? rightW + u(6) : 0);

    let titleText = title;
    let titleH = u(30);
    let rowH = height;
    if (wrapTitle) {
      titleText = clampLines(title, 2, u(21), textW).text;
      titleH = Math.max(u(28), textHeight(titleText, u(21), textW));
      rowH = Math.max(height, titleH + (metaText ? u(48) : u(28)));
    }

    const bg = this.add(widget.FILL_RECT, { x: PAD, y: top, w: CONTENT_W, h: rowH, radius: u(18), color: bgColor });
    const parts = [bg];
    if (barColor) {
      parts.push(this.add(widget.FILL_RECT, {
        x: PAD + u(10), y: top + u(14), w: u(5), h: rowH - u(28), radius: u(3), color: barColor,
      }));
    }
    if (metaText) {
      parts.push(this.add(widget.TEXT, {
        x: PAD + inset, y: top + u(12), w: textW, h: titleH,
        text: titleText, text_size: wrapTitle ? u(21) : u(22), color: C.text,
        align_h: align.LEFT, align_v: align.CENTER_V, text_style: wrapTitle ? text_style.WRAP : text_style.ELLIPSIS,
      }));
      const metaY = top + u(12) + titleH + u(2);
      const metaMaxW = CONTENT_W - inset - u(14);
      // Status word in its colour, the rest (age · project) quiet — keeps the status scannable.
      let leadW = 0;
      if (metaLead) {
        const leadText = metaLead;
        leadW = Math.min(metaMaxW, textWidth(leadText, u(17)));
        parts.push(this.add(widget.TEXT, {
          x: PAD + inset, y: metaY, w: leadW, h: u(24),
          text: leadText, text_size: u(17), color: metaColor,
          align_h: align.LEFT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        }));
      }
      // Separator is its own muted widget so spacing never depends on a leading space surviving layout.
      let restX = PAD + inset + leadW;
      if (metaLead && restText) {
        parts.push(this.add(widget.TEXT, {
          x: restX + u(2), y: metaY, w: u(8), h: u(24),
          text: "·", text_size: u(17), color: C.text3,
          align_h: align.CENTER_H, align_v: align.CENTER_V,
        }));
        restX += u(12); // ≈5 px either side of "·", same as the inline " · " in restText
      }
      if (restText || !metaLead) {
        const metaW = this.add(widget.TEXT, {
          x: restX, y: metaY, w: Math.max(u(20), PAD + inset + metaMaxW - restX), h: u(24),
          text: restText, text_size: u(17), color: metaLead ? metaRestColor : metaColor,
          align_h: align.LEFT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        });
        parts.push(metaW);
        if (metaFn) this.trackAge(metaW, metaFn);
      }
    } else {
      parts.push(this.add(widget.TEXT, {
        x: PAD + inset, y: top + Math.round((rowH - titleH) / 2), w: textW, h: titleH,
        text: titleText, text_size: wrapTitle ? u(21) : u(22), color: C.text,
        align_h: align.LEFT, align_v: align.CENTER_V, text_style: wrapTitle ? text_style.WRAP : text_style.ELLIPSIS,
      }));
    }
    if (rightText) {
      const rightWidget = this.add(widget.TEXT, {
        x: PAD + CONTENT_W - u(14) - rightW, y: metaText ? top + u(12) : top, w: rightW, h: metaText ? u(30) : rowH,
        text: rightText, text_size: u(17), color: C.text3,
        align_h: align.RIGHT, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
      });
      parts.push(rightWidget);
      if (rightFn) this.trackAge(rightWidget, rightFn);
    }
    wirePress(bg, parts, bgColor, pressColor, onTap, this);
    this.y = top + rowH + gapAfter;
    return bg;
  }

  /** Rounded multi-line card (messages, wrapped options, drafts) with scroll-safe press feedback. */
  card(lines, {
    x = PAD, w = CONTENT_W, color = C.surface, pressColor = C.surfacePress,
    onTap, padding = u(14), padX = CARD_PAD_X, radius = u(18), minHeight = 0, borderColor = null, gapAfter = u(10), trailing = null,
  } = {}) {
    // Optional right-edge action label (e.g. "Send") vertically centred; text wraps in the remaining width.
    const trailW = trailing ? textWidth(trailing.text, trailing.size || u(17)) + u(6) : 0;
    const innerW = w - padX * 2 - (trailW ? trailW + u(10) : 0);
    const heights = lines.map((l) => textHeight(l.text, l.size || u(21), innerW));
    const contentH = heights.reduce((a, b) => a + b, 0);
    const total = Math.max(minHeight, contentH + padding * 2);
    const top = this.y;
    const bg = this.add(widget.FILL_RECT, { x, y: top, w, h: total, radius, color });
    const parts = [bg];
    if (borderColor != null) {
      parts.push(this.add(widget.STROKE_RECT, { x, y: top, w, h: total, radius, line_width: 2, color: borderColor }));
    }
    // textHeight() includes u(4) trailing slack; offset by half of it so text is optically centred.
    let y = top + Math.round((total - contentH) / 2) + u(2);
    lines.forEach((l, i) => {
      // Single-line cards centre the line in the full card box (matches trailing labels and native BUTTONs).
      const single = lines.length === 1;
      const tw = this.add(widget.TEXT, {
        x: x + padX, y: single ? top + padding : y, w: innerW, h: single ? total - padding * 2 : heights[i], text: l.text,
        text_size: l.size || u(21), color: l.color || C.text,
        align_h: l.alignH || align.LEFT, align_v: single ? align.CENTER_V : align.TOP, text_style: text_style.WRAP,
      });
      parts.push(tw);
      if (l.ageFn) this.trackAge(tw, l.ageFn);
      y += heights[i];
    });
    if (trailing) {
      parts.push(this.add(widget.TEXT, {
        x: x + w - padX - trailW, y: top, w: trailW, h: total,
        text: trailing.text, text_size: trailing.size || u(17), color: trailing.color || C.accent,
        align_h: align.RIGHT, align_v: align.CENTER_V,
      }));
    }
    wirePress(bg, parts, color, pressColor, onTap, this);
    this.y = top + total + gapAfter;
    return bg;
  }

  /**
   * The app's one full-screen error grammar: titled card (errText title, quiet reason) + 52 px primary Retry pill.
   * Matches the Viewer/Remote centred error block and the "Offline · tap to retry" banner colour.
   * Rule: one accent fill per screen — callers demote other primary pills to "secondary" while this card shows.
   */
  errorCard(title, reason, { loading = false, onRetry, gapAfter = u(10) } = {}) {
    this.card([
      { text: title, color: C.errText, size: u(21) },
      { text: String(reason || ""), color: C.text2, size: u(17) },
    ]);
    this.pills([{
      label: loading ? "Retrying…" : "Retry",
      variant: "primary",
      busy: loading,
      disabled: loading,
      onTap: onRetry,
    }], { h: u(52), gapAfter });
  }

  /** Compact full-width action banner (e.g. approval needed). */
  banner(text, { tone = "warn", onTap, gapAfter = u(10) } = {}) {
    const v = PILL_VARIANT[tone] || PILL_VARIANT.warn;
    const h = u(48);
    const top = this.y;
    const bg = this.add(widget.FILL_RECT, { x: PAD, y: top, w: CONTENT_W, h, radius: u(24), color: v.bg });
    const label = this.add(widget.TEXT, {
      x: PAD + u(16), y: top, w: CONTENT_W - u(32), h,
      text, text_size: u(18), color: v.text,
      align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
    });
    wirePress(bg, [bg, label], v.bg, v.press, onTap, this);
    this.y = top + h + gapAfter;
    return bg;
  }

  /** Row of weighted native BUTTON pills with measured label fitting and high-contrast disabled/busy styling. */
  pills(items, { h = u(58), size = u(19), gap = u(6), gapAfter = u(10) } = {}) {
    const totalWeight = items.reduce((s, it) => s + (it.w || 1), 0);
    const avail = CONTENT_W - gap * (items.length - 1);
    let x = PAD;
    items.forEach((it, i) => {
      const bw = i === items.length - 1 ? PAD + CONTENT_W - x : Math.floor((avail * (it.w || 1)) / totalWeight);
      const v = PILL_VARIANT[it.variant || "secondary"] || PILL_VARIANT.secondary;
      const disabled = Boolean(it.disabled);
      const busy = Boolean(it.busy);
      // Busy bright pills keep high-contrast dark text; inactive disabled pills drop to surface + text3 (>=5.5:1).
      const bgColor = disabled && !busy ? C.surface : v.bg;
      const txtColor = busy ? v.text : disabled ? C.text3 : v.text;
      const btn = this.add(widget.BUTTON, {
        x, y: this.y, w: bw, h, radius: Math.round(h / 2),
        text: fitLabel(it.label, size, bw - u(12)), text_size: size,
        color: txtColor,
        normal_color: bgColor, press_color: disabled || busy ? bgColor : v.press,
        click_func: () => { if (!disabled && !busy && it.onTap) it.onTap(); },
      });
      // Guard native BUTTON presses too so background poll re-renders never delete a button mid-press.
      if (!disabled && !busy && it.onTap) {
        try {
          let held = false;
          let holdTimer = null;
          const release = () => {
            if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
            if (!held) return;
            held = false;
            this._pressRelease();
          };
          btn.addEventListener(event.CLICK_DOWN, () => {
            if (!held) this._pressDown();
            held = true;
            if (holdTimer) clearTimeout(holdTimer);
            holdTimer = setTimeout(release, 2500);
            this.timers.push(holdTimer);
          });
          btn.addEventListener(event.CLICK_UP, release);
          if (event.MOVE_OUT !== undefined) btn.addEventListener(event.MOVE_OUT, release);
        } catch (e) {
          // Optional on firmware that restricts event listeners on native BUTTON widgets.
        }
      }
      if (it.dotColor) {
        this.add(widget.CIRCLE, {
          center_x: x + bw - u(13), center_y: this.y + u(13), radius: u(4), color: it.dotColor,
        });
      }
      x += bw + gap;
    });
    this.y += h + gapAfter;
  }

  /** 1px hairline divider for lightweight timelines. */
  divider({ gapAfter = u(8) } = {}) {
    this.add(widget.FILL_RECT, { x: PAD, y: this.y, w: CONTENT_W, h: 1, color: C.line });
    this.y += 1 + gapAfter;
  }

  /** Bottom safe-zone spacer + sign-safe scroll clamping so shrinking pages never leave blank void. */
  end({ resetScroll = false } = {}) {
    // Bottom corner-clearance spacer only when content reaches the curved bottom edge — short pages don't scroll.
    if (this.y > H - u(30)) {
      this.add(widget.FILL_RECT, { x: 0, y: this.y, w: W, h: u(76), color: C.bg });
      this.y += u(76);
    }
    if (resetScroll) {
      safeScrollTo(0);
    } else {
      const cur = safeScrollTop();
      const maxOffset = Math.max(0, this.y - H);
      if (cur < -maxOffset) safeScrollTo(-maxOffset);
      else if (cur > maxOffset) safeScrollTo(maxOffset);
    }
  }
}

export function toast(text) {
  try {
    showToast({ content: String(text) });
  } catch (e) {
    console.log("toast:", text);
  }
}

export { widget, align, prop, event, text_style, createWidget, deleteWidget };
