// HTTP API for the watch's side service (runs inside the Zepp phone app).
// Every /api route needs the key from bridge/.data/config.json, sent as the
// `x-api-key` header (or ?key= for quick browser checks).
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { answerQuestion, getActivity, getMedia, getThread, getThreadStatus, launchThread, listProjects, listThreads, sendMessage, stopThread } from "./threads.js";
import { getUsageLimits } from "./usage.js";
import { remoteFrame, remoteKey, remoteOpen, remoteScroll, remoteTap, remoteType } from "./remote.js";
import { readPage, renderMedia } from "./media.js";
import { callTool } from "./t3.js";
import { lanUrls, phoneRefresh, pairingCode, redeem, t3ConnectUrl } from "./pairing.js";

function send(res, status, body, headers = {}) {
  const isBuffer = Buffer.isBuffer(body);
  res.writeHead(status, {
    "content-type": isBuffer ? "image/png" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(isBuffer ? body : JSON.stringify(body));
}

function authorised(req, url) {
  const given = String(req.headers["x-api-key"] || url.searchParams.get("key") || "");
  const a = Buffer.from(given);
  const b = Buffer.from(config.apiKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400 });
  }
}

const routes = [
  ["GET", /^\/api\/health$/, async () => {
    const t3 = await callTool("t3_thread_list", { allProjects: true, limit: 1 }).then(() => true, (e) => e.message);
    return { ok: true, t3, screen: config.screen };
  }],
  ["POST", /^\/api\/phone\/refresh$/, async ({ req }) => {
    const body = await readBody(req);
    return phoneRefresh({ renewToken: Boolean(body.renewToken) });
  }],
  ["GET", /^\/api\/projects$/, async ({ url }) =>
    listProjects({
      offset: clamp(url.searchParams.get("offset"), 0, 1e5, 0),
      limit: clamp(url.searchParams.get("limit"), 1, 5000, 60),
    })],
  ["GET", /^\/api\/usage$/, async () => getUsageLimits()],
  ["GET", /^\/api\/threads$/, async ({ url }) =>
    listThreads({
      limit: clamp(url.searchParams.get("limit"), 1, 200, 20),
      cursor: clamp(url.searchParams.get("cursor"), 0, 1e6, 0),
      projectId: url.searchParams.get("projectId") || undefined,
    })],
  ["POST", /^\/api\/threads$/, async ({ req }) => {
    const body = await readBody(req);
    return launchThread({ projectId: body.projectId || undefined, text: body.text, clientRequestId: body.clientRequestId || undefined });
  }],
  ["GET", /^\/api\/threads\/([^/]+)\/status$/, async ({ m }) =>
    getThreadStatus(decodeURIComponent(m[1]))],
  ["GET", /^\/api\/threads\/([^/]+)\/activity$/, async ({ url, m }) => {
    const bp = url.searchParams.get("beforePosition");
    const beforePosition = bp !== null && bp !== "" && Number.isFinite(Number(bp)) ? Math.max(0, Math.floor(Number(bp))) : null;
    return getActivity(decodeURIComponent(m[1]), { limit: clamp(url.searchParams.get("limit"), 1, 80, 25), beforePosition });
  }],
  ["POST", /^\/api\/threads\/([^/]+)\/stop$/, async ({ req, m }) => {
    const body = await readBody(req);
    return stopThread(decodeURIComponent(m[1]), body.runId || undefined);
  }],
  ["POST", /^\/api\/remote\/open$/, async ({ req, signal }) => remoteOpen(await readBody(req), { signal })],
  ["GET", /^\/api\/remote\/frame$/, async () => remoteFrame()],
  ["POST", /^\/api\/remote\/tap$/, async ({ req, signal }) => remoteTap(await readBody(req), { signal })],
  ["POST", /^\/api\/remote\/scroll$/, async ({ req, signal }) => remoteScroll(await readBody(req), { signal })],
  ["POST", /^\/api\/remote\/type$/, async ({ req, signal }) => remoteType(await readBody(req), { signal })],
  ["POST", /^\/api\/remote\/key$/, async ({ req, signal }) => remoteKey(await readBody(req), { signal })],
  ["GET", /^\/api\/threads\/([^/]+)$/, async ({ url, m }) => {
    const bp = url.searchParams.get("beforePosition");
    const beforePosition = bp !== null && bp !== "" && Number.isFinite(Number(bp)) ? Math.max(0, Math.floor(Number(bp))) : null;
    return getThread(decodeURIComponent(m[1]), { limit: clamp(url.searchParams.get("limit"), 1, 100, 8), beforePosition });
  }],
  ["POST", /^\/api\/threads\/([^/]+)\/messages$/, async ({ req, m }) => {
    const body = await readBody(req);
    return sendMessage(decodeURIComponent(m[1]), body.text, ["auto", "queue", "steer", "restart"].includes(body.mode) ? body.mode : "auto");
  }],
  ["POST", /^\/api\/threads\/([^/]+)\/answers$/, async ({ req, m }) => {
    const body = await readBody(req);
    if (!body.requestId || typeof body.answers !== "object") throw Object.assign(new Error("requestId and answers are required"), { status: 400 });
    return answerQuestion(decodeURIComponent(m[1]), body.requestId, body.answers);
  }],
  ["GET", /^\/api\/media\/([a-f0-9]{12})$/, async ({ url, m }) => {
    const ref = getMedia(m[1]);
    if (!ref) throw Object.assign(new Error("unknown media"), { status: 404 });
    return renderMedia(ref, Object.fromEntries(url.searchParams));
  }],
  ["GET", /^\/api\/render\/((?:r[a-f0-9]{15}|[a-f0-9]{16}))\/(\d+)\.png$/, async ({ m }) => {
    const png = readPage(m[1], m[2]);
    if (!png) throw Object.assign(new Error("page not rendered"), { status: 404 });
    return png;
  }],
];

function isLoopback(req) {
  const a = req.socket.remoteAddress || "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

/** Shows the pairing code, only to a browser on this PC. */
function pairPage(req, res) {
  if (!isLoopback(req)) return send(res, 403, { error: "Open this page on the PC running the bridge." });
  const { code, expiresAt } = pairingCode();
  const mins = Math.max(1, Math.round((expiresAt - Date.now()) / 60000));
  const urls = lanUrls().map((u) => "<li><code>" + u + "</code></li>").join("");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(PAIR_HTML.replace("{{urls}}", urls).replace("{{mins}}", String(mins)).replace("{{code}}", code));
}

const PAIR_HTML = [
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>T3Bip6 pairing</title>',
  "<style>body{font-family:system-ui,sans-serif;background:#0d0d12;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}",
  "main{max-width:440px;padding:24px}h1{font-size:18px;color:#9ab}.code{font-size:64px;letter-spacing:10px;font-weight:700;color:#6cf;margin:8px 0}",
  "code{color:#fc6}li{margin:4px 0}p{color:#aab;line-height:1.5}</style>",
  "<main><h1>Pair T3 Chat</h1><p>In the Zepp app: your watch → App settings → T3 Chat.</p>",
  "<p>1. Bridge URL (phone on the same Wi‑Fi):</p><ul>{{urls}}</ul>",
  '<p>2. Pairing code (valid ~{{mins}} min, single use):</p><div class="code">{{code}}</div>',
  "<p>Reload this page for a new code after it has been used.</p></main>",
].join("");

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && value !== null && value !== "" ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://bridge");
  const started = Date.now();
  if (url.pathname === "/") return send(res, 200, { name: "T3Bip6 bridge", ok: true });
  if (url.pathname === "/pair" && req.method === "GET") return pairPage(req, res);
  if (url.pathname === "/api/pair" && req.method === "POST") {
    try {
      const body = await readBody(req);
      return send(res, 200, await redeem(body.code));
    } catch (err) {
      return send(res, err.status || 500, { error: err.message });
    }
  }
  if (!authorised(req, url)) return send(res, 401, { error: "bad or missing api key" });
  const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
  if (!route) return send(res, 404, { error: "not found" });
  const ac = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ac.abort(); });
  try {
    const result = await route[2]({ req, url, m: url.pathname.match(route[1]), signal: ac.signal });
    send(res, 200, result);
  } catch (err) {
    console.error(`[${req.method} ${url.pathname}]`, err.message);
    send(res, err.status || 502, {
      error: err.message,
      ...(err.uncertain ? { uncertain: true } : {}),
      ...(err.beforeSend ? { beforeSend: true } : {}),
    });
  } finally {
    console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
  }
});

server.listen(config.port, config.host, async () => {
  console.log(`T3Bip6 bridge listening on port ${config.port}. Reachable at:\n${lanUrls().map((u) => `  ${u}`).join("\n")}`);
  console.log(`Pairing code: ${pairingCode().code}  (fresh code any time: http://127.0.0.1:${config.port}/pair)`);
  const t3 = await t3ConnectUrl().catch(() => null);
  console.log(t3 ? `T3 Connect address (phone uses it for text when away): ${t3}` : "T3 Connect not detected; away-from-home text mode disabled.");
});
