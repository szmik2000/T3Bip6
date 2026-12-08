// Reads live provider usage limits from the local T3 Code server's WebSocket config stream.
// Uses the bridge's existing T3 web session cookie (fast <100ms, no Chrome launch needed).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, readJson } from "./config.js";
import { refreshRemoteSession } from "./remote.js";
import { serverOrigin } from "./t3.js";

const REMOTE_STATE_PATH = join(DATA_DIR, "remote-state.json");
const WS_TIMEOUT_MS = 6000;

let inflight = null;

function readSavedCookie(origin) {
  const port = new URL(origin).port;
  const name = `t3_session_${port}`;
  const nowSec = Date.now() / 1000;

  if (existsSync(REMOTE_STATE_PATH)) {
    const state = readJson(REMOTE_STATE_PATH, null);
    const c = (state?.cookies || []).find((x) => x.name === name && x.value && (x.expires === -1 || x.expires > nowSec + 60));
    if (c) return `${c.name}=${c.value}`;
  }
  return null;
}

/** Verifies T3 is reachable and whether the saved cookie is still authenticated on the server. */
async function checkSessionCookie(origin, cookieHeader) {
  let res;
  try {
    res = await fetch(`${origin}/api/auth/session`, {
      headers: cookieHeader ? { Cookie: cookieHeader } : {},
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Distinguish server-down (ECONNREFUSED) from auth failure so we never spawn Chrome while T3 is closed.
    throw new Error("T3 Code server is not running. Open T3 Code first.");
  }
  if (res.status === 401 || res.status === 403) return false;
  if (!res.ok) throw new Error(`T3 server error (${res.status})`);
  const data = await res.json().catch(() => null);
  if (!data || typeof data.authenticated !== "boolean") {
    throw new Error("Unexpected T3 session response");
  }
  return data.authenticated;
}

async function mintSessionCookie(origin) {
  // Force a fresh /pair sign-in (clears any revoked cookie) and saves remote-state.json cleanly.
  await refreshRemoteSession();
  const cookie = readSavedCookie(origin);
  if (!cookie) throw new Error("Could not sign in to T3 for usage limits.");
  return cookie;
}

function fetchProvidersViaWs(origin, cookieHeader) {
  return new Promise((resolve, reject) => {
    const wsOrigin = origin.replace(/^http/, "ws");
    const ws = new WebSocket(`${wsOrigin}/ws?clientSurface=web&orchestrationProtocol=2`, {
      headers: { Cookie: cookieHeader },
    });
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error("T3 usage query timed out")), WS_TIMEOUT_MS);

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({
        _tag: "Request",
        id: "0",
        tag: "subscribeServerConfig",
        payload: { providerCatalogsOnDemand: true, sparseSettings: true, keybindingsOverridesOnly: true },
        headers: [],
      }));
    });

    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data).replace(/^\u001e/, ""));
        if (msg._tag === "Chunk" && String(msg.requestId) === "0") {
          for (const v of msg.values || []) {
            const providers = v?.config?.providers;
            if (Array.isArray(providers)) {
              finish(null, providers);
              return;
            }
          }
        }
      } catch {
        // ignore non-JSON or partial frames
      }
    });

    ws.addEventListener("error", () => finish(new Error("Could not connect to T3 usage stream")));
    ws.addEventListener("close", (e) => {
      if (!done) {
        const isAuth = e.code === 1008 || e.code === 4401 || e.code === 4403;
        finish(Object.assign(new Error(`T3 usage stream closed (${e.code})`), { auth: isAuth }));
      }
    });
  });
}

function shortWindowLabel(label, kind) {
  let s = String(label || kind || "Quota").trim();
  s = s
    .replace(/Gemini Models\s*·\s*/i, "Gemini · ")
    .replace(/Claude and GPT models\s*·\s*/i, "Claude/GPT · ")
    .replace(/\b5-hour\b/i, "5h")
    .replace(/\bWeekly\b/i, "Week");
  return s;
}

function shapeUsage(rawProviders) {
  const providers = [];
  const other = [];
  let latestCheck = "";

  for (const p of rawProviders || []) {
    if (!p || !p.enabled) continue;
    const name = String(p.displayName || p.instanceId || "Provider").trim();
    const limits = p.usageLimits;
    if (limits?.checkedAt && limits.checkedAt > latestCheck) latestCheck = limits.checkedAt;
    const rawWindows = Array.isArray(limits?.windows) ? limits.windows : [];

    if (rawWindows.length) {
      const windows = rawWindows.map((w) => {
        const used = Math.max(0, Math.min(100, Math.round(Number(w.usedPercent) || 0)));
        const left = Math.max(0, Math.min(100, 100 - used));
        return {
          id: String(w.id || w.kind || w.label || ""),
          label: shortWindowLabel(w.label, w.kind),
          used,
          left,
          resetsAt: w.resetsAt || "",
        };
      });
      const minLeft = windows.reduce((m, w) => Math.min(m, w.left), 100);
      providers.push({
        id: String(p.instanceId || name),
        name,
        driver: String(p.driver || ""),
        status: String(p.status || "ready"),
        checkedAt: limits.checkedAt || "",
        resetCredits: Number(limits.resetCredits?.availableCount) || 0,
        minLeft,
        windows,
      });
    } else if (p.auth?.status === "unauthenticated") {
      other.push({ id: String(p.instanceId || name), name, note: "Not signed in" });
    } else if (limits?.unavailable?.reason === "unsupported") {
      other.push({ id: String(p.instanceId || name), name, note: "No quota API" });
    } else if (p.status === "error" || p.status === "warning") {
      other.push({ id: String(p.instanceId || name), name, note: String(p.status) });
    }
  }

  // Put providers with the tightest remaining quota first so low limits stand out immediately.
  providers.sort((a, b) => a.minLeft - b.minLeft || a.name.localeCompare(b.name));
  return {
    checkedAt: latestCheck || new Date().toISOString(),
    providers,
    other,
  };
}

export function getUsageLimits() {
  if (typeof WebSocket !== "function") {
    return Promise.reject(new Error("Node 22+ is required for live usage limits."));
  }
  if (!inflight) {
    inflight = (async () => {
      const origin = serverOrigin();
      let cookie = readSavedCookie(origin);
      // Verify server reachability and cookie validity BEFORE opening WS or spawning Chrome.
      const valid = await checkSessionCookie(origin, cookie);
      if (!valid) cookie = await mintSessionCookie(origin);
      try {
        const raw = await fetchProvidersViaWs(origin, cookie);
        return shapeUsage(raw);
      } catch (err) {
        if (!err.auth) throw err;
        // Cookie rotated mid-flight: verify server is still up, force a fresh /pair sign-in, and retry once.
        await checkSessionCookie(origin, null);
        cookie = await mintSessionCookie(origin);
        const raw = await fetchProvidersViaWs(origin, cookie);
        return shapeUsage(raw);
      }
    })().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}
