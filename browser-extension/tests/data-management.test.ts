import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateByDate, aggregateByDomain, queryTimeline, totalDurationMs } from "../src/analytics";
import {
  createExportPayload, exportData, exportToCsv, exportToJson, prepareDeletion, prepareImport, prepareRetention,
} from "../src/data-management";
import { DATA_SCHEMA_VERSION } from "../src/shared/constants";
import type { SiteSegment, StatsRange } from "../src/shared/types";

const day = 86_400_000;
const now = 3 * day;
const clock = { now };
function apply(rows: readonly SiteSegment[], {remove, insert}: ReturnType<typeof prepareDeletion>) {
  return [...rows.filter(row => !remove.includes(row.id)), ...insert].sort((x, y) => x.startedAt - y.startedAt);
}
const deleteSegments = (rows: readonly SiteSegment[], options: Parameters<typeof prepareDeletion>[1]) =>
  apply(rows, prepareDeletion(rows, options));
const applyRetention = (rows: readonly SiteSegment[], retentionDays: number | null, now: number) =>
  apply(rows, prepareRetention(rows, { retentionDays, now }));
const detail = { format: "json", summary: false } as const;
function site(id: string, startedAt: number, endedAt: number, domain = "example.com"): SiteSegment {
  return { id, domain, startedAt, endedAt, createdAt: endedAt, incognito: false, schemaVersion: DATA_SCHEMA_VERSION };
}
const a = site("a", 0, 30);
const b = site("b", 30, 50, "example.org");
const c = site("c", 50, 60);
const history = [c, a, b];
const backup = (segments: unknown[]) => ({ format: "snoop-browser-site-data", version: 1, exportedAt: now, segments });
const times = (rows: readonly Pick<SiteSegment, "startedAt" | "endedAt">[]) =>
  rows.map(row => [row.startedAt, row.endedAt]);

test("shared [from,to) bounds, sorted timeline, ranking and total agree", () => {
  const range: StatsRange = { from: 10, to: 55 };
  assert.deepEqual(times(queryTimeline(history, range)), [[10, 30], [30, 50], [50, 55]]);
  assert.deepEqual(aggregateByDomain(history, range), [
    { domain: a.domain, durationMs: 25, segmentCount: 2, share: 25 / 45 },
    { domain: b.domain, durationMs: 20, segmentCount: 1, share: 20 / 45 },
  ]);
  assert.equal(totalDurationMs(history, range), 45);
  assert.equal(totalDurationMs(history, { ...range, domain: "EXAMPLE.ORG" }), 20);
  assert.deepEqual(queryTimeline(history, { from: 30, to: 50 }).map(row => row.id), ["b"]);
  assert.deepEqual(aggregateByDomain([]), []);
  assert.deepEqual(aggregateByDate([]), []);
  assert.equal(totalDurationMs([]), 0);
});

test("pauses merge across rows; explicit ignores filter a view, never saved history", () => {
  const pausedIntervals = [{ from: 22, to: 40 }, { from: 8, to: 12 }, { from: 10, to: 15 }];
  assert.deepEqual(times(queryTimeline(history, { pausedIntervals })), [[0, 8], [15, 22], [40, 50], [50, 60]]);
  assert.equal(totalDurationMs(history, { pausedIntervals, ignoredDomains: ["*.example.com"] }), 10);
  assert.equal(totalDurationMs(history, { ignoredDomains: ["docs.example.com"] }), 60);
  assert.equal(totalDurationMs([{ ...a, incognito: true }]), 0);
  const settings = { paused: true, ignoredDomains: ["example.com"], retentionDays: null, now };
  const json = exportData(history, detail, settings);
  assert.deepEqual(prepareImport(json, [], settings).segments, [a, b, c]);
  assert.equal(totalDurationMs(history), 60);
});

test("date buckets split at UTC midnight and at local calendar midnights including DST", () => {
  const midnight = Date.UTC(2024, 0, 2);
  assert.deepEqual(aggregateByDate([site("utc", midnight - 20, midnight + 30)], { timeZone: "UTC" }), [
    { date: "2024-01-01", durationMs: 20, segmentCount: 1, share: 0.4 },
    { date: "2024-01-02", durationMs: 30, segmentCount: 1, share: 0.6 },
  ]);
  for (const [month, date] of [[2, 10], [10, 3]]) {
    const start = new Date(2024, month, date).getTime();
    const end = new Date(2024, month, date + 1).getTime();
    const buckets = aggregateByDate([site("local", start - 5, end + 5)], { timeZone: "local" });
    assert.deepEqual(buckets.map(item => item.durationMs), [5, end - start, 5]);
  }
});

test("invalid query, export, pause and deletion bounds fail closed", () => {
  for (const range of [{ from: 1, to: 1 }, { from: 2, to: 1 }, { from: -1, to: 10 },
    { from: NaN, to: 11 }, { from: 0, to: Infinity }, { from: 0.25, to: 10 }]) {
    assert.throws(() => totalDurationMs([], range));
    assert.throws(() => queryTimeline(history, { pausedIntervals: [range] }));
    assert.throws(() => exportData(history, { ...detail, range }, clock));
    assert.throws(() => deleteSegments(history, { range }));
  }
  assert.throws(() => queryTimeline(history, { from: 1 }));
  assert.throws(() => aggregateByDomain(history, { to: 1 }));
});

test("detail JSON, CSV and summary use the same range and domain projection", () => {
  const options = { ...detail, range: { from: 10, to: 55 }, domain: "example.com" };
  const json = exportData(history, options, clock);
  assert.deepEqual(JSON.parse(json), backup([{ ...a, id: "split:10:0", startedAt: 10 }, { ...c, endedAt: 55 }]));
  assert.deepEqual(createExportPayload(history, options, clock), JSON.parse(json));
  assert.equal(exportData(history, { ...options, format: "csv" }, clock), [
    "id,domain,startedAt,endedAt,durationMs,createdAt", "split:10:0,example.com,10,30,20,30", "c,example.com,50,55,5,60",
  ].join("\r\n"));
  const summary = exportData(history, { ...options, summary: true }, clock);
  assert.deepEqual(JSON.parse(summary).domains, [{ domain: a.domain, durationMs: 25, segmentCount: 2, share: 1 }]);
  assert.equal(exportToCsv(history, { ...options, summary: true }, clock),
    "domain,durationMs,segmentCount,share\r\nexample.com,25,2,1");
  assert.throws(() => prepareImport(summary, [], clock));
  assert.throws(() => prepareImport(exportToCsv(history), [], clock));
  assert.deepEqual(history, [site("c", 50, 60), site("a", 0, 30), site("b", 30, 50, "example.org")]);
});

test("separately exported date slices restore without an ID collision", () => {
  const left = exportToJson([a], { range: { from: 0, to: 10 } }, clock);
  const right = exportToJson([a], { range: { from: 10, to: 30 } }, clock);
  const first = prepareImport(right, [], clock).segments;
  const second = prepareImport(left, first, clock).segments;
  assert.equal(totalDurationMs([...first, ...second]), 30);
  assert.equal(prepareImport(right, [...first, ...second], clock).skippedDuplicates, 1);
});

test("range export splitId avoids collisions with out-of-range usedIds", () => {
  const usedIds = new Set(["split:10:0", "split:10:1"]);
  const exported = exportData([a], { ...detail, range: { from: 10, to: 30 } }, { ...clock, usedIds });
  assert.deepEqual(JSON.parse(exported), backup([{ ...a, id: "split:10:2", startedAt: 10 }]));
  const existing = [site("split:10:0", 60, 80), site("split:10:1", 80, 90)];
  const restored = prepareImport(exported, existing, clock);
  assert.equal(restored.imported, 1);
  assert.equal(restored.skippedConflicts, 0);
});

test("only registrable domains including private suffix sites and IDNs are admitted", () => {
  for (const domain of ["example.co.uk", "alice.github.io", "例子.公司.cn", "EXAMPLE.COM"]) {
    const input = site("id", 0, 10, domain);
    const [normalized] = prepareImport(exportToJson([input], {}, clock), [], clock).segments;
    assert.equal(normalized.domain, new URL(`https://${domain}`).hostname);
  }
  for (const domain of ["", " ", "localhost", "127.0.0.1", "[::1]", "co.uk", "github.io", "com", "site.invalid",
    "docs.example.com", "www.example.com", "*.example.com", "a..com", "bad_.com", "-a.com", "a-.com",
    "https://example.com/", "example.com/secret", "a@example.com", "example.com:443", "example.com?token=1",
    "example.com#id", "example.com.", "example.com\n", "%65xample.com", "a".repeat(64) + ".com"]) {
    const row = { ...a, domain };
    assert.throws(() => exportToJson([row], {}, clock), domain);
    assert.throws(() => prepareImport(backup([row]), [], clock), domain);
    assert.throws(() => deleteSegments(history, { domain }), domain);
  }
});

test("reject malformed, unversioned, future or settings-bearing backups and non-detail formats", () => {
  const valid = backup([a]);
  for (const candidate of ["{", null, 42, [a], {}, { segments: [a] }, { ...valid, format: "other" },
    { ...valid, version: "1" }, { ...valid, version: 2 }, { ...valid, exportedAt: now + 1 },
    { ...valid, exportedAt: -1 }, { ...valid, exportedAt: 29 }, { ...valid, exportedAt: 100.1 },
    { ...valid, settings: { paused: false } }, { ...valid, segments: {} }]) {
    assert.throws(() => prepareImport(candidate, [], clock));
  }
  assert.throws(() => prepareImport({ ...valid, exportedAt: Date.now() + day }));
  assert.throws(() => exportData(history, { format: "xml", summary: false } as never));
  assert.throws(() => exportData(history, { format: "json" } as never));
  assert.throws(() => exportData(history, { format: "json", summary: "false" } as never));
});

test("invalid times, future rows, non-schema fields, private data and unsafe IDs fail both ways", () => {
  for (const change of [{ startedAt: -1 }, { startedAt: NaN }, { startedAt: 1.5 }, { startedAt: "0" },
    { endedAt: 0 }, { endedAt: -1 }, { endedAt: Infinity }, { createdAt: 29 }, { createdAt: now + 1 },
    { endedAt: now + 1, createdAt: now + 1 }, { createdAt: Number.MAX_SAFE_INTEGER + 1 },
    { schemaVersion: 2 }, { incognito: true }, { incognito: 0 }, { id: "" }, { id: "=1+1" },
    { id: "a,=1" }, { id: "x\n" }, { id: "-x" }, { windowId: 2 }, { tabId: 1 }, { title: "private" }]) {
    const invalid = { ...a, ...change } as SiteSegment;
    assert.throws(() => prepareImport(backup([b, invalid]), [], clock));
    assert.throws(() => exportToCsv([invalid], {}, clock));
    assert.throws(() => exportToJson([invalid], {}, clock));
  }
  assert.throws(() => prepareImport(backup([null]), [], clock));
  assert.throws(() => prepareImport(backup([{ ...a, createdAt: undefined }]), [], clock));
});

test("invalid overlaps or conflicting IDs inside a file reject the entire batch; adjacency is allowed", () => {
  for (const other of [site("x", 5, 20), site("x", 29, 31, b.domain), site("x", 0, 30, b.domain),
    site("x", 0, 40), { ...b, id: a.id }]) {
    assert.throws(() => prepareImport(backup([other, a]), [], clock));
    assert.throws(() => exportToJson([other, a], {}, clock));
  }
  assert.deepEqual(prepareImport(backup(history), [], clock).segments, [a, b, c]);
});

test("deduplicate by ID and observation including aliases and replay; never overwrite a local conflict", () => {
  const payload = backup([b, a, a, { ...a, id: "alias" }, c]);
  const result = prepareImport(payload, [a], clock);
  assert.deepEqual(result, { segments: [b, c], imported: 2, skipped: 3,
    skippedDuplicates: 3, skippedExpired: 0, skippedConflicts: 0 });
  assert.equal(prepareImport(JSON.stringify(payload), [a, ...result.segments], clock).skipped, 5);
  assert.deepEqual(JSON.parse(exportToJson([a, a, { ...a, id: "alias" }], {}, clock)), backup([a]));
  const local = [site("existing", 20, 40), site("c", 100, 120)];
  const conflicts = prepareImport(backup(history), local, clock);
  assert.equal(conflicts.skippedConflicts, 3);
  assert.deepEqual(conflicts.segments, []);
  assert.equal(prepareImport(backup([site("x", 0, 20), site("y", 40, 90)]), local, clock).imported, 2);
  assert.equal(prepareImport(backup([site("alias", 20, 40)]), local, clock).skippedDuplicates, 1);
});

test("retention clips at the exact rolling boundary on cleanup, import and export; null disables it", () => {
  const cutoff = now - day;
  const rows = [site("old", 0, cutoff - 1), site("cross", cutoff - 1, cutoff + 20), site("new", cutoff + 20, now)];
  const recent = [{ ...rows[1], id: `split:${cutoff}:0`, startedAt: cutoff }, rows[2]];
  const policy = { now, retentionDays: 1 };
  assert.deepEqual(applyRetention([site("exact", 0, cutoff)], 1, now), []);
  assert.deepEqual(applyRetention(rows, null, now), rows);
  assert.deepEqual(applyRetention(rows, 1, now), recent);
  assert.deepEqual(applyRetention(recent, 1, now), recent);
  const result = prepareImport(backup(rows), [], policy);
  assert.equal(result.skippedExpired, 1);
  assert.deepEqual(result.segments, recent);
  assert.equal(prepareImport(backup(rows), recent, policy).skippedDuplicates, 2);
  assert.deepEqual(JSON.parse(exportToJson(rows, {}, policy)).segments, recent);
  assert.deepEqual(applyRetention([a], 1, 60 * 60_000), [a]);
  assert.equal(rows[1].startedAt, cutoff - 1);
});

test("invalid retention or clock cannot silently delete, export or import data", () => {
  for (const retentionDays of [-1, 0, 1.5, NaN, Infinity, 36_501, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => applyRetention(history, retentionDays, now));
    assert.throws(() => prepareImport(backup(history), [], { now, retentionDays }));
    assert.throws(() => exportToJson(history, {}, { now, retentionDays }));
  }
  for (const invalid of [-1, NaN, Infinity, 0.5]) {
    assert.throws(() => applyRetention(history, null, invalid));
    assert.throws(() => prepareImport(backup(history), [], { now: invalid }));
    assert.throws(() => exportToJson(history, {}, { now: invalid }));
  }
});

test("range deletion keeps both sides, respects domain, avoids ID collision and requires explicit all", () => {
  const collision = site("split:20:0", 60, 80);
  const source = [a, b, c, collision];
  const rows = deleteSegments(source, { range: { from: 10, to: 20 } });
  assert.deepEqual(times(rows), [[0, 10], [20, 30], [30, 50], [50, 60], [60, 80]]);
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.equal(prepareImport(exportToJson(rows, {}, clock), [], clock).imported, 5);
  assert.deepEqual(deleteSegments(source, { range: { from: 10, to: 55 }, domain: a.domain }),
    [{ ...a, endedAt: 10 }, b, { ...c, id: "split:55:0", startedAt: 55 }, collision]);
  assert.deepEqual(deleteSegments(source, { domain: "EXAMPLE.COM" }), [b]);
  assert.deepEqual(deleteSegments(source, { range: { from: 30, to: 50 } }), [a, c, collision]);
  assert.deepEqual(deleteSegments(source, { all: true }), []);
  assert.deepEqual(prepareDeletion(source, { domain: b.domain }), { remove: [b.id], insert: [] });
  assert.deepEqual(prepareRetention(source, { now, retentionDays: null }), { remove: [], insert: [] });
  assert.throws(() => prepareDeletion(source, { domain: a.domain, reset: true }));
  assert.throws(() => deleteSegments(source, {}));
  assert.throws(() => deleteSegments(source, { all: true, domain: a.domain }));
  assert.equal(source[0].endedAt, 30);
});

test("cross-midnight Day1 backup restores with zero conflicts after Day1 deletion or retention clipping", () => {
  const midnight = day;
  const crossing = site("cross-midnight", midnight - 10_000, midnight + 20_000);
  const exportClock = { now: 2 * day };
  const day1Backup = exportToJson([crossing], { range: { from: 0, to: midnight } }, exportClock);

  const afterRangeDelete = deleteSegments([crossing], { range: { from: 0, to: midnight } });
  assert.deepEqual(afterRangeDelete, [{ ...crossing, id: `split:${midnight}:0`, startedAt: midnight }]);
  const restoredAfterDelete = prepareImport(day1Backup, afterRangeDelete, exportClock);
  assert.equal(restoredAfterDelete.imported, 1);
  assert.equal(restoredAfterDelete.skippedConflicts, 0);
  assert.equal(totalDurationMs([...afterRangeDelete, ...restoredAfterDelete.segments]), 30_000);

  const afterRetention = applyRetention([crossing], 1, 2 * day);
  assert.deepEqual(afterRetention, [{ ...crossing, id: `split:${midnight}:0`, startedAt: midnight }]);
  const restoredAfterRetention = prepareImport(day1Backup, afterRetention, exportClock);
  assert.equal(restoredAfterRetention.imported, 1);
  assert.equal(restoredAfterRetention.skippedConflicts, 0);
  assert.equal(totalDurationMs([...afterRetention, ...restoredAfterRetention.segments]), 30_000);

  // Retention-clipped export and Day1 export also restore together without colliding.
  const retentionBackup = exportToJson([crossing], {}, { now: 2 * day, retentionDays: 1 });
  const importedTail = prepareImport(retentionBackup, [], exportClock);
  const importedHead = prepareImport(day1Backup, importedTail.segments, exportClock);
  assert.equal(importedTail.imported, 1);
  assert.equal(importedHead.imported, 1);
  assert.equal(importedHead.skippedConflicts, 0);
  assert.equal(totalDurationMs([...importedTail.segments, ...importedHead.segments]), 30_000);
});

test("prepareDeletion allocates unique split IDs across multiple legacy overlapping rows", () => {
  const legacyA = site("legacy-a", 10, 80);
  const legacyB = site("legacy-b", 20, 90, "example.org");
  const existingSplit = site("split:50:0", 100, 120);
  const rows = [legacyA, legacyB, existingSplit];

  const middle = prepareDeletion(rows, { range: { from: 30, to: 50 } });
  assert.deepEqual(middle.remove, ["legacy-a", "legacy-b"]);
  assert.deepEqual(middle.insert.map(row => [row.id, row.startedAt, row.endedAt]), [
    ["legacy-a", 10, 30], ["split:50:1", 50, 80], ["legacy-b", 20, 30], ["split:50:2", 50, 90],
  ]);

  const leftOnly = prepareDeletion(rows, { range: { from: 0, to: 50 } });
  assert.deepEqual(leftOnly.remove, ["legacy-a", "legacy-b"]);
  assert.deepEqual(leftOnly.insert.map(row => [row.id, row.startedAt, row.endedAt]), [
    ["split:50:1", 50, 80], ["split:50:2", 50, 90],
  ]);
});
