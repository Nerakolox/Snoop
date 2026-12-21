import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ExtensionDatabase } from "../src/core/database";
import {
  ACTIVE_SESSION_KEY, DATABASE_NAME, DATABASE_VERSION, DATA_SCHEMA_VERSION, RUNTIME_STORE, SEGMENTS_STORE,
} from "../src/shared/constants";
import type { ExtensionSettings, SiteSegment } from "../src/shared/types";

// Share a fake origin across instances within a test, never across tests.
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function segment(id: string, startedAt: number, endedAt: number): SiteSegment {
  return {
    id, domain: "example.com", startedAt, endedAt, createdAt: endedAt,
    incognito: false, schemaVersion: DATA_SCHEMA_VERSION,
  };
}

const defaults: ExtensionSettings = {
  onboarded: true, paused: false, trackIncognito: false, ignoredDomains: [], retentionDays: null, timeZone: "local",
};
const session = {
  domain: "example.com", startedAt: 30, lastObservedAt: 40, incognito: false, tabId: 123, windowId: 456,
};
const storedRuntime = {
  key: ACTIVE_SESSION_KEY, activeSession: { ...session, tabId: -1, windowId: -1 },
};

test("committed segments and replacements survive new database instances", async () => {
  const first = new ExtensionDatabase();
  const original = segment("original", 0, 30);
  await first.applyChanges([], [original]);

  const second = new ExtensionDatabase();
  assert.deepEqual(await second.listSegments(), [original]);
  const split = [segment("left", 0, 10), segment("right", 20, 30)];
  await second.applyChanges([original.id], split);
  assert.deepEqual(await new ExtensionDatabase().listSegments(), split);
});

test("listSegments returns whole segments overlapping [from, to), excluding touching endpoints", async () => {
  const db = new ExtensionDatabase();
  const before = segment("before", 0, 10);
  const left = segment("left", 5, 11);
  const inside = segment("inside", 10, 20);
  const right = segment("right", 19, 25);
  const spanning = segment("spanning", 1, 29);
  const after = segment("after", 20, 30);
  await db.applyChanges([], [before, left, inside, right, spanning, after]);

  assert.deepEqual(await db.listSegments({ from: 10, to: 20 }), [left, inside, right, spanning]);
  assert.deepEqual(await db.listSegments({ from: 10 }), [left, inside, right, spanning, after]);
  assert.deepEqual(await db.listSegments({ to: 20 }), [before, left, inside, right, spanning]);
});

test("applyChanges rolls back both deletes and earlier inserts on a late duplicate key", async () => {
  const db = new ExtensionDatabase();
  const original = segment("original", 0, 20);
  const existing = segment("existing", 20, 30);
  await db.applyChanges([], [original, existing]);

  await assert.rejects(
    db.applyChanges([original.id], [segment("new", 0, 5), segment(existing.id, 10, 15)]),
    { name: "ConstraintError" },
  );
  assert.deepEqual(await new ExtensionDatabase().listSegments(), [original, existing]);
});

test("runtime storage omits the full hostname and masks live tab and window IDs at rest", async (t) => {
  const db = new ExtensionDatabase();
  const live = { ...session, host: "private.example.com" };
  await db.putRuntime(live);

  // Inspect the underlying store so masking only in getRuntime cannot pass.
  const raw = await result(indexedDB.open(DATABASE_NAME));
  t.after(() => raw.close());
  const store = raw.transaction(RUNTIME_STORE).objectStore(RUNTIME_STORE);
  assert.deepEqual(await result(store.getAll()), [storedRuntime]);
  assert.deepEqual(await new ExtensionDatabase().getRuntime(), storedRuntime);
});

test("putRuntime commits the session and segment together or preserves both on failure", async () => {
  const db = new ExtensionDatabase();
  const previous = segment("previous", 0, 30);
  await db.putRuntime(session, previous);
  await assert.rejects(db.putRuntime(null, previous), { name: "ConstraintError" });

  const reopened = new ExtensionDatabase();
  assert.deepEqual(await reopened.getRuntime(), storedRuntime);
  assert.deepEqual(await reopened.listSegments(), [previous]);
  await reopened.putRuntime(null);
  assert.deepEqual(await db.getRuntime(), { key: ACTIVE_SESSION_KEY, activeSession: null });
});

test("settings fall back to defaults and persist across instances with incognito disabled", async () => {
  const db = new ExtensionDatabase();
  assert.deepEqual(await db.getSettings(defaults), defaults);
  const settings: ExtensionSettings = {
    onboarded: true, paused: true, trackIncognito: true, ignoredDomains: ["*.example.org"], retentionDays: 7, timeZone: "UTC",
  };
  await db.putSettings(settings);
  assert.deepEqual(await new ExtensionDatabase().getSettings(defaults), { ...settings, trackIncognito: false });
});

test("clearSegments returns the removed count and leaves settings and runtime intact", async () => {
  const db = new ExtensionDatabase();
  const settings = { ...defaults, paused: true };
  await db.putSettings(settings);
  await db.putRuntime(session);
  await db.applyChanges([], [segment("a", 0, 10), segment("b", 10, 30)]);

  assert.equal(await db.clearSegments(), 2);
  const reopened = new ExtensionDatabase();
  assert.deepEqual(await reopened.listSegments(), []);
  assert.equal(await reopened.clearSegments(), 0);
  assert.deepEqual(await reopened.getSettings(defaults), settings);
  assert.deepEqual(await reopened.getRuntime(), storedRuntime);
});

test("opening a v1 database backfills the endedAt index without losing existing data", async (t) => {
  const legacy = segment("legacy", 5, 15);
  const request = indexedDB.open(DATABASE_NAME, 1);
  request.onupgradeneeded = () => {
    // The original stores had no secondary indexes and settings could be partial.
    const db = request.result;
    db.createObjectStore("segments", { keyPath: "id" }).add(legacy);
    db.createObjectStore("settings", { keyPath: "key" }).add({ key: "settings", value: { paused: true } });
    db.createObjectStore("runtime", { keyPath: "key" }).add(storedRuntime);
  };
  const v1 = await result(request);
  v1.close();

  const upgraded = new ExtensionDatabase();
  assert.deepEqual(await upgraded.listSegments({ from: 10, to: 20 }), [legacy]);
  assert.deepEqual(await upgraded.listSegments({ from: 15 }), []);
  assert.deepEqual(await upgraded.getSettings(defaults), { ...defaults, paused: true });
  assert.deepEqual(await upgraded.getRuntime(), storedRuntime);

  const raw = await result(indexedDB.open(DATABASE_NAME));
  t.after(() => raw.close());
  assert.equal(raw.version, DATABASE_VERSION);
  const index = raw.transaction(SEGMENTS_STORE).objectStore(SEGMENTS_STORE).index("endedAt");
  assert.deepEqual(await result(index.get(legacy.endedAt)), legacy);
});
