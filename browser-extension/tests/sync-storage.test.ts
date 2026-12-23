import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ExtensionDatabase } from "../src/core/database";
import { History } from "../src/core/history";
import { ActivityTracker } from "../src/core/tracker";
import { prepareDeletion } from "../src/data-management";
import {
  DATABASE_NAME, DATA_SCHEMA_VERSION, DESKTOP_RULES_STORE, OUTBOX_STORE, RUNTIME_STORE, SEGMENTS_STORE,
  SETTINGS_STORE, SYNC_META_STORE,
} from "../src/shared/constants";
import type { ActiveSession, ExtensionSettings, SiteSegment } from "../src/shared/types";
import type { SyncBinding, SyncItem } from "../src/sync/storage";

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

const local: ExtensionSettings = {
  onboarded: true, paused: false, trackIncognito: false, ignoredDomains: [], retentionDays: null, timeZone: "local",
};
const rules = { rulesVersion: 1, paused: false, ignoredDomains: [] as string[] };
const day = 86_400_000;

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function segment(id: string, startedAt: number, endedAt: number, domain = "example.com"): SiteSegment {
  return { id, domain, startedAt, endedAt, createdAt: endedAt, incognito: false, schemaVersion: DATA_SCHEMA_VERSION };
}

function active(startedAt: number, lastObservedAt: number, domain = "example.com"): ActiveSession {
  return { domain, startedAt, lastObservedAt, incognito: false, tabId: 1, windowId: 1 };
}

function fact(seq: number, startedAt: number, endedAt: number, domain = "example.com", importedAt?: number): SyncItem {
  return { kind: "fact", seq, domain, startedAt, endedAt, ...(importedAt === undefined ? {} : { importedAt }) };
}

async function binding(db: ExtensionDatabase, streamId = "stream"): Promise<SyncBinding> {
  const { installationId, profileInstanceId } = await db.getSyncState();
  return { desktopId: "desktop", sourceId: "source", streamId, token: "token", installationId, profileInstanceId };
}

async function authorized(at = 0) {
  const db = new ExtensionDatabase();
  await db.putSettings(local);
  await db.authorizeSync(await binding(db), "future", at, rules);
  return db;
}

test("IndexedDB v2 migration adds empty sync stores and retains seven-field history without authorization", async t => {
  const old = segment("legacy", 0, 50);
  const request = indexedDB.open(DATABASE_NAME, 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    const data = db.createObjectStore(SEGMENTS_STORE, { keyPath: "id" });
    data.createIndex("endedAt", "endedAt");
    data.add(old);
    db.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
    db.createObjectStore(RUNTIME_STORE, { keyPath: "key" });
  };
  (await result(request)).close();
  const db = new ExtensionDatabase();
  assert.deepEqual(await db.listSegments(), [old]);
  const raw = await result(indexedDB.open(DATABASE_NAME));
  t.after(() => raw.close());
  assert.equal(raw.version, 3);
  for (const name of [SYNC_META_STORE, OUTBOX_STORE, DESKTOP_RULES_STORE]) {
    assert.equal(await result(raw.transaction(name).objectStore(name).count()), 0);
  }
  const state = await db.getSyncState();
  assert.equal(state.binding, null);
  assert.equal(state.nextSeq, 1);
  assert.deepEqual(await db.prepareSyncBatch(50), []);
  assert.deepEqual(await new ExtensionDatabase().getSyncState(), state);
  assert.deepEqual(await db.listSegments(), [old]);
});

test("history authorization clips settled ranges without exporting or splitting the active session", async () => {
  for (const selection of ["future", "all", { from: 25, to: 120 }] as const) {
    globalThis.indexedDB = new IDBFactory();
    const db = new ExtensionDatabase();
    await db.putSettings(local);
    const old = segment("old", 0, 50);
    const overlap = segment("overlap", 25, 75, "example.org");
    await db.applyChanges([], [old, overlap]);
    await db.putRuntime(active(100, 110));
    const expected = selection === "future" ? { count: 0, skipped: 0, from: null, to: null } :
      { count: 3, skipped: 0, from: selection === "all" ? 0 : 25, to: selection === "all" ? 150 : 120 };
    assert.deepEqual(await db.previewHistory(selection, 150, rules), expected);
    assert.deepEqual(await db.authorizeSync(await binding(db), selection, 150, rules), expected);
    assert.deepEqual((await db.getRuntime())?.activeSession?.startedAt, 100);
    const reopened = new ExtensionDatabase();
    assert.deepEqual(await reopened.getSyncActivity(active(100, 150), 150), {
      domain: "example.com", startedAt: selection === "all" ? 100 : 150,
    });
    await reopened.putRuntime(active(100, 180)); // heartbeat cannot allocate a sequence
    const settled = segment("current", 100, 200);
    await reopened.putRuntime(null, settled);
    const items = await reopened.prepareSyncBatch(200);
    if (selection === "future") assert.deepEqual(items, [fact(1, 150, 200)]);
    else if (selection === "all") {
      assert.deepEqual(items, [fact(1, 0, 50, "example.com", 150), fact(2, 50, 75, "example.org", 150),
        fact(3, 100, 150, "example.com", 150), fact(4, 150, 200)]);
    } else {
      assert.deepEqual(items, [fact(1, 25, 50, "example.com", 150), fact(2, 50, 75, "example.org", 150),
        fact(3, 100, 120, "example.com", 150), fact(4, 150, 200)]);
    }
    assert.deepEqual(await db.listSegments(), [old, overlap, settled]);
  }
});

test("a midnight import marks only the previewed minutes of an automatically shared session", async () => {
  const midnight = Date.UTC(2026, 11, 23);
  const start = midnight - 60_000;
  const confirmed = midnight + 60_000;
  const end = midnight + 90_000;
  const db = await authorized(start);
  await db.putRuntime(active(start, confirmed));
  const selection = { from: midnight, to: midnight + day };
  const preview = { count: 1, skipped: 0, from: midnight, to: confirmed };
  assert.deepEqual(await db.previewHistory(selection, confirmed), preview);
  assert.deepEqual(await db.enqueueHistory(selection, confirmed), preview);
  const reopened = new ExtensionDatabase();
  const settled = segment("cross-midnight", start, end);
  await reopened.putRuntime(null, settled);
  assert.deepEqual(await reopened.prepareSyncBatch(end), [
    fact(1, start, midnight),
    fact(2, midnight, confirmed, "example.com", confirmed),
    fact(3, confirmed, end),
  ]);
  assert.deepEqual(await reopened.listSegments(), [settled]);
});

test("later imports refresh only their own interval and never fill unauthorized gaps", async () => {
  const db = await authorized(100);
  await db.putRuntime(active(0, 110));
  await db.enqueueHistory({ from: 10, to: 60 }, 110);
  await db.enqueueHistory({ from: 70, to: 90 }, 120);
  const reopened = new ExtensionDatabase();
  await reopened.enqueueHistory({ from: 20, to: 50 }, 130);
  await reopened.enqueueHistory({ from: 90, to: 105 }, 140);
  await reopened.putRuntime(null, segment("overlaps", 0, 150));
  assert.deepEqual(await reopened.prepareSyncBatch(150), [
    fact(1, 10, 20, "example.com", 110),
    fact(2, 20, 50, "example.com", 130),
    fact(3, 50, 60, "example.com", 110),
    fact(4, 70, 90, "example.com", 120),
    fact(5, 90, 105, "example.com", 140),
    fact(6, 105, 150),
  ]);
});

test("legacy active imports retain their original scope without inheriting a later confirmation", async () => {
  for (const importedAt of [undefined, 60]) {
    globalThis.indexedDB = new IDBFactory();
    const db = await authorized(100);
    await db.putRuntime(active(0, 110));
    const raw = await result(indexedDB.open(DATABASE_NAME));
    const store = raw.transaction(SYNC_META_STORE, "readwrite").objectStore(SYNC_META_STORE);
    const meta = await result(store.get("sync"));
    meta.activeHistory = { startedAt: 0, ranges: [{ from: 0, to: 50 }], importedAt };
    await result(store.put(meta));
    raw.close();
    const reopened = new ExtensionDatabase();
    await reopened.enqueueHistory({ from: 50, to: 100 }, 110);
    await reopened.putRuntime(null, segment("legacy", 0, 120));
    assert.deepEqual(await reopened.prepareSyncBatch(120), [
      fact(1, 0, 50, "example.com", importedAt),
      fact(2, 50, 100, "example.com", 110),
      fact(3, 100, 120),
    ]);
  }
});

test("an ignored session stays suppressed outside individually confirmed history ranges", async () => {
  const db = await authorized();
  await db.putRuntime(active(10, 70));
  await db.putDesktopRules("stream", { ...rules, rulesVersion: 2, ignoredDomains: ["example.com"] });
  await db.putDesktopRules("stream", { ...rules, rulesVersion: 3 });
  await db.enqueueHistory({ from: 20, to: 30 }, 70);
  await db.enqueueHistory({ from: 40, to: 50 }, 80);
  await db.putRuntime(null, segment("suppressed", 10, 90));
  assert.deepEqual(await db.prepareSyncBatch(90), [
    fact(1, 20, 30, "example.com", 70), fact(2, 40, 50, "example.com", 80),
  ]);
});

test("a legacy automatic outbox record with an ambiguous marker cannot restore cleared time", async () => {
  const db = await authorized();
  await db.putRuntime(active(10, 20));
  await db.putRuntime(null, segment("legacy", 10, 30));
  const raw = await result(indexedDB.open(DATABASE_NAME));
  const store = raw.transaction(OUTBOX_STORE, "readwrite").objectStore(OUTBOX_STORE);
  const row = await result(store.get(["stream", 1]));
  await result(store.put({ ...row, importedAt: 20 }));
  raw.close();
  const reopened = new ExtensionDatabase();
  await reopened.enqueueHistory({ from: 15, to: 20 }, 40);
  assert.deepEqual(await reopened.prepareSyncBatch(40), [
    fact(1, 10, 30), fact(2, 15, 20, "example.com", 40),
  ]);
});

test("JSON restoration never queues data until the user separately authorizes the history", async () => {
  const db = await authorized(1000);
  const tracker = new ActivityTracker(db, () => 2000);
  await tracker.initialize();
  const history = new History(db, tracker, () => 2000);
  const detail = { format: "json", summary: false } as const;
  const imported = segment("restored", 1200, 1500);
  const payload = { format: "snoop-browser-site-data", version: 1, exportedAt: 2000, segments: [imported] };
  assert.deepEqual(await history.import(payload), { imported: 1, skipped: 0 });
  assert.equal((await db.getSyncState()).pendingCount, 0);
  assert.deepEqual(await db.prepareSyncBatch(2000), []);
  assert.deepEqual(JSON.parse(await history.export(detail)).segments, [imported]);
  assert.deepEqual(await db.enqueueHistory("all", 2000), { count: 1, skipped: 0, from: 1200, to: 1500 });
  assert.deepEqual(await db.prepareSyncBatch(2000), [fact(1, 1200, 1500, "example.com", 2000)]);
});

test("ACK recovery bounds, sequence reuse and transactional queue removal survive restarts", async () => {
  const db = await authorized();
  await db.putRuntime(null, segment("a", 10, 20));
  await db.putRuntime(null, segment("b", 20, 30));
  await assert.rejects(db.ackSync("stream", 1, 30), /进度不一致/);
  assert.deepEqual(await db.prepareSyncBatch(30, 1), [fact(1, 10, 20)]);
  const reopened = new ExtensionDatabase();
  await assert.rejects(reopened.recoverSync("incorrect", 1, 30), /绑定已失效/);
  await assert.rejects(reopened.recoverSync("stream", 2, 30), /进度不一致/);
  assert.deepEqual(await reopened.prepareSyncBatch(30, 1), [fact(1, 10, 20)]);
  await reopened.recoverSync("stream", 1, 31);
  await assert.rejects(reopened.recoverSync("stream", 0, 31), /进度不一致/);
  assert.deepEqual(await reopened.prepareSyncBatch(31), [fact(2, 20, 30)]);
  await reopened.ackSync("stream", 2, 33);
  const state = await db.getSyncState();
  assert.deepEqual([state.ackedThrough, state.sentThrough, state.nextSeq, state.pendingCount, state.lastAckAt], [2, 2, 3, 0, 33]);
  assert.deepEqual(await db.listSegments(), [segment("a", 10, 20), segment("b", 20, 30)]);
});

test("synced domains commit with their ACK, survive restarts and never carry over to a replacement binding", async () => {
  const db = await authorized();
  await db.putRuntime(null, segment("a", 10, 20));
  await db.putRuntime(null, segment("b", 20, 30, "example.org"));
  await db.prepareSyncBatch(30);
  assert.deepEqual(await db.listSyncedDomains(10), []);
  await db.ackSync("stream", 1, 30);
  const reopened = new ExtensionDatabase();
  assert.deepEqual(await reopened.listSyncedDomains(10), ["example.com"]);
  assert.equal(await reopened.isSyncedDomain("example.org"), false);
  await reopened.recoverSync("stream", 2, 31);
  assert.deepEqual(await reopened.listSyncedDomains(1), ["example.org"]);
  await reopened.authorizeSync(await binding(reopened, "next"), "future", 40, rules);
  assert.deepEqual(await reopened.listSyncedDomains(10), []);
});

test("deletion turns a pending or previously sent record into a skip plus authorized surviving ranges", async () => {
  for (const delivery of ["unsent", "sent", "acked"]) {
    globalThis.indexedDB = new IDBFactory();
    const db = await authorized(5);
    const original = segment("original", 0, 45);
    await db.putRuntime(null, original);
    if (delivery !== "unsent") assert.deepEqual(await db.prepareSyncBatch(50), [fact(1, 5, 45)]);
    if (delivery === "acked") await db.ackSync("stream", 1, 50);
    const cut = { range: { from: 10, to: 25 } };
    await db.beginMaintenance({ kind: "delete", options: cut, at: 50 });
    assert.deepEqual(await db.prepareSyncBatch(50), []);
    const changes = prepareDeletion(await db.listSegments(), cut);
    await db.applyChanges(changes.remove, changes.insert, true);
    const reopened = new ExtensionDatabase();
    if (delivery === "acked") {
      assert.deepEqual(await reopened.prepareSyncBatch(50), []);
      assert.equal((await reopened.getSyncState()).nextSeq, 2);
    } else {
      assert.deepEqual(await reopened.prepareSyncBatch(50), [
        { kind: "skip", seq: 1 }, fact(2, 5, 10), fact(3, 25, 45),
      ]);
      assert.equal((await reopened.getSyncState()).pendingCount, 2);
      const raw = await result(indexedDB.open(DATABASE_NAME));
      assert.deepEqual(await result(raw.transaction(OUTBOX_STORE).objectStore(OUTBOX_STORE).get(["stream", 1])),
        { streamId: "stream", seq: 1, kind: "skip" });
      raw.close();
      if (delivery === "sent") {
        await reopened.recoverSync("stream", 1, 51);
        assert.deepEqual(await reopened.prepareSyncBatch(51), [fact(2, 5, 10), fact(3, 25, 45)]);
      }
    }
    assert.deepEqual((await reopened.listSegments()).map(row => [row.startedAt, row.endedAt]), [[0, 10], [25, 45]]);
  }
});

test("expiration before dispatch trims an unsent reference but reallocates a previously sent tail", async () => {
  for (const sent of [false, true]) {
    globalThis.indexedDB = new IDBFactory();
    const db = await authorized();
    await db.putSettings({ ...local, retentionDays: 1 });
    const row = segment("old", 100, 300);
    await db.putRuntime(null, row);
    if (sent) assert.deepEqual(await db.prepareSyncBatch(300), [fact(1, 100, 300)]);
    assert.deepEqual(await db.prepareSyncBatch(day + 200), sent
      ? [{ kind: "skip", seq: 1 }, fact(2, 200, 300)]
      : [fact(1, 200, 300)]);
    assert.deepEqual(await db.listSegments(), [row]);
    assert.deepEqual(await db.prepareSyncBatch(day + 300), sent
      ? [{ kind: "skip", seq: 1 }, { kind: "skip", seq: 2 }]
      : [{ kind: "skip", seq: 1 }]);
    assert.equal((await db.getSyncState()).pendingCount, 0);
  }
});

test("local clear retains an authorized stream using skips; interrupted reset removes stream, history and identity", async () => {
  let db = await authorized();
  await db.putRuntime(null, segment("a", 10, 20));
  await db.putRuntime(null, segment("b", 20, 30));
  const tracker = new ActivityTracker(db, () => 30);
  await tracker.initialize();
  const history = new History(db, tracker, () => 30);
  assert.equal(await history.delete({ all: true }), 2);
  assert.deepEqual(await db.prepareSyncBatch(30), [{ kind: "skip", seq: 1 }, { kind: "skip", seq: 2 }]);
  await db.putRuntime(null, segment("c", 40, 50));
  const previous = await db.getSyncState();
  await db.beginMaintenance({ kind: "delete", options: { all: true, reset: true }, at: 50 });
  db = new ExtensionDatabase();
  assert.equal((await db.getSettings(local)).paused, true);
  assert.deepEqual(await db.prepareSyncBatch(50), []);
  const worker = new ActivityTracker(db, () => 60);
  await worker.initialize();
  await new History(db, worker, () => 60).recoverMaintenance();
  const current = await db.getSyncState();
  assert.equal(current.binding, null);
  assert.equal(current.nextSeq, 1);
  assert.equal(current.maintenance, false);
  assert.equal(current.rules, null);
  assert.notEqual(current.installationId, previous.installationId);
  assert.notEqual(current.profileInstanceId, previous.profileInstanceId);
  assert.deepEqual(await db.listSegments(), []);
  assert.deepEqual(await db.prepareSyncBatch(60), []);
  assert.equal(worker.getSettings().paused, true);
  assert.equal(worker.getActiveSession(), null);
});

test("worker restarts between deletion checkpoint and commit recover intent before sending", async () => {
  const db = await authorized(5);
  await db.putRuntime(active(10, 20));
  const cut = { range: { from: 15, to: 25 } };
  await db.beginMaintenance({ kind: "delete", options: cut, at: 30 });
  await db.putRuntime(active(30, 30), segment("settled", 10, 30));
  assert.equal((await db.getSyncState()).pendingCount, 1);
  const reopened = new ExtensionDatabase();
  assert.deepEqual(await reopened.prepareSyncBatch(50), []);
  const worker = new ActivityTracker(reopened, () => 60);
  await worker.initialize();
  assert.equal(worker.getActiveSession()?.startedAt, 30);
  await new History(reopened, worker, () => 60).recoverMaintenance();
  assert.equal((await reopened.getSyncState()).maintenance, false);
  assert.deepEqual(await reopened.prepareSyncBatch(60), [
    { kind: "skip", seq: 1 }, fact(2, 10, 15), fact(3, 25, 30),
  ]);
});

test("outbox write failure rolls back sequence and falls back to local data with sync interrupted", async t => {
  const db = await authorized();
  await db.putRuntime(active(10, 15));
  const original = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function(value: unknown, key?: IDBValidKey) {
    if (this.name === OUTBOX_STORE) throw new DOMException("injected", "QuotaExceededError");
    return original.call(this, value, key);
  };
  t.after(() => { IDBObjectStore.prototype.add = original; });
  const row = segment("local-only", 10, 20);
  await db.putRuntime(null, row);
  const reopened = new ExtensionDatabase();
  assert.deepEqual(await reopened.listSegments(), [row]);
  const state = await reopened.getSyncState();
  assert.equal(state.nextSeq, 1);
  assert.equal(state.pendingCount, 0);
  assert.equal(state.interrupted, true);
  assert.deepEqual(await reopened.prepareSyncBatch(20), []);
  IDBObjectStore.prototype.add = original;
  await reopened.enqueueHistory("all", 20);
  assert.equal((await reopened.getSyncState()).interrupted, false);
  assert.deepEqual(await reopened.prepareSyncBatch(20), [fact(1, 10, 20, "example.com", 20)]);
});

test("outbox repairs and ACK collection roll back with their entire transactions", async t => {
  const db = await authorized();
  await db.putRuntime(null, segment("first", 10, 20));
  await db.putRuntime(null, segment("second", 20, 30));
  const before = await db.getSyncState();
  await assert.rejects(db.applyChanges(["first"], [segment("first", 10, 15), segment("second", 20, 30)]), {
    name: "ConstraintError",
  });
  assert.deepEqual(await db.getSyncState(), before);
  assert.deepEqual(await db.prepareSyncBatch(30), [fact(1, 10, 20), fact(2, 20, 30)]);
  const original = IDBCursor.prototype.delete;
  IDBCursor.prototype.delete = function() {
    if (Array.isArray(this.primaryKey) && this.primaryKey[1] === 2) throw new DOMException("injected", "AbortError");
    return original.call(this);
  };
  t.after(() => { IDBCursor.prototype.delete = original; });
  await assert.rejects(db.ackSync("stream", 2, 31), { name: "AbortError" });
  assert.equal((await db.getSyncState()).ackedThrough, 0);
  assert.deepEqual(await new ExtensionDatabase().prepareSyncBatch(31), [fact(1, 10, 20), fact(2, 20, 30)]);
});

test("an incomplete stream stops and asks for a new pairing instead of silently rebuilding old sequences", async t => {
  const db = await authorized();
  const row = segment("saved", 10, 20);
  await db.putRuntime(null, row);
  const raw = await result(indexedDB.open(DATABASE_NAME));
  t.after(() => raw.close());
  const tx = raw.transaction(OUTBOX_STORE, "readwrite");
  tx.objectStore(OUTBOX_STORE).delete(["stream", 1]);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  await assert.rejects(db.prepareSyncBatch(20), /队列不完整/);
  await assert.rejects(db.enqueueHistory("all", 20), /重新配对/);
  assert.equal((await db.getSyncState()).sentThrough, 0);
  await db.disconnectSync();
  await db.authorizeSync(await binding(db, "new-stream"), "future", 20, rules);
  assert.deepEqual(await db.prepareSyncBatch(20), []);
  assert.deepEqual(await db.listSegments(), [row]);
});

test("tightened desktop ignore snapshots conservatively skip history and pending data, and relaxation does not restore skips", async () => {
  const db = await authorized();
  await db.putRuntime(null, segment("a", 10, 20));
  await db.putRuntime(null, segment("b", 20, 30, "example.org"));
  const restricted = { rulesVersion: 2, paused: true, ignoredDomains: ["docs.example.com"] };
  await db.putDesktopRules("stream", restricted);
  assert.deepEqual(await db.previewHistory("all", 30), { count: 1, skipped: 1, from: 20, to: 30 });
  assert.equal((await db.getSyncState()).pendingCount, 1);
  assert.deepEqual(await db.prepareSyncBatch(30), []);
  await assert.rejects(db.putDesktopRules("stream", rules), /版本无效/);
  await assert.rejects(db.putDesktopRules("stream", { ...restricted, paused: false }), /版本无效/);
  assert.deepEqual(await db.putDesktopRules("stream", restricted), restricted);
  const reopened = new ExtensionDatabase();
  await reopened.putDesktopRules("stream", { ...rules, rulesVersion: 3 });
  assert.deepEqual(await reopened.prepareSyncBatch(30), [{ kind: "skip", seq: 1 }, fact(2, 20, 30, "example.org")]);
  assert.deepEqual(await reopened.listSegments(), [segment("a", 10, 20), segment("b", 20, 30, "example.org")]);
});

test("a 45-minute session remains one local segment and one authorized fact across worker reconnects", async t => {
  const tab = { id: 1, windowId: 1, active: true, incognito: false, url: "https://docs.example.com/" };
  Object.assign(globalThis, { chrome: {
    idle: { queryState: async () => "active" },
    windows: { getLastFocused: async () => ({ id: 1, type: "normal", focused: true, incognito: false }) },
    tabs: { query: async () => [tab] },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "chrome"); });
  const start = 1000;
  const minute = 60_000;
  const consent = start + 15 * minute;
  const end = start + 45 * minute;
  const db = new ExtensionDatabase();
  await db.putSettings(local);
  let tracker = new ActivityTracker(db);
  await tracker.initialize(start);
  for (let at = start + minute / 2; at <= end; at += minute / 2) {
    if (at === consent) {
      await db.authorizeSync(await binding(db), "future", at, rules);
      await tracker.applyDesktopRules("stream", rules, at);
      assert.deepEqual(await db.getSyncActivity(tracker.getActiveSession(), at), { domain: "example.com", startedAt: consent });
    } else if ((at - start) % (7 * minute) === 0) {
      tracker = new ActivityTracker(new ExtensionDatabase());
      await tracker.initialize(at);
    }
    await tracker.reconcile(at);
  }
  await tracker.stop(end);
  const rows = await db.listSegments();
  assert.deepEqual(rows.map(row => [row.startedAt, row.endedAt]), [[start, end]]);
  assert.deepEqual(await db.prepareSyncBatch(end), [fact(1, consent, end)]);
});

test("effective desktop pause survives offline restart and rules only tighten local collection", async t => {
  let queries = 0;
  const tab = { id: 1, windowId: 1, active: true, incognito: false, url: "https://docs.example.com/" };
  Object.assign(globalThis, { chrome: {
    idle: { queryState: async () => "active" },
    windows: { getLastFocused: async () => ({ id: 1, type: "normal", focused: true, incognito: false }) },
    tabs: { query: async () => { queries++; return [tab]; } },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "chrome"); });
  const db = await authorized();
  const tracker = new ActivityTracker(db);
  await tracker.initialize(1000);
  assert.equal(tracker.getActiveSession()?.domain, "example.com");
  await tracker.applyDesktopRules("stream", { ...rules, rulesVersion: 2, paused: true }, 2000);
  assert.equal(tracker.getSettings().paused, false);
  assert.equal(tracker.getEffectiveSettings().paused, true);
  assert.equal(tracker.getActiveSession(), null);
  assert.equal((await db.listSegments())[0].endedAt, 2000);
  const before = queries;
  const restarted = new ActivityTracker(new ExtensionDatabase());
  await restarted.initialize(3000);
  await restarted.reconcile(4000);
  assert.equal(queries, before);
  await restarted.setPaused(true, 4000);
  await restarted.applyDesktopRules("stream", { ...rules, rulesVersion: 3, ignoredDomains: ["docs.example.com"] }, 5000);
  assert.equal(restarted.getSettings().paused, true);
  assert.equal(restarted.getEffectiveSettings().paused, true);
  assert.deepEqual(restarted.getSettings().ignoredDomains, []);
  await restarted.setPaused(false, 6000);
  assert.equal(restarted.getActiveSession(), null);
  tab.url = "https://www.example.com/";
  await restarted.reconcile(7000);
  assert.equal(restarted.getActiveSession()?.domain, "example.com");
  await restarted.stop(8000);
  // The original observation predates the new rules and is conservatively
  // skipped; the second was collected against the real, eligible hostname.
  assert.deepEqual(await db.prepareSyncBatch(8000), [{ kind: "skip", seq: 1 }, fact(2, 7000, 8000)]);
  await restarted.setIgnoredDomains(["*.example.com"], 9000);
  await restarted.disconnectSync(10000);
  assert.deepEqual(restarted.getEffectiveSettings().ignoredDomains, ["*.example.com"]);
  assert.equal(restarted.getActiveSession(), null);
  assert.equal((await db.getSyncState()).binding, null);
});

test("a committed pause before the tracker can settle survives a crash with the observed prefix intact", async () => {
  const db = await authorized();
  await db.putRuntime(active(1000, 3000));
  await db.putDesktopRules("stream", { ...rules, rulesVersion: 2, paused: true });
  const restarted = new ActivityTracker(new ExtensionDatabase());
  await restarted.initialize(4000);
  assert.equal(restarted.getActiveSession(), null);
  assert.equal(restarted.getEffectiveSettings().paused, true);
  assert.deepEqual((await db.listSegments()).map(row => [row.startedAt, row.endedAt]), [[1000, 3000]]);
  assert.deepEqual(await db.prepareSyncBatch(4000), []);
  await restarted.applyDesktopRules("stream", { ...rules, rulesVersion: 3 }, 5000);
  assert.deepEqual(await db.prepareSyncBatch(5000), [fact(1, 1000, 3000)]);
});

test("pending connect reload marker persists once across restarts and clears on disconnect or reset", async t => {
  const db = new ExtensionDatabase();
  await db.setPendingConnectReload(null);
  assert.equal(await db.takePendingConnectReload(), null);
  const raw = await result(indexedDB.open(DATABASE_NAME));
  t.after(() => raw.close());
  assert.equal(await result(raw.transaction(SYNC_META_STORE).objectStore(SYNC_META_STORE).count()), 0);

  await db.setPendingConnectReload({ at: 1000, windowId: 7, index: 3 });
  assert.deepEqual(await new ExtensionDatabase().takePendingConnectReload(), { at: 1000, windowId: 7, index: 3 });
  assert.equal(await new ExtensionDatabase().takePendingConnectReload(), null);

  await db.setPendingConnectReload({ at: 2000, windowId: -1, index: -2 });
  assert.deepEqual(await db.takePendingConnectReload(), { at: 2000 });

  await db.setPendingConnectReload({ at: 3000, windowId: 2, index: 1 });
  await db.disconnectSync();
  assert.equal(await db.takePendingConnectReload(), null);

  const bound = await authorized(4000);
  await bound.setPendingConnectReload({ at: 4500, windowId: 4, index: 0 });
  const tracker = new ActivityTracker(bound, () => 5000);
  await tracker.initialize();
  await new History(bound, tracker, () => 5000).delete({ all: true, reset: true });
  assert.equal(await bound.takePendingConnectReload(), null);
});
