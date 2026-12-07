// Watch-shaped views of T3 threads: small JSON, plain text, media references.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { callTool } from "./t3.js";
import { DATA_DIR, readJson, writeJson } from "./config.js";
import { findMedia, toWatchText } from "./text.js";

const MEDIA_PATH = join(DATA_DIR, "media.json");
/** id -> {target, kind, label}. Only things that appeared in a thread can be rendered. */
const mediaRegistry = new Map(Object.entries(readJson(MEDIA_PATH, {})));
let mediaSaveTimer = null;

function registerMedia(ref) {
  const id = createHash("sha1").update(ref.target).digest("hex").slice(0, 12);
  if (!mediaRegistry.has(id)) {
    mediaRegistry.set(id, ref);
    clearTimeout(mediaSaveTimer);
    mediaSaveTimer = setTimeout(() => writeJson(MEDIA_PATH, Object.fromEntries(mediaRegistry)), 500);
  }
  return id;
}

export function getMedia(id) {
  return mediaRegistry.get(id) || null;
}

let projectCache = { at: 0, names: new Map() };
async function projectNames() {
  if (Date.now() - projectCache.at < 5 * 60 * 1000) return projectCache.names;
  const names = new Map();
  let cursor = 0;
  while (cursor !== null && cursor !== undefined) {
    const page = await callTool("t3_project_list", { cursor, limit: 100 });
    for (const p of page.projects || []) names.set(p.id ?? p.projectId, p.title || p.name || p.id);
    cursor = page.nextCursor;
  }
  projectCache = { at: Date.now(), names };
  return names;
}

const ATTENTION = new Set(["waiting"]);
const ACTIVE = new Set(["preparing", "queued", "starting", "running"]);

function summarize(t, names) {
  return {
    id: t.threadId,
    title: t.title || "(untitled)",
    status: t.status,
    attention: ATTENTION.has(t.status) || (t.pendingRequestCount ?? 0) > 0,
    active: ACTIVE.has(t.status),
    project: names.get(t.projectId) || "",
    updatedAt: t.updatedAt,
    model: t.model || "",
  };
}

export async function listProjects() {
  const projects = [];
  let cursor = 0;
  while (cursor !== null && cursor !== undefined) {
    const page = await callTool("t3_project_list", { cursor, limit: 100 });
    for (const p of page.projects || []) {
      if (p.archivedAt || p.deletedAt) continue;
      projects.push({ id: p.id, title: p.title || p.id, pinned: Boolean(p.pinnedAt), updatedAt: p.updatedAt });
    }
    cursor = page.nextCursor;
  }
  // Order by most recent thread activity so the projects you use come first.
  const recent = await callTool("t3_thread_list", { allProjects: true, includeSubagents: false, limit: 100 }).catch(() => ({ threads: [] }));
  const lastUsed = new Map();
  for (const t of recent.threads || []) if (!lastUsed.has(t.projectId)) lastUsed.set(t.projectId, t.updatedAt);
  for (const p of projects) p.lastUsed = lastUsed.get(p.id) || p.updatedAt || "";
  projects.sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.lastUsed).localeCompare(String(a.lastUsed)));
  return { items: projects };
}

export async function listThreads({ limit = 20, cursor = 0, projectId } = {}) {
  const scope = projectId ? { projectId } : { allProjects: true };
  const [page, names] = await Promise.all([
    callTool("t3_thread_list", { ...scope, includeSubagents: false, limit, cursor }),
    projectNames().catch(() => new Map()),
  ]);
  return {
    items: (page.threads || []).map((t) => summarize(t, names)),
    nextCursor: page.nextCursor ?? null,
    total: page.total ?? null,
  };
}

const MAX_MESSAGE_CHARS = 2500;

export async function getThread(threadId, { limit = 8 } = {}) {
  const read = await callTool("t3_thread_read", {
    threadId,
    view: "messages",
    limit: 100,
    runLimit: 1,
    maxCharsPerItem: 8000,
  });
  // t3_thread_read pages from the start; fetch the tail if there is more.
  let items = read.items || [];
  let next = read.nextPosition;
  let more = read.hasMore;
  while (more) {
    const page = await callTool("t3_thread_read", {
      threadId, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 8000, afterPosition: next,
    });
    items = items.concat(page.items || []);
    next = page.nextPosition;
    more = page.hasMore && (page.items || []).length > 0;
  }
  const messages = items
    .filter((i) => i.type === "user_message" || i.type === "assistant_message" || i.type === "plan")
    .filter((i) => (i.text || "").trim().length > 0)
    .slice(-limit)
    .map((i) => {
      const raw = i.text || "";
      const media = findMedia(raw).map((ref) => ({ id: registerMedia(ref), kind: ref.kind, label: ref.label.slice(0, 40) }));
      let text = toWatchText(raw);
      const truncated = text.length > MAX_MESSAGE_CHARS || i.textTruncated;
      if (text.length > MAX_MESSAGE_CHARS) text = `${text.slice(0, MAX_MESSAGE_CHARS)}…`;
      return {
        role: i.type === "user_message" ? "you" : i.type === "plan" ? "plan" : "agent",
        text,
        truncated: Boolean(truncated),
        media,
        at: i.updatedAt,
      };
    });

  const names = await projectNames().catch(() => new Map());
  const thread = summarize({ ...read.thread, pendingRequestCount: read.thread?.pendingRequestCount }, names);

  let questions = [];
  if ((read.thread?.pendingRequestCount ?? 0) > 0) {
    questions = await pendingQuestions(threadId).catch(() => []);
  }
  return { thread, messages, questions };
}

async function pendingQuestions(threadId) {
  const list = await callTool("t3_pending_request", { action: "list", threadId });
  const out = [];
  for (const requestId of list.requestIds || []) {
    const req = await callTool("t3_pending_request", { action: "read", threadId, requestId });
    for (const q of req.questions || []) {
      out.push({
        requestId,
        id: q.id,
        header: q.header,
        question: toWatchText(q.question),
        options: (q.options || []).map((o) => ({ label: o.label, value: o.value ?? o.label })),
        custom: q.allowCustomAnswer !== false,
      });
    }
  }
  return out;
}

export async function sendMessage(threadId, text, mode = "auto") {
  const message = String(text || "").trim();
  if (!message) throw new Error("empty message");
  const res = await callTool("t3_thread_send", { threadId, message, mode });
  return { ok: true, result: res };
}

export async function stopThread(threadId) {
  const res = await callTool("t3_thread_interrupt", { threadId, reason: "Stopped from the watch" });
  return { ok: true, result: res };
}

function titleFrom(text) {
  const first = String(text).trim().split("\n")[0].trim();
  return first.length <= 60 ? first : `${first.slice(0, 59).trimEnd()}…`;
}

/** Starts a thread. Without a model of its own, the bridge reuses the project's most recent one. */
export async function launchThread({ projectId, text }) {
  const message = String(text || "").trim();
  if (!message) throw Object.assign(new Error("empty message"), { status: 400 });
  // Same clientRequestId on the retry, so a launch that half-succeeded is not duplicated.
  const base = { title: titleFrom(message), message, clientRequestId: randomUUID(), ...(projectId ? { projectId } : { scratch: true }) };
  let res;
  try {
    res = await callTool("t3_thread_launch", base);
  } catch (err) {
    const scope = projectId ? { projectId } : { allProjects: true };
    const recent = await callTool("t3_thread_list", { ...scope, includeSubagents: false, limit: 5 });
    const like = (recent.threads || []).find((t) => t.model);
    if (!like) throw err;
    res = await callTool("t3_thread_launch", {
      ...base,
      modelSelection: { instanceId: like.providerInstanceId, model: like.model },
      runtimeMode: like.runtimeMode,
    });
  }
  return { ok: true, id: res.threadId, title: base.title };
}

const ACTIVITY_LABEL = {
  command_execution: "$",
  file_change: "edit",
  reasoning: "thinking",
  web_search: "search",
  mcp_tool_call: "tool",
  tool_call: "tool",
  assistant_message: "agent",
  user_message: "you",
  plan: "plan",
  error: "error",
};

/** The last few steps the agent took (commands, edits, tool calls), newest first. */
export async function getActivity(threadId, { limit = 25 } = {}) {
  const head = await callTool("t3_thread_read", { threadId, view: "activity", limit: 1, runLimit: 1, maxCharsPerItem: 1 });
  const count = head.thread?.itemCount ?? 0;
  const page = await callTool("t3_thread_read", {
    threadId,
    view: "activity",
    limit: Math.min(100, limit + 10),
    runLimit: 1,
    maxCharsPerItem: 400,
    afterPosition: Math.max(0, count - (limit + 10)),
  });
  const items = (page.items || [])
    .filter((i) => i.type !== "checkpoint" && (i.text || i.title || "").trim())
    .slice(-limit)
    .reverse()
    .map((i) => {
      const text = String(i.text || i.title || "").replace(/\r/g, "");
      let line = text.split("\n").find((l) => l.trim()) || "";
      if (i.type === "command_execution") line = line.replace(/^\$\s*/, "").replace(/^"[^"]*powershell\.exe"\s+-Command\s+/i, "");
      return {
        kind: ACTIVITY_LABEL[i.type] || i.type.replace(/_/g, " "),
        status: i.status || "",
        text: toWatchText(line).slice(0, 160),
        at: i.updatedAt,
      };
    });
  return { thread: { id: threadId, status: page.thread?.status }, items };
}

export async function answerQuestion(threadId, requestId, answers) {
  const res = await callTool("t3_pending_request", { action: "respond", threadId, requestId, answers });
  return { ok: true, result: res };
}
