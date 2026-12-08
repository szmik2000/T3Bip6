// Renders thread media into watch-sized PNG "pages":
//   image -> resized to the screen width, sliced into screen-height pages
//   html / web -> full-page screenshot in headless Chrome, sliced into pages
//   video -> N evenly spaced frames, played as a slideshow on the watch
// PNGs are palette-quantised so they cross Bluetooth quickly.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { config, DATA_DIR, readJson, writeJson } from "./config.js";

const CACHE_DIR = join(DATA_DIR, "cache");
const MAX_PAGES = 24;
const VIDEO_FRAMES = 16;
const KEEP_MEDIA = 60;
// Corner-safe inner margins for the Amazfit Bip 6 (390×450, 86px corner radius)
// plus dedicated bottom space for the Viewer controls bar (y: 396..436):
// Top corners (26,26): 60^2+60^2=7200 <= 7396. Bottom corners (26,54): 60^2+32^2=4624 <= 7396.
const SAFE_PAD_X = 26;
const SAFE_PAD_TOP = 26;
const SAFE_PAD_BOTTOM = 54;
const safeViewport = () => ({
  w: config.screen.w - SAFE_PAD_X * 2,
  h: config.screen.h - SAFE_PAD_TOP - SAFE_PAD_BOTTOM,
});

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${file} failed: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

function cacheKey(ref, opts) {
  let version = "";
  if (ref.kind !== "web") {
    const st = statSync(ref.target);
    version = `${st.mtimeMs}:${st.size}`;
  } else {
    version = String(Math.floor(Date.now() / (10 * 60 * 1000))); // web pages: 10 min
  }
  return createHash("sha1")
    .update(JSON.stringify([ref.target, version, opts, config.screen, SAFE_PAD_X, SAFE_PAD_TOP, SAFE_PAD_BOTTOM]))
    .digest("hex")
    .slice(0, 16);
}

function checkAllowed(ref) {
  if (ref.kind === "web" || config.mediaRoots.length === 0) return;
  const target = resolve(ref.target).replace(/\\/g, "/").toLowerCase();
  const allowed = config.mediaRoots.some((root) => {
    const r = resolve(root).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    return target === r || target.startsWith(`${r}/`);
  });
  if (!allowed) throw new Error("This file is outside the configured mediaRoots.");
}

function pruneMediaCache() {
  try {
    const dirs = readdirSync(CACHE_DIR)
      .filter((d) => /^[a-f0-9]{16}$/.test(d))
      .map((d) => ({ d, t: statSync(join(CACHE_DIR, d)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { d } of dirs.slice(KEEP_MEDIA)) rmSync(join(CACHE_DIR, d), { recursive: true, force: true });
  } catch {
    // nothing to prune
  }
}

const pngOptions = (colors) => ({ palette: true, colors, dither: 0.6, compressionLevel: 9, effort: 7 });

/** Slices a tall image (already safe-viewport-width) into corner-safe padded watch pages. */
async function slicePages(buffer, dir, colors) {
  const { w, h } = config.screen;
  const inner = safeViewport();
  const meta = await sharp(buffer).metadata();
  const total = Math.min(MAX_PAGES, Math.max(1, Math.ceil(meta.height / inner.h)));
  for (let i = 0; i < total; i++) {
    const top = i * inner.h;
    const height = Math.min(inner.h, meta.height - top);
    const width = Math.min(inner.w, meta.width);
    const slice = await sharp(buffer).extract({ left: 0, top, width, height }).toBuffer();
    const padRight = Math.max(0, w - SAFE_PAD_X - width);
    const padBottom = Math.max(0, h - SAFE_PAD_TOP - height);
    await sharp(slice)
      .extend({
        top: SAFE_PAD_TOP,
        bottom: padBottom,
        left: SAFE_PAD_X,
        right: padRight,
        background: { r: 0, g: 0, b: 0, alpha: 1 },
      })
      .png(pngOptions(colors))
      .toFile(join(dir, `${i}.png`));
  }
  return { pages: total, truncated: Math.ceil(meta.height / inner.h) > MAX_PAGES };
}

async function renderImage(ref, dir, opts) {
  const inner = safeViewport();
  const resized = await sharp(ref.target, { animated: false })
    .flatten({ background: "#000000" })
    .resize({ width: inner.w, withoutEnlargement: false })
    .toBuffer();
  return slicePages(resized, dir, opts.colors);
}

let browserPromise = null;
let browserIdleTimer = null;
async function browser() {
  clearTimeout(browserIdleTimer);
  browserIdleTimer = setTimeout(async () => {
    const b = await browserPromise?.catch(() => null);
    browserPromise = null;
    await b?.close().catch(() => {});
  }, 120_000);
  if (!browserPromise) {
    if (!config.chromePath) throw new Error("No Chrome/Edge found; set chromePath in bridge/.data/config.json");
    browserPromise = import("playwright-core")
      .then(({ chromium }) => chromium.launch({ executablePath: config.chromePath, headless: true }))
      .then((b) => {
        b.on("disconnected", () => {
          browserPromise = null;
        });
        return b;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

async function renderHtml(ref, dir, opts) {
  const inner = safeViewport();
  // zoom=2 lays the page out at 2x width and scales it down to fit the safe inner viewport.
  const zoom = opts.zoom;
  const b = await browser();
  const context = await b.newContext({
    viewport: { width: Math.round(inner.w * zoom), height: Math.round(inner.h * zoom) },
    deviceScaleFactor: 1 / zoom,
    isMobile: zoom === 1,
    hasTouch: zoom === 1,
    colorScheme: "dark",
  });
  try {
    const page = await context.newPage();
    const url = ref.kind === "web" ? ref.target : pathToFileURL(ref.target).href;
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(800);
    const shot = await page.screenshot({ fullPage: true, type: "png" });
    const normalised = await sharp(shot).flatten({ background: "#000000" }).resize({ width: inner.w }).toBuffer();
    return slicePages(normalised, dir, opts.colors);
  } finally {
    await context.close().catch(() => {});
  }
}

async function renderVideo(ref, dir, opts) {
  const { w, h } = config.screen;
  const inner = safeViewport();
  const ffprobe = config.ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m, exe) => `ffprobe${exe || ""}`);
  let duration = 0;
  try {
    duration = parseFloat(await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", ref.target]));
  } catch {
    duration = 0;
  }
  const frames = opts.frames;
  const fps = duration > 0 ? Math.min(4, frames / duration) : 1;
  const tmp = join(dir, "raw");
  mkdirSync(tmp, { recursive: true });
  const padExpr = `pad=${w}:${h}:(${w}-iw)/2:${SAFE_PAD_TOP}+(${inner.h}-ih)/2:black`;
  await run(config.ffmpeg, [
    "-v", "error", "-y", "-i", ref.target,
    "-vf", `fps=${fps.toFixed(4)},scale=${inner.w}:${inner.h}:force_original_aspect_ratio=decrease,${padExpr}`,
    "-frames:v", String(frames),
    join(tmp, "%03d.png"),
  ]);
  let files = readdirSync(tmp).filter((f) => f.endsWith(".png")).sort();
  // Very short clips (<250ms) can produce 0 frames under fps filter; fall back to extracting 1 key frame.
  if (!files.length) {
    await run(config.ffmpeg, [
      "-v", "error", "-y", "-i", ref.target,
      "-vf", `scale=${inner.w}:${inner.h}:force_original_aspect_ratio=decrease,${padExpr}`,
      "-frames:v", "1",
      join(tmp, "001.png"),
    ]);
    files = readdirSync(tmp).filter((f) => f.endsWith(".png")).sort();
  }
  if (!files.length) throw new Error("Could not extract any frames from this video.");
  for (let i = 0; i < files.length; i++) {
    await sharp(join(tmp, files[i])).png(pngOptions(opts.colors)).toFile(join(dir, `${i}.png`));
  }
  rmSync(tmp, { recursive: true, force: true });
  const frameMs = duration > 0 ? Math.max(250, Math.round((duration * 1000) / Math.max(1, files.length))) : 1000;
  return { pages: files.length, frameMs, duration };
}

const inflight = new Map();

/** Renders (or reuses the cached render of) a media ref. Returns {key, kind, pages, ...}. */
export async function renderMedia(ref, rawOpts = {}) {
  checkAllowed(ref);
  const opts = {
    colors: Math.max(8, Math.min(256, Number(rawOpts.colors) || 96)),
    zoom: [1, 1.5, 2, 3].includes(Number(rawOpts.zoom)) ? Number(rawOpts.zoom) : 1,
    frames: Math.max(2, Math.min(40, Number(rawOpts.frames) || VIDEO_FRAMES)),
  };
  const key = cacheKey(ref, opts);
  const dir = join(CACHE_DIR, key);
  const infoPath = join(dir, "info.json");
  if (existsSync(infoPath)) return readJson(infoPath);
  if (inflight.has(key)) return inflight.get(key);

  const job = (async () => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const renderer = { image: renderImage, html: renderHtml, web: renderHtml, video: renderVideo }[ref.kind];
    if (!renderer) throw new Error(`Cannot render ${ref.kind}`);
    const result = await renderer(ref, dir, opts);
    const info = { key, kind: ref.kind, label: ref.label, width: config.screen.w, height: config.screen.h, ...result };
    writeJson(infoPath, info);
    pruneMediaCache();
    return info;
  })();
  inflight.set(key, job);
  try {
    return await job;
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  } finally {
    inflight.delete(key);
  }
}

export function readPage(key, index) {
  if (!/^(?:r[a-f0-9]{15}|[a-f0-9]{16})$/.test(key) || !/^\d+$/.test(String(index))) return null;
  const file = join(CACHE_DIR, key, `${index}.png`);
  return existsSync(file) ? readFileSync(file) : null;
}
