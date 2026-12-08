// Watch-shaped views of T3 threads: small JSON, plain text, media references.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { callTool, ToolError } from "./t3.js";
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

/** Fetches all projects with overlap + post-scan verification across 100-row pages so mid-scan shifts/replacements never slip through. */
async function fetchAllProjects(attempt = 0) {
  const OVERLAP = 10;
  const out = [];
  const seen = new Set();
  let cursor = 0;
  let pages = 0;
  let lastReqCursor = 0;
  while (cursor !== null && cursor !== undefined) {
    const useOverlap = cursor > 0 && out.length >= cursor;
    const reqCursor = useOverlap ? Math.max(0, cursor - OVERLAP) : cursor;
    const overlapCount = useOverlap ? cursor - reqCursor : 0;
    const page = await callTool("t3_project_list", { cursor: reqCursor, limit: 100 });
    pages += 1;
    lastReqCursor = reqCursor;
    const list = page.projects || [];
    if (useOverlap && overlapCount > 0) {
      let shifted = list.length < overlapCount;
      for (let k = 0; !shifted && k < overlapCount; k++) {
        const exp = out[reqCursor + k];
        const got = list[k];
        const expId = exp && (exp.id ?? exp.projectId);
        const gotId = got && (got.id ?? got.projectId);
        if (!got || expId !== gotId) shifted = true;
      }
      // Also detect cross-boundary swaps where an earlier-page project reappears after the overlap window.
      for (let k = overlapCount; !shifted && k < list.length; k++) {
        const pid = list[k] && (list[k].id ?? list[k].projectId);
        if (seen.has(pid)) shifted = true;
      }
      if (shifted) {
        if (attempt < 3) return fetchAllProjects(attempt + 1);
        throw new Error("Project list shifted during read; try again");
      }
    }
    for (const p of list) {
      const pid = p.id ?? p.projectId;
      if (!seen.has(pid)) {
        seen.add(pid);
        out.push(p);
      }
    }
    const next = page.nextCursor;
    if (next == null || next <= cursor || !list.length) break;
    cursor = next;
  }
  if (pages > 1 && lastReqCursor > 0) {
    for (let start = 0; start < lastReqCursor; start += 100) {
      const checkLen = Math.min(100, lastReqCursor - start);
      const check = await callTool("t3_project_list", { cursor: start, limit: checkLen });
      const vList = check.projects || [];
      let shifted = vList.length < checkLen;
      for (let k = 0; !shifted && k < checkLen; k++) {
        const exp = out[start + k];
        const got = vList[k];
        const expId = exp && (exp.id ?? exp.projectId);
        const gotId = got && (got.id ?? got.projectId);
        if (!got || expId !== gotId) shifted = true;
      }
      if (shifted) {
        if (attempt < 3) return fetchAllProjects(attempt + 1);
        throw new Error("Project list shifted during read; try again");
      }
    }
  }
  return out;
}

let projectCache = { at: 0, names: new Map() };
async function projectNames() {
  if (Date.now() - projectCache.at < 5 * 60 * 1000) return projectCache.names;
  const names = new Map();
  for (const p of await fetchAllProjects()) names.set(p.id ?? p.projectId, p.title || p.name || p.id);
  projectCache = { at: Date.now(), names };
  return names;
}

const ATTENTION = new Set(["waiting"]);
const ACTIVE = new Set(["preparing", "queued", "starting", "running"]);

function summarize(t, names) {
  const blockedOnThreadWait = Boolean(t.blockedOnThreadWait);
  const pendingRequestCount = Number(t.pendingRequestCount) || 0;
  return {
    id: t.threadId,
    title: (t.title || "").trim() || "Untitled",
    status: t.status,
    attention: pendingRequestCount > 0 || (ATTENTION.has(t.status) && !blockedOnThreadWait),
    active: ACTIVE.has(t.status),
    blockedOnThreadWait,
    pendingRequestCount,
    // Expose only T3's real activeRunId (never stale latestRunId) so Stop cannot target a finished prior run.
    activeRunId: t.activeRunId || "",
    project: names.get(t.projectId) || "",
    updatedAt: t.updatedAt,
    model: t.model || "",
  };
}

export async function listProjects({ offset = 0, limit = 60 } = {}) {
  const projects = [];
  for (const p of await fetchAllProjects()) {
    if (p.archivedAt || p.deletedAt) continue;
    projects.push({ id: p.id, title: (p.title || "").trim() || "Untitled", pinned: Boolean(p.pinnedAt), updatedAt: p.updatedAt });
  }
  // Order by real thread activity (not project metadata edits) and attach live attention/active counts.
  let countsUnavailable = false;
  const recent = await callTool("t3_thread_list", { allProjects: true, includeSubagents: false, limit: 100 }).catch(() => {
    countsUnavailable = true;
    return { threads: [] };
  });
  const lastUsed = new Map();
  const attention = new Map();
  const active = new Map();
  for (const t of recent.threads || []) {
    if (!lastUsed.has(t.projectId)) lastUsed.set(t.projectId, t.updatedAt);
    const needsUser = (t.pendingRequestCount ?? 0) > 0 || (ATTENTION.has(t.status) && !t.blockedOnThreadWait);
    if (needsUser) attention.set(t.projectId, (attention.get(t.projectId) || 0) + 1);
    if (ACTIVE.has(t.status) || (ATTENTION.has(t.status) && t.blockedOnThreadWait)) active.set(t.projectId, (active.get(t.projectId) || 0) + 1);
  }
  for (const p of projects) {
    p.lastUsed = lastUsed.get(p.id) || "";
    p.attentionCount = attention.get(p.id) || 0;
    p.activeCount = active.get(p.id) || 0;
  }
  projects.sort((a, b) =>
    Number(b.attentionCount > 0) - Number(a.attentionCount > 0)
    || Number(b.activeCount > 0) - Number(a.activeCount > 0)
    || Number(b.pinned) - Number(a.pinned)
    || String(b.lastUsed).localeCompare(String(a.lastUsed))
    || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
  );
  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const count = Math.max(1, Math.min(5000, Math.floor(Number(limit) || 60)));
  const slice = projects.slice(start, start + count);
  const nextOffset = start + slice.length < projects.length ? start + slice.length : null;
  return {
    items: slice,
    total: projects.length,
    nextOffset,
    truncated: nextOffset !== null,
    countsUnavailable,
    countsPartial: Boolean(!countsUnavailable && recent.nextCursor != null),
  };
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

export async function getThread(threadId, { limit = 8, beforePosition = null } = {}) {
  const isMsg = (i) => (i.type === "user_message" || i.type === "assistant_message" || i.type === "plan") && (i.text || "").trim().length > 0;
  // t3_thread_read returns the newest items by default; supports beforePosition cursor to page past arbitrary tool-call runs.
  const firstArgs = {
    threadId, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 8000,
    ...(beforePosition != null ? { beforePosition } : {}),
  };
  const read = await callTool("t3_thread_read", firstArgs);
  const firstRaw = read.items || [];
  const topPosition = firstRaw.reduce((m, it) => (typeof it.position === "number" && (m === null || it.position > m) ? it.position : m), null);
  let items = firstRaw.filter(isMsg);
  let before = read.earlierPosition;
  let pagesScanned = 0;
  while (items.length < limit && before > 0 && pagesScanned < 8) {
    pagesScanned += 1;
    const older = await callTool("t3_thread_read", {
      threadId, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 8000, beforePosition: before,
    });
    const rawItems = older.items || [];
    if (rawItems.length) items = rawItems.filter(isMsg).concat(items);
    if (older.earlierPosition == null || older.earlierPosition <= 0 || older.earlierPosition >= before) {
      before = 0;
      break;
    }
    before = older.earlierPosition;
  }
  const chosen = items.slice(-limit);
  const oldestPos = chosen.length && typeof chosen[0].position === "number" ? chosen[0].position : null;
  const moreInBatch = items.length > limit;
  const nextBeforePosition = moreInBatch && oldestPos != null ? oldestPos : (before > 0 ? before : null);
  const hasMore = nextBeforePosition != null;
  const messages = chosen
    .map((i) => {
      const raw = i.text || "";
      const media = findMedia(raw).map((ref) => ({ id: registerMedia(ref), kind: ref.kind, label: ref.label.slice(0, 40) }));
      let text = toWatchText(raw);
      const truncated = text.length > MAX_MESSAGE_CHARS || i.textTruncated;
      if (text.length > MAX_MESSAGE_CHARS) text = `${text.slice(0, MAX_MESSAGE_CHARS)}…`;
      return {
        id: String(i.itemId || i.messageId || (i.position != null ? `pos_${i.position}` : "")),
        position: typeof i.position === "number" ? i.position : null,
        role: i.type === "user_message" ? "you" : i.type === "plan" ? "plan" : "agent",
        text,
        truncated: Boolean(truncated),
        media,
        at: i.updatedAt,
      };
    });

  const names = await projectNames().catch(() => new Map());
  const thread = summarize(read.thread || {}, names);

  let questions = [];
  let questionsError = false;
  if (beforePosition == null && (read.thread?.pendingRequestCount ?? 0) > 0) {
    try {
      questions = await pendingQuestions(threadId);
    } catch {
      questionsError = true;
    }
  }
  return { thread, messages, questions, questionsError, hasMore, nextBeforePosition, topPosition };
}

/** Lightweight status-only fetch for Actions polling & pre-stop runId verification (minimal payload). */
export async function getThreadStatus(threadId) {
  const read = await callTool("t3_thread_read", {
    threadId, view: "messages", limit: 1, runLimit: 1, maxCharsPerItem: 1,
  });
  const names = await projectNames().catch(() => new Map());
  return { thread: summarize(read.thread || {}, names), direct: false };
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
  const res = await callTool("t3_thread_send", { threadId, message, mode }, { retry: false });
  return { ok: true, result: res };
}

export async function stopThread(threadId, runId) {
  const args = { threadId, reason: "Stopped from the watch", ...(runId ? { runId } : {}) };
  const res = await callTool("t3_thread_interrupt", args, { retry: false });
  return { ok: true, result: res };
}

function titleFrom(text) {
  const first = String(text).trim().split("\n")[0].trim();
  return first.length <= 60 ? first : `${first.slice(0, 59).trimEnd()}…`;
}

/** Starts a thread. Retries with inferred project model ONLY on model/validation errors (never on network/timeout). */
export async function launchThread({ projectId, text, clientRequestId }) {
  const message = String(text || "").trim();
  if (!message) throw Object.assign(new Error("empty message"), { status: 400 });
  const base = {
    title: titleFrom(message),
    message,
    clientRequestId: clientRequestId || randomUUID(),
    ...(projectId ? { projectId } : { scratch: true }),
  };
  let res;
  try {
    res = await callTool("t3_thread_launch", base, { retry: false });
  } catch (err) {
    // Only fall back to an inferred project model on a definite MCP ToolError validation failure (never on transport/502/uncertain errors).
    if (!(err instanceof ToolError) || !/model|required|invalid|missing/i.test(String(err?.message))) throw err;
    const scope = projectId ? { projectId } : { allProjects: true };
    const recent = await callTool("t3_thread_list", { ...scope, includeSubagents: false, limit: 5 });
    const like = (recent.threads || []).find((t) => t.model);
    if (!like) throw err;
    res = await callTool("t3_thread_launch", {
      ...base,
      modelSelection: { instanceId: like.providerInstanceId, model: like.model },
      runtimeMode: like.runtimeMode,
    }, { retry: false });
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

/** The last few steps the agent took (commands, edits, tool calls), newest first. Scans past empty checkpoint runs and supports cursor paging. */
export async function getActivity(threadId, { limit = 25, beforePosition = null } = {}) {
  const want = Math.max(1, Math.min(80, Math.floor(Number(limit) || 25)));
  const isStep = (i) => i.type !== "checkpoint" && (i.text || i.title || "").trim().length > 0;
  const firstArgs = {
    threadId,
    view: "activity",
    limit: 100,
    runLimit: 10,
    maxCharsPerItem: 900,
    ...(beforePosition != null ? { beforePosition } : {}),
  };
  const page = await callTool("t3_thread_read", firstArgs);
  const firstRaw = page.items || [];
  const topPosition = firstRaw.reduce((m, it) => (typeof it.position === "number" && (m === null || it.position > m) ? it.position : m), null);
  let filtered = firstRaw.filter(isStep);
  let before = page.earlierPosition;
  let pagesScanned = 0;
  while (filtered.length < want && before > 0 && pagesScanned < 6) {
    pagesScanned += 1;
    const older = await callTool("t3_thread_read", {
      threadId,
      view: "activity",
      limit: 100,
      runLimit: 10,
      maxCharsPerItem: 900,
      beforePosition: before,
    });
    const rawItems = older.items || [];
    if (rawItems.length) filtered = rawItems.filter(isStep).concat(filtered);
    if (older.earlierPosition == null || older.earlierPosition <= 0 || older.earlierPosition >= before) {
      before = 0;
      break;
    }
    before = older.earlierPosition;
  }
  const chosen = filtered.slice(-want);
  const oldestPos = chosen.length && typeof chosen[0].position === "number" ? chosen[0].position : null;
  const hasMore = Boolean(filtered.length > want || before > 0);
  const nextBeforePosition = hasMore ? (filtered.length > want && oldestPos != null ? oldestPos : (before > 0 ? before : null)) : null;
  const items = chosen
    .reverse()
    .map((i) => {
      const raw = String(i.text || i.title || "").replace(/\r/g, "");
      const cleaned = i.type === "command_execution"
        ? raw.replace(/^\$\s*/, "").replace(/^"[^"]*powershell\.exe"\s+-Command\s+/i, "")
        : raw;
      const fullAll = toWatchText(cleaned);
      const truncated = Boolean(i.textTruncated) || fullAll.length > 700;
      const full = fullAll.slice(0, 700);
      const firstLine = full.split("\n").find((l) => l.trim()) || full;
      return {
        id: String(i.itemId || i.position || `${i.type}_${i.updatedAt || ""}`),
        position: typeof i.position === "number" ? i.position : null,
        kind: ACTIVITY_LABEL[i.type] || i.type.replace(/_/g, " "),
        status: i.status || "",
        text: firstLine.slice(0, 180),
        detail: full,
        truncated,
        at: i.updatedAt,
      };
    });
  return { thread: { id: threadId, status: page.thread?.status }, items, hasMore: Boolean(nextBeforePosition != null), nextBeforePosition, topPosition };
}

export async function answerQuestion(threadId, requestId, answers) {
  const res = await callTool("t3_pending_request", { action: "respond", threadId, requestId, answers }, { retry: false });
  return { ok: true, result: res };
}
