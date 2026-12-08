// Side service: runs inside the Zepp app on the phone. It is the watch's only
// route to the network.
//   - PC bridge (home Wi-Fi / Tailscale): everything, incl. media + Remote T3
//   - T3 Connect (anywhere): text features straight to T3, no bridge needed
// Pairing: enter the bridge URL + 6-digit code in the settings page once.
import { BaseSideService, settingsLib } from "@zeppos/zml/base-side";
import bootstrap from "./bootstrap.js";
import * as direct from "./shape.js";

const BRIDGE_TIMEOUT_MS = 7000;
const BRIDGE_FAST_READ_MS = 2500;
const BRIDGE_RETRY_MS = 60000;
const BRIDGE_PROBE_TIMEOUT_MS = 1500;
const BRIDGE_FAILOVER_TIMEOUT_MS = 2000;
let bridgeDownUntil = 0;

const get = (k) => String(settingsLib.getItem(k) || "").trim();
const set = (k, v) => settingsLib.setItem(k, v == null ? "" : String(v));

function getBridgeDownUntil() {
  if (!bridgeDownUntil) {
    const saved = Number(get("bridgeDownUntil") || 0);
    if (saved > Date.now()) bridgeDownUntil = saved;
  }
  return bridgeDownUntil;
}

function setBridgeDownUntil(ts) {
  bridgeDownUntil = ts || 0;
  set("bridgeDownUntil", ts ? String(ts) : "");
}

function applyBootstrap() {
  if (!bootstrap || !bootstrap.apiKey) return;
  if (bootstrap.bridgeUrl && !get("bridgeUrl")) set("bridgeUrl", bootstrap.bridgeUrl);
  if (get("apiKey") !== bootstrap.apiKey) {
    set("apiKey", bootstrap.apiKey);
    applyRefresh(bootstrap);
    set("pairStatus", `Auto-paired ✓${bootstrap.t3Url ? " · works away from home too" : ""}`);
  } else if (!get("t3Token") && bootstrap.t3Token) {
    applyRefresh(bootstrap);
  }
}

function bridgeCfg() {
  return { url: get("bridgeUrl").replace(/\/+$/, ""), key: get("apiKey") };
}

function directCfg() {
  const url = get("t3Url").replace(/\/+$/, "");
  const token = get("t3Token");
  return url && token ? { url, token } : null;
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { network: true, timedOut: true })), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

function parse(body) {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch (e) {
    return body;
  }
}

async function rawBridge(url, method, path, body, timeout, noKey) {
  const { key } = bridgeCfg();
  let res;
  try {
    res = await withTimeout(
      fetch({
        url: url + path,
        method,
        headers: Object.assign({ "content-type": "application/json" }, noKey ? {} : { "x-api-key": key }),
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      timeout,
      "PC bridge",
    );
  } catch (err) {
    err.network = true;
    throw err;
  }
  const data = parse(res.body);
  if (res.status >= 400) {
    const isJsonErr = Boolean(data && typeof data === "object" && data.error);
    const err = new Error((isJsonErr && data.error) || `Bridge error ${res.status}`);
    err.status = res.status;
    if (res.status >= 500 && !isJsonErr) err.serverError = true;
    if (data && data.uncertain) err.uncertain = true;
    if (data && data.beforeSend) err.beforeSend = true;
    throw err;
  }
  return data;
}

/** The bridge's other known addresses (LAN + Tailscale), learned at pairing/refresh. */
function altUrls(current) {
  try {
    return JSON.parse(get("bridgeUrls") || "[]").filter((u) => u && u !== current);
  } catch (e) {
    return [];
  }
}

/** Probes candidate bridge URLs concurrently and resolves with the first healthy bridge (bounded to timeoutMs). */
function probeAnyBridge(candidates, timeoutMs) {
  const list = candidates.filter(Boolean);
  if (!list.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let remaining = list.length;
    const done = (winner) => {
      if (settled) return;
      settled = true;
      resolve(winner);
    };
    list.forEach((u) => {
      rawBridge(u, "GET", "/", undefined, timeoutMs, true)
        .then((hello) => {
          if (hello && hello.name === "T3Bip6 bridge") {
            done(u);
          } else {
            remaining -= 1;
            if (remaining === 0) done(null);
          }
        })
        .catch(() => {
          remaining -= 1;
          if (remaining === 0) done(null);
        });
    });
  });
}

/** If the saved address stopped answering (new IP, other network), probe alternates in parallel. */
async function failover(current) {
  const winner = await probeAnyBridge(altUrls(current), BRIDGE_FAILOVER_TIMEOUT_MS);
  if (winner) {
    set("bridgeUrl", winner);
    return winner;
  }
  return null;
}

async function bridgeApi(method, path, body, { timeout = BRIDGE_TIMEOUT_MS, noKey = false, idempotent = method === "GET" } = {}) {
  const { url, key } = bridgeCfg();
  if (!url || (!key && !noKey)) throw Object.assign(new Error("Bridge not paired"), { unpaired: true });
  let data;
  try {
    data = await rawBridge(url, method, path, body, timeout, noKey);
  } catch (err) {
    // Never replay a non-idempotent POST on any network/timeout/reset failure (could send duplicate messages).
    if (!err.network || !idempotent) {
      if (!idempotent && !err.beforeSend && (err.network || err.serverError)) err.uncertain = true;
      throw err;
    }
    const other = await failover(url);
    if (!other) throw err;
    data = await rawBridge(other, method, path, body, Math.min(timeout, 15000), noKey);
  }
  if (!noKey) {
    maintain();
  }
  return data;
}

/** Fast parallel liveness check across current + known alternates before non-idempotent writes (<= 1.5s total). */
async function probeBridge(url) {
  const winner = await probeAnyBridge([url].concat(altUrls(url)), BRIDGE_PROBE_TIMEOUT_MS);
  if (winner) {
    if (winner !== url) set("bridgeUrl", winner);
    return true;
  }
  return false;
}

function applyRefresh(r) {
  if (!r) return;
  if (r.bridgeUrls && r.bridgeUrls.length) set("bridgeUrls", JSON.stringify(r.bridgeUrls));
  if (r.t3Url) set("t3Url", r.t3Url);
  if (r.t3Token) {
    set("t3Token", r.t3Token);
    set("t3TokenExpiresAt", r.t3TokenExpiresAt || "");
    set("t3TokenBad", "");
  }
}

let lastMaintain = 0;
/**
 * Keeps pairing alive without the user: while the bridge is reachable, refresh
 * its addresses and the T3 Connect URL, and renew the phone's T3 token a week
 * before it expires (or right away if T3 rejected it).
 */
function maintain() {
  if (Date.now() - lastMaintain < 10 * 60 * 1000) return;
  lastMaintain = Date.now();
  const expires = Date.parse(get("t3TokenExpiresAt") || "") || 0;
  const renewToken = !get("t3Token") || get("t3TokenBad") === "1" || expires - Date.now() < 7 * 24 * 3600 * 1000;
  const { url } = bridgeCfg();
  rawBridge(url, "POST", "/api/phone/refresh", { renewToken }, 20000, false)
    .then(applyRefresh)
    .catch(() => {
      lastMaintain = 0; // try again on the next successful call
    });
}

let pairingPromise = null;

/** Redeems a pairing code typed into the settings page (deduplicated). */
function pair() {
  if (pairingPromise) return pairingPromise;
  const code = get("pairCode").replace(/\D/g, "");
  if (!code || !bridgeCfg().url) return Promise.resolve(false);
  set("pairStatus", "Pairing…");
  pairingPromise = bridgeApi("POST", "/api/pair", { code }, { noKey: true, timeout: 20000 })
    .then((r) => {
      set("apiKey", r.apiKey);
      applyRefresh(r);
      set("pairCode", "");
      const when = new Date().toISOString().slice(0, 16).replace("T", " ");
      set("pairStatus", `Paired ${when}${r.t3Url ? " · works away from home too" : ""}`);
      setBridgeDownUntil(0);
      return true;
    })
    .catch((err) => {
      set("pairStatus", `Pairing failed: ${err.network ? "can't reach the bridge URL (same Wi-Fi?)" : err.message}`);
      return false;
    })
    .finally(() => {
      pairingPromise = null;
    });
  return pairingPromise;
}

/**
 * Text features: bridge first (it adds media buttons), T3 Connect when the
 * bridge is unreachable or not set up.
 */
async function route(viaBridge, viaDirect, { idempotent = true } = {}) {
  applyBootstrap();
  if (get("pairCode")) await pair();
  const d = directCfg();
  const b = bridgeCfg();
  const hasBridge = Boolean(b.url && b.key);
  const tokenKnownBad = get("t3TokenBad") === "1";
  // Only honor bridge cooldown when T3 Connect fallback exists; bridge-only users must always be able to retry immediately.
  let bridgeUsable = hasBridge && (!d || Date.now() >= getBridgeDownUntil() || (!idempotent && tokenKnownBad));
  // Before any non-idempotent write when T3 Connect is available, always verify bridge reachability
  // with a fast parallel 1.5s GET / (~15ms on LAN) so Wi-Fi drops fail over cleanly instead of timing out at 20s.
  if (bridgeUsable && !idempotent && d) {
    const alive = await probeBridge(b.url);
    if (!alive) {
      setBridgeDownUntil(Date.now() + BRIDGE_RETRY_MS);
      bridgeUsable = false;
    } else {
      setBridgeDownUntil(0);
    }
  }
  let bridgeAttempted = false;
  if (bridgeUsable) {
    bridgeAttempted = true;
    try {
      const res = await viaBridge(Boolean(idempotent && d));
      setBridgeDownUntil(0);
      return res;
    } catch (err) {
      if (err.network && d) setBridgeDownUntil(Date.now() + BRIDGE_RETRY_MS);
      // Never replay a non-idempotent write via T3 Connect after a bridge network/timeout error.
      if (!err.network || !d || !idempotent) {
        if (!idempotent && !err.beforeSend && (err.network || err.serverError)) err.uncertain = true;
        throw err;
      }
    }
  }
  if (d) {
    try {
      return await viaDirect(d);
    } catch (err) {
      if (err.auth) set("t3TokenBad", "1"); // renewed next time the bridge is reachable
      // If direct failed BEFORE executing (401 auth or handshake beforeSend), probe the PC bridge
      // and fall back to it whenever reachable (even if a prior read had just triggered bridge cooldown).
      if (hasBridge && (err.auth || (!bridgeAttempted && err.beforeSend))) {
        const alive = await probeBridge(b.url);
        if (alive) {
          setBridgeDownUntil(0);
          return await viaBridge(false);
        }
      }
      if (!idempotent && !err.beforeSend && (err.network || err.serverError)) err.uncertain = true;
      throw err;
    }
  }
  if (b.url && b.key) throw new Error("Can't reach the PC bridge (are you on the same Wi-Fi?)");
  throw new Error("Not paired: open the Zepp app → T3 Chat settings, enter the bridge URL and pairing code.");
}

/** Bridge-only features (media rendering, Remote T3). */
async function bridgeOnly(fn) {
  applyBootstrap();
  if (get("pairCode")) await pair();
  try {
    return await fn();
  } catch (err) {
    if (err.timedOut) throw err;
    if (err.network) throw Object.assign(new Error("Needs the PC bridge (home Wi-Fi or Tailscale)."), { network: true, uncertain: Boolean(err.uncertain) });
    if (err.unpaired) throw new Error("Not paired yet: see the T3 Chat settings in the Zepp app.");
    throw err;
  }
}

function download(url, filePath, headers) {
  return new Promise((resolve, reject) => {
    const task = network.downloader.downloadFile({ url, timeout: 60000, headers, filePath });
    task.onSuccess = (e) => {
      if (e.statusCode && e.statusCode >= 400) reject(new Error(`Download failed (${e.statusCode})`));
      else resolve(e.filePath || e.tempFilePath || filePath);
    };
    task.onFail = (e) => reject(Object.assign(new Error((e && e.message) || "Download failed"), { network: true }));
  });
}

const q = (s) => encodeURIComponent(s);

AppSideService(
  BaseSideService({
    onInit() {
      applyBootstrap();
    },

    onSettingsChange({ key, newValue }) {
      if (key === "bridgeUrl") setBridgeDownUntil(0);
      if ((key === "pairCode" || key === "bridgeUrl") && newValue && get("pairCode") && bridgeCfg().url) pair();
    },

    /** Downloads a rendered page, converts it for the watch and queues it over Bluetooth. */
    async sendPage({ key, index }) {
      const { url, key: apiKey } = bridgeCfg();
      const name = `t3b_${key}_${index}`;
      const raw = await download(`${url}/api/render/${key}/${index}.png`, `data://download/${name}_raw.png`, { "x-api-key": apiKey });
      const converted = await image.convert({ filePath: raw, targetFilePath: `data://download/${name}.png` });
      const target = (converted && converted.targetFilePath) || `data://download/${name}.png`;
      this.sendFile(target, { key: String(key), index: String(index), name });
      return { queued: true, name };
    },

    /** Runs a remote-view action, then pushes the new screenshot unless skipped or already on the watch. */
    async remote(path, body, have, noImage, timeout) {
      const isGet = body === undefined;
      const ms = timeout || (isGet ? 12000 : 20000);
      const frame = await bridgeApi(isGet ? "GET" : "POST", path, body, { timeout: ms, idempotent: isGet });
      if (!noImage && frame && frame.key && frame.key !== have) await this.sendPage({ key: frame.key, index: 0 });
      return frame;
    },

    onRequest(req, res) {
      const p = req.params || {};
      const reply = (promise) =>
        promise.then(
          (data) => res(null, data),
          (err) => res({
            message: (err && err.message) || String(err),
            timedOut: Boolean(err && err.timedOut),
            uncertain: Boolean(err && err.uncertain),
            beforeSend: Boolean(err && err.beforeSend),
          }),
        );
      switch (req.method) {
        case "config.get": {
          const b = bridgeCfg();
          const quick = get("quickReplies").split(/\||\n/).map((s) => s.trim()).filter(Boolean);
          return res(null, { configured: Boolean((b.url && b.key) || directCfg()), url: b.url, direct: Boolean(directCfg()), quickReplies: quick });
        }
        case "projects.list": {
          const qs = `?offset=${p.offset || 0}&limit=${p.limit || 60}`;
          return reply(route((fast) => bridgeApi("GET", `/api/projects${qs}`, undefined, fast ? { timeout: BRIDGE_FAST_READ_MS } : undefined), (d) => direct.listProjects(d, p)));
        }
        case "usage.get":
          return reply((async () => {
            applyBootstrap();
            if (get("pairCode")) await pair();
            const b = bridgeCfg();
            const readCache = (staleReason) => {
              const rawCache = get("lastUsageCache");
              if (!rawCache) return null;
              try {
                const parsed = JSON.parse(rawCache);
                return parsed && parsed.data
                  ? Object.assign({}, parsed.data, { cached: true, cachedAt: parsed.at || Date.now(), staleReason: staleReason || "" })
                  : null;
              } catch (e) {
                return null;
              }
            };
            if (!b.url || !b.key) {
              const cached = readCache("Not paired");
              if (cached) return cached;
              throw new Error("Not paired yet: see the T3 Chat settings in the Zepp app.");
            }
            // Fast 1.5s probe distinguishes "PC bridge unreachable" from "PC bridge alive but T3 usage is slow".
            const alive = await probeBridge(b.url);
            if (!alive) {
              if (directCfg()) setBridgeDownUntil(Date.now() + BRIDGE_RETRY_MS);
              const cached = readCache("PC off");
              if (cached) return cached;
              throw new Error("Live usage limits need the PC bridge (home Wi-Fi or Tailscale).");
            }
            setBridgeDownUntil(0);
            try {
              // Generous 20s timeout covers cold session re-pair + WS snapshot without falsely marking the bridge down.
              const data = await bridgeApi("GET", "/api/usage", undefined, { timeout: 20000 });
              set("lastUsageCache", JSON.stringify({ data, at: Date.now() }));
              return data;
            } catch (err) {
              // Bridge answered our probe seconds ago; keep showing last saved snapshot if T3 is closed, slow, or key changed.
              const reason = (err.network || err.timedOut) ? "Slow refresh" : err.status === 401 ? "Re-pair bridge" : "T3 unavailable";
              const cached = readCache(reason);
              if (cached) return cached;
              throw err;
            }
          })());
        case "threads.list":
          return reply(route(
            (fast) => bridgeApi("GET", `/api/threads?limit=${p.limit || 20}${p.cursor ? `&cursor=${q(p.cursor)}` : ""}${p.projectId ? `&projectId=${q(p.projectId)}` : ""}`, undefined, fast ? { timeout: BRIDGE_FAST_READ_MS } : undefined),
            (d) => direct.listThreads(d, p),
          ));
        case "thread.get": {
          const bp = p.beforePosition != null ? `&beforePosition=${q(p.beforePosition)}` : "";
          return reply(route(
            (fast) => bridgeApi("GET", `/api/threads/${q(p.id)}?limit=${p.limit || 6}${bp}`, undefined, fast ? { timeout: BRIDGE_FAST_READ_MS } : undefined),
            (d) => direct.getThread(d, p.id, p.limit, p.beforePosition),
          ));
        }
        case "thread.status":
          return reply(route((fast) => bridgeApi("GET", `/api/threads/${q(p.id)}/status`, undefined, fast ? { timeout: BRIDGE_FAST_READ_MS } : undefined), (d) => direct.getThreadStatus(d, p.id)));
        case "thread.send":
          return reply(route(
            () => bridgeApi("POST", `/api/threads/${q(p.id)}/messages`, { text: p.text, mode: p.mode || "auto" }, { timeout: 20000, idempotent: false }),
            (d) => direct.send(d, p.id, p.text, p.mode),
            { idempotent: false },
          ));
        case "thread.answer":
          return reply(route(
            () => bridgeApi("POST", `/api/threads/${q(p.id)}/answers`, { requestId: p.requestId, answers: p.answers }, { timeout: 20000, idempotent: false }),
            (d) => direct.answer(d, p.id, p.requestId, p.answers),
            { idempotent: false },
          ));
        case "thread.stop":
          return reply(route(
            () => bridgeApi("POST", `/api/threads/${q(p.id)}/stop`, { runId: p.runId || undefined }, { timeout: 15000, idempotent: false }),
            (d) => direct.stop(d, p.id, p.runId),
            { idempotent: false },
          ));
        case "thread.launch":
          return reply(route(
            () => bridgeApi("POST", "/api/threads", { projectId: p.projectId, text: p.text, clientRequestId: p.clientRequestId }, { timeout: 30000, idempotent: false }),
            (d) => direct.launch(d, p.projectId, p.text, p.clientRequestId),
            { idempotent: false },
          ));
        case "thread.activity": {
          const bp = p.beforePosition != null ? `&beforePosition=${q(p.beforePosition)}` : "";
          return reply(route(
            (fast) => bridgeApi("GET", `/api/threads/${q(p.id)}/activity?limit=${p.limit || 25}${bp}`, undefined, fast ? { timeout: BRIDGE_FAST_READ_MS } : undefined),
            (d) => direct.getActivity(d, p.id, { limit: p.limit, beforePosition: p.beforePosition }),
          ));
        }
        case "media.info":
          return reply(bridgeOnly(() => bridgeApi("GET", `/api/media/${p.id}${p.query ? `?${p.query}` : ""}`, undefined, { timeout: 60000 })));
        case "media.page":
          return reply(bridgeOnly(() => this.sendPage(p)));
        case "remote.open":
          return reply(bridgeOnly(() => this.remote("/api/remote/open", { threadId: p.threadId, zoom: p.zoom, deadlineMs: 26000 }, p.have, false, 30000)));
        case "remote.frame":
          return reply(bridgeOnly(() => this.remote("/api/remote/frame", undefined, p.have, false, 12000)));
        case "remote.tap":
          return reply(bridgeOnly(() => this.remote("/api/remote/tap", { x: p.x, y: p.y, w: p.w, h: p.h, expectedKey: p.expectedKey, deadlineMs: 12000 }, p.have, false, 15000)));
        case "remote.scroll":
          return reply(bridgeOnly(() => this.remote("/api/remote/scroll", { dy: p.dy, deadlineMs: 12000 }, p.have, false, 15000)));
        case "remote.type":
          return reply(bridgeOnly(() => this.remote("/api/remote/type", { text: p.text, submit: Boolean(p.submit), noImage: Boolean(p.noImage), deadlineMs: 16000 }, p.have, Boolean(p.noImage), 20000)));
        case "remote.key":
          return reply(bridgeOnly(() => this.remote("/api/remote/key", { key: p.key, deadlineMs: 12000 }, p.have, false, 15000)));
        default:
          return res({ message: `Unknown method ${req.method}` });
      }
    },
  }),
);
