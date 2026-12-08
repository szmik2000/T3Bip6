// Watch-shaped thread data for direct (bridge-less) mode. Mirrors
// bridge/src/threads.js + text.js, minus local media rendering.
import { callTool } from "./t3direct.js";

export function toWatchText(markdown) {
  let s = String(markdown || "").replace(/\r\n/g, "\n");
  s = s.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const lines = code.replace(/\n$/, "").split("\n");
    const shown = lines.slice(0, 12).map((l) => `  ${l}`);
    if (lines.length > 12) shown.push(`  … ${lines.length - 12} more lines`);
    return `\n${shown.join("\n")}\n`;
  });
  s = s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `[image: ${alt || "picture"}]`)
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_, label) => label)
    .replace(/^#{1,6}\s*(.+)$/gm, (_, h) => h.toUpperCase())
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*>\s?/gm, "│ ")
    .replace(/^\|?\s*:?-{3,}.*$/gm, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.replace(/(?:[A-Za-z]:[\\/]|\/[a-z]\/)(?:[^\s\\/]+[\\/]){2,}([^\s\\/]+[\\/][^\s\\/]+)/g, "…/$1");
}

const ACTIVE = { preparing: 1, queued: 1, starting: 1, running: 1 };

async function allProjects(cfg, attempt = 0) {
  const OVERLAP = 10;
  const out = [];
  const seen = Object.create(null);
  let cursor = 0;
  let pages = 0;
  let lastReqCursor = 0;
  while (cursor !== null && cursor !== undefined) {
    const useOverlap = cursor > 0 && out.length >= cursor;
    const reqCursor = useOverlap ? Math.max(0, cursor - OVERLAP) : cursor;
    const overlapCount = useOverlap ? cursor - reqCursor : 0;
    const page = await callTool(cfg, "t3_project_list", { cursor: reqCursor, limit: 100 });
    pages += 1;
    lastReqCursor = reqCursor;
    const list = page.projects || [];
    if (useOverlap && overlapCount > 0) {
      let shifted = list.length < overlapCount;
      for (let k = 0; !shifted && k < overlapCount; k++) {
        const exp = out[reqCursor + k];
        const got = list[k];
        if (!got || !exp || exp.id !== got.id) shifted = true;
      }
      // Also detect cross-boundary swaps where an earlier-page project reappears after the overlap window.
      for (let k = overlapCount; !shifted && k < list.length; k++) {
        if (list[k] && seen[list[k].id]) shifted = true;
      }
      if (shifted) {
        if (attempt < 3) return allProjects(cfg, attempt + 1);
        throw new Error("Project list shifted during read; try again");
      }
    }
    list.forEach((p) => {
      if (!seen[p.id]) {
        seen[p.id] = true;
        out.push(p);
      }
    });
    const next = page.nextCursor;
    if (next == null || next <= cursor || !list.length) break;
    cursor = next;
  }
  if (pages > 1 && lastReqCursor > 0) {
    for (let start = 0; start < lastReqCursor; start += 100) {
      const checkLen = Math.min(100, lastReqCursor - start);
      const check = await callTool(cfg, "t3_project_list", { cursor: start, limit: checkLen });
      const vList = check.projects || [];
      let shifted = vList.length < checkLen;
      for (let k = 0; !shifted && k < checkLen; k++) {
        const exp = out[start + k];
        const got = vList[k];
        if (!got || !exp || exp.id !== got.id) shifted = true;
      }
      if (shifted) {
        if (attempt < 3) return allProjects(cfg, attempt + 1);
        throw new Error("Project list shifted during read; try again");
      }
    }
  }
  return out;
}

let names = { at: 0, map: {} };
async function projectNames(cfg) {
  if (Date.now() - names.at < 5 * 60 * 1000) return names.map;
  const map = {};
  (await allProjects(cfg)).forEach((p) => (map[p.id] = p.title || p.id));
  names = { at: Date.now(), map };
  return map;
}

function summarize(t, map) {
  const blockedOnThreadWait = Boolean(t.blockedOnThreadWait);
  const pendingRequestCount = Number(t.pendingRequestCount) || 0;
  return {
    id: t.threadId,
    title: String(t.title || "").trim() || "Untitled",
    status: t.status,
    attention: pendingRequestCount > 0 || (t.status === "waiting" && !blockedOnThreadWait),
    active: Boolean(ACTIVE[t.status]),
    blockedOnThreadWait,
    pendingRequestCount,
    // Expose only T3's real activeRunId (never stale latestRunId) so Stop cannot target a finished prior run.
    activeRunId: t.activeRunId || "",
    project: map[t.projectId] || "",
    updatedAt: t.updatedAt,
    model: t.model || "",
  };
}

export async function listProjects(cfg, { offset = 0, limit = 60 } = {}) {
  let countsUnavailable = false;
  const [raw, recent] = await Promise.all([
    allProjects(cfg),
    callTool(cfg, "t3_thread_list", { allProjects: true, includeSubagents: false, limit: 100 }).catch(() => {
      countsUnavailable = true;
      return { threads: [] };
    }),
  ]);
  const lastUsed = {};
  const attention = {};
  const active = {};
  (recent.threads || []).forEach((t) => {
    if (!lastUsed[t.projectId]) lastUsed[t.projectId] = t.updatedAt;
    const needsUser = (t.pendingRequestCount || 0) > 0 || (t.status === "waiting" && !t.blockedOnThreadWait);
    if (needsUser) attention[t.projectId] = (attention[t.projectId] || 0) + 1;
    if (ACTIVE[t.status] || (t.status === "waiting" && t.blockedOnThreadWait)) active[t.projectId] = (active[t.projectId] || 0) + 1;
  });
  const all = raw
    .filter((p) => !p.archivedAt && !p.deletedAt)
    .map((p) => ({
      id: p.id,
      title: String(p.title || "").trim() || "Untitled",
      pinned: Boolean(p.pinnedAt),
      lastUsed: lastUsed[p.id] || "",
      updatedAt: p.updatedAt || "",
      attentionCount: attention[p.id] || 0,
      activeCount: active[p.id] || 0,
    }))
    .sort((a, b) =>
      Number(b.attentionCount > 0) - Number(a.attentionCount > 0)
      || Number(b.activeCount > 0) - Number(a.activeCount > 0)
      || Number(b.pinned) - Number(a.pinned)
      || String(b.lastUsed).localeCompare(String(a.lastUsed))
      || String(b.updatedAt).localeCompare(String(a.updatedAt)),
    );
  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const count = Math.max(1, Math.min(5000, Math.floor(Number(limit) || 60)));
  const slice = all.slice(start, start + count);
  const nextOffset = start + slice.length < all.length ? start + slice.length : null;
  return {
    items: slice,
    total: all.length,
    nextOffset,
    truncated: nextOffset !== null,
    countsUnavailable,
    countsPartial: Boolean(!countsUnavailable && recent.nextCursor != null),
  };
}

export async function listThreads(cfg, { limit, cursor, projectId }) {
  const scope = projectId ? { projectId } : { allProjects: true };
  const [page, map] = await Promise.all([
    callTool(cfg, "t3_thread_list", Object.assign({ includeSubagents: false, limit: limit || 20, cursor: cursor || 0 }, scope)),
    projectNames(cfg).catch(() => ({})),
  ]);
  return {
    items: (page.threads || []).map((t) => summarize(t, map)),
    nextCursor: page.nextCursor != null ? page.nextCursor : null,
    direct: true,
  };
}

export async function getThread(cfg, id, limit, beforePosition = null) {
  const want = limit || 6;
  const isMsg = (i) => (i.type === "user_message" || i.type === "assistant_message" || i.type === "plan") && String(i.text || "").trim();
  const firstArgs = Object.assign(
    { threadId: id, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 6000 },
    beforePosition != null ? { beforePosition } : {},
  );
  const read = await callTool(cfg, "t3_thread_read", firstArgs);
  const firstRaw = read.items || [];
  const topPosition = firstRaw.reduce((m, it) => (typeof it.position === "number" && (m === null || it.position > m) ? it.position : m), null);
  let items = firstRaw.filter(isMsg);
  let before = read.earlierPosition;
  let pagesScanned = 0;
  while (items.length < want && before > 0 && pagesScanned < 8) {
    pagesScanned += 1;
    const older = await callTool(cfg, "t3_thread_read", { threadId: id, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 6000, beforePosition: before });
    const rawItems = older.items || [];
    if (rawItems.length) items = rawItems.filter(isMsg).concat(items);
    if (older.earlierPosition == null || older.earlierPosition <= 0 || older.earlierPosition >= before) {
      before = 0;
      break;
    }
    before = older.earlierPosition;
  }
  const chosen = items.slice(-want);
  const oldestPos = chosen.length && typeof chosen[0].position === "number" ? chosen[0].position : null;
  const moreInBatch = items.length > want;
  const nextBeforePosition = moreInBatch && oldestPos != null ? oldestPos : (before > 0 ? before : null);
  const hasMore = nextBeforePosition != null;
  const messages = chosen
    .map((i) => {
      let text = toWatchText(i.text);
      const truncated = text.length > 2500 || Boolean(i.textTruncated);
      if (text.length > 2500) text = `${text.slice(0, 2500)}…`;
      return {
        id: String(i.itemId || i.messageId || (i.position != null ? `pos_${i.position}` : "")),
        position: typeof i.position === "number" ? i.position : null,
        role: i.type === "user_message" ? "you" : i.type === "plan" ? "plan" : "agent",
        text,
        truncated,
        media: [],
        at: i.updatedAt,
      };
    });
  const map = await projectNames(cfg).catch(() => ({}));
  const thread = summarize(read.thread || {}, map);
  const questions = [];
  let questionsError = false;
  if (beforePosition == null && (read.thread && read.thread.pendingRequestCount) > 0) {
    try {
      const list = await callTool(cfg, "t3_pending_request", { action: "list", threadId: id });
      for (const requestId of list.requestIds || []) {
        const req = await callTool(cfg, "t3_pending_request", { action: "read", threadId: id, requestId });
        (req.questions || []).forEach((q) =>
          questions.push({
            requestId, id: q.id, header: q.header, question: toWatchText(q.question),
            options: (q.options || []).map((o) => ({ label: o.label, value: o.value || o.label })),
            custom: q.allowCustomAnswer !== false,
          }),
        );
      }
    } catch (e) {
      questionsError = true;
    }
  }
  return { thread, messages, questions, questionsError, hasMore, nextBeforePosition, topPosition, direct: true };
}

export async function getThreadStatus(cfg, id) {
  const read = await callTool(cfg, "t3_thread_read", {
    threadId: id, view: "messages", limit: 1, runLimit: 1, maxCharsPerItem: 1,
  });
  const map = await projectNames(cfg).catch(() => ({}));
  return { thread: summarize(read.thread || {}, map), direct: true };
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

export async function getActivity(cfg, id, opts) {
  const o = typeof opts === "number" ? { limit: opts } : (opts || {});
  const want = Math.max(1, Math.min(80, Math.floor(Number(o.limit) || 25)));
  const isStep = (i) => i.type !== "checkpoint" && String(i.text || i.title || "").trim().length > 0;
  const firstArgs = Object.assign(
    { threadId: id, view: "activity", limit: 100, runLimit: 10, maxCharsPerItem: 900 },
    o.beforePosition != null ? { beforePosition: o.beforePosition } : {},
  );
  const page = await callTool(cfg, "t3_thread_read", firstArgs);
  const firstRaw = page.items || [];
  const topPosition = firstRaw.reduce((m, it) => (typeof it.position === "number" && (m === null || it.position > m) ? it.position : m), null);
  let filtered = firstRaw.filter(isStep);
  let before = page.earlierPosition;
  let pagesScanned = 0;
  while (filtered.length < want && before > 0 && pagesScanned < 6) {
    pagesScanned += 1;
    const older = await callTool(cfg, "t3_thread_read", {
      threadId: id, view: "activity", limit: 100, runLimit: 10, maxCharsPerItem: 900, beforePosition: before,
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
      const line = full.split("\n").filter((l) => l.trim())[0] || full;
      return {
        id: String(i.itemId || i.position || `${i.type}_${i.updatedAt || ""}`),
        position: typeof i.position === "number" ? i.position : null,
        kind: ACTIVITY_LABEL[i.type] || i.type.replace(/_/g, " "),
        status: i.status || "",
        text: line.slice(0, 180),
        detail: full,
        truncated,
        at: i.updatedAt,
      };
    });
  return { thread: { id, status: page.thread && page.thread.status }, items, hasMore: Boolean(nextBeforePosition != null), nextBeforePosition, topPosition };
}

export function send(cfg, id, text, mode) {
  return callTool(cfg, "t3_thread_send", { threadId: id, message: text, mode: mode || "auto" });
}

export function answer(cfg, id, requestId, answers) {
  return callTool(cfg, "t3_pending_request", { action: "respond", threadId: id, requestId, answers });
}

export async function stop(cfg, id, runId) {
  const args = Object.assign({ threadId: id, reason: "Stopped from the watch" }, runId ? { runId } : {});
  const res = await callTool(cfg, "t3_thread_interrupt", args);
  return { ok: true, result: res };
}

export async function launch(cfg, projectId, text, clientRequestId) {
  const first = String(text).trim().split("\n")[0];
  const title = first.length <= 60 ? first : `${first.slice(0, 59)}…`;
  const base = Object.assign({ title, message: text, clientRequestId: clientRequestId || `bip-${Date.now()}` }, projectId ? { projectId } : { scratch: true });
  let res;
  try {
    res = await callTool(cfg, "t3_thread_launch", base);
  } catch (err) {
    // Only fall back to an inferred project model on a definite MCP tool validation failure (never transport/502/uncertain).
    if (!(err && err.toolError) || !/model|required|invalid|missing/i.test(String(err && err.message))) throw err;
    const recent = await callTool(cfg, "t3_thread_list", Object.assign({ includeSubagents: false, limit: 5 }, projectId ? { projectId } : { allProjects: true }));
    const like = (recent.threads || []).filter((t) => t.model)[0];
    if (!like) throw err;
    res = await callTool(cfg, "t3_thread_launch", Object.assign({}, base, {
      modelSelection: { instanceId: like.providerInstanceId, model: like.model },
      runtimeMode: like.runtimeMode,
    }));
  }
  return { ok: true, id: res.threadId, title };
}
