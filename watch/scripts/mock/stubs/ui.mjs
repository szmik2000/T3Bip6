import { rt } from "./rt.mjs";
export const widget = { TEXT: "TEXT", FILL_RECT: "FILL_RECT", BUTTON: "BUTTON", CIRCLE: "CIRCLE", IMG: "IMG", STROKE_RECT: "STROKE_RECT", ARC: "ARC" };
export const align = { LEFT: "left", CENTER_H: "center", RIGHT: "right", TOP: "top", CENTER_V: "middle", BOTTOM: "bottom" };
export const text_style = { WRAP: "wrap", ELLIPSIS: "ellipsis", NONE: "none", CHAR_WRAP: "charwrap" };
export const prop = { TEXT: "text", COLOR: "color", VISIBLE: "visible", CENTER_X: "center_x", CENTER_Y: "center_y", MORE: "more", X: "x", Y: "y", W: "w", H: "h", SRC: "src", ALPHA: "alpha" };
export const event = { CLICK_DOWN: "down", CLICK_UP: "up", MOVE: "move", MOVE_OUT: "moveout" };
export const inputType = { VOICE: 1, CHAR: 2 };
export function createKeyboard() { return {}; }
export function deleteKeyboard() {}
export function createWidget(type, opts) {
  const w = { id: ++rt.seq, type, opts: { ...opts }, alive: true, listeners: {} };
  w.setProperty = (k, v) => {
    if (k === "more" && v && typeof v === "object") Object.assign(w.opts, v);
    else w.opts[k] = v;
  };
  w.getProperty = (k) => w.opts[k];
  w.addEventListener = (ev, fn) => { (w.listeners[ev] = w.listeners[ev] || []).push(fn); };
  rt.widgets.push(w);
  return w;
}
export function deleteWidget(w) { if (w) w.alive = false; }
export function getTextLayout(text, o) {
  if (globalThis.__measure) return globalThis.__measure(String(text || ""), o);
  throw new Error("no layout");
}
export function setStatusBarVisible(v) { rt.statusBar = Boolean(v); }
