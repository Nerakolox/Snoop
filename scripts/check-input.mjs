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
  const { summarize, summarizeFromSummary } = await server.ssrLoadModule("/src/components/overview/overviewData.ts");
  const { summarizeInput, summarizeInputFromSummary } = await server.ssrLoadModule("/src/components/keyboard/inputData.ts");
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
  const gap = { ...empty, input_available: false, key_total: 3 };
  assert.equal(summarizeInput([empty], "day", date).hasGap, false);
  assert.equal(summarizeInput([empty, gap], "day", date).hasGap, true);
  assert.equal(summarizeInput([gap], "day", date).keys, 3);
  // Even if every bucket has a gap, preserve each kind of positive evidence.
  for (const evidence of [{}, { key_total: 3 }, { mouse_extra: 2 }, { mouse_left: 1 }, { scroll_dist: 1 }, { mouse_move_dist: 45 }]) {
    const bucket = { ...empty, mouse_move_dist: 0, mouse_extra: 0, input_available: false, ...evidence };
    const expected = Object.keys(evidence).length ? "partial" : "none";
    const day = summarize("day", date, [bucket], date, 15);
    assert.equal(day.coverage, expected);
    assert.equal(day.slots[12].coverage, expected);
    const row = { ...bucket, day: date, has_input_available: false, has_input_unavailable: true,
      foreground_ms: 5000, active_ms: 0, intensity_events: 0, intensity_duration_ms: 5000 };
    const other = { ...row, app_bundle_id: "other", key_total: 0, mouse_extra: 0, mouse_left: 0, scroll_dist: 0, mouse_move_dist: 0 };
    const rollup = { ...row, days: [row], day_apps: [row, other], apps: [row, other] };
    for (const [kind, anchor] of [["week", "2026-12-14"], ["month", "2026-12-01"]]) {
      for (const app of [null, "test", "other"]) {
        const stats = summarizeFromSummary(kind, anchor, rollup, app, date);
        const coverage = app === "other" ? "none" : expected;
        assert.equal(stats.coverage, coverage);
        assert.equal(stats.slots[kind === "week" ? 3 : 16].coverage, coverage);
        const input = summarizeInputFromSummary(rollup, kind, anchor, app);
        assert.equal(input.hasGap, true);
        assert.equal(stats.keys, input.keys);
        assert.equal(stats.clicks, input.clicks);
        assert.equal(stats.meters, input.meters);
      }
    }
    assert.equal(bucket.input_available, false);
  }
  const summary = { day_apps: [
    { ...empty, day: date, mouse_extra: 0, has_input_unavailable: false },
    { ...gap, day: date, mouse_extra: 0, app_bundle_id: "second", has_input_unavailable: true },
  ] };
  assert.equal(summarizeInputFromSummary(summary, "week", date, null).hasGap, true);
  assert.equal(summarizeInputFromSummary(summary, "week", date, "test").hasGap, false);
  assert.equal(summarizeInputFromSummary(summary, "month", date, "second").keys, 3);

  const { newerStatus, bannerKind } = await server.ssrLoadModule("/src/accessibility/types.ts");
  const { watchStatus } = await server.ssrLoadModule("/src/accessibility/status.ts");
  const running = { revision: 2, listener: "running", reason: "granted", granted: true };
  const elevated = { ...running, revision: 3, elevated_window: { app_name: "Example", timestamp_ms: 42 } };
  const failed = { ...elevated, revision: 4, listener: "recovering", reason: "listener_error", granted: false };
  assert.equal(bannerKind(running, false), null);
  assert.equal(bannerKind(elevated, false), "elevated");
  assert.equal(bannerKind(elevated, true), null);
  assert.equal(bannerKind(failed, true), "listener");
  assert.equal(bannerKind({ ...failed, reason: "untrusted" }, false), "permission");
  assert.equal(bannerKind({ ...failed, listener: "starting" }, false), null);
  assert.equal(newerStatus(failed, running), failed);
  assert.equal(newerStatus(failed, { ...running, revision: 4 }), failed);

  globalThis.window = Object.assign(new EventTarget(), { clearTimeout, setTimeout });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  let attach, push, current, stopped = 0;
  const requests = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const disconnect = watchStatus(
    status => { current = newerStatus(current, status); },
    receive => new Promise(resolve => { attach = resolve; push = receive; }),
    () => new Promise(resolve => requests.push(resolve)),
    false,
  );
  window.dispatchEvent(new Event("focus"));
  assert.equal(requests.length, 0);
  attach(() => stopped++);
  await flush();
  assert.equal(requests.length, 1);
  push(failed);
  requests[0](running);
  await flush();
  assert.equal(current, failed);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(requests.length, 1);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  assert.equal(requests.length, 3);
  requests[2]({ ...running, revision: 5 });
  requests[1](failed);
  await flush();
  assert.equal(current.revision, 5);
  disconnect();
  push({ ...failed, revision: 6 });
  assert.equal(current.revision, 5);
  assert.equal(stopped, 1);

  let timer;
  window.setTimeout = (fn, ms) => {
    assert.equal(ms, 15_000);
    timer = fn;
    return 1;
  };
  window.clearTimeout = () => { timer = undefined; };
  let polls = 0;
  const stopPolling = watchStatus(() => {}, async () => () => {}, async () => {
    polls++;
    return running;
  }, true);
  await flush();
  timer();
  assert.equal(polls, 2);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timer, undefined);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(polls, 3);
  stopPolling();
  assert.equal(timer, undefined);

  const earlyStop = watchStatus(assert.fail, () => new Promise(resolve => { attach = resolve; }), assert.fail, false);
  earlyStop();
  attach(() => stopped++);
  await flush();
  assert.equal(stopped, 2);
  assert.equal(timer, undefined);

  const fallback = watchStatus(() => {}, async () => { throw Error("subscription"); }, async () => running, false);
  await flush();
  assert.equal(typeof timer, "function");
  fallback();
  assert.equal(timer, undefined);

  let delay;
  window.setTimeout = (fn, ms) => { timer = fn; delay = ms; return 1; };
  let failures = 6;
  current = null;
  const retry = watchStatus(
    status => { current = newerStatus(current, status); },
    async receive => { push = receive; return () => {}; },
    async () => {
      if (failures-- > 0) throw Error("query");
      return failed;
    }, false,
  );
  for (const expected of [1000, 2000, 4000, 8000, 15000, 15000]) {
    await flush();
    assert.equal(delay, expected);
    timer();
  }
  await flush();
  assert.equal(current, failed);
  assert.equal(timer, undefined);
  failures = 2;
  window.dispatchEvent(new Event("focus"));
  await flush();
  assert.equal(delay, 1000);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timer, undefined);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  assert.equal(typeof timer, "function");
  retry();
  assert.equal(timer, undefined);

  const position = { x: 1.25, y: 3, w: 1, maxX: 15, hasNumpad: false };
  for (const [label, expected] of [
    ["Q", "KeyQ"], ["⌘", "MetaLeft"], ["⌥", "AltLeft"], ["\\", "IntlBackslash"],
    ["¥", "IntlYen"], ["無変換", "NonConvert"], ["変換", "Convert"],
    ["かな", "Lang1"], ["英数", "Lang2"], ["Fn", "Fn"],
  ]) assert.equal(resolveCodeFromLegend(label, position), expected);
  assert.equal(resolveCodeFromLegend("~\n#", { ...position, x: 12 }), "Backslash");
  console.log("Input totals, coverage, status retries, revision ordering and international legends passed.");
} finally {
  await server.close();
}

await import("./check-input-ui.mjs");
