// Receives images the side service pushes over Bluetooth and lets pages wait
// for a specific one. Arrived images are remembered for the app session.

const waiters = {};

function store() {
  return getApp()._options.globalData.images;
}

export function imageKey(key, index) {
  return `${key}_${index || 0}`;
}

export function cachedImage(key, index) {
  return store()[imageKey(key, index)] || null;
}

/** Hook this up as the page's ZML onReceivedFile. */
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
      list.forEach((w) => w.resolve(path));
    } else {
      list.forEach((w) => w.reject(new Error("Transfer failed")));
    }
  });
}

/** Resolves with the image path once it has arrived (or immediately if it already has). */
export function waitForImage(key, index, timeoutMs = 60000) {
  const k = imageKey(key, index);
  const have = store()[k];
  if (have) return Promise.resolve(have);
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject };
    (waiters[k] = waiters[k] || []).push(entry);
    setTimeout(() => {
      const list = waiters[k];
      if (!list || list.indexOf(entry) < 0) return;
      list.splice(list.indexOf(entry), 1);
      reject(new Error("Timed out waiting for the image"));
    }, timeoutMs);
  });
}
