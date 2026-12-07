// Side service: runs inside the Zepp app on the phone. It is the watch's only
// route to the network.
//   - PC bridge (home Wi-Fi / Tailscale): everything, incl. media + Remote T3
//   - T3 Connect (anywhere): text features straight to T3, no bridge needed
// Pairing: enter the bridge URL + 6-digit code in the settings page once.
import { BaseSideService, settingsLib } from "@zeppos/zml/base-side";
import * as direct from "./shape.js";

const BRIDGE_TIMEOUT_MS = 7000;
const BRIDGE_RETRY_MS = 60000;
let bridgeDownUntil = 0;

const get = (k) => String(settingsLib.getItem(k) || "").trim();
const set = (k, v) => settingsLib.setItem(k, v == null ? "" : String(v));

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
    const t = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { network: true })), ms);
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
  if (res.status >= 400) throw new Error((data && data.error) || `Bridge error ${res.status}`);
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

/** If the saved address stopped answering (new IP, other network), find one that does. */
async function failover(current) {
  for (const u of altUrls(current)) {
    try {
      const hello = await rawBridge(u, "GET", "/", undefined, 3000, true);
      if (hello && hello.name === "T3Bip6 bridge") {
        set("bridgeUrl", u);
        return u;
      }
    } catch (e) {
      // try the next one
    }
  }
  return null;
}

async function bridgeApi(method, path, body, { timeout = BRIDGE_TIMEOUT_MS, noKey = false } = {}) {
  const { url, key } = bridgeCfg();
  if (!url || (!key && !noKey)) throw Object.assign(new Error("Bridge not paired"), { unpaired: true });
  let data;
  try {
    data = await rawBridge(url, method, path, body, timeout, noKey);
  } catch (err) {
    if (!err.network) throw err;
    const other = await failover(url);
    if (!other) throw err;
    data = await rawBridge(other, method, path, body, timeout, noKey);
  }
  if (!noKey) maintain();
  return data;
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

/** Redeems a pairing code typed into the settings page. */
async function pair() {
  const code = get("pairCode").replace(/\D/g, "");
  if (!code) return false;
  set("pairStatus", "Pairing…");
  try {
    const r = await bridgeApi("POST", "/api/pair", { code }, { noKey: true, timeout: 20000 });
    set("apiKey", r.apiKey);
    applyRefresh(r);
    set("pairCode", "");
    const when = new Date().toISOString().slice(0, 16).replace("T", " ");
    set("pairStatus", `Paired ${when}${r.t3Url ? " · works away from home too" : ""}`);
    bridgeDownUntil = 0;
    return true;
  } catch (err) {
    set("pairStatus", `Pairing failed: ${err.network ? "can't reach the bridge URL (same Wi-Fi?)" : err.message}`);
    return false;
  }
}

/**
 * Text features: bridge first (it adds media buttons), T3 Connect when the
 * bridge is unreachable or not set up.
 */
async function route(viaBridge, viaDirect) {
  if (get("pairCode")) await pair();
  const d = directCfg();
  const b = bridgeCfg();
  const bridgeUsable = b.url && b.key && Date.now() >= bridgeDownUntil;
  if (bridgeUsable) {
    try {
      return await viaBridge();
    } catch (err) {
      if (!err.network || !d) throw err;
      bridgeDownUntil = Date.now() + BRIDGE_RETRY_MS;
    }
  }
  if (d) {
    try {
      return await viaDirect(d);
    } catch (err) {
      if (err.auth) set("t3TokenBad", "1"); // renewed next time the bridge is reachable
      throw err;
    }
  }
  if (b.url && b.key) throw new Error("Can't reach the PC bridge (are you on the same Wi-Fi?)");
  throw new Error("Not paired: open the Zepp app → T3 Chat settings, enter the bridge URL and pairing code.");
}

/** Bridge-only features (media rendering, Remote T3). */
async function bridgeOnly(fn) {
  if (get("pairCode")) await pair();
  try {
    return await fn();
  } catch (err) {
    if (err.network) throw new Error("Needs the PC bridge (home Wi-Fi or Tailscale).");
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
    onInit() {},
    onRun() {},
    onDestroy() {},

    onSettingsChange({ key, newValue }) {
      if (key === "pairCode" && newValue) pair();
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

    /** Runs a remote-view action, then pushes the new screenshot unless the watch already has it. */
    async remote(path, body, have) {
      const frame = await bridgeApi(body === undefined ? "GET" : "POST", path, body, { timeout: 45000 });
      if (frame && frame.key && frame.key !== have) await this.sendPage({ key: frame.key, index: 0 });
      return frame;
    },

    onRequest(req, res) {
      const p = req.params || {};
      const reply = (promise) =>
        promise.then(
          (data) => res(null, data),
          (err) => res({ message: (err && err.message) || String(err) }),
        );
      switch (req.method) {
        case "config.get": {
          const b = bridgeCfg();
          const quick = get("quickReplies").split(/\||\n/).map((s) => s.trim()).filter(Boolean);
          return res(null, { configured: Boolean((b.url && b.key) || directCfg()), url: b.url, direct: Boolean(directCfg()), quickReplies: quick });
        }
        case "projects.list":
          return reply(route(() => bridgeApi("GET", "/api/projects"), (d) => direct.listProjects(d)));
        case "threads.list":
          return reply(route(
            () => bridgeApi("GET", `/api/threads?limit=${p.limit || 20}${p.projectId ? `&projectId=${q(p.projectId)}` : ""}`),
            (d) => direct.listThreads(d, p),
          ));
        case "thread.get":
          return reply(route(() => bridgeApi("GET", `/api/threads/${q(p.id)}?limit=${p.limit || 6}`), (d) => direct.getThread(d, p.id, p.limit)));
        case "thread.send":
          return reply(route(
            () => bridgeApi("POST", `/api/threads/${q(p.id)}/messages`, { text: p.text, mode: p.mode || "auto" }),
            (d) => direct.send(d, p.id, p.text, p.mode),
          ));
        case "thread.answer":
          return reply(route(
            () => bridgeApi("POST", `/api/threads/${q(p.id)}/answers`, { requestId: p.requestId, answers: p.answers }),
            (d) => direct.answer(d, p.id, p.requestId, p.answers),
          ));
        case "thread.stop":
          return reply(route(() => bridgeApi("POST", `/api/threads/${q(p.id)}/stop`, {}), (d) => direct.stop(d, p.id)));
        case "thread.launch":
          return reply(route(
            () => bridgeApi("POST", "/api/threads", { projectId: p.projectId, text: p.text }, { timeout: 30000 }),
            (d) => direct.launch(d, p.projectId, p.text),
          ));
        case "thread.activity":
          return reply(route(() => bridgeApi("GET", `/api/threads/${q(p.id)}/activity?limit=${p.limit || 25}`), (d) => direct.getActivity(d, p.id, p.limit)));
        case "media.info":
          return reply(bridgeOnly(() => bridgeApi("GET", `/api/media/${p.id}${p.query ? `?${p.query}` : ""}`, undefined, { timeout: 60000 })));
        case "media.page":
          return reply(bridgeOnly(() => this.sendPage(p)));
        case "remote.open":
          return reply(bridgeOnly(() => this.remote("/api/remote/open", { threadId: p.threadId, zoom: p.zoom }, p.have)));
        case "remote.frame":
          return reply(bridgeOnly(() => this.remote("/api/remote/frame", undefined, p.have)));
        case "remote.tap":
          return reply(bridgeOnly(() => this.remote("/api/remote/tap", { x: p.x, y: p.y, w: p.w, h: p.h }, p.have)));
        case "remote.scroll":
          return reply(bridgeOnly(() => this.remote("/api/remote/scroll", { dy: p.dy }, p.have)));
        case "remote.type":
          return reply(bridgeOnly(() => this.remote("/api/remote/type", { text: p.text, submit: Boolean(p.submit) }, p.have)));
        case "remote.key":
          return reply(bridgeOnly(() => this.remote("/api/remote/key", { key: p.key }, p.have)));
        default:
          return res({ message: `Unknown method ${req.method}` });
      }
    },
  }),
);
