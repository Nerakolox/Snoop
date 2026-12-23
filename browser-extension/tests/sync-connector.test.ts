import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ExtensionDatabase } from '../src/core/database';
import { ActivityTracker } from '../src/core/tracker';
import { History } from '../src/core/history';
import { DesktopConnector } from '../src/sync/connector';
import { DEFAULT_SETTINGS } from '../src/sync/storage';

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

async function setup(t: TestContext) {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.putSettings({ ...DEFAULT_SETTINGS, onboarded: true, paused: false });
  const { installationId, profileInstanceId } = await db.getSyncState();
  await db.authorizeSync({ installationId, profileInstanceId, desktopId, sourceId, streamId, token: 'f'.repeat(64) },
    'future', 0, rules);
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
  t.after(async () => {
    await connector.disconnect(50);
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
  return { db, connector, tracker, sent, alarms, run, reply, capture, sendBatch,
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
