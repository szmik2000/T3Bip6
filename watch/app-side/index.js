// Side service: runs inside the Zepp app on the phone. It is the watch's only
// route to the network, so it relays every watch request to the PC bridge and
// turns rendered PNG pages into watch images sent over Bluetooth.
import { BaseSideService, settingsLib } from "@zeppos/zml/base-side";

function config() {
  const url = String(settingsLib.getItem("bridgeUrl") || "").trim().replace(/\/+$/, "");
  const key = String(settingsLib.getItem("apiKey") || "").trim();
  return { url, key };
}

function requireConfig() {
  const c = config();
  if (!c.url || !c.key) throw new Error("Set the bridge URL and API key in the Zepp app (T3 Chat settings).");
  return c;
}

async function api(method, path, body) {
  const { url, key } = requireConfig();
  const res = await fetch({
    url: url + path,
    method,
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = res.body;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch (e) {
      // keep raw text
    }
  }
  if (res.status >= 400) throw new Error((data && data.error) || `Bridge error ${res.status}`);
  return data;
}

function download(url, filePath, headers) {
  return new Promise((resolve, reject) => {
    const task = network.downloader.downloadFile({ url, timeout: 60000, headers, filePath });
    task.onSuccess = (e) => {
      if (e.statusCode && e.statusCode >= 400) reject(new Error(`Download failed (${e.statusCode})`));
      else resolve(e.filePath || e.tempFilePath || filePath);
    };
    task.onFail = (e) => reject(new Error((e && e.message) || "Download failed"));
  });
}

AppSideService(
  BaseSideService({
    onInit() {},
    onRun() {},
    onDestroy() {},

    /** Renders a page on the bridge, converts it for the watch and queues it over Bluetooth. */
    async sendPage({ key, index }) {
      const { url, key: apiKey } = requireConfig();
      const name = `t3b_${key}_${index}`;
      const raw = await download(`${url}/api/render/${key}/${index}.png`, `data://download/${name}_raw.png`, { "x-api-key": apiKey });
      const converted = await image.convert({ filePath: raw, targetFilePath: `data://download/${name}.png` });
      const target = (converted && converted.targetFilePath) || `data://download/${name}.png`;
      this.sendFile(target, { key: String(key), index: String(index), name });
      return { queued: true, name };
    },

    /** Runs a remote-view action, then pushes the new screenshot unless the watch already has it. */
    async remote(path, body, have) {
      const frame = body === undefined ? await api("GET", path) : await api("POST", path, body);
      if (frame && frame.key && frame.key !== have) await this.sendPage({ key: frame.key, index: 0 });
      return frame;
    },

    onRequest(req, res) {
      const p = req.params || {};
      const reply = (promise) =>
        promise.then(
          (data) => res(null, data),
          (err) => res({ message: (err && err.message) || String(err) }),
        );
      switch (req.method) {
        case "config.get": {
          const c = config();
          const quick = String(settingsLib.getItem("quickReplies") || "")
            .split(/\||\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          return res(null, { configured: Boolean(c.url && c.key), url: c.url, quickReplies: quick });
        }
        case "projects.list":
          return reply(api("GET", "/api/projects"));
        case "threads.list":
          return reply(api("GET", `/api/threads?limit=${p.limit || 20}${p.projectId ? `&projectId=${encodeURIComponent(p.projectId)}` : ""}`));
        case "thread.launch":
          return reply(api("POST", "/api/threads", { projectId: p.projectId, text: p.text }));
        case "thread.stop":
          return reply(api("POST", `/api/threads/${encodeURIComponent(p.id)}/stop`, {}));
        case "thread.activity":
          return reply(api("GET", `/api/threads/${encodeURIComponent(p.id)}/activity?limit=${p.limit || 25}`));
        case "remote.open":
          return reply(this.remote("/api/remote/open", { threadId: p.threadId, zoom: p.zoom }, p.have));
        case "remote.frame":
          return reply(this.remote("/api/remote/frame", undefined, p.have));
        case "remote.tap":
          return reply(this.remote("/api/remote/tap", { x: p.x, y: p.y, w: p.w, h: p.h }, p.have));
        case "remote.scroll":
          return reply(this.remote("/api/remote/scroll", { dy: p.dy }, p.have));
        case "remote.type":
          return reply(this.remote("/api/remote/type", { text: p.text, submit: Boolean(p.submit) }, p.have));
        case "remote.key":
          return reply(this.remote("/api/remote/key", { key: p.key }, p.have));
        case "thread.get":
          return reply(api("GET", `/api/threads/${encodeURIComponent(p.id)}?limit=${p.limit || 6}`));
        case "thread.send":
          return reply(api("POST", `/api/threads/${encodeURIComponent(p.id)}/messages`, { text: p.text, mode: p.mode || "auto" }));
        case "thread.answer":
          return reply(api("POST", `/api/threads/${encodeURIComponent(p.id)}/answers`, { requestId: p.requestId, answers: p.answers }));
        case "media.info":
          return reply(api("GET", `/api/media/${p.id}${p.query ? `?${p.query}` : ""}`));
        case "media.page":
          return reply(this.sendPage(p));
        default:
          return res({ message: `Unknown method ${req.method}` });
      }
    },
  }),
);
