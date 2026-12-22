import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExtensionDatabase } from "../src/core/database";
import { History } from "../src/core/history";
import { ActivityTracker } from "../src/core/tracker";
import { DATA_SCHEMA_VERSION } from "../src/shared/constants";
import type { SiteSegment } from "../src/shared/types";

const detail = { format: "json", summary: false } as const;
const range = { from: 0, to: 41_000 };
const a: SiteSegment = {
  id: "a", domain: "example.com", startedAt: 1000, endedAt: 31_000, createdAt: 31_000,
  incognito: false, schemaVersion: DATA_SCHEMA_VERSION,
};
const b = { ...a, id: "b", domain: "example.org", startedAt: 21_000, endedAt: 41_000, createdAt: 41_000 };
const tail = { ...b, startedAt: a.endedAt };

async function openHistory(now: () => number, ...rows: SiteSegment[]) {
  globalThis.indexedDB = new IDBFactory();
  const db = new ExtensionDatabase();
  await db.applyChanges([], rows);
  const tracker = new ActivityTracker(db, now);
  await tracker.initialize();
  return { db, tracker, history: new History(db, tracker, now) };
}

test("a real rollback stops tracking until the committed boundary, then counts the next site", async (t) => {
  const tab = { id: 1, windowId: 1, active: true, incognito: false, url: `https://${a.domain}` };
  Object.assign(globalThis, { chrome: {
    idle: { queryState: async () => "active" },
    windows: { getLastFocused: async () => ({ id: 1, type: "normal", focused: true, incognito: false }) },
    tabs: { query: async () => [tab] },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "chrome"); });

  let now = 1000;
  const { db, tracker, history } = await openHistory(() => now);
  await tracker.setPaused(false);
  now = 31_000;
  tab.url = `https://${b.domain}`;
  await tracker.reconcile();
  now = 21_000;
  await tracker.reconcile();
  assert.equal(tracker.getActiveSession(), null);
  const backup = await history.export(detail);
  assert.equal(JSON.parse(backup).exportedAt, 31_000);

  now = 31_000;
  await tracker.reconcile();
  now = 41_000;
  assert.deepEqual((await history.timeline(range, b.domain)).map(row => row.durationMs), [10_000]);
  await tracker.stop(now);
  assert.deepEqual((await db.listSegments()).map(row => [row.domain, row.startedAt, row.endedAt]), [
    [a.domain, 1000, 31_000], [b.domain, 31_000, 41_000],
  ]);
  const restored = await openHistory(() => now);
  assert.deepEqual(await restored.history.import(backup), { imported: 1, skipped: 0 });
});

test("legacy overlaps give the same durations in rankings, site details and CSV without rewriting history", async () => {
  const { db, history } = await openHistory(() => range.to, a, b);
  const stats = await history.stats(range);
  assert.deepEqual(stats.map(row => [row.domain, row.durationMs]), [[a.domain, 30_000], [b.domain, 10_000]]);
  assert.deepEqual((await history.timeline(range, b.domain)).map(row => row.durationMs), [10_000]);
  assert.deepEqual(JSON.parse(await history.export({ format: "json", summary: true })).domains, stats);
  assert.equal(await history.export({ format: "csv", summary: false, domain: b.domain }),
    "id,domain,startedAt,endedAt,durationMs,createdAt\r\nb,example.org,31000,41000,10000,41000");
  assert.deepEqual(await db.listSegments(), [a, b]);
});

test("legacy detail backup restores into a fresh database, but overlapping external input is rejected", async () => {
  const { history } = await openHistory(() => range.to, a, b);
  const json = await history.export(detail);
  const restored = await openHistory(() => range.to);
  await assert.rejects(restored.history.import({ ...JSON.parse(json), segments: [a, b] }), /无法导入/);
  assert.deepEqual(await restored.history.import(json), { imported: 2, skipped: 0 });
  assert.deepEqual(await restored.db.listSegments(), [a, tail]);
});

test("a range starting inside an overlap preserves original start order, not the endedAt index order", async () => {
  const nested = { ...b, id: "nested", domain: "example.net", endedAt: 29_000 };
  const { history } = await openHistory(() => range.to, a, b, nested);
  const slice = { from: 25_000, to: range.to };
  assert.deepEqual((await history.timeline(slice)).map(row => [row.domain, row.durationMs]), [
    [a.domain, 6000], [b.domain, 10_000],
  ]);
  assert.deepEqual(await history.timeline(slice, nested.domain), []);
  assert.deepEqual((await history.timeline(slice, b.domain)).map(row => row.startedAt), [31_000]);
  assert.deepEqual(JSON.parse(await history.export({ ...detail, range: slice, domain: b.domain })).segments, [tail]);
});

test("rollback behind activeSession.startedAt still commits confirmed history and exports cleanly", async (t) => {
  const tab = { id: 1, windowId: 1, active: true, incognito: false, url: `https://${a.domain}` };
  Object.assign(globalThis, { chrome: {
    idle: { queryState: async () => "active" },
    windows: { getLastFocused: async () => ({ id: 1, type: "normal", focused: true, incognito: false }) },
    tabs: { query: async () => [tab] },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "chrome"); });

  let now = 1000;
  const { db, tracker, history } = await openHistory(() => now);
  await tracker.setPaused(false);
  await tracker.stop(5000); // watermark = 5000

  now = 10_000;
  await tracker.reconcile();
  now = 40_000;
  await tracker.reconcile();
  now = 70_000;
  await tracker.reconcile();

  // Roll back into [watermark, startedAt): 5000 <= 8000 < 10_000.
  now = 8000;
  await tracker.reconcile();
  assert.equal(tracker.getActiveSession(), null);
  const backup = await history.export(detail);
  assert.equal(JSON.parse(backup).exportedAt, 70_000);

  // Stay closed until 70_000, then resume cleanly.
  now = 50_000;
  await tracker.reconcile();
  assert.equal(tracker.getActiveSession(), null);
  now = 70_000;
  tab.url = `https://${b.domain}`;
  await tracker.reconcile();
  now = 80_000;
  await tracker.stop(now);
  assert.deepEqual((await db.listSegments()).map(row => [row.domain, row.startedAt, row.endedAt]), [
    [a.domain, 1000, 5000], [a.domain, 10_000, 70_000], [b.domain, 70_000, 80_000],
  ]);

  const restored = await openHistory(() => 80_000);
  assert.deepEqual(await restored.history.import(backup), { imported: 2, skipped: 0 });
});
