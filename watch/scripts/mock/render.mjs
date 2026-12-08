// Headless UI mock renderer for the Bip 6 pages.
//   node scripts/mock/render.mjs [filter]   -> watch/dist/mock/<scenario>.png (+ .html)
// Stubs @zos/* + ZML, runs each page's onInit/build with mocked side-service responses,
// then draws the live widget tree as HTML and screenshots it with headless Chrome/Edge.
import { register } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

register("./loader.mjs", import.meta.url);

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const outDir = join(root, "dist", "mock");
mkdirSync(outDir, { recursive: true });

// Timers: run 0-delay callbacks, swallow the rest (polls, tickers) so renders settle deterministically.
const realSetImmediate = setImmediate;
let tid = 1;
globalThis.setTimeout = (fn, ms) => { if (!ms || ms <= 0) realSetImmediate(fn); return tid++; };
globalThis.clearTimeout = () => {};
globalThis.setInterval = () => tid++;
globalThis.clearInterval = () => {};

const { rt } = await import("./stubs/rt.mjs");

// Text layout that matches the HTML renderer: per-glyph Segoe UI advances (measured in Chrome) + greedy word wrap.
const GLYPH = JSON.parse(readFileSync(join(here, "widths.json"), "utf8"));
const LINE = 1.3;
const lineW = (str, size) => { let w = 0; for (const ch of str) w += (GLYPH[ch.codePointAt(0)] || 0.56) * size; return w; };
globalThis.__measure = (text, o) => {
  const size = o.text_size || 20;
  if (!o.wrapped || !o.text_width) return { width: Math.ceil(lineW(text, size)), height: Math.ceil(size * LINE) };
  let lines = 0;
  for (const para of text.split(/\n/)) {
    let cur = "";
    lines += 1;
    for (const word of para.split(/(\s+|(?<=-))/)) {
      if (!word) continue;
      const next = cur + word;
      if (lineW(next.trimEnd(), size) <= o.text_width) { cur = next; continue; }
      if (cur.trim()) lines += 1;
      cur = word.trimStart();
      while (lineW(cur, size) > o.text_width && cur.length > 1) {
        let k = cur.length;
        while (k > 1 && lineW(cur.slice(0, k), size) > o.text_width) k--;
        cur = cur.slice(k);
        lines += 1;
      }
    }
  }
  return { width: o.text_width, height: Math.ceil(lines * size * LINE) };
};
let globalData;
globalThis.getApp = () => ({ _options: { globalData } });
globalThis.App = () => {};
let captured = null;
globalThis.Page = (opts) => { captured = opts; };
let responses = {};
globalThis.__mockRequest = (req) => {
  let r = responses[req.method];
  if (typeof r === "function") r = r(req.params || {});
  if (r === undefined) return Promise.reject(new Error(`No mock for ${req.method}`));
  if (r && typeof r.then === "function") return r;
  if (r && r.__error) return Promise.reject(new Error(r.__error));
  return Promise.resolve(JSON.parse(JSON.stringify(r)));
};

const { scenarios } = await import("./scenarios.mjs");
const filter = process.argv[2] || "";
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => realSetImmediate(r)); };

const hex = (n) => `#${(Number(n) >>> 0 & 0xffffff).toString(16).padStart(6, "0")}`;
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const JUST = { left: "flex-start", center: "center", right: "flex-end" };
const ALIGNV = { top: "flex-start", middle: "center", bottom: "flex-end" };

function drawWidget(w) {
  const o = w.opts;
  if (o.visible === false) return "";
  const a = o.alpha != null ? Math.max(0, Math.min(255, o.alpha)) / 255 : 1;
  switch (w.type) {
    case "FILL_RECT":
      return `<div style="position:absolute;left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;border-radius:${o.radius || 0}px;background:${hex(o.color)};opacity:${a}"></div>`;
    case "STROKE_RECT":
      return `<div style="position:absolute;left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;border-radius:${o.radius || 0}px;border:${o.line_width || 1}px solid ${hex(o.color)};box-sizing:border-box"></div>`;
    case "CIRCLE":
      return `<div style="position:absolute;left:${o.center_x - o.radius}px;top:${o.center_y - o.radius}px;width:${o.radius * 2}px;height:${o.radius * 2}px;border-radius:50%;background:${hex(o.color)};opacity:${a}"></div>`;
    case "IMG":
      return `<div style="position:absolute;left:${o.x || 0}px;top:${o.y || 0}px;width:${o.w || 40}px;height:${o.h || 40}px;background:repeating-linear-gradient(45deg,#1b2733 0 12px,#15202b 12px 24px);color:#5d7a94;display:flex;align-items:center;justify-content:center;font:14px sans-serif">IMG ${esc(o.src || "")}</div>`;
    case "BUTTON":
      return `<div style="position:absolute;left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;border-radius:${o.radius || 0}px;background:${hex(o.normal_color)};color:${hex(o.color)};display:flex;align-items:center;justify-content:center;font-size:${o.text_size}px;white-space:nowrap;overflow:hidden">${esc(o.text)}</div>`;
    case "TEXT": {
      const wrap = o.text_style === "wrap" || o.text_style === "charwrap";
      return `<div style="position:absolute;left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;display:flex;flex-direction:column;justify-content:${ALIGNV[o.align_v] || "flex-start"};overflow:hidden;color:${hex(o.color)};font-size:${o.text_size}px;line-height:1.3"><div style="text-align:${o.align_h || "left"};${wrap ? "white-space:pre-wrap;word-break:break-word" : "white-space:nowrap;overflow:hidden;text-overflow:ellipsis"}">${esc(o.text)}</div></div>`;
    }
    case "ARC": {
      const r = Math.min(o.w, o.h) / 2 - (o.line_width || 4) / 2;
      const cx = o.x + o.w / 2;
      const cy = o.y + o.h / 2;
      const span = Math.min(359.9, Math.abs((o.end_angle || 0) - (o.start_angle || 0)));
      const a0 = ((o.start_angle || 0) * Math.PI) / 180;
      const a1 = a0 + (span * Math.PI) / 180;
      const p = (a) => `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`;
      return `<svg style="position:absolute;left:0;top:0;overflow:visible" width="1" height="1"><path d="M ${p(a0)} A ${r} ${r} 0 ${span > 180 ? 1 : 0} 1 ${p(a1)}" stroke="${hex(o.color)}" stroke-width="${o.line_width || 4}" fill="none" stroke-linecap="round"/></svg>`;
    }
    default:
      return "";
  }
}

function pageHtml(sc, widgets, contentH) {
  const body = widgets.map(drawWidget).join("");
  const H = 450;
  const fullH = Math.max(H, contentH);
  const guides = [];
  for (let y = H; y < fullH; y += H) guides.push(`<div style="position:absolute;left:0;right:0;top:${y}px;border-top:1px dashed #ff00ff88"></div>`);
  const statusBar = rt.statusBar ? `<div class="sb">status bar on</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#3a3a44;font-family:"Segoe UI",Roboto,Arial,sans-serif}
  .wrap{display:flex;gap:28px;padding:20px;align-items:flex-start}
  .lbl{color:#ddd;font:13px monospace;margin-bottom:6px}
  .bezel{padding:14px;background:#111;border-radius:100px}
  .screen{position:relative;width:390px;height:450px;overflow:hidden;border-radius:86px;background:#000}
  .full{position:relative;width:390px;height:${fullH}px;overflow:hidden;background:#000;outline:1px solid #555}
  .sb{position:absolute;right:6px;bottom:4px;color:#777;font:10px monospace}
  </style></head><body><div class="wrap">
  <div><div class="lbl">${esc(sc.name)} · on wrist (first screen)</div><div class="bezel"><div class="screen">${body}</div></div></div>
  <div><div class="lbl">full scroll · ${fullH}px (dashed = 450px screens)</div><div class="full">${body}${guides.join("")}${statusBar}</div></div>
  </div></body></html>`;
}

function findBrowser() {
  const c = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium",
  ].filter(Boolean);
  return c.find((p) => existsSync(p));
}
const browser = findBrowser();

for (const sc of scenarios) {
  if (filter && !sc.name.includes(filter)) continue;
  rt.reset();
  rt.storage = { ...(sc.storage || {}) };
  globalData = { images: {}, imageOrder: [], stagedByThread: {}, ...(sc.globalData || {}) };
  responses = sc.responses || {};
  captured = null;
  await import(pathToFileURL(join(root, "page", "gt", sc.page, "index.page.js")).href + `?s=${sc.name}`);
  const pg = captured;
  try {
    if (pg.onInit) pg.onInit(JSON.stringify(sc.params || {}));
    pg.build();
    await settle();
    if (sc.after) { sc.after(pg); await settle(); }
  } catch (e) {
    console.error(`${sc.name}: ${e.stack || e}`);
  }
  const live = rt.widgets.filter((w) => w.alive);
  const contentH = live.reduce((m, w) => {
    const o = w.opts;
    const bottom = w.type === "CIRCLE" ? o.center_y + o.radius : (o.y || 0) + (o.h || 0);
    return Math.max(m, bottom);
  }, 0);
  const html = pageHtml(sc, live, contentH);
  const htmlPath = join(outDir, `${sc.name}.html`);
  writeFileSync(htmlPath, html);
  const pngPath = join(outDir, `${sc.name}.png`);
  if (browser) {
    const winH = Math.max(450, contentH) + 90;
    try {
      execFileSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
        `--screenshot=${pngPath}`, `--window-size=900,${winH}`, pathToFileURL(htmlPath).href], { stdio: "ignore", timeout: 60000 });
    } catch (e) {
      console.error(`${sc.name}: screenshot failed ${e.message}`);
    }
  }
  console.log(`${sc.name}: ${live.length} widgets, ${contentH}px${rt.toasts.length ? `, toasts=${JSON.stringify(rt.toasts)}` : ""} -> ${pngPath}`);
}
