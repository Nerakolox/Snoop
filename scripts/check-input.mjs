import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { aggregateByApp, aggregateByDay, mergeSessions, isActiveBucket, mouseClicks } =
    await server.ssrLoadModule("/src/analytics/index.ts");
  const { summarize } = await server.ssrLoadModule("/src/components/overview/overviewData.ts");
  const { summarizeInput } = await server.ssrLoadModule("/src/components/keyboard/inputData.ts");
  const { resolveCodeFromLegend } = await server.ssrLoadModule("/src/layouts/legendCode.ts");
  const date = "2026-12-17";
  const empty = {
    id: 1, bucket_start: new Date(2026, 11, 17, 12).getTime(), duration_ms: 5000,
    app_name: "Test", app_bundle_id: "test", key_total: 0, mouse_left: 0,
    mouse_middle: 0, mouse_right: 0, mouse_back: 0, mouse_forward: 0,
    mouse_move_dist: 45, scroll_dist: 0,
  };
  for (const [changes, expected] of [
    [{}, 0],
    [{ mouse_back: 3, mouse_forward: 2 }, 5],
    [{ mouse_extra: 4, mouse_extra_buttons: { 6: 1, 11: 3 } }, 4],
    [{ mouse_left: 1, mouse_right: 2, mouse_middle: 3, mouse_back: 4, mouse_forward: 5,
       mouse_extra: 6, mouse_extra_buttons: { 6: 1, 9: 5 } }, 21],
  ]) {
    const data = [{ ...empty, ...changes }];
    assert.equal(isActiveBucket(data[0]), expected > 0);
    assert.equal(mouseClicks(data[0]), expected);
    assert.equal(aggregateByApp(data)[0].mouse_total, expected);
    assert.equal(aggregateByDay(data)[0].mouse_total, expected);
    assert.equal(mergeSessions(data)[0].mouse_total, expected);
    assert.equal(summarize("day", date, data, date, 15).clicks, expected);
    const input = summarizeInput(data, "day", date);
    assert.equal(input.clicks, expected);
    assert.equal(input.slots[12].clicks, expected);
    assert.deepEqual(input.mouse.extraButtons, changes.mouse_extra_buttons ?? {});
  }
  const position = { x: 1.25, y: 3, w: 1, maxX: 15, hasNumpad: false };
  for (const [label, expected] of [
    ["Q", "KeyQ"], ["⌘", "MetaLeft"], ["⌥", "AltLeft"], ["\\", "IntlBackslash"],
    ["¥", "IntlYen"], ["無変換", "NonConvert"], ["変換", "Convert"],
    ["かな", "Lang1"], ["英数", "Lang2"], ["Fn", "Fn"],
  ]) assert.equal(resolveCodeFromLegend(label, position), expected);
  assert.equal(resolveCodeFromLegend("~\n#", { ...position, x: 12 }), "Backslash");
  console.log("Input totals, extra button breakdowns and international legends passed.");
} finally {
  await server.close();
}
