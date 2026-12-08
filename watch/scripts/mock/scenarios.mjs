// Mock screens for the UI council. Each scenario = page + params + mocked side-service responses.
const now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();
const ahead = (m) => new Date(now + m * 60000).toISOString();

const threads = [
  { id: "t1", title: "Fix OAuth redirect loop on Safari", status: "waiting", attention: true, active: false, pendingRequestCount: 1, project: "web-app", updatedAt: ago(2) },
  { id: "t2", title: "Refactor billing service to use Stripe webhooks", status: "running", attention: false, active: true, project: "billing", updatedAt: ago(0.5) },
  { id: "t3", title: "Write migration for user_settings table", status: "running", attention: false, active: true, project: "web-app", updatedAt: ago(4) },
  { id: "t4", title: "Investigate flaky e2e test in checkout", status: "failed", attention: false, active: false, project: "web-app", updatedAt: ago(38) },
  { id: "t5", title: "Bump dependencies and fix type errors", status: "completed", attention: false, active: false, project: "T3Bip6", updatedAt: ago(130) },
  { id: "t6", title: "Draft release notes for v2.4", status: "completed", attention: false, active: false, project: "docs", updatedAt: ago(60 * 26) },
];

const threadGet = {
  thread: { id: "t2", title: "Refactor billing service to use Stripe webhooks", status: "running", active: true, activeRunId: "r1", updatedAt: ago(1), pendingRequestCount: 0 },
  messages: [
    { id: "m1", role: "you", text: "Move the billing sync off the cron job and onto Stripe webhooks. Keep idempotency keys.", at: ago(14) },
    { id: "m2", role: "assistant", text: "I'll add a /webhooks/stripe endpoint, verify signatures, and store processed event ids so retries are idempotent. The cron job will stay behind a feature flag until we confirm parity.", at: ago(12) },
    { id: "m3", role: "assistant", text: "Done with the endpoint and signature check. Tests pass locally (42 passed). Next I'm wiring invoice.paid and customer.subscription.updated handlers, then removing the cron path behind BILLING_WEBHOOKS=1.", at: ago(1), media: [{ id: "md1", kind: "image", label: "test-report.png" }] },
  ],
  questions: [], hasMore: true, nextBeforePosition: 10, topPosition: 20,
};

const threadQ = {
  thread: { id: "t1", title: "Fix OAuth redirect loop on Safari", status: "waiting", attention: true, active: false, updatedAt: ago(2), pendingRequestCount: 1 },
  messages: [
    { id: "q1", role: "assistant", text: "Safari drops the SameSite=None cookie on the cross-site redirect, so the session never sticks and the callback loops. I can fix it two ways.", at: ago(2) },
  ],
  questions: [{
    requestId: "rq1", id: "qa", header: "Cookie fix", question: "Which approach should I take for the session cookie?", custom: true,
    options: [{ label: "Same-site callback domain", value: "a" }, { label: "Partitioned cookie (CHIPS)", value: "b" }],
  }],
  hasMore: false, nextBeforePosition: null, topPosition: 3,
};

const activity = {
  thread: { id: "t2", status: "running" },
  items: [
    { id: "a1", kind: "Command", status: "inProgress", text: "npm test -- billing", detail: "npm test -- billing", at: ago(0.5) },
    { id: "a2", kind: "Edit", status: "completed", text: "src/billing/webhooks.ts", detail: "src/billing/webhooks.ts (+84 −12): add signature verification and processed-event store", at: ago(2) },
    { id: "a3", kind: "Command", status: "failed", text: "npx tsc --noEmit", detail: "npx tsc --noEmit\nsrc/billing/sync.ts(41,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.", at: ago(5) },
    { id: "a4", kind: "Search", status: "completed", text: "rg \"cron\" src/billing", detail: "rg \"cron\" src/billing", at: ago(7) },
  ],
  hasMore: true, nextBeforePosition: 30, topPosition: 40,
};

const projects = {
  items: [
    { id: "p1", title: "web-app", pinned: true, attentionCount: 1, activeCount: 1, lastUsed: ago(2) },
    { id: "p2", title: "billing", pinned: false, attentionCount: 0, activeCount: 1, lastUsed: ago(1) },
    { id: "p3", title: "T3Bip6", pinned: true, attentionCount: 0, activeCount: 0, lastUsed: ago(130) },
    { id: "p4", title: "docs", pinned: false, attentionCount: 0, activeCount: 0, lastUsed: ago(60 * 26) },
    { id: "p5", title: "infrastructure-terraform-modules", pinned: false, attentionCount: 0, activeCount: 0, lastUsed: ago(60 * 24 * 6) },
  ],
  total: 5, nextOffset: null,
};

const usage = {
  checkedAt: ago(1),
  providers: [
    { id: "codex", name: "Codex", resetCredits: 1, minLeft: 12, windows: [
      { id: "5h", label: "5-hour", left: 12, resetsAt: ahead(47) },
      { id: "wk", label: "Weekly", left: 58, resetsAt: ahead(60 * 50) },
    ] },
    { id: "claude", name: "Claude", resetCredits: 0, minLeft: 41, windows: [
      { id: "5h", label: "5-hour", left: 41, resetsAt: ahead(130) },
      { id: "wk", label: "Weekly", left: 77, resetsAt: ahead(60 * 24 * 3) },
    ] },
  ],
  other: [{ id: "cursor", name: "Grok", note: "not signed in" }],
};

const err = (m) => ({ __error: m });

export const scenarios = [
  { name: "01-home", page: "home", params: {}, responses: { "threads.list": (p) => {
    const all = threads.concat(threads.map((t, i) => ({ ...t, id: `x${i}`, attention: false, active: false, status: "completed", pendingRequestCount: 0, updatedAt: ago(60 * 30 + i) })));
    const start = p.cursor || 0;
    const items = all.slice(start, start + (p.limit || 20));
    return { items, nextCursor: start + items.length < all.length + 5 ? start + items.length : null };
  } } },
  { name: "02-home-calm", page: "home", params: {}, responses: { "threads.list": { items: threads.slice(4).map((t) => ({ ...t })), nextCursor: null } } },
  { name: "03-home-offline", page: "home", params: {}, responses: { "threads.list": err("Phone app not connected") } },
  { name: "03b-home-offline-cached", page: "home", params: {}, storage: { t3_home_threads_v1: JSON.stringify({ threads: threads.slice(0, 5), nextCursor: null, at: now - 600000 }) },
    responses: { "threads.list": err("Phone app not connected") } },
  { name: "16-viewer-error", page: "viewer", params: { id: "md1", kind: "image", label: "test-report.png" }, responses: { "media.info": err("PC bridge unreachable") } },
  { name: "04-home-project", page: "home", params: { projectId: "p1", projectTitle: "web-app" }, responses: { "threads.list": { items: [threads[0], threads[2], threads[3]], nextCursor: null } } },
  { name: "04b-home-project-error", page: "home", params: { projectId: "p1", projectTitle: "web-app" }, responses: { "threads.list": err("Phone app not connected") } },
  { name: "05-thread", page: "thread", params: { id: "t2", title: threadGet.thread.title }, responses: { "thread.get": threadGet } },
  { name: "05b-thread-error", page: "thread", params: { id: "t2", title: threadGet.thread.title }, responses: { "thread.get": err("Phone app not connected") } },
  { name: "06-thread-question", page: "thread", params: { id: "t1", title: threadQ.thread.title }, responses: { "thread.get": threadQ } },
  { name: "07-actions", page: "actions", params: { id: "t2", title: threadGet.thread.title, active: true, runId: "r1" }, responses: { "thread.status": { thread: threadGet.thread } } },
  { name: "08-compose-empty", page: "compose", params: { id: "t2", title: threadGet.thread.title, target: "thread", mode: "voice" }, responses: {} },
  { name: "09-compose-draft", page: "compose", params: { id: "t2", title: threadGet.thread.title, target: "thread", mode: "voice" }, responses: {},
    after: (pg) => { pg.state.text = "Looks good. Also add a retry with exponential backoff for failed webhook deliveries and log the event id."; pg.render(); } },
  { name: "10-quick", page: "quick", params: { id: "t2", title: threadGet.thread.title }, responses: { "config.get": {} } },
  { name: "11-projects", page: "projects", params: {}, responses: { "projects.list": projects } },
  { name: "11b-projects-error", page: "projects", params: {}, responses: { "projects.list": err("PC bridge unreachable") } },
  { name: "12-usage", page: "usage", params: {}, responses: { "usage.get": usage } },
  { name: "12b-usage-error", page: "usage", params: {}, responses: { "usage.get": err("T3 session expired") } },
  { name: "13-activity", page: "activity", params: { id: "t2", title: threadGet.thread.title }, responses: { "thread.activity": activity } },
  { name: "13b-activity-error", page: "activity", params: { id: "t2", title: threadGet.thread.title }, responses: { "thread.activity": err("Request timed out") } },
  { name: "14-remote", page: "remote", params: { threadId: "t2" }, responses: { "remote.open": new Promise(() => {}) } },
  { name: "14b-remote-error", page: "remote", params: { threadId: "t2" }, responses: { "remote.open": err("PC bridge offline") } },
  { name: "15-viewer", page: "viewer", params: { id: "md1", kind: "image", label: "test-report.png" }, responses: { "media.info": new Promise(() => {}) } },
];
