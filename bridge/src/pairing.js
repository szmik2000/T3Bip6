// Phone pairing: the bridge shows a 6-digit code; the phone sends it once and
// receives the bridge API key plus its own T3 token and T3 Connect address,
// so text features keep working away from home without the bridge.
import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { config } from "./config.js";
import { issueMcpToken } from "./t3.js";

const CODE_TTL_MS = 15 * 60 * 1000;
let current = null; // { code, expiresAt }
const attempts = []; // timestamps of failed attempts

export function pairingCode() {
  if (!current || current.expiresAt < Date.now()) {
    current = { code: String(randomInt(0, 1_000_000)).padStart(6, "0"), expiresAt: Date.now() + CODE_TTL_MS };
  }
  return current;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? "" : stdout));
  });
}

/**
 * T3 Connect runs a cloudflared tunnel for the T3 server. Its metrics server
 * (random localhost port) reports the public hostname in /config.
 */
export async function t3ConnectUrl() {
  if (process.platform !== "win32") return null; // TODO: lsof-based lookup on macOS/Linux
  const tasks = await run("tasklist", ["/FI", "IMAGENAME eq cloudflared.exe", "/FO", "CSV", "/NH"]);
  const pids = [...tasks.matchAll(/"cloudflared\.exe","(\d+)"/g)].map((m) => m[1]);
  if (!pids.length) return null;
  const netstat = await run("netstat", ["-ano", "-p", "TCP"]);
  const ports = netstat
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/))
    .filter((c) => c[3] === "LISTENING" && pids.includes(c[4]) && c[1].startsWith("127.0.0.1:"))
    .map((c) => c[1].split(":")[1]);
  for (const port of ports) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/config`, { signal: AbortSignal.timeout(2000) });
      const cfg = await res.json();
      const rule = (cfg.config?.ingress || []).find((r) => r.hostname && /127\.0\.0\.1:|localhost:/.test(r.service || ""));
      if (rule) return `https://${rule.hostname}`;
    } catch {
      // not the metrics port
    }
  }
  return null;
}

/** Exchanges a pairing code. Throws {status} errors for bad codes / too many tries. */
export async function redeem(code) {
  const now = Date.now();
  while (attempts.length && attempts[0] < now - 60_000) attempts.shift();
  if (attempts.length >= 5) throw Object.assign(new Error("Too many attempts, wait a minute."), { status: 429 });
  const live = pairingCode();
  if (String(code || "").trim() !== live.code) {
    attempts.push(now);
    throw Object.assign(new Error("Wrong or expired pairing code."), { status: 403 });
  }
  current = null; // one use
  const [t3Url, token] = await Promise.all([
    t3ConnectUrl().catch(() => null),
    issueMcpToken({ clientName: "T3Bip6 phone (Zepp side service)" }).catch(() => null),
  ]);
  return {
    apiKey: config.apiKey,
    t3Url,
    t3Token: t3Url && token ? token.accessToken : null,
    t3TokenExpiresAt: t3Url && token ? token.expiresAt : null,
  };
}
