/**
 * Shared Server-Sent Events client for `GET /api/stream`.
 *
 * Keeps one EventSource connection for the whole UI, dispatches `message`, `run`, and `delivery`
 * events to subscribers, tracks `Last-Event-ID`, closes the stream when the tab is hidden, and
 * reopens it when visible again. Pure dispatch/merge helpers and injectable `EventSource`,
 * `document`, and timer implementations let node:test verify every branch without a browser.
 */

const READY_CONNECTING = 0;
const READY_OPEN = 1;
const READY_CLOSED = 2;

export const STREAM_EVENT_TYPES = ['message', 'run', 'delivery'];

/** Append `lastEventId` to the stream URL when resuming from a known cursor. */
export function buildStreamUrl(baseUrl, lastEventId) {
  if (!lastEventId) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}lastEventId=${encodeURIComponent(String(lastEventId))}`;
}

/** Parse a raw SSE MessageEvent into `{ type, id, data }`, or `null` if its JSON payload is invalid. */
export function parseStreamEvent(type, rawEvent) {
  if (!rawEvent) return null;
  const id = typeof rawEvent.lastEventId === 'string' && rawEvent.lastEventId.trim()
    ? rawEvent.lastEventId.trim()
    : null;
  let data = rawEvent.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  return { type, id, data };
}

/**
 * Pure event dispatcher: subscribe per event type (or `'*'` for all events) and dispatch payloads.
 * Safe to unsubscribe inside a handler; errors in one listener do not block others.
 */
export function createDispatcher() {
  const listeners = new Map();

  function subscribe(type, handler) {
    if (typeof handler !== 'function') throw new TypeError('stream subscriber must be a function');
    let set = listeners.get(type);
    if (!set) {
      set = new Set();
      listeners.set(type, set);
    }
    set.add(handler);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = listeners.get(type);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) listeners.delete(type);
    };
  }

  function dispatch(type, data, meta = { type, id: null }) {
    const exact = listeners.get(type);
    if (exact) {
      for (const fn of [...exact]) {
        try { fn(data, meta); } catch { /* isolate subscriber errors */ }
      }
    }
    const wildcard = listeners.get('*');
    if (wildcard) {
      for (const fn of [...wildcard]) {
        try { fn(data, meta); } catch { /* isolate subscriber errors */ }
      }
    }
  }

  function listenerCount(type) {
    if (type !== undefined) return listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of listeners.values()) total += set.size;
    return total;
  }

  function clear() {
    listeners.clear();
  }

  return { subscribe, dispatch, listenerCount, clear };
}

/**
 * Convert a stream `message` event owned by a run into the run-event shape used by `signalsOf`
 * and `eventItem` (`{ id, run_id, direction, kind, message, at, read_at }`).
 */
export function runEventFromStreamMessage(msg) {
  if (!msg || msg.owner_kind !== 'run') return null;
  const runId = Number(msg.owner_id);
  if (!Number.isFinite(runId)) return null;
  return {
    id: msg.id,
    run_id: runId,
    direction: msg.direction,
    kind: msg.kind,
    message: String(msg.text ?? ''),
    at: msg.at,
    read_at: msg.read_at ?? null,
  };
}

/** Upsert a `run` SSE payload into a runs array without mutating the input. */
export function mergeStreamRun(runs, runEvent, { max = 100 } = {}) {
  const list = Array.isArray(runs) ? runs : [];
  if (!runEvent || runEvent.id === undefined || runEvent.id === null) return list;
  const targetId = String(runEvent.id);
  const idx = list.findIndex((r) => r && String(r.id) === targetId);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = { ...list[idx], ...runEvent, dry_run: list[idx].dry_run ?? 0 };
    return next;
  }
  return [{ dry_run: 0, ...runEvent }, ...list].slice(0, max);
}

/** Upsert a `message` SSE payload into a messages array by `id` without mutating the input. */
export function mergeStreamMessage(messages, msg) {
  const list = Array.isArray(messages) ? messages : [];
  if (!msg || msg.id === undefined || msg.id === null) return list;
  const targetId = String(msg.id);
  const idx = list.findIndex((m) => m && String(m.id) === targetId);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = { ...list[idx], ...msg };
    return next;
  }
  return [...list, msg];
}

/**
 * Create the shared EventSource client for `GET /api/stream`.
 *
 * - Closes the EventSource when `document.hidden` becomes true (`visibilitychange`).
 * - Reopens it with the saved `Last-Event-ID` when the tab becomes visible again and notifies
 *   `onResume` listeners so views can catch up if the browser's EventSource cannot send a custom
 *   `Last-Event-ID` header on a newly constructed instance.
 * - Uses native EventSource reconnection while `readyState === CONNECTING`, and exponential
 *   backoff reconnects when `readyState === CLOSED` while the tab is visible.
 */
export function createEventStream({
  url = '/api/stream',
  EventSourceImpl = globalThis.EventSource,
  documentImpl = globalThis.document,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
  baseRetryMs = 1000,
  maxRetryMs = 30000,
  eventTypes = STREAM_EVENT_TYPES,
} = {}) {
  const dispatcher = createDispatcher();
  const statusListeners = new Set();
  const resumeListeners = new Set();

  let source = null;
  let state = 'idle';
  let lastEventId = null;
  let retryAttempt = 0;
  let retryTimer = null;
  let started = false;
  let visibilityAttached = false;

  function setState(next) {
    if (state === next) return;
    state = next;
    for (const fn of [...statusListeners]) {
      try { fn(state, { lastEventId, retryAttempt }); } catch { /* ignore listener errors */ }
    }
  }

  function clearRetry() {
    if (retryTimer !== null) {
      clearTimeoutImpl(retryTimer);
      retryTimer = null;
    }
  }

  function teardownSource() {
    if (!source) return;
    const current = source;
    source = null;
    try { current.close(); } catch { /* ignore */ }
  }

  function isHidden() {
    return Boolean(documentImpl && documentImpl.hidden);
  }

  function scheduleReconnect() {
    if (!started || isHidden() || retryTimer !== null) return;
    const delay = Math.min(maxRetryMs, baseRetryMs * (2 ** retryAttempt));
    retryAttempt += 1;
    setState('reconnecting');
    retryTimer = setTimeoutImpl(() => {
      retryTimer = null;
      if (started && !isHidden()) openSource();
    }, delay);
  }

  function openSource() {
    if (!started || !EventSourceImpl) {
      setState('closed');
      return;
    }
    if (isHidden()) {
      teardownSource();
      clearRetry();
      setState('paused');
      return;
    }
    teardownSource();
    clearRetry();
    setState(retryAttempt > 0 ? 'reconnecting' : 'connecting');

    const targetUrl = buildStreamUrl(url, lastEventId);
    const es = lastEventId
      ? new EventSourceImpl(targetUrl, { headers: { 'Last-Event-ID': lastEventId } })
      : new EventSourceImpl(targetUrl);
    source = es;

    const onOpen = () => {
      if (source !== es || !started) return;
      retryAttempt = 0;
      setState('open');
    };

    const onError = () => {
      if (source !== es || !started) return;
      if (isHidden()) {
        teardownSource();
        clearRetry();
        setState('paused');
        return;
      }
      if (es.readyState === READY_CONNECTING) {
        // Native browser reconnect preserves Last-Event-ID automatically.
        setState('reconnecting');
        return;
      }
      if (es.readyState === READY_CLOSED) {
        teardownSource();
        scheduleReconnect();
        return;
      }
      setState('reconnecting');
    };

    es.addEventListener('open', onOpen);
    es.addEventListener('error', onError);
    if (es.readyState === READY_OPEN) onOpen();

    for (const type of eventTypes) {
      es.addEventListener(type, (ev) => {
        if (source !== es || !started) return;
        if (state !== 'open') onOpen();
        const parsed = parseStreamEvent(type, ev);
        if (!parsed) return;
        if (parsed.id) lastEventId = parsed.id;
        dispatcher.dispatch(type, parsed.data, { type, id: parsed.id });
      });
    }
  }

  const onVisibilityChange = () => {
    if (!started) return;
    if (isHidden()) {
      clearRetry();
      teardownSource();
      setState('paused');
      return;
    }
    if (!source) {
      retryAttempt = 0;
      openSource();
      for (const fn of [...resumeListeners]) {
        try { fn({ lastEventId }); } catch { /* ignore listener errors */ }
      }
    }
  };

  function attachVisibility() {
    if (visibilityAttached || !documentImpl?.addEventListener) return;
    documentImpl.addEventListener('visibilitychange', onVisibilityChange);
    visibilityAttached = true;
  }

  function detachVisibility() {
    if (!visibilityAttached || !documentImpl?.removeEventListener) return;
    documentImpl.removeEventListener('visibilitychange', onVisibilityChange);
    visibilityAttached = false;
  }

  function connect() {
    if (started && (source || isHidden())) return;
    started = true;
    clearRetry();
    attachVisibility();
    if (isHidden()) {
      setState('paused');
      return;
    }
    openSource();
  }

  function close() {
    started = false;
    detachVisibility();
    clearRetry();
    teardownSource();
    setState('closed');
  }

  function onStatus(handler) {
    statusListeners.add(handler);
    return () => { statusListeners.delete(handler); };
  }

  function onResume(handler) {
    resumeListeners.add(handler);
    return () => { resumeListeners.delete(handler); };
  }

  return {
    connect,
    close,
    subscribe: dispatcher.subscribe,
    dispatch: dispatcher.dispatch,
    listenerCount: dispatcher.listenerCount,
    onStatus,
    onResume,
    get state() { return state; },
    get lastEventId() { return lastEventId; },
    get retryAttempt() { return retryAttempt; },
    get connected() { return source !== null; },
  };
}
