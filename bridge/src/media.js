// Renders thread media into watch-sized PNG "pages":
//   image -> resized to the screen width, sliced into screen-height pages
//   html / web -> full-page screenshot in headless Chrome, sliced into pages
//   video -> N evenly spaced frames, played as a slideshow on the watch
// PNGs are palette-quantised so they cross Bluetooth quickly.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { config, DATA_DIR, readJson, writeJson } from "./config.js";

const CACHE_DIR = join(DATA_DIR, "cache");
const MAX_PAGES = 24;
const VIDEO_FRAMES = 16;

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
    .update(JSON.stringify([ref.target, version, opts, config.screen]))
    .digest("hex")
    .slice(0, 16);
}

function checkAllowed(ref) {
  if (ref.kind === "web" || config.mediaRoots.length === 0) return;
  const target = ref.target.toLowerCase();
  if (!config.mediaRoots.some((root) => target.startsWith(root.replace(/\\/g, "/").toLowerCase()))) {
    throw new Error("This file is outside the configured mediaRoots.");
  }
}

const pngOptions = (colors) => ({ palette: true, colors, dither: 0.6, compressionLevel: 9, effort: 7 });

/** Slices a tall image (already screen-width) into screen-height pages. */
async function slicePages(buffer, dir, colors) {
  const { w, h } = config.screen;
  const meta = await sharp(buffer).metadata();
  const total = Math.min(MAX_PAGES, Math.max(1, Math.ceil(meta.height / h)));
  for (let i = 0; i < total; i++) {
    const top = i * h;
    const height = Math.min(h, meta.height - top);
    let page = sharp(buffer).extract({ left: 0, top, width: Math.min(w, meta.width), height });
    if (height < h || meta.width < w) {
      page = sharp(await page.toBuffer()).extend({
        bottom: h - height, right: Math.max(0, w - meta.width), background: { r: 0, g: 0, b: 0, alpha: 1 },
      });
    }
    await page.png(pngOptions(colors)).toFile(join(dir, `${i}.png`));
  }
  return { pages: total, truncated: Math.ceil(meta.height / h) > MAX_PAGES };
}

async function renderImage(ref, dir, opts) {
  const { w } = config.screen;
  const resized = await sharp(ref.target, { animated: false })
    .flatten({ background: "#000000" })
    .resize({ width: w, withoutEnlargement: false })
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
    const { chromium } = await import("playwright-core");
    browserPromise = chromium.launch({ executablePath: config.chromePath, headless: true });
  }
  return browserPromise;
}

async function renderHtml(ref, dir, opts) {
  const { w, h } = config.screen;
  // zoom=2 lays the page out at 780px (desktop-ish) and scales it down to fit.
  const zoom = opts.zoom;
  const b = await browser();
  const context = await b.newContext({
    viewport: { width: Math.round(w * zoom), height: Math.round(h * zoom) },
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
    const normalised = await sharp(shot).flatten({ background: "#000000" }).resize({ width: w }).toBuffer();
    return slicePages(normalised, dir, opts.colors);
  } finally {
    await context.close().catch(() => {});
  }
}

async function renderVideo(ref, dir, opts) {
  const { w, h } = config.screen;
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
  await run(config.ffmpeg, [
    "-v", "error", "-y", "-i", ref.target,
    "-vf", `fps=${fps.toFixed(4)},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`,
    "-frames:v", String(frames),
    join(tmp, "%03d.png"),
  ]);
  const files = readdirSync(tmp).filter((f) => f.endsWith(".png")).sort();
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
  if (!/^[a-f0-9]{16}$/.test(key) || !/^\d+$/.test(String(index))) return null;
  const file = join(CACHE_DIR, key, `${index}.png`);
  return existsSync(file) ? readFileSync(file) : null;
}
