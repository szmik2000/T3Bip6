// HTTP API for the watch's side service (runs inside the Zepp phone app).
// Every /api route needs the key from bridge/.data/config.json, sent as the
// `x-api-key` header (or ?key= for quick browser checks).
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { config } from "./config.js";
import { answerQuestion, getActivity, getMedia, getThread, launchThread, listProjects, listThreads, sendMessage, stopThread } from "./threads.js";
import { remoteFrame, remoteKey, remoteOpen, remoteScroll, remoteTap, remoteType } from "./remote.js";
import { readPage, renderMedia } from "./media.js";
import { callTool } from "./t3.js";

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
  ["GET", /^\/api\/projects$/, async () => listProjects()],
  ["GET", /^\/api\/threads$/, async ({ url }) =>
    listThreads({
      limit: clamp(url.searchParams.get("limit"), 1, 50, 20),
      cursor: clamp(url.searchParams.get("cursor"), 0, 1e6, 0),
      projectId: url.searchParams.get("projectId") || undefined,
    })],
  ["POST", /^\/api\/threads$/, async ({ req }) => {
    const body = await readBody(req);
    return launchThread({ projectId: body.projectId || undefined, text: body.text });
  }],
  ["GET", /^\/api\/threads\/([^/]+)\/activity$/, async ({ url, m }) =>
    getActivity(decodeURIComponent(m[1]), { limit: clamp(url.searchParams.get("limit"), 1, 60, 25) })],
  ["POST", /^\/api\/threads\/([^/]+)\/stop$/, async ({ m }) => stopThread(decodeURIComponent(m[1]))],
  ["POST", /^\/api\/remote\/open$/, async ({ req }) => remoteOpen(await readBody(req))],
  ["GET", /^\/api\/remote\/frame$/, async () => remoteFrame()],
  ["POST", /^\/api\/remote\/tap$/, async ({ req }) => remoteTap(await readBody(req))],
  ["POST", /^\/api\/remote\/scroll$/, async ({ req }) => remoteScroll(await readBody(req))],
  ["POST", /^\/api\/remote\/type$/, async ({ req }) => remoteType(await readBody(req))],
  ["POST", /^\/api\/remote\/key$/, async ({ req }) => remoteKey(await readBody(req))],
  ["GET", /^\/api\/threads\/([^/]+)$/, async ({ url, m }) =>
    getThread(decodeURIComponent(m[1]), { limit: clamp(url.searchParams.get("limit"), 1, 30, 8) })],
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
  ["GET", /^\/api\/render\/([a-f0-9]{16})\/(\d+)\.png$/, async ({ m }) => {
    const png = readPage(m[1], m[2]);
    if (!png) throw Object.assign(new Error("page not rendered"), { status: 404 });
    return png;
  }],
];

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && value !== null && value !== "" ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://bridge");
  const started = Date.now();
  if (url.pathname === "/") return send(res, 200, { name: "T3Bip6 bridge", ok: true });
  if (!authorised(req, url)) return send(res, 401, { error: "bad or missing api key" });
  const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
  if (!route) return send(res, 404, { error: "not found" });
  try {
    const result = await route[2]({ req, url, m: url.pathname.match(route[1]) });
    send(res, 200, result);
  } catch (err) {
    console.error(`[${req.method} ${url.pathname}]`, err.message);
    send(res, err.status || 502, { error: err.message });
  } finally {
    console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
  }
});

server.listen(config.port, config.host, () => {
  const addrs = Object.values(networkInterfaces()).flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => `  http://${a.address}:${config.port}`);
  console.log(`T3Bip6 bridge listening on port ${config.port}. Reachable at:\n${addrs.join("\n")}`);
  console.log(`API key: ${config.apiKey}`);
});
