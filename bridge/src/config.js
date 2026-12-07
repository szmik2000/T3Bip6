import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const BRIDGE_ROOT = join(here, "..");
export const DATA_DIR = join(BRIDGE_ROOT, ".data");
mkdirSync(DATA_DIR, { recursive: true });

const CONFIG_PATH = join(DATA_DIR, "config.json");

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

/** Settings saved in .data/config.json; env vars win. The API key is generated once. */
function loadConfig() {
  const saved = readJson(CONFIG_PATH, {});
  if (!saved.apiKey) {
    saved.apiKey = randomBytes(18).toString("base64url");
    writeJson(CONFIG_PATH, saved);
  }
  const t3Home = process.env.T3CODE_HOME || saved.t3Home || join(homedir(), ".t3");
  return {
    port: Number(process.env.PORT || saved.port || 8787),
    host: process.env.HOST || saved.host || "0.0.0.0",
    apiKey: process.env.BIP_API_KEY || saved.apiKey,
    t3Home,
    t3Cli: process.env.T3_CLI || saved.t3Cli || join(t3Home, "bin", process.platform === "win32" ? "t3.cmd" : "t3"),
    chromePath: process.env.CHROME_PATH || saved.chromePath || findChrome(),
    ffmpeg: process.env.FFMPEG || saved.ffmpeg || "ffmpeg",
    // Watch screen the renders are sized for (Amazfit Bip 6).
    screen: { w: 390, h: 450, ...(saved.screen || {}) },
    // Only files under these folders can be rendered (on top of having been
    // mentioned in a thread). Empty = any path mentioned in a thread.
    mediaRoots: saved.mediaRoots || [],
  };
}

function findChrome() {
  const candidates = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

export const config = loadConfig();
export { readJson };
