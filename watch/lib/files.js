// Receives images the side service pushes over Bluetooth and lets pages wait
// for a specific one. Cleans up leftover files on startup and enforces a 16-file LRU cap.
import { readdirSync, rmSync } from "@zos/fs";

const MAX_CACHED_FILES = 16;
const waiters = {};

function store() {
  return getApp()._options.globalData.images;
}

function orderList() {
  const gd = getApp()._options.globalData;
  if (!gd.imageOrder) gd.imageOrder = [];
  return gd.imageOrder;
}

/** Removes a file under Zepp's /data directory (strips data:// prefix per @zos/fs contract). */
function removeWatchFile(filePath) {
  if (!filePath) return true;
  const rel = String(filePath).replace(/^data:\/\//i, "").replace(/^\/+/, "");
  const candidates = rel && rel !== filePath ? [rel, filePath] : [filePath];
  for (const p of candidates) {
    try {
      const res = rmSync({ path: p });
      if (res === 0) return true;
    } catch (e) {
      // try fallback spelling
    }
  }
  return false;
}

/** Deletes leftover t3b_* images from earlier app sessions so watch flash never fills up. */
export function cleanupStaleFiles() {
  try {
    const files = readdirSync({ path: "download" });
    if (!Array.isArray(files)) return;
    for (const f of files) {
      if (typeof f === "string" && f.indexOf("t3b_") === 0) {
        removeWatchFile(`download/${f}`);
      }
    }
  } catch (e) {
    // download folder doesn't exist yet
  }
}

function pruneFiles(keepKey) {
  const order = orderList();
  const map = store();
  let scanned = 0;
  while (order.length > MAX_CACHED_FILES && scanned < order.length) {
    scanned += 1;
    const oldKey = order.shift();
    if (!oldKey || oldKey === keepKey) {
      if (oldKey) order.push(oldKey);
      continue;
    }
    const oldPath = map[oldKey];
    if (!oldPath || removeWatchFile(oldPath)) {
      delete map[oldKey];
    } else {
      // Keep tracking paths we couldn't delete yet rather than silently leaking them.
      order.push(oldKey);
      console.log("prune failed:", oldPath);
    }
  }
}

export function imageKey(key, index) {
  return `${key}_${index || 0}`;
}

export function cachedImage(key, index) {
  const k = imageKey(key, index);
  const path = store()[k];
  if (path) {
    const order = orderList();
    const idx = order.indexOf(k);
    if (idx >= 0) order.splice(idx, 1);
    order.push(k);
  }
  return path || null;
}

/** Drops locally cached pages for a media key (optionally keeping the currently displayed file on disk while re-rendering). */
export function evictKey(key, keepIndex = -1) {
  if (!key) return;
  const prefix = `${key}_`;
  const keepKey = keepIndex >= 0 ? imageKey(key, keepIndex) : "";
  const map = store();
  const order = orderList();
  Object.keys(map).forEach((k) => {
    if (k.indexOf(prefix) === 0) {
      if (k !== keepKey) removeWatchFile(map[k]);
      delete map[k];
      const idx = order.indexOf(k);
      if (idx >= 0) order.splice(idx, 1);
    }
  });
}

/** Hook this up once on BaseApp's onReceivedFile (in app.js). */
export function handleReceivedFile(fileObj) {
  if (!fileObj) return;
  fileObj.on("change", (e) => {
    const ready = e && e.data && e.data.readyState;
    if (ready !== "transferred" && ready !== "error") return;
    let params = fileObj.params || {};
    if (typeof params === "string") {
      try {
        params = JSON.parse(params);
      } catch (err) {
        params = {};
      }
    }
    const k = imageKey(params.key, params.index);
    const list = waiters[k] || [];
    delete waiters[k];
    if (ready === "transferred") {
      const path = fileObj.filePath || `data://download/${fileObj.fileName}`;
      console.log("received", k, path);
      store()[k] = path;
      const order = orderList();
      const idx = order.indexOf(k);
      if (idx >= 0) order.splice(idx, 1);
      order.push(k);
      pruneFiles(k);
      list.forEach((w) => { clearTimeout(w.timer); w.resolve(path); });
    } else {
      list.forEach((w) => { clearTimeout(w.timer); w.reject(new Error("Transfer failed")); });
    }
  });
}

/** Resolves with the image path once it arrives. Returned promise has a `.cancel()` method for RPC failures. */
export function waitForImage(key, index, timeoutMs = 90000) {
  const k = imageKey(key, index);
  const have = cachedImage(key, index);
  if (have) {
    const done = Promise.resolve(have);
    done.cancel = () => {};
    return done;
  }
  let cancelFn = () => {};
  const promise = new Promise((resolve, reject) => {
    const entry = { resolve, reject, timer: null };
    const remove = () => {
      clearTimeout(entry.timer);
      const list = waiters[k];
      if (!list) return false;
      const idx = list.indexOf(entry);
      if (idx < 0) return false;
      list.splice(idx, 1);
      if (!list.length) delete waiters[k];
      return true;
    };
    cancelFn = () => { remove(); };
    entry.timer = setTimeout(() => {
      if (remove()) reject(new Error("Timed out waiting for the image"));
    }, timeoutMs);
    (waiters[k] = waiters[k] || []).push(entry);
  });
  promise.cancel = cancelFn;
  return promise;
}
