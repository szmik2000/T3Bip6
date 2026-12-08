// Shared cross-page send lock store (Compose + Quick) backed by app.globalData.
// Prevents duplicate dispatches across page reopens and between Quick <-> Compose for the same thread & text,
// clears launch clientRequestIds after successful launches so intentional repeat launches get fresh IDs,
// and notifies active listeners whenever a lock state changes.

export const LOCK_TTL_MS = 10 * 60 * 1000;
export const INFLIGHT_TTL_MS = 65 * 1000;

function root() {
  const gd = getApp()._options.globalData;
  if (!gd.sendLockStore) {
    gd.sendLockStore = {
      inflight: Object.create(null),
      uncertain: Object.create(null),
      uncertainTimedOut: Object.create(null),
      launchIds: Object.create(null),
      listeners: [],
    };
  }
  return gd.sendLockStore;
}

export function replyKey(threadId, text) {
  return `thread\0${threadId || ""}\0\0\0${text}`;
}

export function composeKey({ target, id, projectId, requestId, questionId }, text) {
  if (target === "thread") return replyKey(id, text);
  return `${target || "thread"}\0${id || projectId || ""}\0${requestId || ""}\0${questionId || ""}\0${text}`;
}

export function isInFlight(key) {
  const map = root().inflight;
  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  if (Date.now() - map[key] > INFLIGHT_TTL_MS) {
    delete map[key];
    return false;
  }
  return true;
}

export function isUncertain(key) {
  const r = root();
  const map = r.uncertain;
  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  if (Date.now() - map[key] > LOCK_TTL_MS) {
    delete map[key];
    if (r.uncertainTimedOut) delete r.uncertainTimedOut[key];
    return false;
  }
  return true;
}

export function isUncertainTimeout(key) {
  if (!isUncertain(key)) return false;
  const r = root();
  return Boolean(r.uncertainTimedOut && r.uncertainTimedOut[key]);
}

export function remainingTtlMs(key) {
  const r = root();
  let earliest = Infinity;
  if (Object.prototype.hasOwnProperty.call(r.inflight, key)) {
    const rem = INFLIGHT_TTL_MS - (Date.now() - r.inflight[key]);
    if (rem > 0 && rem < earliest) earliest = rem;
  }
  if (Object.prototype.hasOwnProperty.call(r.uncertain, key)) {
    const rem = LOCK_TTL_MS - (Date.now() - r.uncertain[key]);
    if (rem > 0 && rem < earliest) earliest = rem;
  }
  return earliest;
}

export function markInFlight(key) {
  root().inflight[key] = Date.now();
  notify({ type: "inflight", key });
}

export function markSucceeded(key) {
  const r = root();
  delete r.inflight[key];
  delete r.uncertain[key];
  if (r.uncertainTimedOut) delete r.uncertainTimedOut[key];
  // Clear successful launch clientRequestId so a later intentional launch with identical text starts a new thread.
  delete r.launchIds[key];
  notify({ type: "succeeded", key });
}

export function markFailed(key, { uncertain = false, lockUncertain = true, timedOut = false } = {}) {
  const r = root();
  delete r.inflight[key];
  if (uncertain && lockUncertain) {
    r.uncertain[key] = Date.now();
    if (!r.uncertainTimedOut) r.uncertainTimedOut = Object.create(null);
    if (timedOut) r.uncertainTimedOut[key] = true;
    else delete r.uncertainTimedOut[key];
  }
  notify({ type: uncertain ? "uncertain" : "failed", key });
}

export function clearUncertain(key) {
  const r = root();
  if (Object.prototype.hasOwnProperty.call(r.uncertain, key)) {
    delete r.uncertain[key];
    if (r.uncertainTimedOut) delete r.uncertainTimedOut[key];
    notify({ type: "cleared", key });
  }
}

export function clearThreadUncertain(threadId) {
  const r = root();
  const prefix = `thread\0${threadId || ""}\0\0\0`;
  Object.keys(r.uncertain).forEach((k) => {
    if (k.indexOf(prefix) === 0) {
      delete r.uncertain[k];
      if (r.uncertainTimedOut) delete r.uncertainTimedOut[k];
    }
  });
  notify({ type: "cleared", threadId });
}

export function getLaunchId(key) {
  const map = root().launchIds;
  if (!Object.prototype.hasOwnProperty.call(map, key)) {
    map[key] = `bip-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  }
  return map[key];
}

export function subscribe(fn) {
  root().listeners.push(fn);
}

export function unsubscribe(fn) {
  const list = root().listeners;
  const idx = list.indexOf(fn);
  if (idx >= 0) list.splice(idx, 1);
}

function notify(evt) {
  root().listeners.slice().forEach((fn) => {
    try { fn(evt); } catch (e) { /* ignore */ }
  });
}
