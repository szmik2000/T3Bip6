// Talks to T3 directly through its T3 Connect address (the same public URL the
// T3 phone app uses), via T3's MCP endpoint. Used for text features whenever
// the PC bridge is out of reach. Media and Remote T3 still need the bridge.

let sessionId = null;
let seq = 0;

function header(res, name) {
  const h = (res && res.headers) || {};
  if (typeof h.get === "function") return h.get(name);
  for (const k in h) if (k.toLowerCase() === name) return Array.isArray(h[k]) ? h[k][0] : h[k];
  return null;
}

function parseBody(body) {
  if (body && typeof body === "object") return body;
  const text = String(body || "").trim();
  if (text.startsWith("{")) return JSON.parse(text);
  // Server-sent events: take the last data: line.
  const data = text.split(/\r?\n/).filter((l) => l.indexOf("data:") === 0).map((l) => l.slice(5).trim());
  if (!data.length) throw new Error("Empty reply from T3");
  return JSON.parse(data[data.length - 1]);
}

async function rpc(cfg, method, params, notify) {
  const headers = {
    Authorization: `Bearer ${cfg.token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-06-18",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const msg = { jsonrpc: "2.0", method, params };
  if (!notify) msg.id = ++seq;
  const res = await fetch({ url: `${cfg.url}/mcp`, method: "POST", headers, body: JSON.stringify(msg) });
  if (res.status === 401) throw Object.assign(new Error("T3 token expired. It renews by itself next time the phone reaches the PC bridge."), { auth: true });
  if (res.status === 404 && sessionId) throw Object.assign(new Error("session expired"), { session: true });
  if (res.status >= 400) throw new Error(`T3 error ${res.status}`);
  if (notify) return null;
  const data = parseBody(res.body);
  if (data.error) throw new Error(data.error.message || "T3 error");
  if (method === "initialize") sessionId = header(res, "mcp-session-id");
  return data.result;
}

async function ensureSession(cfg) {
  if (sessionId) return;
  await rpc(cfg, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t3bip6-phone", version: "0.3.0" } });
  await rpc(cfg, "notifications/initialized", {}, true);
}

export async function callTool(cfg, name, args) {
  await ensureSession(cfg);
  let result;
  try {
    result = await rpc(cfg, "tools/call", { name, arguments: args || {} });
  } catch (err) {
    if (!err.session) throw err;
    sessionId = null;
    await ensureSession(cfg);
    result = await rpc(cfg, "tools/call", { name, arguments: args || {} });
  }
  if (result.isError) {
    const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
    throw new Error(text || `${name} failed`);
  }
  if (result.structuredContent) return result.structuredContent;
  const text = (result.content || []).find((c) => c.type === "text");
  return text ? JSON.parse(text.text) : {};
}
