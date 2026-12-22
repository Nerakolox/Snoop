import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ExtensionDatabase } from "../src/core/database";
import { History } from "../src/core/history";
import { ActivityTracker } from "../src/core/tracker";
import { prepareDeletion, prepareRetention } from "../src/data-management";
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

test("clock rollback keeps the same retention cutoff for the timeline and full backup", async () => {
  const db = new ExtensionDatabase();
  const now = () => 86_400_000 + 1500;
  const early = segment("early", 1600, 1800);
  const recent = segment("recent", now() - 500, now() + 500);
  await db.putSettings({ ...defaults, paused: true, retentionDays: 1 });
  await db.applyChanges([], [segment("expired", 0, 1500), early, recent]);
  const tracker = new ActivityTracker(db, now);
  await tracker.initialize();
  const history = new History(db, tracker, now);
  const timeline = await history.timeline({ from: 0, to: recent.endedAt });
  const backup = JSON.parse(await history.export({ format: "json", summary: false }));

  assert.deepEqual(timeline.map(row => row.id), ["early", "recent"]);
  assert.equal(backup.exportedAt, recent.createdAt);
  assert.deepEqual(backup.segments, [early, recent]);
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

test("latestSegmentEnd returns 0 when empty and tracks the highest endedAt across mutations", async () => {
  const db = new ExtensionDatabase();
  assert.equal(await db.latestSegmentEnd(), 0);
  await db.applyChanges([], [segment("late", 50, 100), segment("early", 10, 20), segment("mid", 20, 40)]);
  assert.equal(await db.latestSegmentEnd(), 100);
  await db.applyChanges(["late"], []);
  assert.equal(await db.latestSegmentEnd(), 40);
  await db.clearSegments();
  assert.equal(await db.latestSegmentEnd(), 0);
});

test("listIdsWithPrefix returns only primary keys matching the prefix", async () => {
  const db = new ExtensionDatabase();
  assert.deepEqual(await db.listIdsWithPrefix("split:10:"), []);
  await db.applyChanges([], [
    segment("a", 0, 10),
    segment("split:10:0", 10, 20),
    segment("split:10:1", 20, 30),
    segment("split:100:0", 30, 40),
    segment("split:20:0", 40, 50),
    segment("z", 50, 60),
  ]);
  assert.deepEqual(await db.listIdsWithPrefix("split:10:"), ["split:10:0", "split:10:1"]);
  assert.deepEqual(await db.listIdsWithPrefix("split:99:"), []);
});

test("prepareDeletion and prepareRetention commit cleanly through applyChanges on legacy overlapping segments", async () => {
  const db = new ExtensionDatabase();
  const legacyA = segment("legacy-a", 10, 80);
  const legacyB = { ...segment("legacy-b", 20, 90), domain: "example.org" };
  const existingSplit = segment("split:50:0", 100, 120);
  await db.applyChanges([], [legacyA, legacyB, existingSplit]);

  const before = await db.listSegments();
  const deletion = prepareDeletion(before, { range: { from: 30, to: 50 } });
  await db.applyChanges(deletion.remove, deletion.insert);
  const afterDeletion = await db.listSegments();
  assert.equal(new Set(afterDeletion.map(row => row.id)).size, afterDeletion.length);
  assert.deepEqual(
    [...afterDeletion]
      .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
      .map(row => [row.id, row.startedAt, row.endedAt]),
    [
      ["legacy-a", 10, 30],
      ["legacy-b", 20, 30],
      ["split:50:1", 50, 80],
      ["split:50:2", 50, 90],
      ["split:50:0", 100, 120],
    ],
  );

  // Retention trimming two overlapping legacy rows also avoids ConstraintError.
  await db.clearSegments();
  await db.applyChanges([], [legacyA, legacyB]);
  const retention = prepareRetention(await db.listSegments(), { now: 86_400_000 + 50, retentionDays: 1 });
  await db.applyChanges(retention.remove, retention.insert);
  assert.deepEqual(
    (await db.listSegments()).map(row => [row.id, row.startedAt, row.endedAt]),
    [["split:50:0", 50, 80], ["split:50:1", 50, 90]],
  );
});

test("History restores a cross-midnight Day1 backup after deleting Day1 or pruning by retention", async () => {
  const day = 86_400_000;
  let now = 2 * day;
  const db = new ExtensionDatabase();
  await db.putSettings({ ...defaults, paused: true });
  const crossing = segment("midnight", day - 10_000, day + 20_000);
  await db.applyChanges([], [crossing]);
  const tracker = new ActivityTracker(db, () => now);
  await tracker.initialize();
  const history = new History(db, tracker, () => now);

  const day1Backup = await history.export({ format: "json", summary: false, range: { from: 0, to: day } });
  assert.equal(await history.delete({ range: { from: 0, to: day } }), 1);
  assert.deepEqual(await history.import(day1Backup), { imported: 1, skipped: 0 });
  assert.deepEqual(
    (await db.listSegments()).map(row => [row.startedAt, row.endedAt]),
    [[day - 10_000, day], [day, day + 20_000]],
  );

  // Repeat with retention pruning instead of range deletion.
  await db.clearSegments();
  await db.applyChanges([], [crossing]);
  await tracker.replaceSettings({ retentionDays: 1 }, now);
  await history.prune(now);
  await tracker.replaceSettings({ retentionDays: null }, now);
  assert.deepEqual(await history.import(day1Backup), { imported: 1, skipped: 0 });
  assert.deepEqual(
    (await db.listSegments()).map(row => [row.startedAt, row.endedAt]),
    [[day - 10_000, day], [day, day + 20_000]],
  );
});
