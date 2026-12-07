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

let names = { at: 0, map: {} };
async function projectNames(cfg) {
  if (Date.now() - names.at < 5 * 60 * 1000) return names.map;
  const map = {};
  const page = await callTool(cfg, "t3_project_list", { limit: 100 });
  (page.projects || []).forEach((p) => (map[p.id] = p.title || p.id));
  names = { at: Date.now(), map };
  return map;
}

function summarize(t, map) {
  return {
    id: t.threadId,
    title: t.title || "(untitled)",
    status: t.status,
    attention: t.status === "waiting" || (t.pendingRequestCount || 0) > 0,
    active: Boolean(ACTIVE[t.status]),
    project: map[t.projectId] || "",
    updatedAt: t.updatedAt,
    model: t.model || "",
  };
}

export async function listProjects(cfg) {
  const page = await callTool(cfg, "t3_project_list", { limit: 100 });
  const items = (page.projects || [])
    .filter((p) => !p.archivedAt && !p.deletedAt)
    .map((p) => ({ id: p.id, title: p.title || p.id, pinned: Boolean(p.pinnedAt), lastUsed: p.updatedAt }));
  return { items };
}

export async function listThreads(cfg, { limit, projectId }) {
  const scope = projectId ? { projectId } : { allProjects: true };
  const [page, map] = await Promise.all([
    callTool(cfg, "t3_thread_list", Object.assign({ includeSubagents: false, limit: limit || 20 }, scope)),
    projectNames(cfg).catch(() => ({})),
  ]);
  return { items: (page.threads || []).map((t) => summarize(t, map)) };
}

export async function getThread(cfg, id, limit) {
  let read = await callTool(cfg, "t3_thread_read", { threadId: id, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 6000 });
  let items = read.items || [];
  while (read.hasMore && (read.items || []).length) {
    read = await callTool(cfg, "t3_thread_read", { threadId: id, view: "messages", limit: 100, runLimit: 1, maxCharsPerItem: 6000, afterPosition: read.nextPosition });
    items = items.concat(read.items || []);
  }
  const messages = items
    .filter((i) => (i.type === "user_message" || i.type === "assistant_message" || i.type === "plan") && String(i.text || "").trim())
    .slice(-(limit || 6))
    .map((i) => {
      let text = toWatchText(i.text);
      const truncated = text.length > 2500 || Boolean(i.textTruncated);
      if (text.length > 2500) text = `${text.slice(0, 2500)}…`;
      return { role: i.type === "user_message" ? "you" : i.type === "plan" ? "plan" : "agent", text, truncated, media: [], at: i.updatedAt };
    });
  const map = await projectNames(cfg).catch(() => ({}));
  const thread = summarize(read.thread || {}, map);
  const questions = [];
  if ((read.thread && read.thread.pendingRequestCount) > 0) {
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
      // questions are best-effort
    }
  }
  return { thread, messages, questions, direct: true };
}

export async function getActivity(cfg, id, limit) {
  const n = limit || 25;
  const head = await callTool(cfg, "t3_thread_read", { threadId: id, view: "activity", limit: 1, runLimit: 1, maxCharsPerItem: 1 });
  const count = (head.thread && head.thread.itemCount) || 0;
  const page = await callTool(cfg, "t3_thread_read", {
    threadId: id, view: "activity", limit: Math.min(100, n + 10), runLimit: 1, maxCharsPerItem: 400, afterPosition: Math.max(0, count - (n + 10)),
  });
  const items = (page.items || [])
    .filter((i) => i.type !== "checkpoint" && String(i.text || i.title || "").trim())
    .slice(-n)
    .reverse()
    .map((i) => {
      const line = String(i.text || i.title || "").replace(/\r/g, "").split("\n").filter((l) => l.trim())[0] || "";
      return { kind: i.type.replace(/_/g, " "), status: i.status || "", text: toWatchText(line).slice(0, 160), at: i.updatedAt };
    });
  return { thread: { id, status: page.thread && page.thread.status }, items };
}

export function send(cfg, id, text, mode) {
  return callTool(cfg, "t3_thread_send", { threadId: id, message: text, mode: mode || "auto" });
}

export function answer(cfg, id, requestId, answers) {
  return callTool(cfg, "t3_pending_request", { action: "respond", threadId: id, requestId, answers });
}

export function stop(cfg, id) {
  return callTool(cfg, "t3_thread_interrupt", { threadId: id, reason: "Stopped from the watch" });
}

export async function launch(cfg, projectId, text) {
  const first = String(text).trim().split("\n")[0];
  const title = first.length <= 60 ? first : `${first.slice(0, 59)}…`;
  const base = Object.assign({ title, message: text, clientRequestId: `bip-${Date.now()}` }, projectId ? { projectId } : { scratch: true });
  let res;
  try {
    res = await callTool(cfg, "t3_thread_launch", base);
  } catch (err) {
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
