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
