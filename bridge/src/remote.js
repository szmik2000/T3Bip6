// "Remote T3": the real T3 web UI running in headless Chrome at watch size.
// The watch gets screenshots and sends back taps, swipes and text.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { config, DATA_DIR, writeJson } from "./config.js";
import { serverOrigin } from "./t3.js";

const STATE_PATH = join(DATA_DIR, "remote-state.json");
const CACHE_DIR = join(DATA_DIR, "cache");
const IDLE_CLOSE_MS = 10 * 60 * 1000;
const KEEP_FRAMES = 40;

let session = null; // { browser, context, page, zoom }
let sessionPromise = null;
let idleTimer = null;
let lastFrame = null; // { key, hash }
let queue = Promise.resolve();

/** Runs remote actions one at a time so taps and screenshots don't interleave. */
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => closeRemote().catch(() => {}), IDLE_CLOSE_MS);
}

function mintPairingCredential() {
  return new Promise((resolve, reject) => {
    const isCmd = /\.cmd$/i.test(config.t3Cli);
    const file = isCmd ? process.env.ComSpec || "cmd.exe" : config.t3Cli;
    const args = ["auth", "pairing", "create", "--ttl", "5m", "--label", "T3Bip6 remote view", "--json"];
    execFile(file, isCmd ? ["/d", "/s", "/c", config.t3Cli, ...args] : args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`t3 auth pairing create failed: ${stderr || err.message}`));
      try {
        resolve(JSON.parse(stdout.slice(stdout.indexOf("{"))).credential);
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function hasSession(context) {
  const port = new URL(serverOrigin()).port;
  return (await context.cookies()).some((c) => c.name === `t3_session_${port}` && (c.expires === -1 || c.expires * 1000 > Date.now()));
}

async function openSession(zoom) {
  if (!config.chromePath) throw new Error("No Chrome/Edge found; set chromePath in bridge/.data/config.json");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: config.chromePath, headless: true });
  const { w, h } = config.screen;
  const context = await browser.newContext({
    viewport: { width: Math.round(w * zoom), height: Math.round(h * zoom) },
    deviceScaleFactor: 1 / zoom,
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
    storageState: existsSync(STATE_PATH) ? STATE_PATH : undefined,
  });
  const page = await context.newPage();
  const origin = serverOrigin();
  if (!(await hasSession(context))) {
    const credential = await mintPairingCredential();
    await page.goto(`${origin}/pair#token=${encodeURIComponent(credential)}`, { waitUntil: "load" });
    for (let i = 0; i < 20 && !(await hasSession(context)); i++) await page.waitForTimeout(250);
    if (!(await hasSession(context))) throw new Error("Could not sign the remote view in to T3.");
    await context.storageState({ path: STATE_PATH });
  }
  await page.goto(origin, { waitUntil: "load" });
  return { browser, context, page, zoom };
}

async function getSession(zoom) {
  if (session && zoom && session.zoom !== zoom) {
    const url = session.page.url();
    await closeRemote();
    session = await openSession(zoom);
    await session.page.goto(url, { waitUntil: "load" }).catch(() => {});
  }
  if (session) return session;
  if (!sessionPromise) {
    sessionPromise = openSession(zoom || 1).then(
      (s) => {
        session = s;
        sessionPromise = null;
        s.browser.on("disconnected", () => {
          if (session === s) session = null;
        });
        return s;
      },
      (err) => {
        sessionPromise = null;
        throw err;
      },
    );
  }
  return sessionPromise;
}

export async function closeRemote() {
  const s = session;
  session = null;
  if (s) {
    await s.context.storageState({ path: STATE_PATH }).catch(() => {});
    await s.browser.close().catch(() => {});
  }
}

async function settle(page, ms = 350) {
  await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
  await page.waitForTimeout(ms);
}

function pruneFrames() {
  try {
    const dirs = readdirSync(CACHE_DIR)
      .filter((d) => d.startsWith("f"))
      .map((d) => ({ d, t: statSync(join(CACHE_DIR, d)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { d } of dirs.slice(KEEP_FRAMES)) rmSync(join(CACHE_DIR, d), { recursive: true, force: true });
  } catch {
    // nothing to prune
  }
}

/** Screenshots the viewport; unchanged screens keep the same key so the watch reuses its copy. */
async function frame(s) {
  const shot = await s.page.screenshot({ type: "png" });
  const hash = createHash("sha1").update(shot).digest("hex");
  if (lastFrame && lastFrame.hash === hash) return { key: lastFrame.key, changed: false, url: s.page.url() };
  // Keys are 16 hex chars so the existing /api/render route can serve them; "f" marks remote frames.
  const key = `f${hash.slice(0, 15)}`;
  const dir = join(CACHE_DIR, key);
  mkdirSync(dir, { recursive: true });
  const { w, h } = config.screen;
  await sharp(shot)
    .resize({ width: w, height: h, fit: "fill" })
    .png({ palette: true, colors: 128, dither: 0.5, compressionLevel: 9, effort: 7 })
    .toFile(join(dir, "0.png"));
  writeJson(join(dir, "info.json"), { key, kind: "remote", pages: 1, width: w, height: h });
  lastFrame = { key, hash };
  pruneFrames();
  return { key, changed: true, url: s.page.url() };
}

/** Watch pixels -> page CSS pixels. */
function toPage(s, x, y, sw, sh) {
  const vp = s.page.viewportSize();
  const fx = Number(sw) > 0 ? vp.width / Number(sw) : s.zoom;
  const fy = Number(sh) > 0 ? vp.height / Number(sh) : s.zoom;
  return { x: Math.round(Number(x) * fx), y: Math.round(Number(y) * fy) };
}

function readEnvironmentId() {
  try {
    return readFileSync(join(config.t3Home, "userdata", "environment-id"), "utf8").trim();
  } catch {
    return null;
  }
}

function threadPath(threadId) {
  const env = readEnvironmentId();
  return env ? `/threads/${encodeURIComponent(env)}/${encodeURIComponent(threadId)}` : "/";
}

export function remoteOpen({ threadId, zoom } = {}) {
  return serial(async () => {
    const z = [1, 1.25, 1.5, 2].includes(Number(zoom)) ? Number(zoom) : undefined;
    const s = await getSession(z);
    touchIdle();
    const target = threadId ? threadPath(threadId) : null;
    if (target) await s.page.goto(serverOrigin() + target, { waitUntil: "load" });
    await settle(s.page, threadId ? 1200 : 400);
    return frame(s);
  });
}

export function remoteFrame() {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    return frame(s);
  });
}

export function remoteTap({ x, y, w, h }) {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    const p = toPage(s, x, y, w, h);
    await s.page.touchscreen.tap(p.x, p.y).catch(() => s.page.mouse.click(p.x, p.y));
    await settle(s.page);
    return frame(s);
  });
}

export function remoteScroll({ dy, x, y, w, h }) {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    const vp = s.page.viewportSize();
    const p = x !== undefined ? toPage(s, x, y, w, h) : { x: vp.width / 2, y: vp.height / 2 };
    await s.page.mouse.move(p.x, p.y);
    // dy is in watch pixels; scroll ~80% of a screen per swipe by default.
    const amount = Number(dy) || Math.round(vp.height * 0.8);
    await s.page.mouse.wheel(0, Math.round(amount * s.zoom));
    await settle(s.page, 250);
    return frame(s);
  });
}

export function remoteType({ text, submit }) {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    if (text) await s.page.keyboard.type(String(text), { delay: 5 });
    if (submit) await s.page.keyboard.press("Enter");
    await settle(s.page, submit ? 800 : 250);
    return frame(s);
  });
}

export function remoteKey({ key }) {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    if (key === "Back") await s.page.goBack({ waitUntil: "load" }).catch(() => {});
    else if (key === "Home") await s.page.goto(serverOrigin(), { waitUntil: "load" });
    else if (key === "Reload") await s.page.reload({ waitUntil: "load" });
    else if (["Enter", "Escape", "Tab", "Backspace", "ArrowUp", "ArrowDown"].includes(key)) await s.page.keyboard.press(key);
    else throw Object.assign(new Error(`unsupported key ${key}`), { status: 400 });
    await settle(s.page, 500);
    return frame(s);
  });
}
