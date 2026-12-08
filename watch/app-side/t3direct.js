// Talks to T3 directly through its T3 Connect address (the same public URL the
// T3 phone app uses), via T3's MCP endpoint. Used for text features whenever
// the PC bridge is out of reach. Media and Remote T3 still need the bridge.

const DIRECT_TIMEOUT_MS = 15000;
let sessionId = null;
let sessionReady = false;
let sessionKey = "";
let initPromise = null;
let initKey = "";
let seq = 0;

function header(res, name) {
  const h = (res && res.headers) || {};
  if (typeof h.get === "function") return h.get(name);
  for (const k in h) if (k.toLowerCase() === name) return Array.isArray(h[k]) ? h[k][0] : h[k];
  return null;
}

function parseBody(body) {
  if (body && typeof body === "object") {
    // Handle binary bodies if Zepp fetch returns ArrayBuffer/TypedArray instead of string/object.
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      let s = "";
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      body = s;
    } else {
      return body;
    }
  }
  const text = String(body || "").replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("Empty reply from T3");
  if (text.startsWith("{") || text.startsWith("[")) return JSON.parse(text);
  // Server-sent events: walk backwards to the last non-empty JSON data: line.
  const lines = text
    .split(/\r?\n/)
    .filter((l) => l.indexOf("data:") === 0)
    .map((l) => l.slice(5).trim())
    .filter((l) => l && l !== "[DONE]");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("{") || lines[i].startsWith("[")) return JSON.parse(lines[i]);
  }
  throw new Error("Empty reply from T3");
}

function fetchWithTimeout(req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error("T3 Connect timed out"), { network: true, timedOut: true })), DIRECT_TIMEOUT_MS);
    fetch(req).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); if (e && typeof e === "object") e.network = true; reject(e); },
    );
  });
}

async function rpc(cfg, method, params, notify, expectedKey, expectedSession) {
  const headers = {
    Authorization: `Bearer ${cfg.token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-06-18",
  };
  const usedSid = expectedSession !== undefined ? expectedSession : sessionId;
  if (usedSid) headers["Mcp-Session-Id"] = usedSid;
  const msg = { jsonrpc: "2.0", method, params };
  if (!notify) msg.id = ++seq;
  const res = await fetchWithTimeout({ url: `${cfg.url}/mcp`, method: "POST", headers, body: JSON.stringify(msg) });
  if (res.status === 401) {
    if ((!expectedKey || sessionKey === expectedKey) && (!usedSid || sessionId === usedSid)) {
      sessionId = null;
      sessionReady = false;
    }
    throw Object.assign(new Error("T3 token expired. It renews by itself next time the phone reaches the PC bridge."), { auth: true });
  }
  if (res.status === 404 && usedSid) throw Object.assign(new Error("session expired"), { session: true, usedSid });
  if (res.status >= 500) throw Object.assign(new Error(`T3 error ${res.status}`), { serverError: true, status: res.status });
  if (res.status >= 400) throw Object.assign(new Error(`T3 error ${res.status}`), { status: res.status });
  if (notify) return null;
  let data;
  try {
    data = parseBody(res.body);
  } catch (e) {
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { serverError: true });
  }
  if (data.error) throw new Error(data.error.message || "T3 error");
  if (method === "initialize" && (!expectedKey || sessionKey === expectedKey)) {
    sessionId = header(res, "mcp-session-id");
  }
  return data.result;
}

async function ensureSession(cfg) {
  const key = `${cfg.url}|${cfg.token}`;
  if (sessionKey !== key) {
    sessionId = null;
    sessionReady = false;
    initPromise = null;
    initKey = "";
    sessionKey = key;
  }
  if (sessionId && sessionReady) return;
  if (!initPromise || initKey !== key) {
    sessionReady = false;
    initKey = key;
    const p = (async () => {
      try {
        await rpc(cfg, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t3bip6-phone", version: "0.5.6" } }, false, key);
        if (sessionKey !== key) throw Object.assign(new Error("T3 credentials changed during handshake"), { beforeSend: true });
        await rpc(cfg, "notifications/initialized", {}, true, key);
        if (sessionKey !== key) throw Object.assign(new Error("T3 credentials changed during handshake"), { beforeSend: true });
        sessionReady = true;
      } catch (err) {
        if (sessionKey === key) {
          sessionId = null;
          sessionReady = false;
        }
        throw err;
      }
    })().finally(() => {
      if (initPromise === p) {
        initPromise = null;
        initKey = "";
      }
    });
    initPromise = p;
  }
  return initPromise;
}

export async function callTool(cfg, name, args) {
  const key = `${cfg.url}|${cfg.token}`;
  try {
    await ensureSession(cfg);
  } catch (err) {
    if (err && typeof err === "object") err.beforeSend = true;
    throw err;
  }
  let usedSid = sessionKey === key ? sessionId : null;
  let result;
  try {
    result = await rpc(cfg, "tools/call", { name, arguments: args || {} }, false, key, usedSid);
  } catch (err) {
    if (!err.session) throw err;
    // Never let a late 404 from an old credential replace a newer session.
    if (sessionKey !== key) throw Object.assign(new Error("T3 credentials changed"), { beforeSend: true });
    if (sessionId === usedSid) {
      sessionId = null;
      sessionReady = false;
    }
    try {
      await ensureSession(cfg);
    } catch (initErr) {
      if (initErr && typeof initErr === "object") initErr.beforeSend = true;
      throw initErr;
    }
    usedSid = sessionKey === key ? sessionId : null;
    result = await rpc(cfg, "tools/call", { name, arguments: args || {} }, false, key, usedSid);
  }
  if (result.isError) {
    const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
    throw Object.assign(new Error(text || `${name} failed`), { toolError: true });
  }
  if (result.structuredContent) return result.structuredContent;
  const text = (result.content || []).find((c) => c.type === "text");
  if (!text || !text.text) return {};
  try {
    return JSON.parse(text.text);
  } catch (e) {
    return { text: text.text };
  }
}
