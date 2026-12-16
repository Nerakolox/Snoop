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
const { buildAppLanes, buildSegments } = await server.ssrLoadModule("/src/analytics/timeline.ts");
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
