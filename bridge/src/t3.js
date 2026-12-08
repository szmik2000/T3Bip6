// Talks to the local T3 Code server through its MCP endpoint (/mcp), the same
// interface the `t3 thread` CLI and outside agents use.
//
// Sign-in is the server's own OAuth flow (dynamic client registration + PKCE),
// approved with a one-time pairing code minted by the local `t3` CLI, so no
// browser step is needed. The resulting MCP session token lasts 30 days.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { config, DATA_DIR, readJson, writeJson } from "./config.js";

const TOKEN_PATH = join(DATA_DIR, "t3-token.json");
const REDIRECT_URI = "http://127.0.0.1/t3bip6/callback";
const CLIENT_NAME = "T3Bip6 watch bridge";

export function serverOrigin() {
  const runtime = readJson(join(config.t3Home, "userdata", "server-runtime.json"), null);
  if (!runtime?.port) throw new Error("T3 Code server is not running (no server-runtime.json). Open T3 Code first.");
  return `http://127.0.0.1:${runtime.port}`;
}

function runT3Cli(args) {
  return new Promise((resolve, reject) => {
    const isCmd = /\.cmd$/i.test(config.t3Cli);
    const file = isCmd ? process.env.ComSpec || "cmd.exe" : config.t3Cli;
    const argv = isCmd ? ["/d", "/s", "/c", config.t3Cli, ...args] : args;
    execFile(file, argv, { windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`t3 ${args.join(" ")} failed: ${stderr || err.message}`));
      resolve(stdout);
    });
  });
}

export function createPairingCode({ scopes = [], label = "T3Bip6" } = {}) {
  return runT3Cli([
    "auth", "pairing", "create",
    ...scopes.flatMap((s) => ["--scope", s]),
    "--ttl", "5m",
    "--label", label,
    "--json",
  ]).then((out) => JSON.parse(out.slice(out.indexOf("{"))).credential);
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) throw new Error(`${url} -> ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

/**
 * Runs T3's MCP OAuth flow on the local server and returns a fresh token.
 * `access` is the runtime-mode ceiling for threads the token may message.
 * The token also works through T3 Connect's public address.
 */
export async function issueMcpToken({ access = "full-access", clientName = CLIENT_NAME } = {}) {
  const origin = serverOrigin();
  const resource = `${origin}/mcp`;

  const client = await postJson(`${origin}/oauth/mcp/register`, {
    client_name: clientName,
    redirect_uris: [REDIRECT_URI],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });

  // The code must carry the scopes of the access level it approves. Threads
  // that run in full-access mode can only be messaged by a full-access client.
  const scopes = access === "read-only"
    ? ["orchestration:read"]
    : access === "full-access"
      ? ["orchestration:read", "orchestration:operate", "settings:write", "source-control:write"]
      : ["orchestration:read", "orchestration:operate"];
  const credential = await createPairingCode({ scopes, label: "T3Bip6 bridge sign-in" });

  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  const authorization = {
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    resource,
  };
  const decision = await postJson(`${origin}/oauth/mcp/decision`, {
    authorization,
    decision: { _tag: "pairing-code", access, code: credential },
  });
  const redirect = new URL(decision.redirectTo);
  if (redirect.searchParams.get("error")) {
    throw new Error(`Sign-in refused: ${redirect.searchParams.get("error")} ${redirect.searchParams.get("error_description") || ""}`);
  }
  if (redirect.searchParams.get("state") !== state) throw new Error("Sign-in state mismatch.");
  const code = redirect.searchParams.get("code");

  const tokenRes = await fetch(`${origin}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: client.client_id,
      code_verifier: verifier,
      resource,
    }),
  });
  const token = await tokenRes.json();
  if (!tokenRes.ok || !token.access_token) throw new Error(`Token exchange failed: ${JSON.stringify(token)}`);

  return {
    accessToken: token.access_token,
    expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    scope: token.scope,
    access,
  };
}

let loginPromise = null;

/** Sign-in for the bridge itself; the token is saved in .data/t3-token.json. */
export function login({ access = "full-access" } = {}) {
  if (!loginPromise) {
    loginPromise = issueMcpToken({ access })
      .then((saved) => {
        writeJson(TOKEN_PATH, saved);
        return saved;
      })
      .finally(() => {
        loginPromise = null;
      });
  }
  return loginPromise;
}

function loadToken() {
  const saved = readJson(TOKEN_PATH, null);
  if (!saved?.accessToken) return null;
  // Renew a few days before expiry.
  if (Date.parse(saved.expiresAt) - Date.now() < 3 * 24 * 3600 * 1000) return null;
  return saved;
}

let clientPromise = null;

async function connect() {
  let token = loadToken();
  if (!token) {
    console.log("[t3] no valid MCP token, signing in…");
    token = await login();
  }
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", serverOrigin()), {
    requestInit: { headers: { Authorization: `Bearer ${token.accessToken}` } },
  });
  const client = new Client({ name: "t3bip6-bridge", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

function getClient() {
  if (!clientPromise) {
    clientPromise = connect().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.status = 422;
  }
}

function isAuthError(err) {
  const code = err?.code ?? err?.status ?? err?.statusCode;
  if (code === 401) return true;
  const msg = String(err?.message || "");
  return /\b(?:HTTP\s*401|status(?:\s+code)?\s*401|401\s+Unauthorized|invalid_mcp_credential)\b/i.test(msg);
}

function isBeforeSendError(err) {
  const codes = [err?.code, err?.status, err?.statusCode, err?.cause?.code, err?.cause?.errno];
  if (codes.some((c) => c === "ECONNREFUSED" || c === "ENOTFOUND" || c === 404)) return true;
  const msg = `${err?.message || ""} ${err?.cause?.message || ""}`;
  return /\b(?:ECONNREFUSED|ENOTFOUND|session not found|HTTP\s*404|status(?:\s+code)?\s*404)\b/i.test(msg);
}

/** Calls a T3 MCP tool and returns its structured result. Reconnects once on reads; never auto-replays non-idempotent writes after callTool dispatch. */
export async function callTool(name, args = {}, { retried = false, retry = true } = {}) {
  let client;
  try {
    client = await getClient();
  } catch (err) {
    const prev = clientPromise;
    clientPromise = null;
    prev?.then((c) => c.close?.()).catch(() => {});
    const auth = isAuthError(err);
    if (!retried && (retry || auth)) {
      if (auth) writeJson(TOKEN_PATH, {});
      return callTool(name, args, { retried: true, retry });
    }
    if (err && typeof err === "object") err.beforeSend = true;
    throw err;
  }
  let result;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (err) {
    const prev = clientPromise;
    clientPromise = null;
    prev?.then((c) => c.close?.()).catch(() => {});
    const auth = isAuthError(err);
    if (auth) writeJson(TOKEN_PATH, {});
    if (!retry || retried) {
      if (!retry && err && typeof err === "object") {
        if (auth || isBeforeSendError(err)) err.beforeSend = true;
        else err.uncertain = true;
      }
      throw err;
    }
    return callTool(name, args, { retried: true, retry });
  }
  if (result.isError) {
    const text = result.content?.find((c) => c.type === "text")?.text || "tool failed";
    throw new ToolError(`${name}: ${text}`);
  }
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find((c) => c.type === "text")?.text;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}
