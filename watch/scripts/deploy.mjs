// Installs the app on the real watch (or simulator) through Zepp's Developer
// Bridge, and/or takes a screenshot of the watch. No QR codes.
//
//   node scripts/deploy.mjs            build + install
//   node scripts/deploy.mjs shot       screenshot only
//   node scripts/deploy.mjs both       install, wait, screenshot
//
// Needs: Zepp app → Profile → your watch → Developer Mode → "+" → Bridge
// (keep that screen open), signed in with the same account as `zeus login`.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] || "install";
const device = process.env.ZEPP_DEVICE || "Amazfit Bip 6";
const bootstrapPath = join(root, "app-side", "bootstrap.js");
const EMPTY_BOOTSTRAP = "// Populated temporarily during `npm run deploy` so the watch pairs automatically; never commit secrets here.\nexport default {};\n";

async function seedBootstrap() {
  if (mode !== "install" && mode !== "both") return;
  try {
    const [{ config }, { phoneRefresh }] = await Promise.all([
      import(pathToFileURL(resolve(root, "..", "bridge", "src", "config.js")).href),
      import(pathToFileURL(resolve(root, "..", "bridge", "src", "pairing.js")).href),
    ]);
    const refresh = await phoneRefresh({ renewToken: true });
    const data = {
      bridgeUrl: (refresh.bridgeUrls && refresh.bridgeUrls[0]) || "",
      apiKey: config.apiKey,
      ...refresh,
    };
    writeFileSync(bootstrapPath, `export default ${JSON.stringify(data)};\n`);
    console.log(`Auto-pairing baked in (${data.bridgeUrl || "no LAN URL"}${data.t3Url ? " + T3 Connect" : ""}).`);
  } catch (err) {
    console.warn(`Skipping auto-pair seed: ${err.message}`);
  }
}

function clearBootstrap() {
  try {
    writeFileSync(bootstrapPath, EMPTY_BOOTSTRAP);
  } catch {
    // ignore
  }
}

const child = process.platform === "win32"
  ? spawn("zeus.cmd bridge", { cwd: root, shell: true, stdio: ["pipe", "pipe", "pipe"] })
  : spawn("zeus", ["bridge"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });

let out = "";
let seen = 0;
const clean = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "\n");
const onData = (d) => {
  const text = clean(d.toString());
  out += text;
  // Hide the prompt's character-by-character echo.
  const lines = text.split("\n").filter((l) => l.trim() && !/^bridge\$\s*\S*$/.test(l.trim()));
  if (lines.length) process.stdout.write(`${lines.join("\n")}\n`);
};
child.stdout.on("data", onData);
child.stderr.on("data", onData);

function waitFor(patterns, timeoutMs, label) {
  return new Promise((resolveWait, reject) => {
    const started = Date.now();
    const tick = () => {
      const fresh = out.slice(seen);
      for (let i = 0; i < patterns.length; i++) {
        const m = fresh.match(patterns[i]);
        if (m) {
          seen += fresh.indexOf(m[0]) + m[0].length;
          return resolveWait({ index: i, match: m });
        }
      }
      if (Date.now() - started > timeoutMs) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(tick, 200);
    };
    tick();
  });
}

const send = (line) => child.stdin.write(`${line}\r`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  await waitFor([/bridge\$/], 30000, "the bridge prompt");
  send("connect");
  for (let round = 0; round < 3; round++) {
    const r = await waitFor(
      [/No connectable[^\n]*/i, /(connect(ed)?|link(ed)?)[^\n]*success|success[^\n]*connect/i, /\?\s[^\n]*(select|choose|which)[^\n]*/i, /error[^\n]*/i],
      45000,
      "the connection",
    );
    if (r.index === 0) {
      throw new Error(
        "No watch found. In the Zepp app open Developer Mode → + → Bridge and keep it on screen, then run this again.",
      );
    }
    if (r.index === 1) return;
    if (r.index === 2) {
      send(""); // pick the first entry (the phone app)
      continue;
    }
    throw new Error(r.match[0]);
  }
}

async function install() {
  send(`install --device "${device}"`);
  const r = await waitFor(
    [/install[^\n]*success[^\n]*|success[^\n]*install[^\n]*/i, /(fail|error)[^\n]*/i],
    300000,
    "the install",
  );
  if (r.index === 1) throw new Error(r.match[0]);
}

async function screenshot() {
  send("screenshot");
  const r = await waitFor([/([A-Za-z]:[\\/][^\n"']+?\.png|\/[^\n"']+?\.png)/, /(fail|error)[^\n]*/i], 60000, "the screenshot");
  if (r.index === 1) throw new Error(r.match[0]);
  const src = r.match[1].trim();
  const dir = join(root, "dist", "screenshots");
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `watch-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
  if (existsSync(src)) copyFileSync(src, dest);
  console.log(`SCREENSHOT ${existsSync(dest) ? dest : src}`);
}

let failed = false;
try {
  await seedBootstrap();
  await connect();
  if (mode === "install" || mode === "both") await install();
  if (mode === "both") await sleep(5000);
  if (mode === "shot" || mode === "both") await screenshot();
  console.log("DONE");
} catch (err) {
  failed = true;
  console.error(`FAILED: ${err.message}`);
} finally {
  clearBootstrap();
  send("exit");
  setTimeout(() => {
    child.kill();
    process.exit(failed ? 1 : 0);
  }, 1500);
}
