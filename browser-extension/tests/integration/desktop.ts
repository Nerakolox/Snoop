// Opt-in contract test. Run with npm run test:desktop after installing the desktop
// toolchain. Only the Native Messaging Port is replaced. The actual TS connector,
// tracker, IndexedDB transactions and Rust receiver run against disposable stores.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import 'fake-indexeddb/auto';
import { ExtensionDatabase } from '../../src/core/database';
import { ActivityTracker } from '../../src/core/tracker';
import { History } from '../../src/core/history';
import { DesktopConnector } from '../../src/sync/connector';

const cwd = fileURLToPath(new URL('../../../src-tauri/', import.meta.url));
const receiver = spawn('cargo', ['test', '--lib', '--locked', 'browser_sync::tests::connector_stdio',
  '--', '--ignored', '--exact', '--nocapture'], { cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const exit = once(receiver, 'exit');
const lines = createInterface({ input: receiver.stdout });
type Wire = Record<string, unknown>;
const pending: ((value: Wire) => void)[] = [];
lines.on('line', line => {
  if (line.startsWith('SYNC:')) pending.shift()!(JSON.parse(line.slice(5)));
});
function rpc(request: Wire, timeout = 15_000) {
  return new Promise<Wire>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No response from receiver')), timeout);
    pending.push(value => { clearTimeout(timer); resolve(value); });
    receiver.stdin.write(JSON.stringify(request) + '\n');
  });
}

const db = new ExtensionDatabase();
let clock = Date.now() - 3600_000;
const tracker = new ActivityTracker(db, () => clock);
const history = new History(db, tracker, () => clock);
let tail = Promise.resolve();
function enqueue(task: (at: number) => Promise<void>) {
  const at = clock;
  tail = tail.then(() => task(at));
  return tail;
}
const connector = new DesktopConnector(db, tracker, enqueue);
const outgoing: Wire[] = [];
let loseAck = false;
let permission = false;
const tab = { id: 1, windowId: 1, active: true, incognito: false, url: 'https://docs.example.com/secret?ignore=1' };
function port() {
  let message: (reply: Wire) => void;
  let onDisconnect: () => void;
  let closed = false;
  function disconnect() {
    if (!closed) {
      closed = true;
      void rpc({ type: 'testDrop' });
      onDisconnect();
    }
  }
  return {
    onMessage: { addListener: (listener: typeof message) => { message = listener; } },
    onDisconnect: { addListener: (listener: typeof onDisconnect) => { onDisconnect = listener; } },
    postMessage: (req: Wire) => {
      outgoing.push(req);
      void rpc(req).then(reply => {
        if (closed) return;
        if (loseAck && reply.type === 'ack') { loseAck = false; disconnect(); }
        else message(reply);
      });
    },
    disconnect,
  };
}
Object.assign(globalThis, { chrome: {
  runtime: { connectNative: port },
  permissions: { contains: async () => permission },
  alarms: { clear: async () => true, create: async () => {}, get: async () => undefined },
  idle: { queryState: async () => 'active' },
  windows: { getLastFocused: async () => ({ id: 1, type: 'normal', state: 'normal', focused: true, incognito: false }) },
  tabs: { query: async () => [tab] },
} });
async function waitFor(check: () => Promise<boolean>) {
  const until = Date.now() + 25_000;
  do {
    await tail;
    if (await check()) return;
    await delay(25);
  } while (Date.now() < until);
  const { phase, problem } = await connector.status();
  throw new Error('Unexpected sync state ' + phase + ' ' + (problem ?? ''));
}
async function source() {
  return ((await rpc({ type: 'testStatus' })).sources as Wire[])[0];
}

try {
  // Force the build before the short Port request timeout starts.
  assert.deepEqual(await rpc({ type: 'testStatus' }, 300_000), { pending: [], sources: [] });
  await tracker.initialize(clock);
  await tracker.setPaused(false, clock);
  await connector.wake();
  await connector.connect(true);
  assert.equal(outgoing.length, 0);
  permission = true;
  await connector.connect(true);
  await waitFor(async () => (await connector.status()).phase === 'pairing');
  const desktop = await rpc({ type: 'testStatus' });
  assert.equal((desktop.pending as Wire[])[0].code, (await connector.status()).code);
  await rpc({ type: 'testApprove' });
  await waitFor(async () => (await connector.status()).phase === 'consent');
  assert(!outgoing.some(msg => msg.type === 'activity' || msg.type === 'batch'));
  const prompt = (await connector.status()).prompt!;
  assert(!JSON.stringify(await connector.status()).includes('token'));
  clock += 30_000;
  await connector.handle({ type: 'sync_authorize', selection: 'future', prompt }, clock);
  await waitFor(async () => (await source()).domain === 'example.com');
  assert.equal((await source()).startedAt, clock);
  assert.equal((await db.listSegments()).length, 0);
  assert(!JSON.stringify(outgoing).includes('docs.example.com'));
  assert(!JSON.stringify(outgoing).includes('secret'));
  console.log('✓ Pairing, independent sharing consent, future-only live boundaries and domain minimization');

  const start = clock;
  for (let i = 1; i <= 45; i++) {
    clock += 60_000;
    await enqueue(async at => { await tracker.reconcile(at); await connector.observed(at); });
  }
  assert.equal((await db.listSegments()).length, 0);
  loseAck = true;
  tab.url = 'https://example.org/';
  await enqueue(async at => { await tracker.reconcile(at); await connector.observed(at); });
  await waitFor(async () => (await connector.status()).phase === 'offline');
  assert.equal((await db.listSegments()).length, 1);
  assert.equal((await source()).recordCount, 1);
  assert.equal((await connector.status()).pending, 1);
  assert.deepEqual(outgoing.find(item => item.type === 'batch')?.items, [
    { kind: 'fact', seq: 1, domain: 'example.com', startedAt: start, endedAt: clock },
  ]);
  await connector.connect(true);
  await waitFor(async () => (await connector.status()).phase === 'connected' && !(await connector.status()).pending);
  assert.equal(outgoing.filter(msg => msg.type === 'batch').length, 1);
  assert.equal((await source()).recordCount, 1);
  console.log('✓ One 45-minute segment, committed ACK loss and cursor recovery');

  await rpc({ type: 'testPaused', value: true });
  await waitFor(async () => tracker.getEffectiveSettings().paused);
  assert.equal((await source()).domain, null);
  assert.equal(tracker.getSettings().paused, false);
  await tracker.setPaused(true, clock);
  await rpc({ type: 'testPaused', value: false });
  await waitFor(async () => !(await connector.status()).paused);
  assert.equal(tracker.getEffectiveSettings().paused, true);
  await connector.maintain(() => history.delete({ all: true }, clock));
  assert.equal((await db.listSegments()).length, 0);
  assert.equal((await source()).recordCount, 1);
  console.log('✓ Desktop pause, persistent local pause and independent deletion');

  // Clear part of a still-open session on the desktop. After a narrow manual
  // import, the automatic prefix and suffix must respect the desktop deletion.
  clock = Date.now() - 45_000;
  const cleared = { from: clock, to: clock + 40_000 };
  const selection = { from: clock + 10_000, to: clock + 25_000 };
  await tracker.setPaused(false, clock);
  await rpc({ type: 'testClearRange', ...cleared });
  clock = Date.now();
  await tracker.reconcile(clock);
  const currentPrompt = (await connector.status()).prompt!;
  await connector.handle({ type: 'sync_history', selection, prompt: currentPrompt }, clock);
  await enqueue(async at => { await tracker.stop(at); await connector.observed(at); });
  await waitFor(async () => !(await connector.status()).pending);
  const { records } = await rpc({ type: 'testExportRange', ...cleared });
  assert.deepEqual((records as Wire[]).map(({ domain, startedAt, endedAt }) => ({ domain, startedAt, endedAt })), [
    { domain: 'example.org', startedAt: selection.from, endedAt: selection.to },
  ]);
  console.log('✓ Only the explicitly imported part of a cleared active session returns to the desktop');
} finally {
  await connector.disconnect(clock);
  receiver.stdin.end();
  const [code] = await exit;
  assert.equal(code, 0);
}
