import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  STREAM_EVENT_TYPES,
  buildStreamUrl,
  createDispatcher,
  createEventStream,
  mergeStreamMessage,
  mergeStreamRun,
  parseStreamEvent,
  runEventFromStreamMessage,
} from '../web/stream.js';

function createFakeEventSourceClass() {
  const instances = [];
  class FakeEventSource {
    constructor(url, options = null) {
      this.url = url;
      this.options = options;
      this.readyState = 0; // CONNECTING
      this.closed = false;
      this.listeners = new Map();
      instances.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    emit(type, event = {}) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }

    open() {
      this.readyState = 1; // OPEN
      this.emit('open', {});
    }

    fail(readyState = 2) {
      this.readyState = readyState;
      this.emit('error', {});
    }

    close() {
      this.closed = true;
      this.readyState = 2; // CLOSED
    }
  }
  return { FakeEventSource, instances };
}

function createFakeDocument(initialHidden = false) {
  const listeners = new Map();
  return {
    hidden: initialHidden,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    setHidden(nextHidden) {
      this.hidden = Boolean(nextHidden);
      for (const fn of [...(listeners.get('visibilitychange') ?? [])]) fn({});
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    setTimeout(fn, delay) {
      const id = nextId++;
      scheduled.set(id, { id, fn, delay });
      return id;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
    pending() {
      return [...scheduled.values()];
    },
    flushNext() {
      const next = scheduled.values().next().value;
      if (!next) return false;
      scheduled.delete(next.id);
      next.fn();
      return true;
    },
  };
}

test('createDispatcher dispatches per event type, supports wildcard, unsubscribes safely, and isolates errors', () => {
  const dispatcher = createDispatcher();
  const seen = [];

  assert.throws(() => dispatcher.subscribe('run', 'not-a-fn'), TypeError);

  const unsubRun = dispatcher.subscribe('run', (data, meta) => {
    seen.push(['run', data.id, meta.id]);
    unsubRun();
  });
  dispatcher.subscribe('run', () => { throw new Error('boom'); });
  dispatcher.subscribe('run', (data) => { seen.push(['run-2', data.id]); });
  dispatcher.subscribe('message', (data) => { seen.push(['message', data.id]); });
  dispatcher.subscribe('delivery', (data) => { seen.push(['delivery', data.message_id]); });
  const unsubAll = dispatcher.subscribe('*', (data, meta) => { seen.push(['*', meta.type, data.id ?? data.message_id]); });

  assert.equal(dispatcher.listenerCount('run'), 3);
  assert.equal(dispatcher.listenerCount(), 6);

  dispatcher.dispatch('run', { id: 7 }, { type: 'run', id: '1:7:0:0' });
  dispatcher.dispatch('message', { id: 12 }, { type: 'message', id: '12:7:0:0' });
  dispatcher.dispatch('delivery', { message_id: 12 }, { type: 'delivery', id: '12:7:0:1' });
  // Second run dispatch must not hit the unsubscribed first listener.
  dispatcher.dispatch('run', { id: 8 }, { type: 'run', id: '12:8:0:1' });

  assert.deepEqual(seen, [
    ['run', 7, '1:7:0:0'],
    ['run-2', 7],
    ['*', 'run', 7],
    ['message', 12],
    ['*', 'message', 12],
    ['delivery', 12],
    ['*', 'delivery', 12],
    ['run-2', 8],
    ['*', 'run', 8],
  ]);

  unsubRun(); // idempotent double unsubscribe
  unsubAll();
  assert.equal(dispatcher.listenerCount('*'), 0);
  dispatcher.clear();
  assert.equal(dispatcher.listenerCount(), 0);
});

test('parseStreamEvent, buildStreamUrl, runEventFromStreamMessage, mergeStreamRun and mergeStreamMessage are pure', () => {
  assert.equal(buildStreamUrl('/api/stream', null), '/api/stream');
  assert.equal(buildStreamUrl('/api/stream', '1:2:3:4'), '/api/stream?lastEventId=1%3A2%3A3%3A4');
  assert.equal(buildStreamUrl('/api/stream?foo=1', '1:2:3:4'), '/api/stream?foo=1&lastEventId=1%3A2%3A3%3A4');

  assert.deepEqual(
    parseStreamEvent('message', { lastEventId: ' 9:1:0:0 ', data: '{"id":9,"text":"hi"}' }),
    { type: 'message', id: '9:1:0:0', data: { id: 9, text: 'hi' } },
  );
  assert.equal(parseStreamEvent('message', { lastEventId: '9:1:0:0', data: '{bad json' }), null);
  assert.equal(parseStreamEvent('message', null), null);

  assert.deepEqual(
    runEventFromStreamMessage({ id: 5, owner_kind: 'run', owner_id: '42', direction: 'out', kind: 'question', text: 'Proceed?', at: '2026-12-13T10:00:00Z' }),
    { id: 5, run_id: 42, direction: 'out', kind: 'question', message: 'Proceed?', at: '2026-12-13T10:00:00Z', read_at: null },
  );
  assert.equal(runEventFromStreamMessage({ id: 6, owner_kind: 'team', owner_id: 'abc', text: 'hi' }), null);
  assert.equal(runEventFromStreamMessage({ id: 7, owner_kind: 'run', owner_id: 'NaN', text: 'hi' }), null);

  const runs = [{ id: 1, kind: 'member', status: 'running', dry_run: 0, task: 'fix bug' }];
  const updated = mergeStreamRun(runs, { id: 1, status: 'ok', phase: 'finished', summary: 'Fixed' });
  assert.equal(runs[0].status, 'running', 'does not mutate input runs');
  assert.equal(updated.length, 1);
  assert.equal(updated[0].status, 'ok');
  assert.equal(updated[0].task, 'fix bug', 'preserves existing fields on merge');

  const prepended = mergeStreamRun(updated, { id: 2, kind: 'agent', status: 'running' }, { max: 1 });
  assert.deepEqual(prepended.map((r) => r.id), [2], 'respects max cap');

  const msgs = [{ id: 10, direction: 'in', text: 'Hello' }];
  const withReply = mergeStreamMessage(msgs, { id: 11, direction: 'out', text: 'Hi' });
  assert.equal(msgs.length, 1, 'does not mutate input messages');
  assert.deepEqual(withReply.map((m) => m.id), [10, 11]);
  const deduped = mergeStreamMessage(withReply, { id: 11, direction: 'out', text: 'Hi!' });
  assert.equal(deduped.length, 2);
  assert.equal(deduped[1].text, 'Hi!');
});

test('createEventStream dispatches message, run, and delivery events by type and tracks Last-Event-ID', () => {
  const { FakeEventSource, instances } = createFakeEventSourceClass();
  const doc = createFakeDocument(false);
  const stream = createEventStream({
    url: '/api/stream',
    EventSourceImpl: FakeEventSource,
    documentImpl: doc,
  });

  assert.deepEqual(STREAM_EVENT_TYPES, ['message', 'run', 'delivery']);

  const received = { message: [], run: [], delivery: [], all: [] };
  stream.subscribe('message', (data, meta) => received.message.push({ data, meta }));
  stream.subscribe('run', (data, meta) => received.run.push({ data, meta }));
  stream.subscribe('delivery', (data, meta) => received.delivery.push({ data, meta }));
  stream.subscribe('*', (data, meta) => received.all.push({ type: meta.type, id: meta.id }));

  const states = [];
  stream.onStatus((s) => states.push(s));

  stream.connect();
  assert.equal(instances.length, 1);
  assert.equal(instances[0].url, '/api/stream');
  assert.equal(stream.state, 'connecting');

  instances[0].open();
  assert.equal(stream.state, 'open');

  instances[0].emit('run', {
    lastEventId: '0:15:0:0',
    data: JSON.stringify({ id: 15, kind: 'member', status: 'running', phase: 'started', member_id: 'm1' }),
  });
  instances[0].emit('message', {
    lastEventId: '42:15:0:0',
    data: JSON.stringify({ id: 42, owner_kind: 'team', owner_id: 't1', direction: 'out', kind: 'question', text: 'Ship?' }),
  });
  instances[0].emit('delivery', {
    lastEventId: '42:15:0:3',
    data: JSON.stringify({ message_id: 42, channel: 'telegram', status: 'delivered' }),
  });
  // Invalid JSON must be ignored without advancing lastEventId or throwing.
  instances[0].emit('message', { lastEventId: '99:99:99:99', data: 'not-json' });

  assert.equal(received.run.length, 1);
  assert.equal(received.run[0].data.id, 15);
  assert.equal(received.run[0].meta.id, '0:15:0:0');

  assert.equal(received.message.length, 1);
  assert.equal(received.message[0].data.text, 'Ship?');
  assert.equal(received.message[0].meta.id, '42:15:0:0');

  assert.equal(received.delivery.length, 1);
  assert.equal(received.delivery[0].data.channel, 'telegram');
  assert.equal(received.delivery[0].meta.id, '42:15:0:3');

  assert.deepEqual(received.all, [
    { type: 'run', id: '0:15:0:0' },
    { type: 'message', id: '42:15:0:0' },
    { type: 'delivery', id: '42:15:0:3' },
  ]);
  assert.equal(stream.lastEventId, '42:15:0:3');
  assert.deepEqual(states, ['connecting', 'open']);

  stream.close();
  assert.equal(instances[0].closed, true);
  assert.equal(stream.state, 'closed');
});

test('createEventStream closes when tab is hidden and reopens on visibility with Last-Event-ID', () => {
  const { FakeEventSource, instances } = createFakeEventSourceClass();
  const doc = createFakeDocument(false);
  const timers = createFakeTimers();
  const stream = createEventStream({
    url: '/api/stream',
    EventSourceImpl: FakeEventSource,
    documentImpl: doc,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
  });

  const resumes = [];
  const messages = [];
  stream.onResume((info) => resumes.push(info));
  stream.subscribe('message', (data) => messages.push(data.id));

  stream.connect();
  assert.equal(instances.length, 1);
  assert.equal(doc.listenerCount('visibilitychange'), 1);

  instances[0].open();
  instances[0].emit('message', {
    lastEventId: '10:4:3:1',
    data: JSON.stringify({ id: 10, owner_kind: 'team', owner_id: 't1', text: 'First' }),
  });
  assert.equal(stream.lastEventId, '10:4:3:1');
  assert.equal(stream.connected, true);

  // Tab hidden: stream must close immediately and pause.
  doc.setHidden(true);
  assert.equal(instances[0].closed, true);
  assert.equal(stream.connected, false);
  assert.equal(stream.state, 'paused');
  assert.equal(resumes.length, 0);

  // Stale events on the old closed instance must be ignored.
  instances[0].emit('message', {
    lastEventId: '11:4:3:1',
    data: JSON.stringify({ id: 11, owner_kind: 'team', owner_id: 't1', text: 'Stale' }),
  });
  assert.deepEqual(messages, [10]);

  // Tab visible again: must reopen with saved Last-Event-ID and invoke onResume.
  doc.setHidden(false);
  assert.equal(instances.length, 2);
  assert.equal(instances[1].url, '/api/stream?lastEventId=10%3A4%3A3%3A1');
  assert.deepEqual(instances[1].options, { headers: { 'Last-Event-ID': '10:4:3:1' } });
  assert.equal(stream.connected, true);
  assert.deepEqual(resumes, [{ lastEventId: '10:4:3:1' }]);

  instances[1].emit('message', {
    lastEventId: '12:4:3:1',
    data: JSON.stringify({ id: 12, owner_kind: 'team', owner_id: 't1', text: 'After resume' }),
  });
  assert.equal(stream.state, 'open');
  assert.deepEqual(messages, [10, 12]);
  assert.equal(stream.lastEventId, '12:4:3:1');

  // Closing detaches the visibility listener so further toggles do not reopen.
  stream.close();
  assert.equal(doc.listenerCount('visibilitychange'), 0);
  doc.setHidden(true);
  doc.setHidden(false);
  assert.equal(instances.length, 2);
});

test('createEventStream stays paused when connected while hidden, and backs off on CLOSED errors', () => {
  const { FakeEventSource, instances } = createFakeEventSourceClass();
  const doc = createFakeDocument(true);
  const timers = createFakeTimers();
  const stream = createEventStream({
    url: '/api/stream',
    EventSourceImpl: FakeEventSource,
    documentImpl: doc,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
    baseRetryMs: 500,
    maxRetryMs: 2000,
  });

  stream.connect();
  assert.equal(instances.length, 0, 'does not open EventSource while tab starts hidden');
  assert.equal(stream.state, 'paused');

  doc.setHidden(false);
  assert.equal(instances.length, 1);
  instances[0].open();
  instances[0].emit('run', { lastEventId: '0:2:0:0', data: JSON.stringify({ id: 2, phase: 'started' }) });

  // Transient error while CONNECTING lets browser reconnect natively without spawning a second source.
  instances[0].fail(0);
  assert.equal(stream.state, 'reconnecting');
  assert.equal(instances.length, 1);
  assert.equal(timers.pending().length, 0);

  // Fatal CLOSED error schedules exponential backoff reconnect with Last-Event-ID.
  instances[0].fail(2);
  assert.equal(timers.pending().length, 1);
  assert.equal(timers.pending()[0].delay, 500);

  timers.flushNext();
  assert.equal(instances.length, 2);
  assert.deepEqual(instances[1].options, { headers: { 'Last-Event-ID': '0:2:0:0' } });

  instances[1].fail(2);
  assert.equal(timers.pending()[0].delay, 1000);

  // Hiding the tab cancels any pending retry timer.
  doc.setHidden(true);
  assert.equal(timers.pending().length, 0);
  assert.equal(stream.state, 'paused');

  stream.close();
});

test('no API polling setInterval remains in web/*.js and safety refresh is at least 5 minutes', () => {
  const webDir = new URL('../web/', import.meta.url);
  const jsFiles = readdirSync(webDir).filter((name) => name.endsWith('.js')).sort();
  assert.ok(jsFiles.includes('app.js') && jsFiles.includes('office.js') && jsFiles.includes('stream.js'));

  const intervals = [];
  for (const name of jsFiles) {
    const src = readFileSync(new URL(name, webDir), 'utf8');
    // Check that old polling constants are gone.
    assert.doesNotMatch(src, /\b(?:POLL_MS|FAST_POLL_MS|EVENT_POLL_MS)\b/, `${name} must not keep legacy polling intervals`);

    // Inspect every setInterval occurrence and verify its callback does not call api( or fetch(.
    const re = /\bsetInterval\s*\(/g;
    let match;
    while ((match = re.exec(src)) !== null) {
      const start = match.index;
      // Extract balanced call expression `setInterval(...)`.
      let depth = 0;
      let end = start;
      for (let i = src.indexOf('(', start); i < src.length; i += 1) {
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')') {
          depth -= 1;
          if (depth === 0) { end = i + 1; break; }
        }
      }
      const snippet = src.slice(start, end);
      intervals.push({ file: name, snippet });
      assert.doesNotMatch(snippet, /\b(?:api|fetch)\s*\(/, `${name} setInterval must not poll the API: ${snippet}`);
      assert.doesNotMatch(snippet, /\brefresh[A-Z]\w*\s*\(/, `${name} setInterval must not trigger API refresh: ${snippet}`);
    }
  }

  // Only the local 1s elapsed-time/blocker tick in office.js may use setInterval.
  assert.equal(intervals.length, 1, `expected only the local UI tick setInterval, found: ${JSON.stringify(intervals)}`);
  assert.equal(intervals[0].file, 'office.js');
  assert.match(intervals[0].snippet, /\btick\s*\(\)/);

  // Verify the single safety refresh in office.js is >= 5 minutes.
  const officeSrc = readFileSync(new URL('../web/office.js', import.meta.url), 'utf8');
  const safetyMatch = /const\s+SAFETY_REFRESH_MS\s*=\s*([^;]+);/.exec(officeSrc);
  assert.ok(safetyMatch, 'office.js defines SAFETY_REFRESH_MS');
  const expr = safetyMatch[1].replace(/\s+/g, '');
  assert.ok(/^(?:5\*60\*1000|300_?000)$/.test(expr), `SAFETY_REFRESH_MS must be 5 minutes, got: ${safetyMatch[1]}`);
});

test('crewboss-mod.json, relative asset URLs, /api calls, and iframe safety are valid', () => {
  const manifest = JSON.parse(readFileSync(new URL('../crewboss-mod.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest, {
    name: 'office',
    description: '3D office view of teams, members, tasks and runs.',
    ui: 'web',
  });
  assert.equal(existsSync(new URL(`../${manifest.ui}/index.html`, import.meta.url)), true);

  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const [, attr, value] of html.matchAll(/\b(href|src)="([^"]+)"/g)) {
    assert.ok(value.startsWith('./'), `index.html ${attr}="${value}" must be relative so /mods/office/ works`);
  }

  const webDir = new URL('../web/', import.meta.url);
  for (const name of readdirSync(webDir).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(new URL(name, webDir), 'utf8');
    assert.doesNotMatch(src, /\bwindow\.(?:top|parent|confirm|alert|prompt)\b/, `${name} must not assume top-level window or use blocking dialogs in iframe`);
    for (const [, spec] of src.matchAll(/\b(?:from|import)\s*\(?['"]([^'"]+)['"]/g)) {
      assert.ok(spec.startsWith('./'), `${name} import "${spec}" must be relative`);
    }
  }

  const appSrc = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(appSrc, /fetch\(`\/api\$\{path\}`/, 'API calls use same-origin /api/...');
  assert.match(appSrc, /createEventStream\(\{\s*url:\s*'\/api\/stream'\s*\}\)/, 'SSE stream connects to same-origin /api/stream');
});
