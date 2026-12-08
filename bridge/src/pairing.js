// Phone pairing: the bridge shows a 6-digit code; the phone sends it once and
// receives the bridge API key plus its own T3 token and T3 Connect address,
// so text features keep working away from home without the bridge.
import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { networkInterfaces } from "node:os";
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
  if (!current || current.expiresAt < now || String(code || "").trim() !== current.code) {
    attempts.push(now);
    throw Object.assign(new Error("Wrong or expired pairing code."), { status: 403 });
  }
  current = null; // one use
  return { apiKey: config.apiKey, ...(await phoneRefresh({ renewToken: true })) };
}

/** Reachable LAN addresses for this PC (skips loopback, link-local, Hyper-V/WSL switches). */
export function lanUrls() {
  const urls = new Set();
  for (const a of Object.values(networkInterfaces()).flat()) {
    if (!a || a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
    // Skip Hyper-V / WSL virtual switches; the phone can't reach those.
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) continue;
    urls.add(`http://${a.address}:${config.port}`);
  }
  return [...urls];
}

/** Every address the phone might reach this bridge at (LAN + Tailscale). */
export async function bridgeUrls() {
  const urls = new Set(lanUrls());
  const ts = (await run(process.platform === "win32" ? "C:/Program Files/Tailscale/tailscale.exe" : "tailscale", ["ip", "-4"])).trim().split(/\s+/)[0];
  if (/^100\.\d+\.\d+\.\d+$/.test(ts || "")) urls.add(`http://${ts}:${config.port}`);
  return [...urls];
}

/**
 * What the phone needs to keep working on its own: current bridge addresses,
 * the T3 Connect address, and (when asked) a fresh 30-day T3 token.
 */
export async function phoneRefresh({ renewToken = false } = {}) {
  const [urls, t3Url, token] = await Promise.all([
    bridgeUrls().catch(() => []),
    t3ConnectUrl().catch(() => null),
    renewToken ? issueMcpToken({ clientName: "T3Bip6 phone (Zepp side service)" }).catch(() => null) : null,
  ]);
  return {
    bridgeUrls: urls,
    t3Url,
    ...(token && t3Url ? { t3Token: token.accessToken, t3TokenExpiresAt: token.expiresAt } : {}),
  };
}
