// node --test scripts/diagnostics/timeline-intensity.test.mjs
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const { bucketIntensityFromEpm, computeBucketIntensity, debugEpm, intensityRank } =
  await server.ssrLoadModule("/src/analytics/intensity.ts");
const { buildAppLanes, buildAppVisits, buildSegments } = await server.ssrLoadModule("/src/analytics/timeline.ts");
const { nearestVisit, summarizeVisits } = await server.ssrLoadModule("/src/analytics/switchPath.ts");
const { quantizeLaneVirtual } = await server.ssrLoadModule("/src/analytics/quantize.ts");

function bucket(i, overrides = {}) {
  return {
    id: i, app_name: "Game", app_bundle_id: "game", bucket_start: i * 5000, duration_ms: 5000,
    key_total: 0, mouse_left: 0, mouse_right: 0, mouse_middle: 0, mouse_back: 0, mouse_forward: 0,
    mouse_move_dist: 0, scroll_dist: 0, ...overrides,
  };
}

test("五档边界、短暂点击和连续信号上限", () => {
  assert.deepEqual([0, 19, 20, 79, 80, 179, 180, 359, 360, 1200]
    .map(bucketIntensityFromEpm).map(intensityRank), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  const rank = (values) => intensityRank(computeBucketIntensity(bucket(0, values)));
  assert.equal(rank({ duration_ms: 30, mouse_left: 1 }), 2);
  assert.equal(rank({ duration_ms: 0, key_total: 100 }), 1);
  assert.equal(rank({ mouse_move_dist: 500_000, scroll_dist: 100_000 }), 3);
  assert.equal(rank({ key_total: 18, mouse_back: 1, mouse_forward: 1, mouse_move_dist: 4000 }), 5);
});

test("单次长按分摊到同一应用，跨应用或记录空白停止，不增加按键数", () => {
  const holds = Array.from({ length: 6 }, (_, i) => bucket(i, {
    key_total: i === 0 ? 1 : 0, long_press_count: i === 5 ? 1 : 0, long_press_duration_ms: i === 5 ? 30_000 : 0,
  }));
  const [lane] = buildAppLanes([...holds].reverse());
  assert.equal(lane.blocks.length, 1);
  assert.equal(lane.blocks[0].key_total, 1);
  assert.equal(intensityRank(lane.blocks[0].intensity), 2);
  assert.equal(debugEpm(holds).breakdown.holdEvents, 30);
  const switched = [bucket(0), bucket(1, { app_bundle_id: "other" }), ...holds.slice(2)];
  assert.equal(debugEpm(switched).breakdown.holdEvents, 20);
  assert.equal(debugEpm([holds[0], holds[5]]).breakdown.holdEvents, 5);
  assert.equal(debugEpm([holds[0], { ...holds[1], long_press_count: 3, long_press_duration_ms: 15_000 }])
    .breakdown.holdEvents, 5);
});

test("应用停留合并不同强度，短空隙不计入时长，平均强度按时长加权", () => {
  const lanes = buildAppLanes([bucket(0, { duration_ms: 4000 }), bucket(1, { key_total: 70 })]);
  assert.equal(lanes[0].blocks.length, 2);
  assert.deepEqual(buildAppVisits(lanes), [{
    lane: lanes[0], startMs: 0, endMs: 10_000, foregroundMs: 9000,
    avgIntensity: 4 * 5000 / 9000, peakLevel: 4, linked: false,
  }]);
});

test("按时间保留短暂切换和切回，应用排序不影响路径", () => {
  const lanes = buildAppLanes([
    bucket(2, { bucket_start: 5300 }),
    bucket(1, { app_bundle_id: "chat", duration_ms: 300 }),
    bucket(0),
  ]);
  for (const ordered of [lanes, [...lanes].reverse()]) {
    const visits = buildAppVisits(ordered);
    assert.deepEqual(visits.map(({ lane, startMs, foregroundMs, linked }) =>
      [lane.app_bundle_id, startMs, foregroundMs, linked]), [
      ["game", 0, 5000, false], ["chat", 5000, 300, true], ["game", 5300, 5000, true],
    ]);
  }
});

test("无记录时断开路径，空日没有停留", () => {
  assert.deepEqual(buildAppVisits([]), []);
  const visits = buildAppVisits(buildAppLanes([
    bucket(0), bucket(2), bucket(4, { app_bundle_id: "chat" }),
    bucket(5, { bucket_start: 26_000 }),
  ]));
  assert.deepEqual(visits.map((visit) => visit.linked), [false, false, false, true]);
});

test("概览按累计时长选主要应用，其他停留可定位，放大还原真实顺序", () => {
  const visits = buildAppVisits(buildAppLanes([
    bucket(0, { app_bundle_id: "chat", duration_ms: 2000 }),
    bucket(1, { bucket_start: 2000, duration_ms: 2500 }),
    bucket(2, { bucket_start: 4500, app_bundle_id: "chat", duration_ms: 1500, key_total: 70 }),
    bucket(3, { bucket_start: 6000, duration_ms: 2000, key_total: 70 }),
  ]));
  const marks = summarizeVisits(visits, 10_000);
  const main = marks.find(mark => !mark.dot);
  const dot = marks.find(mark => mark.dot);
  assert.equal(marks.length, 2);
  assert.deepEqual([main.lane.app_bundle_id, main.startMs, main.endMs, main.switches], ["game", 0, 8000, 3]);
  assert.equal(main.foregroundMs, 4500);
  assert.equal(main.avgIntensity, 4 * 2000 / 4500);
  assert.equal(dot.foregroundMs, 3500);
  assert.equal(dot.dot, visits[2]);
  assert.deepEqual([dot.startMs, dot.endMs], [main.startMs, main.endMs]);
  assert.equal(nearestVisit(dot.visits, 5000), visits[2]);
  assert.equal(nearestVisit(main.visits, 3000), visits[1]);
  assert.deepEqual(summarizeVisits(visits, 0).map(mark => mark.visits[0]), visits);
});

test("590 次切换按可读宽度汇总，保留每条原始记录和空白前后边界", () => {
  const data = Array.from({ length: 592 }, (_, i) => bucket(i, {
    bucket_start: i * 75_000 + (i >= 64 ? 41_880_000 : 0),
    app_bundle_id: String(i % 2 === 0 ? Math.floor(i / 24) % 3 : 3 + i % 15),
    duration_ms: 75_000,
  }));
  const visits = buildAppVisits(buildAppLanes(data));
  const marks = summarizeVisits(visits, 14 * 51_600_000 / 608);
  const main = marks.filter(mark => !mark.dot);
  assert.equal(visits.filter(visit => visit.linked).length, 590);
  assert.ok(main.length < 44);
  assert.equal(main.filter(mark => !mark.linked).length, 2);
  assert.equal(main.reduce((total, mark) => total + mark.switches + Number(mark.linked), 0), 590);
  assert.equal(marks.reduce((total, mark) => total + mark.foregroundMs, 0), 592 * 75_000);
  assert.ok(marks.every(mark => mark.endMs <= visits[63].endMs || mark.startMs >= visits[64].startMs));
  const recovered = marks.flatMap(mark => mark.visits).sort((a, b) => a.startMs - b.startMs);
  assert.equal(recovered.length, visits.length);
  assert.ok(recovered.every((visit, i) => visit === visits[i]));
  assert.deepEqual(summarizeVisits([], 900_000), []);
});

test("一分钟高峰和九分钟普通操作在整日及放大视图均可区分", () => {
  const data = Array.from({ length: 120 }, (_, i) => bucket(i, { key_total: i < 12 ? 70 : 10 }));
  const [lane] = buildAppLanes(data);
  assert.equal(lane.total_duration_ms, 600_000);
  assert.deepEqual(lane.blocks.map((b) => [b.start_ms, b.end_ms, intensityRank(b.intensity)]),
    [[0, 60_000, 5], [60_000, 600_000, 3]]);
  const { segments, totalVirt } = buildSegments(0, 600_000, [], false);
  for (const width of [5000, 15_000, 30_000, 120_000, 300_000]) {
    const runs = quantizeLaneVirtual(lane.blocks, segments, totalVirt, width);
    assert.deepEqual(runs.map((run) => intensityRank(run.level)), [5, 3]);
    assert.equal(runs.reduce((sum, run) => sum + run.foregroundMs, 0), 600_000);
  }
});

test("孤立的五秒峰值保留在详情里，空白无记录", () => {
  const data = Array.from({ length: 60 }, (_, i) => bucket(i, { key_total: i === 32 ? 30 : 0 }));
  const [lane] = buildAppLanes(data);
  const { segments, totalVirt } = buildSegments(0, 600_000, [], false);
  const runs = quantizeLaneVirtual(lane.blocks, segments, totalVirt, 300_000);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cellSpan, 1);
  assert.equal(intensityRank(runs[0].peakLevel), 5);
  assert.ok(intensityRank(runs[0].level) < 5);
});
