import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ExtensionDatabase } from '../src/core/database';
import { ActivityTracker } from '../src/core/tracker';
import { History } from '../src/core/history';
import { DesktopConnector } from '../src/sync/connector';
import { DATABASE_NAME, SYNC_META_STORE } from '../src/shared/constants';
import type { SiteSegment } from '../src/shared/types';
import { DEFAULT_SETTINGS, type HistorySelection } from '../src/sync/storage';

type Wire = Record<string, unknown>;
const desktopId = 'a'.repeat(32);
const sourceId = 'b'.repeat(32);
const streamId = 'c'.repeat(32);
const connectionId = 'd'.repeat(32);
const rules = { rulesVersion: 1, paused: false, ignoredDomains: [] };
const base = { protocolVersion: 1, connectionId };
const welcome = { ...base, type: 'welcome', desktopId };
const ready = { ...base, type: 'ready', sourceId, streamId, ackedThrough: 0, rules };
const state = { ...base, type: 'state', streamId, rules };

async function setup(t: TestContext, { selection = 'future', authorizedAt = 0, history = [] }: {
  selection?: HistorySelection; authorizedAt?: number; history?: SiteSegment[];
} = {}) {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.putSettings({ ...DEFAULT_SETTINGS, onboarded: true, paused: false });
  await db.applyChanges([], history);
  const { installationId, profileInstanceId } = await db.getSyncState();
  await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, streamId, token: 'f'.repeat(64) },
    selection, authorizedAt, rules);
  await db.putRuntime(null, { id: 'one', domain: 'example.com', startedAt: 10, endedAt: 40,
    createdAt: 40, incognito: false, schemaVersion: 1 });

  let tail = Promise.resolve();
  const run = (task: (at: number) => Promise<void>) => tail = tail.then(() => task(50));
  const tracker = new ActivityTracker(db, () => 50);
  const connector = new DesktopConnector(db, tracker, run);
  const sent: Wire[] = [];
  const alarms: number[] = [];
  let deliver: (message: Wire) => void;
  let contains = async () => true;
  Object.assign(globalThis, { chrome: {
    runtime: { connectNative: () => ({
      onMessage: { addListener: (listener: typeof deliver) => { deliver = listener; } },
      onDisconnect: { addListener: () => {} },
      postMessage: (message: Wire) => sent.push(message),
      disconnect: () => {},
    }) },
    permissions: { contains: () => contains() },
    alarms: { clear: async () => true, create: async (_key: string, options: { when: number }) => {
      alarms.push(options.when);
    }, get: async () => undefined },
    idle: { queryState: async () => 'locked' },
    windows: { getLastFocused: async () => ({}) },
    tabs: { query: async () => [] },
  } });
  const restarted: DesktopConnector[] = [];
  const restart = () => {
    const next = new DesktopConnector(new ExtensionDatabase(), tracker, run);
    restarted.push(next);
    return next;
  };
  t.after(async () => {
    for (const item of [connector, ...restarted]) await item.disconnect(50);
    Reflect.deleteProperty(globalThis, 'chrome');
  });
  await tracker.initialize(50);
  const capture = () => {
    const listener = deliver;
    return async (message: Wire) => { listener(message); await tail; };
  };
  const reply = (message: Wire) => capture()(message);
  const sendBatch = async () => {
    await connector.wake();
    await reply(welcome);
    await reply(ready);
    await reply(state);
    await reply(state);
    assert.equal(sent.at(-1)?.type, 'batch');
  };
  return { db, connector, tracker, sent, alarms, run, reply, capture, sendBatch, restart,
    setPermission: (check: typeof contains) => { contains = check; } };
}

test('incompatible versions stop retries across worker wakes without sending identity or history', async t => {
  const { db, connector, tracker, sent, alarms, run, reply } = await setup(t);
  await connector.wake();
  await reply({ ...welcome, protocolVersion: 2 });
  assert.equal((await connector.status()).phase, 'attention');
  assert.equal((await db.getSyncState()).pendingCount, 1);
  const restarted = new DesktopConnector(new ExtensionDatabase(), tracker, run);
  await restarted.wake();
  await restarted.connect(false);
  assert.match((await restarted.status()).problem!, /不兼容/);
  assert.deepEqual(alarms, []);
  assert.deepEqual(sent, [{ type: 'hello', supportedProtocolVersions: [1] }]);
});

test('wrong instance and malformed responses cannot obtain resume credentials', async t => {
  const { connector, sent, reply } = await setup(t);
  for (const message of [{ ...welcome, desktopId: sourceId }, { ...welcome, extra: true }, { ...welcome, connectionId: 'bad' }]) {
    await connector.connect(true);
    await reply(message);
    assert.equal((await connector.status()).phase, 'attention');
  }
  assert.equal(sent.length, 3);
  assert(sent.every(message => message.type === 'hello'));
});

test('permission removal during a pending permission check cannot start Native Messaging', async t => {
  const { connector, sent, setPermission } = await setup(t);
  setPermission(async () => { connector.permissionRemoved(); return true; });
  await connector.connect(true);
  assert.equal((await connector.status()).phase, 'attention');
  assert.equal(sent.length, 0);
});

test('revoking a connected Port retains the last desktop pause and ignores late replies', async t => {
  const { db, connector, tracker, sent, reply } = await setup(t);
  await connector.wake();
  await reply(welcome);
  await reply({ ...ready, rules: { ...rules, rulesVersion: 2, paused: true } });
  assert.equal(sent.at(-1)?.type, 'rulesAck');
  connector.permissionRemoved();
  await reply({ ...state, rules: { ...rules, rulesVersion: 3 } });
  assert.equal(tracker.getEffectiveSettings().paused, true);
  assert.equal((await db.getSyncState()).rules?.paused, true);
  assert.equal(sent.at(-1)?.type, 'rulesAck');
  await connector.disconnect(50);
  assert.equal(tracker.getEffectiveSettings().paused, false);
});

test('deletion during a send ignores its late ACK and sends only surviving ranges on recovery', async t => {
  const { connector, db, tracker, sent, reply, capture, sendBatch } = await setup(t);
  await sendBatch();
  const history = new History(db, tracker, () => 50);
  // Capture the first Port listener before opening the next one.
  const oldReply = capture();
  await connector.maintain(() => history.delete({ range: { from: 20, to: 30 } }, 50));
  assert.equal(sent.at(-1)?.type, 'hello');
  await oldReply({ ...state, type: 'ack', ackedThrough: 1 });
  assert.equal((await db.getSyncState()).ackedThrough, 0);
  await reply(welcome);
  await reply(ready);
  await reply(state);
  await reply(state);
  assert.deepEqual(sent.at(-1)?.items, [
    { kind: 'skip', seq: 1 },
    { kind: 'fact', seq: 2, domain: 'example.com', startedAt: 10, endedAt: 20 },
    { kind: 'fact', seq: 3, domain: 'example.com', startedAt: 30, endedAt: 40 },
  ]);
});

test('an invalid batch can only skip the rejected item and keeps the local original', async t => {
  const { db, connector, sent, reply, sendBatch } = await setup(t);
  await sendBatch();
  await reply({ type: 'error', code: 'invalid_batch', seq: 1, retryable: false });
  const status = await connector.status();
  assert.equal(status.failedSeq, 1);
  const prompt = status.prompt!;
  await assert.rejects(connector.handle({ type: 'sync_skip', seq: 2, prompt }, 50));
  await connector.handle({ type: 'sync_skip', seq: 1, prompt }, 50);
  await reply(welcome);
  await reply(ready);
  await reply(state);
  await reply(state);
  assert.deepEqual(sent.at(-1)?.items, [{ kind: 'skip', seq: 1 }]);
  await reply({ ...state, type: 'ack', ackedThrough: 1 });
  assert.equal((await db.getSyncState()).pendingCount, 0);
  assert.equal((await db.listSegments()).length, 1);
});

test('only requested history carries an import marker, and an older desktop still receives the records', async t => {
  const { db, connector, sent, reply, sendBatch } = await setup(t);
  await sendBatch();
  const items = () => JSON.parse(JSON.stringify(sent.at(-1)?.items));
  const row = { kind: 'fact', domain: 'example.com', startedAt: 10, endedAt: 40 };
  assert.deepEqual(items(), [{ ...row, seq: 1 }]);
  await reply({ ...state, type: 'ack', ackedThrough: 1 });

  const prompt = (await connector.status()).prompt!;
  await connector.handle({ type: 'sync_history', selection: 'all', prompt }, 50);
  assert.deepEqual(items(), [{ ...row, seq: 2, importedAt: 50 }]);
  await reply({ type: 'error', code: 'invalid_batch', seq: 2, retryable: false });
  assert.equal((await connector.status()).phase, 'connected');
  assert.deepEqual(items(), [{ ...row, seq: 2 }]);
  await reply({ ...state, type: 'ack', ackedThrough: 2 });
  assert.equal((await db.getSyncState()).pendingCount, 0);

  // A record the desktop really rejects still stops after the second refusal.
  await connector.handle({ type: 'sync_history', selection: 'all', prompt }, 50);
  await reply({ type: 'error', code: 'invalid_batch', seq: 3, retryable: false });
  assert.equal((await connector.status()).failedSeq, 3);
});

async function setupReloadFixture(t: TestContext, options: {
  bound?: boolean;
  connectNative?: boolean;
  hasReload?: boolean;
  permission?: boolean;
  existingTabs?: Array<{ url?: string; pendingUrl?: string }>;
  failPositionedCreate?: boolean;
} = {}) {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.putSettings({ ...DEFAULT_SETTINGS, onboarded: true, paused: false });
  if (options.bound) {
    const { installationId, profileInstanceId } = await db.getSyncState();
    await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, streamId, token: 'f'.repeat(64) },
      'future', 0, rules);
  }
  let tail = Promise.resolve();
  const run = (task: (at: number) => Promise<void>) => tail = tail.then(() => task(50));
  const tracker = new ActivityTracker(db, () => 50);
  const sent: Wire[] = [];
  const createdTabs: chrome.tabs.CreateProperties[] = [];
  const events: string[] = [];
  let deliver: (message: Wire) => void = () => {};
  let permission = options.permission ?? true;
  let reloadCalls = 0;
  let existingTabs = options.existingTabs ?? [];
  let failPositionedCreate = options.failPositionedCreate ?? false;

  const makePort = () => ({
    onMessage: { addListener: (listener: typeof deliver) => { deliver = listener; } },
    onDisconnect: { addListener: () => {} },
    postMessage: (message: Wire) => sent.push(message),
    disconnect: () => {},
  });

  const runtime: Record<string, unknown> = {
    getURL: (path: string) => `chrome-extension://test/${path.replace(/^\//, '')}`,
  };
  if (options.connectNative) runtime.connectNative = makePort;
  if (options.hasReload !== false) {
    runtime.reload = () => {
      reloadCalls++;
      events.push('reload');
    };
  }

  Object.assign(globalThis, { chrome: {
    runtime,
    permissions: { contains: async () => permission },
    alarms: { clear: async () => true, create: async () => {}, get: async () => undefined },
    idle: { queryState: async () => 'locked' },
    windows: { getLastFocused: async () => ({}) },
    tabs: {
      query: async () => existingTabs,
      create: async (props: chrome.tabs.CreateProperties) => {
        createdTabs.push(props);
        if (failPositionedCreate && (props.windowId !== undefined || props.index !== undefined)) {
          throw new Error('No window with id');
        }
        return {};
      },
    },
  } });

  const connector = new DesktopConnector(db, tracker, run, () => 1000);
  const extraConnectors: DesktopConnector[] = [];
  let retryAlarmPresent = false;
  (globalThis.chrome.alarms as { get: () => Promise<unknown> }).get = async () => retryAlarmPresent ? { name: 'snoop-desktop-retry' } : undefined;
  t.after(async () => {
    for (const extra of extraConnectors) await extra.disconnect(50);
    await connector.disconnect(50);
    Reflect.deleteProperty(globalThis, 'chrome');
  });
  await tracker.initialize(50);
  const reply = async (message: Wire) => { deliver(message); await tail; };
  const restart = (now: number) => {
    const next = new DesktopConnector(new ExtensionDatabase(), tracker, run, () => now);
    extraConnectors.push(next);
    return next;
  };

  return {
    db, tracker, run, connector, restart, sent, createdTabs, events, runtime, reply,
    getReloadCalls: () => reloadCalls,
    setPermission: (next: boolean) => { permission = next; },
    setConnectNative: (enabled: boolean) => {
      if (enabled) runtime.connectNative = makePort;
      else delete runtime.connectNative;
    },
    setExistingTabs: (tabs: Array<{ url?: string; pendingUrl?: string }>) => { existingTabs = tabs; },
    setFailPositionedCreate: (fail: boolean) => { failPositionedCreate = fail; },
    setRetryAlarm: (present: boolean) => { retryAlarmPresent = present; },
  };
}

test('manual connect with granted permission and missing connectNative commits marker before reloading', async t => {
  const { db, connector, events, getReloadCalls } = await setupReloadFixture(t, {
    bound: false, connectNative: false, hasReload: true,
  });
  const originalSet = db.setPendingConnectReload.bind(db);
  db.setPendingConnectReload = async marker => {
    await originalSet(marker);
    if (marker) events.push('marker-committed');
  };

  const status = await connector.handle({ type: 'sync_connect' }, 1000, { windowId: 12, index: 4 });
  assert.equal(getReloadCalls(), 1);
  assert.deepEqual(events, ['marker-committed', 'reload']);
  assert.equal('phase' in status && status.phase, 'connecting');
  assert.equal('problem' in status ? status.problem : undefined, undefined);
  assert.deepEqual(await new ExtensionDatabase().takePendingConnectReload(), { at: 1000, windowId: 12, index: 4 });

  // Same-instance loop guard: a second manual connect must not trigger reload again.
  await connector.connect(true, { at: 1500 });
  assert.equal(getReloadCalls(), 1);
  const afterSecond = await connector.status();
  assert.equal(afterSecond.phase, 'attention');
  assert.match(afterSecond.problem!, /尚未激活接口/);
  assert.doesNotMatch(afterSecond.problem!, /找不到配套/);
});

test('manual connect with missing connectNative and no runtime.reload fails with dedicated error', async t => {
  const { db, connector } = await setupReloadFixture(t, {
    bound: false, connectNative: false, hasReload: false,
  });
  await connector.connect(true, { at: 1000 });
  const status = await connector.status();
  assert.equal(status.phase, 'attention');
  assert.match(status.problem!, /尚未激活接口/);
  assert.doesNotMatch(status.problem!, /找不到配套/);
  assert.equal(await db.takePendingConnectReload(), null);
});

test('wake after reload consumes marker, reopens settings tab and auto-connects for unbound pairing', async t => {
  const { connector, restart, sent, createdTabs, reply, getReloadCalls, setConnectNative } =
    await setupReloadFixture(t, { bound: false, connectNative: false, hasReload: true });

  await connector.handle({ type: 'sync_connect' }, 1000, { windowId: 9, index: 2 });
  assert.equal(getReloadCalls(), 1);

  setConnectNative(true);
  const restarted = restart(2500);
  await restarted.wake(2500);

  assert.equal(await new ExtensionDatabase().takePendingConnectReload(), null);
  assert.deepEqual(createdTabs, [
    { url: 'chrome-extension://test/dashboard.html#settings', active: true, windowId: 9, index: 2 },
  ]);
  assert.deepEqual(sent, [{ type: 'hello', supportedProtocolVersions: [1] }]);
  await reply(welcome);
  assert.equal(sent.at(-1)?.type, 'pair');
});

test('wake after reload falls back on tab window error, skips duplicate tab, and resumes when bound', async t => {
  const { db, restart, sent, createdTabs, reply, setFailPositionedCreate, setExistingTabs } =
    await setupReloadFixture(t, { bound: true, connectNative: true, hasReload: true, failPositionedCreate: true });

  await db.setPendingConnectReload({ at: 1000, windowId: 99, index: 5 });
  const restarted = restart(2000);
  await restarted.wake(2000);

  assert.deepEqual(createdTabs, [
    { url: 'chrome-extension://test/dashboard.html#settings', active: true, windowId: 99, index: 5 },
    { url: 'chrome-extension://test/dashboard.html#settings', active: true },
  ]);
  assert.deepEqual(sent, [{ type: 'hello', supportedProtocolVersions: [1] }]);
  await reply(welcome);
  assert.equal(sent.at(-1)?.type, 'resume');

  // Re-bind for the duplicate-tab test (without closing the prior binding in IDB).
  const firstPort = restarted;
  createdTabs.length = 0;
  sent.length = 0;
  setFailPositionedCreate(false);
  setExistingTabs([{ url: 'chrome-extension://test/dashboard.html#settings' }]);
  await db.setPendingConnectReload({ at: 3000, windowId: 4, index: 1 });
  const second = restart(3500);
  await second.wake(3500);
  void firstPort;

  assert.deepEqual(createdTabs, []);
  assert.deepEqual(sent, [{ type: 'hello', supportedProtocolVersions: [1] }]);
});

test('wake after reload fails cleanly without reloading again when connectNative stays unavailable', async t => {
  const { connector, restart, createdTabs, getReloadCalls } =
    await setupReloadFixture(t, { bound: false, connectNative: false, hasReload: true });

  await connector.handle({ type: 'sync_connect' }, 1000, { windowId: 3, index: 0 });
  assert.equal(getReloadCalls(), 1);

  const restarted = restart(2000);
  await restarted.wake(2000);

  assert.equal(getReloadCalls(), 1);
  assert.equal(await new ExtensionDatabase().takePendingConnectReload(), null);
  assert.equal(createdTabs.length, 1);
  const status = await restarted.status();
  assert.equal(status.phase, 'attention');
  assert.match(status.problem!, /尚未激活接口/);
  assert.doesNotMatch(status.problem!, /找不到配套/);

  // A subsequent wake must not reopen tabs or reload.
  const later = restart(3000);
  await later.wake(3000);
  assert.equal(getReloadCalls(), 1);
  assert.equal(createdTabs.length, 1);
  assert.equal((await later.status()).phase, 'off');
});

test('wake consumes expired reload marker or revoked permission without reopening tab or connecting', async t => {
  const { db, restart, sent, createdTabs, setPermission } =
    await setupReloadFixture(t, { bound: false, connectNative: true, hasReload: true });

  // Expired (> 30s)
  await db.setPendingConnectReload({ at: 1000, windowId: 1, index: 0 });
  const expired = restart(31_001);
  await expired.wake(31_001);
  assert.equal(await db.takePendingConnectReload(), null);
  assert.deepEqual(createdTabs, []);
  assert.deepEqual(sent, []);
  assert.equal((await expired.status()).phase, 'off');

  // Clock rollback (at < marker.at)
  await db.setPendingConnectReload({ at: 5000, windowId: 1, index: 0 });
  const rolledBack = restart(4000);
  await rolledBack.wake(4000);
  assert.equal(await db.takePendingConnectReload(), null);
  assert.deepEqual(createdTabs, []);
  assert.deepEqual(sent, []);

  // Revoked permission
  setPermission(false);
  await db.setPendingConnectReload({ at: 1000, windowId: 1, index: 0 });
  const revoked = restart(2000);
  await revoked.wake(2000);
  assert.equal(await db.takePendingConnectReload(), null);
  assert.deepEqual(createdTabs, []);
  assert.deepEqual(sent, []);
  assert.equal((await revoked.status()).phase, 'off');
});

test('non-manual connect with missing connectNative fails with dedicated error without reloading', async t => {
  const { db, connector, getReloadCalls, setRetryAlarm } = await setupReloadFixture(t, {
    bound: true, connectNative: false, hasReload: true,
  });
  // Wake with a pending retry alarm loads the binding into offline phase, then retry calls connect(false).
  setRetryAlarm(true);
  await connector.wake(900);
  assert.equal((await connector.status()).phase, 'offline');
  assert.equal(getReloadCalls(), 0);

  setRetryAlarm(false);
  await connector.connect(false, { at: 1000 });
  assert.equal(getReloadCalls(), 0);
  assert.equal(await db.takePendingConnectReload(), null);
  const status = await connector.status();
  assert.equal(status.phase, 'attention');
  assert.match(status.problem!, /尚未激活接口/);
  assert.doesNotMatch(status.problem!, /找不到配套/);
});

test('disconnect and permissionRemoved clear any pending connect reload marker', async t => {
  const { db, connector } = await setupReloadFixture(t, {
    bound: false, connectNative: false, hasReload: true,
  });
  await db.setPendingConnectReload({ at: 1000, windowId: 2, index: 1 });
  connector.permissionRemoved();
  assert.equal(await db.takePendingConnectReload(), null);

  await db.setPendingConnectReload({ at: 2000, windowId: 2, index: 1 });
  await connector.disconnect(2500);
  assert.equal(await db.takePendingConnectReload(), null);
});

function minimalPngBytes(width = 32, height = 32): Uint8Array {
  const buf = new ArrayBuffer(45);
  const view = new DataView(buf);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Uint8Array(buf);
}

test('sleep-suspend timeout triggers clean wake reconnect without advancing backoff', async t => {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.putSettings({ ...DEFAULT_SETTINGS, onboarded: true, paused: false });
  const { installationId, profileInstanceId } = await db.getSyncState();
  await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, streamId, token: 'f'.repeat(64) },
    'future', 0, rules);

  let clock = 100_000;
  let tail = Promise.resolve();
  const run = (task: (at: number) => Promise<void>) => tail = tail.then(() => task(clock));
  const tracker = new ActivityTracker(db, () => clock);
  const connector = new DesktopConnector(db, tracker, run, () => clock);
  const sent: Wire[] = [];
  const alarms: number[] = [];
  let deliver: (message: Wire) => void = () => {};
  const timers: Array<{ id: number; ms: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const entry = { id: nextTimerId++, ms: ms ?? 0, fn, cleared: false };
    timers.push(entry);
    return entry.id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    const found = timers.find(item => item.id === (id as unknown as number));
    if (found) found.cleared = true;
  }) as typeof clearTimeout;

  Object.assign(globalThis, { chrome: {
    runtime: { connectNative: () => ({
      onMessage: { addListener: (listener: typeof deliver) => { deliver = listener; } },
      onDisconnect: { addListener: () => {} },
      postMessage: (message: Wire) => sent.push(message),
      disconnect: () => {},
    }) },
    permissions: { contains: async () => true },
    alarms: {
      clear: async () => true,
      create: async (_key: string, options: { when: number }) => { alarms.push(options.when - clock); },
      get: async () => undefined,
    },
    idle: { queryState: async () => 'locked' },
    windows: { getLastFocused: async () => ({}) },
    tabs: { query: async () => [] },
  } });

  t.after(async () => {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    await connector.disconnect(clock);
    Reflect.deleteProperty(globalThis, 'chrome');
  });

  await tracker.initialize(clock);
  await connector.wake(clock);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'hello');
  const reqTimer = timers.at(-1)!;
  assert.equal(reqTimer.ms, 25_000);

  // Simulate laptop sleeping 90s while request was in flight.
  clock += 90_000;
  reqTimer.fn();
  await tail;
  assert.deepEqual(alarms, []);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].type, 'hello');

  // Now simulate a normal (non-sleep) 25s timeout -> enters offline with ~10s backoff (retryCount reset to 0).
  const secondTimer = timers.at(-1)!;
  clock += 25_000;
  secondTimer.fn();
  await tail;
  assert.equal((await connector.status()).phase, 'offline');
  assert.equal(alarms.length, 1);
  assert.ok(alarms[0] >= 10_000 && alarms[0] <= 11_000, `expected ~10s backoff, got ${alarms[0]}`);

  // Connect and verify idle getRules poll interval is 15_000ms.
  await connector.connect(true, { at: clock });
  deliver(welcome); await tail;
  deliver(ready); await tail;
  deliver(state); await tail;
  deliver(state); await tail;
  const idleTimer = timers.at(-1)!;
  assert.equal(idleTimer.cleared, false);
  assert.equal(idleTimer.ms, 15_000);
});

test('offline backoff caps at 120s, source_busy uses fast 2s first retry, and observed reconnects after 10s', async t => {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.putSettings({ ...DEFAULT_SETTINGS, onboarded: true, paused: false });
  const { installationId, profileInstanceId } = await db.getSyncState();
  await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, streamId, token: 'f'.repeat(64) },
    'future', 0, rules);

  let clock = 10_000;
  let tail = Promise.resolve();
  const run = (task: (at: number) => Promise<void>) => tail = tail.then(() => task(clock));
  const tracker = new ActivityTracker(db, () => clock);
  const connector = new DesktopConnector(db, tracker, run, () => clock);
  const sent: Wire[] = [];
  const backoffDelays: number[] = [];
  let deliver: (message: Wire) => void = () => {};
  let onDisconnect: () => void = () => {};

  Object.assign(globalThis, { chrome: {
    runtime: { connectNative: () => ({
      onMessage: { addListener: (listener: typeof deliver) => { deliver = listener; } },
      onDisconnect: { addListener: (listener: typeof onDisconnect) => { onDisconnect = listener; } },
      postMessage: (message: Wire) => sent.push(message),
      disconnect: () => {},
    }) },
    permissions: { contains: async () => true },
    alarms: {
      clear: async () => true,
      create: async (_key: string, options: { when: number }) => { backoffDelays.push(options.when - clock); },
      get: async () => undefined,
    },
    idle: { queryState: async () => 'locked' },
    windows: { getLastFocused: async () => ({}) },
    tabs: { query: async () => [] },
  } });

  t.after(async () => {
    await connector.disconnect(clock);
    Reflect.deleteProperty(globalThis, 'chrome');
  });

  await tracker.initialize(clock);

  // First retry on source_busy uses fast ~2s delay.
  await connector.connect(true, { at: clock });
  deliver(welcome); await tail;
  deliver({ type: 'error', code: 'source_busy', retryable: true }); await tail;
  assert.equal((await connector.status()).phase, 'offline');
  assert.ok(backoffDelays[0] >= 2_000 && backoffDelays[0] <= 2_200, `expected ~2s source_busy retry, got ${backoffDelays[0]}`);

  // Reset manual connect and test offline backoff curve: 10s -> 20s -> 40s -> 60s -> 120s -> 120s.
  backoffDelays.length = 0;
  await connector.connect(true, { at: clock });
  for (let i = 0; i < 6; i++) {
    if (i > 0) await connector.connect(false, { at: clock });
    onDisconnect();
    await tail;
  }
  assert.equal(backoffDelays.length, 6);
  const expectedBases = [10_000, 20_000, 40_000, 60_000, 120_000, 120_000];
  for (let i = 0; i < expectedBases.length; i++) {
    const baseMs = expectedBases[i];
    const maxMs = Math.min(120_000, Math.round(baseMs * 1.1));
    assert.ok(backoffDelays[i] >= baseMs && backoffDelays[i] <= maxMs,
      `step ${i}: expected ${baseMs}..${maxMs}, got ${backoffDelays[i]}`);
  }

  // Offline tab-switch fast reconnect: throttled within 10s, triggers at >= 10s.
  const sentBefore = sent.length;
  await connector.observed(clock + 5_000);
  assert.equal(sent.length, sentBefore);
  await connector.observed(clock + 10_000);
  assert.equal(sent.length, sentBefore + 1);
  assert.equal(sent.at(-1)?.type, 'hello');

  // Permanent attention error must NEVER auto-reconnect via observed().
  deliver({ ...welcome, protocolVersion: 2 }); await tail;
  assert.equal((await connector.status()).phase, 'attention');
  const sentAfterAttention = sent.length;
  await connector.observed(clock + 60_000);
  assert.equal(sent.length, sentAfterAttention);
});

test('favicon sync batches up to 4 icons, updates on iconUpdated, and degrades cleanly on older desktop', async t => {
  const { db, connector, sent, reply } = await setup(t);
  await db.putRuntime(null, { id: 'two', domain: 'example.org', startedAt: 41, endedAt: 45,
    createdAt: 45, incognito: false, schemaVersion: 1 });
  await db.putRuntime(null, { id: 'three', domain: 'example.net', startedAt: 46, endedAt: 47,
    createdAt: 47, incognito: false, schemaVersion: 1 });
  await db.putRuntime(null, { id: 'four', domain: 'iana.org', startedAt: 48, endedAt: 49,
    createdAt: 49, incognito: false, schemaVersion: 1 });
  await db.putRuntime(null, { id: 'five', domain: 'github.com', startedAt: 50, endedAt: 51,
    createdAt: 51, incognito: false, schemaVersion: 1 });

  const png = minimalPngBytes(32, 32);
  const store = new Map<string, Uint8Array>([
    ['https://snoop.invalid/favicons/example.com', png],
    ['https://snoop.invalid/favicons/example.org', png],
    ['https://snoop.invalid/favicons/example.net', png],
    ['https://snoop.invalid/favicons/iana.org', png],
    ['https://snoop.invalid/favicons/github.com', png],
  ]);
  const origCaches = globalThis.caches;
  Object.assign(globalThis, {
    caches: {
      open: async () => ({
        match: async (key: string) => {
          const bytes = store.get(key);
          return bytes ? new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }) : undefined;
        },
      }),
    },
  });
  t.after(() => {
    if (origCaches === undefined) Reflect.deleteProperty(globalThis, 'caches');
    else Object.assign(globalThis, { caches: origCaches });
  });

  await connector.wake();
  await reply(welcome);
  await reply(ready);
  await reply(state); // rulesAck
  await reply(state); // activity
  assert.equal(sent.at(-1)?.type, 'batch');
  await reply({ ...state, type: 'ack', ackedThrough: 5 });

  // First icons request carries 4 items, second carries the remaining 1 item.
  const firstIcons = sent.at(-1)!;
  assert.equal(firstIcons.type, 'icons');
  assert.equal((firstIcons.icons as Wire[]).length, 4);
  await reply(state);

  const secondIcons = sent.at(-1)!;
  assert.equal(secondIcons.type, 'icons');
  assert.equal((secondIcons.icons as Wire[]).length, 1);
  await reply(state);

  // Refreshing an icon re-queues and sends just that domain.
  const countBeforeRefresh = sent.length;
  await connector.iconUpdated('example.com', 60);
  assert.equal(sent.length, countBeforeRefresh + 1);
  assert.equal(sent.at(-1)?.type, 'icons');
  assert.deepEqual((sent.at(-1)?.icons as Array<{ domain: string }>).map(i => i.domain), ['example.com']);

  // Older desktop returning invalid_message on icons must NOT drop the connection.
  await reply({ type: 'error', code: 'invalid_message', retryable: false });
  assert.equal((await connector.status()).phase, 'connected');
  const countAfterDisable = sent.length;
  await connector.iconUpdated('example.org', 70);
  assert.equal(sent.length, countAfterDisable);
});

function visit(domain: string, startedAt: number, endedAt: number): SiteSegment {
  return { id: domain, domain, startedAt, endedAt, createdAt: endedAt, incognito: false, schemaVersion: 1 };
}

// Every icon stays readable, even after a deletion, so only the sync scope can hold one back.
function stubIcons(t: TestContext) {
  const original = globalThis.caches;
  Object.assign(globalThis, { caches: { open: async () => ({ match: async () => new Response(minimalPngBytes()) }) } });
  t.after(() => {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'caches');
    else Object.assign(globalThis, { caches: original });
  });
}

const older = [visit('example.org', 1, 3), visit('example.net', 4, 6)];

async function setupIcons(t: TestContext, selection: HistorySelection = 'future') {
  stubIcons(t);
  const fixture = await setup(t, { selection, authorizedAt: 8, history: older });
  const { db, tracker, sent, reply } = fixture;
  let ackedThrough = 0;
  // Answer every request until the connector is idle, and return the domains of the icons it sent.
  const drain = async (from: number, wire: Wire = {}) => {
    for (let i = from; i < sent.length; i++) {
      const items = sent[i].items as { seq: number }[] | undefined;
      if (items) ackedThrough = items.at(-1)!.seq;
      await reply({ ...state, ...wire, ...(items && { type: 'ack', ackedThrough }) });
    }
    return sent.slice(from).flatMap(message =>
      (message.icons as { domain: string }[] | undefined ?? []).map(icon => icon.domain));
  };
  const session = async (target: DesktopConnector, wire: Wire = {}) => {
    await target.connect(true);
    await reply(welcome);
    const from = sent.length;
    await reply({ ...ready, ackedThrough, ...wire });
    return drain(from, wire.streamId ? { streamId: wire.streamId } : {});
  };
  const refresh = async (target: DesktopConnector, domains: string[], wire: Wire = {}) => {
    const from = sent.length;
    for (const domain of domains) await target.iconUpdated(domain, 60);
    return drain(from, wire);
  };
  return { ...fixture, history: new History(db, tracker, () => 50), drain, session, refresh };
}

async function withMeta<T>(work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const settle = <R>(request: IDBRequest<R>) => new Promise<R>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const raw = await settle(indexedDB.open(DATABASE_NAME));
  try { return await settle(work(raw.transaction(SYNC_META_STORE, 'readwrite').objectStore(SYNC_META_STORE))); }
  finally { raw.close(); }
}
const storedMeta = async () => JSON.stringify(await withMeta(store => store.getAll()));
const sites = ['example.org', 'example.com', 'example.net'];

test('future-only sharing never sends icons of earlier sites when all icons are refreshed', async t => {
  const { connector, session, refresh } = await setupIcons(t);
  assert.deepEqual(await session(connector), ['example.com']);
  assert.deepEqual(await refresh(connector, sites), ['example.com']);
});

test('future-only sharing never sends icons of earlier sites when a rules update reactivates sync', async t => {
  const { connector, session, sent, reply, drain } = await setupIcons(t);
  assert.deepEqual(await session(connector), ['example.com']);
  await connector.iconUpdated('example.com', 60);
  const from = sent.length;
  const updated = { rules: { ...rules, rulesVersion: 2, ignoredDomains: ['iana.org'] } };
  await reply({ ...state, ...updated });
  assert.equal(sent.at(-1)?.type, 'rulesAck');
  assert.deepEqual(await drain(from, updated), []);
});

test('future-only sharing never sends icons of earlier sites after a reconnect', async t => {
  const { connector, session } = await setupIcons(t);
  assert.deepEqual(await session(connector), ['example.com']);
  connector.permissionRemoved();
  assert.deepEqual(await session(connector), []);
});

test('a restarted worker sends and refreshes the icons of synced sites only', async t => {
  const { connector, restart, session, refresh } = await setupIcons(t);
  assert.deepEqual(await session(connector), ['example.com']);
  const worker = restart();
  assert.deepEqual(await session(worker), ['example.com']);
  assert.deepEqual(await refresh(worker, sites), ['example.com']);
});

for (const [name, selection, expected] of [
  ['range', { from: 4, to: 6 }, ['example.net', 'example.com']],
  ['full history', 'all', ['example.org', 'example.net', 'example.com']],
] as const) {
  test(`${name} sharing sends icons only for acknowledged domains`, async t => {
    const { db, connector, restart, session, refresh } = await setupIcons(t, selection);
    assert.deepEqual(await session(connector), expected);
    // Restored records stay local until the user shares them, even when newer than the authorization.
    await db.applyChanges([], [visit('iana.org', 42, 48)]);
    const all = ['example.org', 'example.net', 'example.com', 'iana.org'];
    assert.deepEqual(await refresh(connector, all), expected);
    const worker = restart();
    assert.deepEqual((await session(worker)).sort(), [...expected].sort());
    assert.deepEqual(await refresh(worker, all), expected);
  });
}

test('a rejected and skipped record never sends its icon', async t => {
  const { connector, sent, reply, drain, sendBatch } = await setupIcons(t);
  await sendBatch();
  await reply({ type: 'error', code: 'invalid_batch', seq: 1, retryable: false });
  await connector.handle({ type: 'sync_skip', seq: 1, prompt: (await connector.status()).prompt! }, 50);
  await reply(welcome);
  const from = sent.length;
  await reply(ready);
  assert.deepEqual(await drain(from), []);
});

test('an unsynced site sends its icon only while it is the current activity', async t => {
  const { connector, tracker, session, sent, drain } = await setupIcons(t);
  await session(connector);
  const tab = { id: 1, windowId: 1, active: true, incognito: false, url: 'https://example.org/' };
  Object.assign(chrome, {
    idle: { queryState: async () => 'active' },
    windows: { getLastFocused: async () => ({ id: 1, type: 'normal', focused: true, incognito: false }) },
    tabs: { query: async () => [tab] },
  });
  let from = sent.length;
  await tracker.reconcile(50);
  await connector.observed(50);
  assert.deepEqual(await drain(from), ['example.org']);
  // Leave the next site before its activity is acknowledged, too soon to be recorded.
  tab.url = 'https://example.net/';
  from = sent.length;
  await tracker.reconcile(50);
  await connector.observed(50);
  assert.equal((sent.at(-1)?.activity as Wire).domain, 'example.net');
  await tracker.stop(50);
  await connector.observed(50);
  assert.deepEqual(await drain(from), []);
});

test('deleting a site removes it from the icon scope and the pending queue', async t => {
  const { connector, restart, history, session, refresh, sent, drain } = await setupIcons(t, 'all');
  await session(connector);
  const from = sent.length;
  await connector.iconUpdated('example.com', 60);
  await connector.iconUpdated('example.org', 60); // Queued behind the request in flight.
  await connector.maintain(() => history.delete({ domain: 'example.org' }, 50));
  assert.deepEqual(await drain(from), ['example.com']);
  assert.doesNotMatch(await storedMeta(), /example\.org/);
  // A site with surviving records stays in scope.
  await connector.maintain(() => history.delete({ range: { from: 20, to: 30 } }, 50));
  assert.deepEqual(await refresh(connector, sites), ['example.com', 'example.net']);
  assert.deepEqual((await session(restart())).sort(), ['example.com', 'example.net']);
});

test('retention and a full clear leave no domain names in the icon scope', async t => {
  const { connector, tracker, history, session, refresh } = await setupIcons(t, 'all');
  await session(connector);
  await tracker.replaceSettings({ retentionDays: 1 }, 50);
  await connector.maintain(() => history.prune(86_400_000 + 7));
  assert.doesNotMatch(await storedMeta(), /example\.(org|net)/);
  assert.deepEqual(await refresh(connector, sites), ['example.com']);
  await connector.maintain(() => history.delete({ all: true }, 50));
  assert.doesNotMatch(await storedMeta(), /example/);
  assert.deepEqual(await refresh(connector, sites), []);
});

test('reset clears the icon scope together with the binding', async t => {
  const { db, connector, history, session } = await setupIcons(t, 'all');
  await session(connector);
  assert.equal((await db.listSyncedDomains(10)).length, 3);
  await connector.maintain(() => history.delete({ all: true, reset: true }, 50), true, 50);
  assert.doesNotMatch(await storedMeta(), /example/);
  assert.deepEqual(await db.listSyncedDomains(10), []);
});

test('disconnecting and pairing again starts with an empty icon scope', async t => {
  const { db, connector, session, refresh } = await setupIcons(t, 'all');
  await session(connector);
  await connector.disconnect(50);
  assert.doesNotMatch(await storedMeta(), /example/);
  const { installationId, profileInstanceId } = await db.getSyncState();
  const next = { streamId: 'e'.repeat(32) };
  await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, ...next, token: 'f'.repeat(64) },
    'future', 40, rules);
  await db.putRuntime(null, visit('iana.org', 42, 48));
  assert.deepEqual(await session(connector, { ...next, ackedThrough: 0 }), ['iana.org']);
  assert.deepEqual(await refresh(connector, [...sites, 'iana.org'], next), ['iana.org']);
});

test('a binding without scope metadata sends icons only as sites are synced again', async t => {
  const { db, connector, restart, session, refresh } = await setupIcons(t, 'all');
  await session(connector);
  await withMeta<undefined>(store => store.delete(IDBKeyRange.bound('domain:', 'domain:\uffff')));
  const worker = restart();
  assert.deepEqual(await session(worker), []);
  assert.deepEqual(await refresh(worker, sites), []);
  await db.putRuntime(null, visit('iana.org', 42, 48));
  worker.permissionRemoved();
  assert.deepEqual(await session(worker), ['iana.org']);
  assert.deepEqual(await refresh(worker, [...sites, 'iana.org']), ['iana.org']);
});
