// "Remote T3": the real T3 web UI running in headless Chrome at watch size.
// The watch gets screenshots and sends back taps, swipes and text.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { config, DATA_DIR, writeJson } from "./config.js";
import { createPairingCode, serverOrigin } from "./t3.js";

const STATE_PATH = join(DATA_DIR, "remote-state.json");
const CACHE_DIR = join(DATA_DIR, "cache");
const IDLE_CLOSE_MS = 10 * 60 * 1000;
const KEEP_FRAMES = 40;
// Corner-safe inner margins for the Bip 6 (86px radius) + dedicated bottom bar for the Tools pill (y: 406..438):
// Top corners (26,26): 60^2+60^2=7200 <= 7396. Bottom corners (26,52): 60^2+34^2=4756 <= 7396.
const PAD_X = 26;
const PAD_TOP = 26;
const PAD_BOTTOM = 52;
const innerRect = () => ({
  x: PAD_X,
  y: PAD_TOP,
  w: config.screen.w - PAD_X * 2,
  h: config.screen.h - PAD_TOP - PAD_BOTTOM,
});

let session = null; // { browser, context, page, zoom, origin }
let sessionPromise = null;
let idleTimer = null;
let lastFrame = null; // { key, hash, url }
let savedState = null; // { path, zoom, origin } restored after idle close
const frameHistory = new Map(); // key -> { shot, shotW, shotH, vp, url }
const FRAME_HISTORY_MAX = 12;
const SHOT_TIMEOUT_MS = 8000;
let queue = Promise.resolve();

function checkDeadline(deadline, signal) {
  if (signal?.aborted || (deadline && Date.now() >= deadline)) {
    throw Object.assign(new Error("Remote action timed out before execution"), { status: 408, beforeSend: true });
  }
}

function capturePath(urlStr, origin) {
  try {
    const u = new URL(urlStr);
    return u.origin === origin ? u.pathname + u.search : "/";
  } catch {
    return "/";
  }
}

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

async function hasSession(context) {
  const port = new URL(serverOrigin()).port;
  return (await context.cookies()).some((c) => c.name === `t3_session_${port}` && (c.expires === -1 || c.expires * 1000 > Date.now()));
}

async function openSession(zoom) {
  if (!config.chromePath) throw new Error("No Chrome/Edge found; set chromePath in bridge/.data/config.json");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: config.chromePath, headless: true });
  try {
    const inner = innerRect();
    const context = await browser.newContext({
      viewport: { width: Math.round(inner.w * zoom), height: Math.round(inner.h * zoom) },
      deviceScaleFactor: 1 / zoom,
      isMobile: true,
      hasTouch: true,
      colorScheme: "dark",
      storageState: existsSync(STATE_PATH) ? STATE_PATH : undefined,
    });
    const page = await context.newPage();
    const origin = serverOrigin();
    if (!(await hasSession(context))) {
      await pairContext(context, page, origin);
    }
    await page.goto(origin, { waitUntil: "load" });
    return { browser, context, page, zoom, origin };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}

async function pairContext(context, page, origin) {
  const credential = await createPairingCode({ label: "T3Bip6 remote view" });
  await page.goto(`${origin}/pair#token=${encodeURIComponent(credential)}`, { waitUntil: "load" });
  for (let i = 0; i < 20 && !(await hasSession(context)); i++) await page.waitForTimeout(250);
  if (!(await hasSession(context))) throw new Error("Could not sign the remote view in to T3.");
  await context.storageState({ path: STATE_PATH });
}

/** Forces a fresh /pair sign-in and saves remote-state.json (recovers from revoked or rotated cookies). */
export function refreshRemoteSession() {
  return serial(async () => {
    const origin = serverOrigin();
    if (session && session.origin === origin) {
      const prevUrl = session.page.url();
      await session.context.clearCookies().catch(() => {});
      await pairContext(session.context, session.page, origin);
      await session.page.goto(prevUrl || origin, { waitUntil: "load" }).catch(() => {});
      return;
    }
    if (!config.chromePath) throw new Error("No Chrome/Edge found; set chromePath in bridge/.data/config.json");
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: config.chromePath, headless: true });
    try {
      const context = await browser.newContext({ colorScheme: "dark" });
      const page = await context.newPage();
      await pairContext(context, page, origin);
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

async function getSession(zoom) {
  const origin = serverOrigin();
  if (session && (session.origin !== origin || (zoom && session.zoom !== zoom))) {
    const prev = session;
    const path = prev.origin === origin ? new URL(prev.page.url()).pathname : "/";
    await closeRemote();
    session = await openSession(zoom || prev.zoom);
    if (path !== "/") await session.page.goto(origin + path, { waitUntil: "load" }).catch(() => {});
  }
  if (session) return session;
  if (!sessionPromise) {
    const restoreZoom = zoom || (savedState && savedState.origin === origin ? savedState.zoom : 1) || 1;
    const restorePath = savedState && savedState.origin === origin ? savedState.path : "/";
    sessionPromise = openSession(restoreZoom).then(
      async (s) => {
        if (restorePath && restorePath !== "/") {
          await s.page.goto(origin + restorePath, { waitUntil: "load" }).catch(() => {});
        }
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
  lastFrame = null;
  frameHistory.clear();
  if (s) {
    const path = capturePath(s.page.url(), s.origin);
    savedState = { path, zoom: s.zoom, origin: s.origin };
    await s.context.storageState({ path: STATE_PATH }).catch(() => {});
    await s.browser.close().catch(() => {});
  }
}

async function settle(page, ms = 350, deadline = 0, signal = null) {
  checkDeadline(deadline, signal);
  const rem = deadline ? deadline - Date.now() : 1500;
  if (deadline && rem <= 0) throw Object.assign(new Error("Remote action timed out"), { status: 408 });
  await page.waitForLoadState("networkidle", { timeout: Math.min(1500, rem) }).catch(() => {});
  checkDeadline(deadline, signal);
  const waitMs = deadline ? Math.min(ms, Math.max(0, deadline - Date.now())) : ms;
  if (waitMs > 0) await page.waitForTimeout(waitMs);
  checkDeadline(deadline, signal);
}

function pruneFrames() {
  try {
    const dirs = readdirSync(CACHE_DIR)
      .filter((d) => d.startsWith("r"))
      .map((d) => ({ d, t: statSync(join(CACHE_DIR, d)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { d } of dirs.slice(KEEP_FRAMES)) rmSync(join(CACHE_DIR, d), { recursive: true, force: true });
  } catch {
    // nothing to prune
  }
}

/** Screenshots the viewport; unchanged screens keep the same key so the watch reuses its copy. */
async function frame(s, { deadline = 0, signal = null } = {}) {
  checkDeadline(deadline, signal);
  let shotTimeout = SHOT_TIMEOUT_MS;
  if (deadline) {
    const rem = deadline - Date.now();
    if (rem <= 0) throw Object.assign(new Error("Remote action timed out"), { status: 408 });
    shotTimeout = Math.min(SHOT_TIMEOUT_MS, rem);
  }
  const shot = await s.page.screenshot({ type: "png", timeout: shotTimeout });
  checkDeadline(deadline, signal);
  const hash = createHash("sha1").update(shot).digest("hex");
  const pageUrl = s.page.url();
  savedState = { path: capturePath(pageUrl, s.origin), zoom: s.zoom, origin: s.origin };
  if (lastFrame && lastFrame.hash === hash) {
    const existing = frameHistory.get(lastFrame.key);
    if (existing) {
      frameHistory.delete(lastFrame.key);
      frameHistory.set(lastFrame.key, existing);
    }
    return { key: lastFrame.key, changed: false, url: pageUrl, zoom: s.zoom };
  }
  // "r" prefix distinguishes remote frames from 16-hex media cache keys so pruning never collides.
  const key = `r${hash.slice(0, 15)}`;
  const dir = join(CACHE_DIR, key);
  mkdirSync(dir, { recursive: true });
  const { w, h } = config.screen;
  const inner = innerRect();
  const meta = await sharp(shot).metadata();
  await sharp(shot)
    .resize({ width: inner.w, height: inner.h, fit: "fill" })
    .extend({ top: PAD_TOP, bottom: PAD_BOTTOM, left: PAD_X, right: PAD_X, background: { r: 0, g: 0, b: 0, alpha: 1 } })
    .png({ palette: true, colors: 128, dither: 0.5, compressionLevel: 9, effort: 7 })
    .toFile(join(dir, "0.png"));
  writeJson(join(dir, "info.json"), { key, kind: "remote", pages: 1, width: w, height: h });
  lastFrame = { key, hash, url: pageUrl };
  frameHistory.delete(key);
  frameHistory.set(key, { shot, shotW: meta.width || inner.w, shotH: meta.height || inner.h, vp: s.page.viewportSize(), url: pageUrl });
  while (frameHistory.size > FRAME_HISTORY_MAX) frameHistory.delete(frameHistory.keys().next().value);
  pruneFrames();
  return { key, changed: true, url: pageUrl, zoom: s.zoom };
}

/** Watch screen pixels -> page CSS pixels inside the corner-safe inner viewport, or null if in padding. */
function toPage(s, x, y, sw, sh, { rejectOutside = false } = {}) {
  const vp = s.page.viewportSize();
  const { w, h } = config.screen;
  const sx = Number(sw) > 0 ? w / Number(sw) : 1;
  const sy = Number(sh) > 0 ? h / Number(sh) : 1;
  const inner = innerRect();
  const rawX = Number(x) * sx - inner.x;
  const rawY = Number(y) * sy - inner.y;
  if (rejectOutside && (rawX < 0 || rawX > inner.w || rawY < 0 || rawY > inner.h)) return null;
  const localX = Math.max(0, Math.min(inner.w, rawX));
  const localY = Math.max(0, Math.min(inner.h, rawY));
  return { x: Math.round((localX / inner.w) * vp.width), y: Math.round((localY / inner.h) * vp.height) };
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

export function remoteOpen({ threadId, zoom, deadlineMs } = {}, { signal } = {}) {
  const deadline = deadlineMs ? Date.now() + Math.min(30000, Number(deadlineMs)) : 0;
  return serial(async () => {
    checkDeadline(deadline, signal);
    const z = [1, 1.25, 1.5, 2].includes(Number(zoom)) ? Number(zoom) : undefined;
    const s = await getSession(z);
    checkDeadline(deadline, signal);
    touchIdle();
    const target = threadId ? threadPath(threadId) : null;
    if (target) {
      const navTimeout = deadline ? Math.max(500, deadline - Date.now()) : 15000;
      await s.page.goto(serverOrigin() + target, { waitUntil: "load", timeout: navTimeout });
      checkDeadline(deadline, signal);
    }
    await settle(s.page, threadId ? 1200 : 400, deadline, signal);
    checkDeadline(deadline, signal);
    return frame(s, { deadline, signal });
  });
}

export function remoteFrame() {
  return serial(async () => {
    const s = await getSession();
    touchIdle();
    return frame(s);
  });
}

/** Inspects the DOM element directly under (x, y) to detect layout shifts between verify and tap. */
async function elementSignatureAt(page, x, y) {
  return page.evaluate(({ px, py }) => {
    const el = document.elementFromPoint(px, py);
    if (!el) return null;
    const interactive = el.closest("button, a, input, textarea, select, [role='button'], [role='menuitem'], [role='tab'], [contenteditable='true']") || el;
    const r = interactive.getBoundingClientRect();
    return {
      tag: interactive.tagName,
      role: interactive.getAttribute("role") || "",
      text: (interactive.innerText || interactive.getAttribute("aria-label") || "").trim().slice(0, 48),
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }, { px: x, py: y }).catch(() => null);
}

function sameElement(a, b) {
  if (!a || !b) return a === b;
  return a.tag === b.tag && a.role === b.role && a.text === b.text
    && Math.abs(a.x - b.x) <= 3 && Math.abs(a.y - b.y) <= 3
    && Math.abs(a.w - b.w) <= 3 && Math.abs(a.h - b.h) <= 3;
}

/** Compares only a local 64×48 patch around the tap target so streaming elsewhere never false-rejects a tap. */
async function localPatchMatches(s, saved, p) {
  if (!saved || saved.url !== s.page.url()) return false;
  const vp = s.page.viewportSize();
  if (!vp || !saved.vp || vp.width !== saved.vp.width || vp.height !== saved.vp.height) return false;
  const cw = Math.min(vp.width, Math.max(24, Math.round(64 * s.zoom)));
  const ch = Math.min(vp.height, Math.max(24, Math.round(48 * s.zoom)));
  const rx = Math.max(0, Math.min(vp.width - cw, Math.round(p.x - cw / 2)));
  const ry = Math.max(0, Math.min(vp.height - ch, Math.round(p.y - ch / 2)));

  const livePatch = await s.page.screenshot({ type: "png", clip: { x: rx, y: ry, width: cw, height: ch }, timeout: SHOT_TIMEOUT_MS });
  const scaleX = saved.shotW / saved.vp.width;
  const scaleY = saved.shotH / saved.vp.height;
  const left = Math.max(0, Math.min(saved.shotW - 1, Math.round(rx * scaleX)));
  const top = Math.max(0, Math.min(saved.shotH - 1, Math.round(ry * scaleY)));
  const width = Math.max(1, Math.min(saved.shotW - left, Math.round(cw * scaleX)));
  const height = Math.max(1, Math.min(saved.shotH - top, Math.round(ch * scaleY)));

  const [a, b] = await Promise.all([
    sharp(saved.shot).extract({ left, top, width, height }).resize(32, 24, { fit: "fill" }).removeAlpha().raw().toBuffer(),
    sharp(livePatch).resize(32, 24, { fit: "fill" }).removeAlpha().raw().toBuffer(),
  ]);
  if (a.length !== b.length || !a.length) return false;
  let sum = 0;
  let changedPx = 0;
  const totalPx = a.length / 3;
  for (let i = 0; i < a.length; i += 3) {
    const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
    sum += d;
    if (d > 22) changedPx += 1;
  }
  const mad = sum / totalPx;
  return mad <= 8 && (changedPx / totalPx) <= 0.12;
}

export function remoteTap({ x, y, w, h, expectedKey, deadlineMs } = {}, { signal } = {}) {
  const deadline = deadlineMs ? Date.now() + Math.min(25000, Number(deadlineMs)) : 0;
  return serial(async () => {
    checkDeadline(deadline, signal);
    const s = await getSession();
    checkDeadline(deadline, signal);
    touchIdle();
    const p = toPage(s, x, y, w, h, { rejectOutside: true });
    if (!p) return { ...(lastFrame ? { key: lastFrame.key, zoom: s.zoom } : await frame(s)), changed: false, ignored: true };
    // Verify the tapped region visually matches the frame the user saw AND the underlying DOM control didn't shift.
    if (expectedKey) {
      const saved = frameHistory.get(expectedKey);
      const beforeEl = await elementSignatureAt(s.page, p.x, p.y);
      const okPatch = await localPatchMatches(s, saved, p).catch(() => false);
      if (!okPatch) return { ...(await frame(s)), stale: true };
      const afterEl = await elementSignatureAt(s.page, p.x, p.y);
      if (!sameElement(beforeEl, afterEl)) return { ...(await frame(s)), stale: true };
    }
    checkDeadline(deadline, signal);
    await s.page.touchscreen.tap(p.x, p.y).catch(() => s.page.mouse.click(p.x, p.y));
    // Tap already executed; never throw beforeSend:true if post-tap settling or screenshot crosses the deadline.
    try {
      await settle(s.page, 350, deadline, signal);
      return await frame(s, { deadline, signal });
    } catch {
      return { ok: true, key: lastFrame ? lastFrame.key : "", zoom: s.zoom };
    }
  });
}

export function remoteScroll({ dy, x, y, w, h, deadlineMs } = {}, { signal } = {}) {
  const deadline = deadlineMs ? Date.now() + Math.min(25000, Number(deadlineMs)) : 0;
  return serial(async () => {
    checkDeadline(deadline, signal);
    const s = await getSession();
    checkDeadline(deadline, signal);
    touchIdle();
    const vp = s.page.viewportSize();
    const p = x !== undefined ? toPage(s, x, y, w, h) : { x: vp.width / 2, y: vp.height / 2 };
    await s.page.mouse.move(p.x, p.y);
    checkDeadline(deadline, signal);
    // dy is in watch pixels; default to ~80% of a watch screen.
    const watchDy = Number(dy) || Math.round(config.screen.h * 0.8);
    await s.page.mouse.wheel(0, Math.round(watchDy * s.zoom));
    // Scroll already executed; never report "timed out before execution" if settling/screenshot hits deadline.
    try {
      await settle(s.page, 250, deadline, signal);
      return await frame(s, { deadline, signal });
    } catch {
      return { ok: true, key: lastFrame ? lastFrame.key : "", zoom: s.zoom };
    }
  });
}

export function remoteType({ text, submit, noImage, deadlineMs } = {}, { signal } = {}) {
  const deadline = deadlineMs ? Date.now() + Math.min(25000, Number(deadlineMs)) : 0;
  return serial(async () => {
    checkDeadline(deadline, signal);
    const s = await getSession();
    checkDeadline(deadline, signal);
    touchIdle();
    const focused = await s.page.evaluate(() => {
      const isEditable = (el) => el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(button|submit|checkbox|radio|hidden)$/i.test(el.type)) || el.isContentEditable);
      if (isEditable(document.activeElement)) return true;
      const box = document.querySelector("textarea, [contenteditable='true'], input[type='text'], input:not([type])");
      if (box) {
        box.focus();
        return isEditable(document.activeElement);
      }
      return false;
    }).catch(() => false);
    if (!focused) throw Object.assign(new Error("Tap a text box in Remote T3 first."), { status: 400 });
    checkDeadline(deadline, signal);
    try {
      if (text) await s.page.keyboard.type(String(text), { delay: 5 });
      if (submit) await s.page.keyboard.press("Enter");
    } catch (err) {
      throw Object.assign(new Error((err && err.message) || "Remote type failed"), { status: 502, uncertain: true });
    }
    if (noImage) return { ok: true, typed: true, key: lastFrame ? lastFrame.key : "", zoom: s.zoom };
    // Typing already succeeded; never fail the request if post-type settling or screenshot hiccups.
    try {
      await settle(s.page, submit ? 800 : 250, deadline, signal);
      return await frame(s, { deadline, signal });
    } catch {
      return { ok: true, typed: true, key: lastFrame ? lastFrame.key : "", zoom: s.zoom };
    }
  });
}

export function remoteKey({ key, deadlineMs } = {}, { signal } = {}) {
  const deadline = deadlineMs ? Date.now() + Math.min(25000, Number(deadlineMs)) : 0;
  return serial(async () => {
    checkDeadline(deadline, signal);
    const s = await getSession();
    checkDeadline(deadline, signal);
    touchIdle();
    if (key === "Back") await s.page.goBack({ waitUntil: "load" }).catch(() => {});
    else if (key === "Home") await s.page.goto(serverOrigin(), { waitUntil: "load" });
    else if (key === "Reload") await s.page.reload({ waitUntil: "load" });
    else if (["Enter", "Escape", "Tab", "Backspace", "ArrowUp", "ArrowDown"].includes(key)) await s.page.keyboard.press(key);
    else throw Object.assign(new Error(`unsupported key ${key}`), { status: 400 });
    // Key/navigation already executed; never report beforeSend timeout if settling/screenshot hits deadline.
    try {
      await settle(s.page, 500, deadline, signal);
      return await frame(s, { deadline, signal });
    } catch {
      return { ok: true, key: lastFrame ? lastFrame.key : "", zoom: s.zoom };
    }
  });
}
