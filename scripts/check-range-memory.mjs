import assert from "node:assert/strict";
import { createServer } from "vite";

// ---- Minimal DOM / visibility / Tauri IPC mocks for Node SSR ----------------

function createMockDocument() {
  const listeners = new Map();
  return {
    hidden: false,
    documentElement: { lang: "", dataset: {} },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    dispatchHostVisibility(hidden) {
      if (hidden) this.documentElement.dataset.windowHidden = "";
      else delete this.documentElement.dataset.windowHidden;
      for (const fn of Array.from(listeners.get("snoop-window-visibility") ?? [])) fn();
    },
    dispatchVisibility(hidden) {
      this.hidden = hidden;
      const set = listeners.get("visibilitychange");
      if (!set) return;
      for (const fn of Array.from(set)) {
        fn();
      }
    },
  };
}

const mockDocument = createMockDocument();
globalThis.document = mockDocument;
globalThis.window = Object.assign(globalThis, {
  addEventListener() {},
  removeEventListener() {},
});

let invokeHandler = async (cmd) => {
  throw new Error(`Unexpected IPC command: ${cmd}`);
};
const invokeLog = [];

globalThis.__TAURI_INTERNALS__ = {
  invoke(cmd, args, options) {
    invokeLog.push({ cmd, args });
    return invokeHandler(cmd, args, options);
  },
};

// ---- Minimal React hook harness (zero extra deps) ---------------------------

let activeStoreCapture = null;

function createMockReactPlugin() {
  const virtualId = "\0virtual:mock-react";
  return {
    name: "mock-react-for-range-test",
    enforce: "pre",
    resolveId(id) {
      if (id === "react") return virtualId;
      return null;
    },
    load(id) {
      if (id !== virtualId) return null;
      return `
        export function useMemo(fn) { return fn(); }
        export function useCallback(fn) { return fn; }
        export function useState(init) {
          return [typeof init === "function" ? init() : init, () => {}];
        }
        export function useEffect() {}
        export function useSyncExternalStore(subscribe, getSnapshot) {
          const s1 = getSnapshot();
          const s2 = getSnapshot();
          if (!Object.is(s1, s2)) {
            throw new Error("useSyncExternalStore getSnapshot is not referentially stable");
          }
          globalThis.__HOOK_CAPTURE__?.({ subscribe, getSnapshot });
          return s1;
        }
      `;
    },
  };
}

globalThis.__HOOK_CAPTURE__ = (entry) => {
  activeStoreCapture?.push(entry);
};

function mountHook(renderHook) {
  const captured = [];
  activeStoreCapture = captured;
  let result;
  try {
    result = renderHook();
  } finally {
    activeStoreCapture = null;
  }
  assert.equal(captured.length, 1, "expected hook to call useSyncExternalStore once");
  const { subscribe, getSnapshot } = captured[0];
  let notifyCount = 0;
  const unsub = subscribe(() => {
    notifyCount += 1;
  });
  let unmounted = false;
  return {
    result,
    get notifyCount() {
      return notifyCount;
    },
    snapshot() {
      const s1 = getSnapshot();
      const s2 = getSnapshot();
      assert.equal(Object.is(s1, s2), true, "getSnapshot must remain stable");
      return s1;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      unsub();
    },
  };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSyntheticBuckets(count, startMs, opts = {}) {
  const appName = opts.appName ?? "Editor";
  const bundleId = opts.bundleId ?? "com.example.editor";
  const extraButtons = opts.extraButtons;
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const b = {
      id: i + 1,
      bucket_start: startMs + i * 5000,
      duration_ms: 5000,
      app_name: appName,
      app_bundle_id: bundleId,
      key_total: 2,
      mouse_left: 1,
      mouse_right: 0,
      mouse_middle: 0,
      mouse_back: 0,
      mouse_forward: 0,
      mouse_move_dist: 100,
      scroll_dist: 0,
      input_available: true,
    };
    if (extraButtons) {
      b.mouse_extra = 2;
      b.mouse_extra_buttons = { ...extraButtons };
    }
    out[i] = b;
  }
  return out;
}

// ---- Exact JS mirror of src-tauri/src/range_summary.rs for parity checks ----

function localDayKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function createIntervalUnion() {
  let curStart = null;
  let curEnd = 0;
  let total = 0;
  return {
    push(start, durationMs) {
      const end = start + Math.max(0, durationMs);
      if (curStart === null) {
        curStart = start;
        curEnd = end;
      } else if (start <= curEnd) {
        curEnd = Math.max(curEnd, end);
      } else {
        total += curEnd - curStart;
        curStart = start;
        curEnd = end;
      }
    },
    finish() {
      return curStart === null ? total : total + (curEnd - curStart);
    },
  };
}

function buildRangeSummaryFromBuckets(rawBuckets) {
  const sorted = [...rawBuckets].sort((a, b) => a.bucket_start - b.bucket_start);
  let bucketCount = 0;
  const fg = createIntervalUnion();
  const active = createIntervalUnion();
  const night = createIntervalUnion();
  let hasInputAvailable = false;
  let hasInputUnavailable = false;
  let nightLatestMs = 0;

  const dayMap = new Map();
  const appMap = new Map();
  const dayAppMap = new Map();
  const run = [];

  function internDay(day) {
    let acc = dayMap.get(day);
    if (!acc) {
      acc = {
        day,
        bucket_count: 0,
        fg: createIntervalUnion(),
        active: createIntervalUnion(),
        has_input_available: false,
        has_input_unavailable: false,
        key_total: 0,
        mouse_left: 0,
        mouse_right: 0,
        mouse_middle: 0,
        mouse_back: 0,
        mouse_forward: 0,
        mouse_extra: 0,
        mouse_move_dist: 0,
        scroll_dist: 0,
        intensity_events: 0,
        intensity_duration_ms: 0,
      };
      dayMap.set(day, acc);
    }
    return acc;
  }

  function internApp(appBundleId, appName) {
    let acc = appMap.get(appBundleId);
    if (!acc) {
      acc = {
        app_bundle_id: appBundleId,
        app_name: appName,
        bucket_count: 0,
        fg: createIntervalUnion(),
        active: createIntervalUnion(),
        key_total: 0,
        mouse_total: 0,
        intensity_events: 0,
        intensity_duration_ms: 0,
      };
      appMap.set(appBundleId, acc);
    } else {
      acc.app_name = appName;
    }
    return acc;
  }

  function internDayApp(day, appBundleId, appName) {
    const key = `${day}|${appBundleId}`;
    let acc = dayAppMap.get(key);
    if (!acc) {
      acc = {
        day,
        app_bundle_id: appBundleId,
        app_name: appName,
        bucket_count: 0,
        fg: createIntervalUnion(),
        active: createIntervalUnion(),
        has_input_available: false,
        has_input_unavailable: false,
        key_total: 0,
        mouse_left: 0,
        mouse_right: 0,
        mouse_middle: 0,
        mouse_back: 0,
        mouse_forward: 0,
        mouse_extra: 0,
        mouse_extra_buttons: {},
        mouse_move_dist: 0,
        scroll_dist: 0,
        intensity_events: 0,
        intensity_duration_ms: 0,
      };
      dayAppMap.set(key, acc);
    } else {
      acc.app_name = appName;
    }
    return acc;
  }

  function flushRun() {
    let remaining = 0;
    for (let i = run.length - 1; i >= 0; i -= 1) {
      const s = run[i];
      const held = Math.max(0, s.long_press_duration_ms);
      if (s.long_press_count === 1) {
        remaining = Math.max(remaining, held);
      }
      const effectiveHeld = Math.max(held, remaining);
      if (s.duration_ms > 0) {
        const seconds = s.duration_ms / 1000;
        const moveEvents = Math.min(Math.max(0, s.mouse_move_dist) / 400, seconds * 2);
        const scrollEvents = Math.min(
          Math.max(0, s.scroll_dist) / 60,
          Math.max(0, seconds * 2 - moveEvents)
        );
        const holdEvents = Math.min(effectiveHeld / 1000, seconds);
        const events = s.key_total + s.mouse_clicks + moveEvents + scrollEvents + holdEvents;
        s.dayAcc.intensity_duration_ms += s.duration_ms;
        s.dayAcc.intensity_events += events;
        s.appAcc.intensity_duration_ms += s.duration_ms;
        s.appAcc.intensity_events += events;
        s.dayAppAcc.intensity_duration_ms += s.duration_ms;
        s.dayAppAcc.intensity_events += events;
      }
      remaining = Math.max(0, remaining - Math.max(0, s.duration_ms));
    }
    run.length = 0;
  }

  for (const b of sorted) {
    const day = localDayKey(b.bucket_start);
    const hour = new Date(b.bucket_start).getHours();
    const dayAcc = internDay(day);
    const appAcc = internApp(b.app_bundle_id, b.app_name);
    const dayAppAcc = internDayApp(day, b.app_bundle_id, b.app_name);

    const mouseLeft = b.mouse_left ?? 0;
    const mouseRight = b.mouse_right ?? 0;
    const mouseMiddle = b.mouse_middle ?? 0;
    const mouseBack = b.mouse_back ?? 0;
    const mouseForward = b.mouse_forward ?? 0;
    const mouseExtra = b.mouse_extra ?? 0;
    const mouseClicks = mouseLeft + mouseRight + mouseMiddle + mouseBack + mouseForward + mouseExtra;
    const isActive = b.key_total > 0 || mouseClicks > 0 || b.scroll_dist > 0;
    const isNight = hour >= 22 || hour < 2;
    const inputAvailable = b.input_available !== false;

    bucketCount += 1;
    fg.push(b.bucket_start, b.duration_ms);
    if (isActive) active.push(b.bucket_start, b.duration_ms);
    if (inputAvailable) hasInputAvailable = true;
    else hasInputUnavailable = true;
    if (isNight) {
      night.push(b.bucket_start, b.duration_ms);
      nightLatestMs = Math.max(nightLatestMs, b.bucket_start);
    }

    dayAcc.bucket_count += 1;
    dayAcc.fg.push(b.bucket_start, b.duration_ms);
    if (isActive) dayAcc.active.push(b.bucket_start, b.duration_ms);
    if (inputAvailable) dayAcc.has_input_available = true;
    else dayAcc.has_input_unavailable = true;
    dayAcc.key_total += b.key_total;
    dayAcc.mouse_left += mouseLeft;
    dayAcc.mouse_right += mouseRight;
    dayAcc.mouse_middle += mouseMiddle;
    dayAcc.mouse_back += mouseBack;
    dayAcc.mouse_forward += mouseForward;
    dayAcc.mouse_extra += mouseExtra;
    dayAcc.mouse_move_dist += b.mouse_move_dist;
    dayAcc.scroll_dist += b.scroll_dist;

    appAcc.bucket_count += 1;
    appAcc.fg.push(b.bucket_start, b.duration_ms);
    if (isActive) appAcc.active.push(b.bucket_start, b.duration_ms);
    appAcc.key_total += b.key_total;
    appAcc.mouse_total += mouseClicks;

    dayAppAcc.bucket_count += 1;
    dayAppAcc.fg.push(b.bucket_start, b.duration_ms);
    if (isActive) dayAppAcc.active.push(b.bucket_start, b.duration_ms);
    if (inputAvailable) dayAppAcc.has_input_available = true;
    else dayAppAcc.has_input_unavailable = true;
    dayAppAcc.key_total += b.key_total;
    dayAppAcc.mouse_left += mouseLeft;
    dayAppAcc.mouse_right += mouseRight;
    dayAppAcc.mouse_middle += mouseMiddle;
    dayAppAcc.mouse_back += mouseBack;
    dayAppAcc.mouse_forward += mouseForward;
    dayAppAcc.mouse_extra += mouseExtra;
    dayAppAcc.mouse_move_dist += b.mouse_move_dist;
    dayAppAcc.scroll_dist += b.scroll_dist;
    if (b.mouse_extra_buttons) {
      for (const [btn, cnt] of Object.entries(b.mouse_extra_buttons)) {
        if (cnt > 0) {
          dayAppAcc.mouse_extra_buttons[btn] = (dayAppAcc.mouse_extra_buttons[btn] ?? 0) + cnt;
        }
      }
    }

    const prev = run[run.length - 1];
    if (prev) {
      const gap = b.bucket_start - prev.bucket_start - prev.duration_ms;
      if (prev.app_bundle_id !== b.app_bundle_id || gap > 1000) {
        flushRun();
      }
    }
    run.push({
      dayAcc,
      appAcc,
      dayAppAcc,
      app_bundle_id: b.app_bundle_id,
      bucket_start: b.bucket_start,
      duration_ms: b.duration_ms,
      key_total: b.key_total,
      mouse_clicks: mouseClicks,
      mouse_move_dist: b.mouse_move_dist,
      scroll_dist: b.scroll_dist,
      long_press_count: b.long_press_count ?? 0,
      long_press_duration_ms: b.long_press_duration_ms ?? 0,
    });
  }
  flushRun();

  const days = Array.from(dayMap.values())
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((d) => ({
      day: d.day,
      bucket_count: d.bucket_count,
      foreground_ms: d.fg.finish(),
      active_ms: d.active.finish(),
      has_input_available: d.has_input_available,
      has_input_unavailable: d.has_input_unavailable,
      key_total: d.key_total,
      mouse_left: d.mouse_left,
      mouse_right: d.mouse_right,
      mouse_middle: d.mouse_middle,
      mouse_back: d.mouse_back,
      mouse_forward: d.mouse_forward,
      mouse_extra: d.mouse_extra,
      mouse_move_dist: d.mouse_move_dist,
      scroll_dist: d.scroll_dist,
      intensity_events: d.intensity_events,
      intensity_duration_ms: d.intensity_duration_ms,
    }));

  const apps = Array.from(appMap.values())
    .map((a) => ({
      app_bundle_id: a.app_bundle_id,
      app_name: a.app_name,
      bucket_count: a.bucket_count,
      foreground_ms: a.fg.finish(),
      active_ms: a.active.finish(),
      key_total: a.key_total,
      mouse_total: a.mouse_total,
      intensity_events: a.intensity_events,
      intensity_duration_ms: a.intensity_duration_ms,
    }))
    .sort(
      (a, b) =>
        b.foreground_ms - a.foreground_ms ||
        a.app_bundle_id.localeCompare(b.app_bundle_id)
    );

  const day_apps = Array.from(dayAppMap.values())
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.app_bundle_id.localeCompare(b.app_bundle_id)
    )
    .map((da) => {
      const out = {
        day: da.day,
        app_bundle_id: da.app_bundle_id,
        app_name: da.app_name,
        bucket_count: da.bucket_count,
        foreground_ms: da.fg.finish(),
        active_ms: da.active.finish(),
        has_input_available: da.has_input_available,
        has_input_unavailable: da.has_input_unavailable,
        key_total: da.key_total,
        mouse_left: da.mouse_left,
        mouse_right: da.mouse_right,
        mouse_middle: da.mouse_middle,
        mouse_back: da.mouse_back,
        mouse_forward: da.mouse_forward,
        mouse_extra: da.mouse_extra,
        mouse_move_dist: da.mouse_move_dist,
        scroll_dist: da.scroll_dist,
        intensity_events: da.intensity_events,
        intensity_duration_ms: da.intensity_duration_ms,
      };
      if (Object.keys(da.mouse_extra_buttons).length > 0) {
        out.mouse_extra_buttons = da.mouse_extra_buttons;
      }
      return out;
    });

  return {
    bucket_count: bucketCount,
    foreground_ms: fg.finish(),
    active_ms: active.finish(),
    has_input_available: hasInputAvailable,
    has_input_unavailable: hasInputUnavailable,
    night_ms: night.finish(),
    night_latest_ms: nightLatestMs,
    days,
    apps,
    day_apps,
  };
}

function assertClose(actual, expected, eps = 1e-12, label = "") {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}: expected ${expected}, got ${actual}`
  );
}

// ---- Main runner ------------------------------------------------------------

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: ["react"] },
  plugins: [createMockReactPlugin()],
});

try {
  const rangeDataMod = await server.ssrLoadModule("/src/data/useRangeData.ts");
  const rangeSummaryMod = await server.ssrLoadModule("/src/data/useRangeSummary.ts");
  const { useRecentActivity } = await server.ssrLoadModule("/src/data/useRecentActivity.ts");
  const { ensureQuipCache, getQuip } = await server.ssrLoadModule("/src/ai/quip.ts");
  const analyticsMod = await server.ssrLoadModule("/src/analytics/index.ts");
  const overviewDataMod = await server.ssrLoadModule("/src/components/overview/overviewData.ts");
  const patternDataMod = await server.ssrLoadModule("/src/components/insights/patternData.ts");
  const inputDataMod = await server.ssrLoadModule("/src/components/keyboard/inputData.ts");
  const rangesMod = await server.ssrLoadModule("/src/data/ranges.ts");

  const {
    CACHE_LIMIT,
    CACHE_MAX_ROWS,
    CACHE_MAX_BYTES,
    HIDDEN_CACHE_MAX_ROWS,
    HIDDEN_CACHE_MAX_BYTES,
    estimateBucketsBytes,
    getRangeCacheStats,
    invalidateRangeData,
    registerRangeInvalidator,
    resetRangeDataCacheForTest,
    useRangeData,
  } = rangeDataMod;

  const {
    EMPTY_RANGE_SUMMARY,
    SUMMARY_CACHE_LIMIT,
    useRangeSummary,
  } = rangeSummaryMod;

  const { aggregateByApp } = analyticsMod;
  const {
    activityIndexFromSummary,
    appsFromSummary,
    slotKey,
    summarize,
    summarizeFromSummary,
  } = overviewDataMod;
  const { appDays, appDaysFromSummary, nightUsage } = patternDataMod;
  const { summarizeInput, summarizeInputFromSummary } = inputDataMod;
  const { parseAnchor } = rangesMod;

  // =========================================================================
  // PART 1: useRangeData & useRangeSummary cache, budget, LRU, hidden, invalidation
  // =========================================================================

  // 1.1 Active entry protection & row/byte budget eviction (largest inactive first)
  {
    resetRangeDataCacheForTest();
    mockDocument.hidden = false;
    const responseByStart = new Map();
    invokeHandler = async (cmd, args) => {
      assert.equal(cmd, "get_buckets_in_range");
      const entry = responseByStart.get(args.startMs);
      assert.ok(entry !== undefined, `missing mock for startMs=${args.startMs}`);
      return typeof entry === "function" ? entry() : entry;
    };

    const mHugeAnchor = "2025-01-01";
    const mHugeStart = parseAnchor(mHugeAnchor).getTime();
    responseByStart.set(mHugeStart, makeSyntheticBuckets(CACHE_MAX_ROWS + 5_000, mHugeStart));

    // Active entry exceeding row budget must NEVER be evicted while subscribed
    const hugeHandle = mountHook(() => useRangeData("month", mHugeAnchor, null));
    await flushMicrotasks();
    assert.equal(hugeHandle.snapshot().loading, false);
    assert.equal(hugeHandle.snapshot().buckets.length, CACHE_MAX_ROWS + 5_000);
    let stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 1);
    assert.equal(stats.activeEntryCount, 1);
    assert.equal(stats.entries[0].active, true);
    assert.equal(stats.entries[0].rows, CACHE_MAX_ROWS + 5_000);

    // Unmounting releases active protection -> oversized entry immediately evicted
    hugeHandle.unmount();
    stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 0);
    assert.equal(stats.totalRows, 0);
    assert.equal(stats.totalBytes, 0);
    assert.equal(mockDocument.listenerCount("visibilitychange"), 0);

    // Largest-first eviction among multiple inactive entries under row budget
    const specs = [
      { kind: "day", anchor: "2025-02-01", rows: 2_000 },
      { kind: "week", anchor: "2025-02-03", rows: 15_000 },
      { kind: "month", anchor: "2025-03-01", rows: 20_000 },
      { kind: "month", anchor: "2025-04-01", rows: 18_000 },
    ];
    for (const s of specs) {
      const start = parseAnchor(s.anchor).getTime();
      responseByStart.set(start, makeSyntheticBuckets(s.rows, start));
    }

    // Load first 3 -> 37,000 rows <= 40,000, all retained
    for (const s of specs.slice(0, 3)) {
      const h = mountHook(() => useRangeData(s.kind, s.anchor, null));
      await flushMicrotasks();
      h.unmount();
    }
    stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 3);
    assert.equal(stats.totalRows, 37_000);

    // Load 4th (18k) -> total 55k > 40k -> largest inactive (2025-03-01, 20k) evicted first
    const h4 = mountHook(() => useRangeData(specs[3].kind, specs[3].anchor, null));
    await flushMicrotasks();
    h4.unmount();
    stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 3);
    assert.equal(stats.totalRows, 35_000);
    assert.ok(stats.totalRows <= CACHE_MAX_ROWS);
    assert.ok(stats.totalBytes <= CACHE_MAX_BYTES);
    const remainingKeys = new Set(stats.entries.map((e) => e.key));
    assert.equal(remainingKeys.has("month|2025-03-01|false"), false, "largest snapshot should be evicted");
    assert.equal(remainingKeys.has("day|2025-02-01|false"), true);
    assert.equal(remainingKeys.has("week|2025-02-03|false"), true);
    assert.equal(remainingKeys.has("month|2025-04-01|false"), true);

    // Byte-budget eviction even when row count <= CACHE_MAX_ROWS
    resetRangeDataCacheForTest();
    const heavyAnchor1 = "2025-05-01";
    const heavyAnchor2 = "2025-06-01";
    const heavyStart1 = parseAnchor(heavyAnchor1).getTime();
    const heavyStart2 = parseAnchor(heavyAnchor2).getTime();
    const longName = "X".repeat(300);
    const extraButtons = { 6: 1, 7: 2, 8: 3, 9: 4, 10: 5, 11: 6 };
    // ~320 + 2*(300+300) + 96 + 6*48 = ~1904 bytes/row -> 14,000 rows ≈ 26.6 MB > 24 MB
    const smallBuckets = makeSyntheticBuckets(1_000, heavyStart1);
    const heavyBuckets = makeSyntheticBuckets(14_000, heavyStart2, {
      appName: longName,
      bundleId: longName,
      extraButtons,
    });
    assert.ok(heavyBuckets.length < CACHE_MAX_ROWS);
    assert.ok(estimateBucketsBytes(heavyBuckets) > CACHE_MAX_BYTES);
    responseByStart.set(heavyStart1, smallBuckets);
    responseByStart.set(heavyStart2, heavyBuckets);

    const hs1 = mountHook(() => useRangeData("day", heavyAnchor1, null));
    await flushMicrotasks();
    hs1.unmount();

    const hs2 = mountHook(() => useRangeData("month", heavyAnchor2, null));
    await flushMicrotasks();
    // Active heavy entry protected while mounted
    assert.equal(getRangeCacheStats().activeEntryCount, 1);
    hs2.unmount();
    // Once unmounted, heavy entry exceeds byte budget and is evicted while small entry survives
    stats = getRangeCacheStats();
    assert.ok(stats.totalBytes <= CACHE_MAX_BYTES);
    assert.equal(stats.entries.some((e) => e.key === `month|${heavyAnchor2}|false`), false);
  }

  // 1.2 Inflight protection + unsubscribe-before-resolve fair eviction
  {
    resetRangeDataCacheForTest();
    mockDocument.hidden = false;
    const deferred = makeDeferred();
    const keepStart = parseAnchor("2025-07-01").getTime();
    const defStart = parseAnchor("2025-08-01").getTime();

    invokeHandler = async (cmd, args) => {
      assert.equal(cmd, "get_buckets_in_range");
      if (args.startMs === keepStart) return makeSyntheticBuckets(15_000, keepStart);
      if (args.startMs === defStart) return deferred.promise;
      throw new Error(`unexpected startMs=${args.startMs}`);
    };

    const hKeep = mountHook(() => useRangeData("week", "2025-07-01", null));
    await flushMicrotasks();
    hKeep.unmount();
    assert.equal(getRangeCacheStats().entryCount, 1);

    const hDef = mountHook(() => useRangeData("month", "2025-08-01", null));
    // Unsubscribe BEFORE promise resolves
    hDef.unmount();
    let stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 2, "inflight entry must be protected while pending");
    assert.equal(stats.entries.find((e) => e.key === "month|2025-08-01|false")?.inflight, true);

    // Resolve with 45,000 rows: oversized inactive resolved entry should be evicted, NOT the 15k cached entry!
    deferred.resolve(makeSyntheticBuckets(CACHE_MAX_ROWS + 5_000, defStart));
    await flushMicrotasks();
    stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 1);
    assert.equal(stats.entries[0].key, "week|2025-07-01|false");
    assert.equal(stats.entries[0].rows, 15_000);
    assert.equal(stats.entries[0].inflight, false);
  }

  // 1.3 LRU eviction when visiting > CACHE_LIMIT (12) small day entries
  {
    resetRangeDataCacheForTest();
    mockDocument.hidden = false;
    invokeLog.length = 0;
    invokeHandler = async (cmd, args) => {
      assert.equal(cmd, "get_buckets_in_range");
      return makeSyntheticBuckets(10, args.startMs);
    };

    const days = Array.from({ length: CACHE_LIMIT + 1 }, (_, i) =>
      `2025-09-${String(i + 1).padStart(2, "0")}`
    );

    // Fill cache to exact CACHE_LIMIT (12)
    for (let i = 0; i < CACHE_LIMIT; i += 1) {
      const h = mountHook(() => useRangeData("day", days[i], null));
      await flushMicrotasks();
      h.unmount();
    }
    assert.equal(getRangeCacheStats().entryCount, CACHE_LIMIT);
    assert.equal(invokeLog.length, CACHE_LIMIT);

    // Touch oldest entry (days[0]) -> should be a cache hit and move to MRU
    const hTouch = mountHook(() => useRangeData("day", days[0], null));
    await flushMicrotasks();
    hTouch.unmount();
    assert.equal(invokeLog.length, CACHE_LIMIT, "touching cached past day should not refetch");

    // Insert 13th entry -> days[1] (now LRU) should be evicted, days[0] kept
    const hNew = mountHook(() => useRangeData("day", days[CACHE_LIMIT], null));
    await flushMicrotasks();
    hNew.unmount();
    const stats = getRangeCacheStats();
    assert.equal(stats.entryCount, CACHE_LIMIT);
    const keys = new Set(stats.entries.map((e) => e.key));
    assert.equal(keys.has(`day|${days[0]}|false`), true, "recently touched oldest entry should be kept");
    assert.equal(keys.has(`day|${days[1]}|false`), false, "least-recently-used entry should be evicted");
    assert.equal(keys.has(`day|${days[CACHE_LIMIT]}|false`), true, "newest entry should be kept");
  }

  // 1.4 visibilitychange (document.hidden = true) trims to HIDDEN_BUDGET & cleans listener
  {
    resetRangeDataCacheForTest();
    mockDocument.hidden = false;
    const rowsByStart = new Map([
      [parseAnchor("2025-10-01").getTime(), 2_000],
      [parseAnchor("2025-10-06").getTime(), 7_000],
      [parseAnchor("2025-11-01").getTime(), 16_000],
    ]);
    invokeHandler = async (cmd, args) => {
      assert.equal(cmd, "get_buckets_in_range");
      const rows = rowsByStart.get(args.startMs);
      assert.ok(rows !== undefined);
      return makeSyntheticBuckets(rows, args.startMs);
    };

    for (const [kind, anchor] of [
      ["day", "2025-10-01"],
      ["week", "2025-10-06"],
      ["month", "2025-11-01"],
    ]) {
      const h = mountHook(() => useRangeData(kind, anchor, null));
      await flushMicrotasks();
      h.unmount();
    }

    let stats = getRangeCacheStats();
    assert.equal(stats.entryCount, 3);
    assert.equal(stats.totalRows, 25_000);
    assert.equal(mockDocument.listenerCount("visibilitychange"), 1);

    mockDocument.dispatchVisibility(true);
    stats = getRangeCacheStats();
    assert.ok(stats.totalRows <= HIDDEN_CACHE_MAX_ROWS, `expected <= ${HIDDEN_CACHE_MAX_ROWS}, got ${stats.totalRows}`);
    assert.ok(stats.totalBytes <= HIDDEN_CACHE_MAX_BYTES, `expected <= ${HIDDEN_CACHE_MAX_BYTES}, got ${stats.totalBytes}`);
    assert.equal(stats.entries.some((e) => e.key === "month|2025-11-01|false"), false);
    assert.equal(stats.totalRows, 9_000);

    // Invalidating clears remaining inactive entries AND unregisters visibilitychange listener
    invalidateRangeData();
    assert.equal(getRangeCacheStats().entryCount, 0);
    assert.equal(mockDocument.listenerCount("visibilitychange"), 0);
    mockDocument.hidden = false;
  }

  // 1.5 invalidateRangeData() triggers registered invalidators + useRangeSummary enabled:false & LRU
  {
    resetRangeDataCacheForTest();
    mockDocument.hidden = false;
    invokeLog.length = 0;

    let customInvalidated = 0;
    const unregister = registerRangeInvalidator(() => {
      customInvalidated += 1;
    });

    invokeHandler = async (cmd) => {
      if (cmd === "get_range_summary") {
        return {
          ...EMPTY_RANGE_SUMMARY,
          bucket_count: 1,
          foreground_ms: 5000,
          active_ms: 5000,
          has_input_available: true,
        };
      }
      if (cmd === "get_buckets_in_range") return [];
      throw new Error(`unexpected cmd=${cmd}`);
    };

    // enabled: false must not invoke IPC and must return stable EMPTY_RANGE_SUMMARY
    const hDisabled = mountHook(() => useRangeSummary("week", "2025-01-06", { enabled: false }));
    await flushMicrotasks();
    assert.equal(invokeLog.length, 0);
    assert.equal(hDisabled.snapshot().summary, EMPTY_RANGE_SUMMARY);
    assert.equal(hDisabled.snapshot().loading, true);
    hDisabled.unmount();

    // Load summary, unmount, re-mount -> cache hit
    const hSum1 = mountHook(() => useRangeSummary("week", "2025-01-06"));
    await flushMicrotasks();
    assert.equal(invokeLog.length, 1);
    assert.equal(hSum1.snapshot().summary.bucket_count, 1);
    hSum1.unmount();

    const hSum2 = mountHook(() => useRangeSummary("week", "2025-01-06"));
    await flushMicrotasks();
    assert.equal(invokeLog.length, 1, "inactive past summary should be served from cache");
    hSum2.unmount();

    // invalidateRangeData() must trigger custom invalidator AND clear useRangeSummary inactive cache
    invalidateRangeData();
    assert.equal(customInvalidated, 1);

    const hSum3 = mountHook(() => useRangeSummary("week", "2025-01-06"));
    await flushMicrotasks();
    assert.equal(invokeLog.length, 2, "invalidateRangeData must evict inactive useRangeSummary cache");
    hSum3.unmount();

    unregister();
    invalidateRangeData();
    assert.equal(customInvalidated, 1, "unregistered invalidator must not run again");

    // Verify SUMMARY_CACHE_LIMIT (24) LRU eviction in useRangeSummary
    invokeLog.length = 0;
    const baseMonday = parseAnchor("2024-01-01");
    const weekAnchors = Array.from({ length: SUMMARY_CACHE_LIMIT + 1 }, (_, i) => {
      const d = new Date(baseMonday.getFullYear(), baseMonday.getMonth(), baseMonday.getDate() + i * 7);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    });
    for (let i = 0; i < SUMMARY_CACHE_LIMIT; i += 1) {
      const h = mountHook(() => useRangeSummary("week", weekAnchors[i]));
      await flushMicrotasks();
      h.unmount();
    }
    assert.equal(invokeLog.length, SUMMARY_CACHE_LIMIT);

    // Touch oldest week (index 0) -> cache hit, becomes MRU
    const hTouchSum = mountHook(() => useRangeSummary("week", weekAnchors[0]));
    await flushMicrotasks();
    hTouchSum.unmount();
    assert.equal(invokeLog.length, SUMMARY_CACHE_LIMIT);

    // Insert 25th week -> index 1 evicted, index 0 kept
    const h25 = mountHook(() => useRangeSummary("week", weekAnchors[SUMMARY_CACHE_LIMIT]));
    await flushMicrotasks();
    h25.unmount();
    assert.equal(invokeLog.length, SUMMARY_CACHE_LIMIT + 1);

    // Index 0 should still hit cache
    const hCheck0 = mountHook(() => useRangeSummary("week", weekAnchors[0]));
    await flushMicrotasks();
    hCheck0.unmount();
    assert.equal(invokeLog.length, SUMMARY_CACHE_LIMIT + 1, "touched summary entry should remain cached");

    // Index 1 should miss cache (was LRU)
    const hCheck1 = mountHook(() => useRangeSummary("week", weekAnchors[1]));
    await flushMicrotasks();
    hCheck1.unmount();
    assert.equal(invokeLog.length, SUMMARY_CACHE_LIMIT + 2, "LRU summary entry should have been evicted");

    invalidateRangeData();
    resetRangeDataCacheForTest();
  }

  // 1.6 Side bar polling, current-day reuse, visibility, invalidation and rollover.
  {
    const originalNow = Date.now;
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const timers = new Set();
    let now = new Date(2026, 5, 12, 16).getTime();
    Date.now = () => now;
    globalThis.setInterval = (fn, ms) => {
      assert.equal(ms, 30_000);
      timers.add(fn);
      return fn;
    };
    globalThis.clearInterval = (fn) => timers.delete(fn);

    const today = "2026-06-12";
    const midnight = parseAnchor(today).getTime();
    const tomorrow = parseAnchor("2026-06-13").getTime();
    const recentMs = 120_000;
    const runPoll = () => {
      for (const poll of timers) poll();
    };
    const setBucketHandler = () => {
      invokeHandler = async (cmd) => {
        assert.equal(cmd, "get_buckets_in_range");
        return makeSyntheticBuckets(1, now - 5000);
      };
    };

    let sidebar;
    let day;
    let newSidebar;
    try {
      resetRangeDataCacheForTest();
      invokeLog.length = 0;
      setBucketHandler();
      mockDocument.hidden = true;
      sidebar = mountHook(() => useRecentActivity(today));
      await flushMicrotasks();
      assert.equal(invokeLog.length, 0, "hidden mount must stay idle");
      assert.equal(timers.size, 0);

      mockDocument.dispatchVisibility(false);
      await flushMicrotasks();
      assert.deepEqual(invokeLog, [{ cmd: "get_buckets_in_range", args: { startMs: now - recentMs, endMs: now } }]);
      assert.equal(sidebar.snapshot()[0].bucket_start, now - 5000);
      assert.equal(getRangeCacheStats().activeEntryCount, 0, "sidebar must not subscribe to the day cache");

      // The host can hide without changing WebView2 visibility. Resume once per cycle.
      mockDocument.dispatchHostVisibility(true);
      assert.equal(mockDocument.hidden, false);
      assert.equal(timers.size, 0);
      mockDocument.dispatchHostVisibility(false);
      await flushMicrotasks();
      assert.equal(timers.size, 1);
      assert.equal(invokeLog.length, 2);
      mockDocument.dispatchHostVisibility(true);
      mockDocument.dispatchVisibility(true);
      mockDocument.dispatchVisibility(false);
      assert.equal(timers.size, 0, "WebView2 can wake before the host");
      mockDocument.dispatchHostVisibility(false);
      await flushMicrotasks();
      assert.equal(timers.size, 1);
      assert.equal(invokeLog.length, 3);
      invokeLog.length = 0;

      // Hide while a poll is in flight. The response must not overwrite the resumed snapshot.
      const hiddenResponse = makeDeferred();
      invokeHandler = () => hiddenResponse.promise;
      now += 30_000;
      const staleRow = makeSyntheticBuckets(1, now - 5000);
      runPoll();
      await flushMicrotasks();
      assert.deepEqual(invokeLog.at(-1).args, { startMs: now - recentMs, endMs: now });
      mockDocument.dispatchVisibility(true);
      await flushMicrotasks();
      assert.equal(invokeLog.length, 1, "hiding must stay idle");
      assert.equal(timers.size, 0);

      setBucketHandler();
      now += 10_000;
      mockDocument.dispatchVisibility(false);
      await flushMicrotasks();
      hiddenResponse.resolve(staleRow);
      await flushMicrotasks();
      assert.equal(invokeLog.length, 2);
      assert.equal(sidebar.snapshot()[0].bucket_start, now - 5000);

      // Mounting a day view and the sidebar in the same commit shares one full-day request.
      sidebar.unmount();
      assert.equal(mockDocument.listenerCount("snoop-window-visibility"), 0);
      invokeLog.length = 0;
      const old = makeSyntheticBuckets(1, midnight + 5000);
      invokeHandler = async (cmd) => {
        assert.equal(cmd, "get_buckets_in_range");
        return [
          ...old, ...makeSyntheticBuckets(1, now - recentMs), ...makeSyntheticBuckets(1, now - recentMs + 1),
          ...makeSyntheticBuckets(1, now - 5000), ...makeSyntheticBuckets(1, now),
        ];
      };
      sidebar = mountHook(() => useRecentActivity(today));
      day = mountHook(() => useRangeData("day", today, null));
      await flushMicrotasks();
      assert.deepEqual(invokeLog, [{ cmd: "get_buckets_in_range", args: { startMs: midnight, endMs: tomorrow } }]);
      assert.deepEqual(sidebar.snapshot().map(b => b.bucket_start), [now - recentMs + 1, now - 5000]);
      assert.equal(day.snapshot().buckets.length, 5);
      assert.equal(timers.size, 1, "the sidebar and day view share a timer");

      now += 30_000;
      runPoll();
      await flushMicrotasks();
      assert.equal(invokeLog.length, 2, "one full-day request per tick with an active day view");
      assert.equal(invokeLog.at(-1).args.startMs, midnight);
      day.unmount();
      setBucketHandler();
      now += 30_000;
      runPoll();
      await flushMicrotasks();
      assert.equal(invokeLog.length, 3);
      assert.deepEqual(invokeLog.at(-1).args, { startMs: now - recentMs, endMs: now });

      // A visible invalidation also must replace any queued response.
      const beforeClear = makeDeferred();
      invokeHandler = () => beforeClear.promise;
      now += 30_000;
      runPoll();
      await flushMicrotasks();
      invokeHandler = async () => [];
      invalidateRangeData();
      await flushMicrotasks();
      beforeClear.resolve(makeSyntheticBuckets(1, now - 5000));
      await flushMicrotasks();
      assert.deepEqual(sidebar.snapshot(), []);

      mockDocument.dispatchVisibility(true);
      const callsWhileHidden = invokeLog.length;
      invalidateRangeData();
      await flushMicrotasks();
      assert.equal(invokeLog.length, callsWhileHidden, "hidden invalidation must stay idle");
      assert.equal(sidebar.snapshot(), null);
      mockDocument.dispatchVisibility(false);
      await flushMicrotasks();

      // The old day cannot leak a request or data after midnight before context rolls over.
      now = tomorrow + 10_000;
      const callsBeforeRoll = invokeLog.length;
      runPoll();
      await flushMicrotasks();
      assert.equal(invokeLog.length, callsBeforeRoll);
      assert.equal(sidebar.snapshot(), null);
      newSidebar = mountHook(() => useRecentActivity("2026-06-13"));
      await flushMicrotasks();
      assert.deepEqual(invokeLog.at(-1).args, { startMs: tomorrow, endMs: now });
    } finally {
      newSidebar?.unmount();
      sidebar?.unmount();
      day?.unmount();
      resetRangeDataCacheForTest();
      mockDocument.hidden = false;
      Date.now = originalNow;
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }
  }

  // 1.7 AI only reads the day after passing the configuration and batch TTL checks.
  {
    const originalNow = Date.now;
    const today = "2026-06-12";
    const dayStart = parseAnchor(today).getTime();
    const dayEnd = parseAnchor("2026-06-13").getTime();
    const now = new Date(2026, 5, 12, 16).getTime();
    Date.now = () => now;
    const eligible = { enabled: true, enabled_features: {}, tier: "T2", has_key: true, model: "model" };
    const disabledConfigs = [
      { ...eligible, enabled: false },
      { ...eligible, enabled_features: { "ai.cat-quip": false } },
      { ...eligible, tier: "T1" },
      { ...eligible, has_key: false },
      { ...eligible, model: " " },
    ];

    try {
      for (const config of disabledConfigs) {
        invalidateRangeData();
        invokeLog.length = 0;
        invokeHandler = async () => config;
        await ensureQuipCache(today, true);
        await ensureQuipCache(today, true);
        assert.deepEqual(invokeLog.map(({ cmd }) => cmd), ["get_ai_config"]);
      }

      invalidateRangeData();
      invokeLog.length = 0;
      const daily = makeSyntheticBuckets(12, dayStart + 60_000);
      const latest = makeSyntheticBuckets(1, now - 5000, { bundleId: "com.example.other" });
      invokeHandler = async (cmd) => {
        if (cmd === "get_ai_config") return eligible;
        if (cmd === "get_buckets_in_range") return [...daily, ...latest];
        return { ok: true, content: '{"0":["还在看屏幕"]}' };
      };

      await Promise.all([ensureQuipCache(today, false), ensureQuipCache(today, false)]);
      await ensureQuipCache(today, true);
      assert.deepEqual(invokeLog.map(({ cmd }) => cmd), ["get_ai_config", "get_buckets_in_range", "call_ai"]);
      assert.deepEqual(invokeLog[1].args, { startMs: dayStart, endMs: dayEnd });
      assert.deepEqual(invokeLog[2].args.payload.facts.today, { active_minutes: 1, switch_count: 1 });
      assert.equal(getQuip(0, today), "还在看屏幕");

      // An empty morning must not suppress the whole day after a long hidden period.
      invalidateRangeData();
      invokeLog.length = 0;
      const readWithData = invokeHandler;
      invokeHandler = async cmd => cmd === "get_buckets_in_range" ? [] : readWithData(cmd);
      await ensureQuipCache(today, false);
      await ensureQuipCache(today, false);
      assert.deepEqual(invokeLog.map(({ cmd }) => cmd), ["get_ai_config", "get_buckets_in_range"]);
      invokeHandler = readWithData;
      Date.now = () => now + 30 * 60_000;
      await ensureQuipCache(today, false);
      assert.equal(invokeLog.at(-1).cmd, "call_ai");
      Date.now = () => now;

      // The quip batch can join a pending day request, even without another sidebar poll.
      invalidateRangeData();
      invokeLog.length = 0;
      const dayRows = makeDeferred();
      invokeHandler = async (cmd) => {
        if (cmd === "get_ai_config") return eligible;
        if (cmd === "get_buckets_in_range") return dayRows.promise;
        return { ok: true, content: '{"0":["还在看屏幕"]}' };
      };
      const day = mountHook(() => useRangeData("day", today, null));
      try {
        const batch = ensureQuipCache(today, true);
        await flushMicrotasks();
        assert.deepEqual(invokeLog.map(({ cmd }) => cmd), ["get_buckets_in_range", "get_ai_config"]);
        dayRows.resolve([...daily, ...latest]);
        await batch;
        assert.deepEqual(invokeLog.map(({ cmd }) => cmd), ["get_buckets_in_range", "get_ai_config", "call_ai"]);
        assert.deepEqual(invokeLog[2].args.payload.facts.today, { active_minutes: 1, switch_count: 1 });
      } finally {
        day.unmount();
      }

      invalidateRangeData();
      invokeLog.length = 0;
      const responseWhileHidden = makeDeferred();
      invokeHandler = async (cmd) => {
        if (cmd === "get_ai_config") return eligible;
        if (cmd === "get_buckets_in_range") return [...daily, ...latest];
        return responseWhileHidden.promise;
      };
      const finishingWhileHidden = ensureQuipCache(today, true);
      await flushMicrotasks();
      assert.equal(invokeLog.at(-1).cmd, "call_ai");
      mockDocument.dispatchVisibility(true);
      responseWhileHidden.resolve({ ok: true, content: '{"0":["看久了吧"]}' });
      await finishingWhileHidden;
      mockDocument.dispatchVisibility(false);
      await ensureQuipCache(today, true);
      assert.equal(invokeLog.length, 3, "AI completion while hidden must preserve TTL");
      assert.equal(getQuip(0, today), "看久了吧");

      invalidateRangeData();
      const lateAi = makeDeferred();
      invokeHandler = async (cmd) => {
        if (cmd === "get_ai_config") return eligible;
        if (cmd === "get_buckets_in_range") return [...daily, ...latest];
        return lateAi.promise;
      };
      const pending = ensureQuipCache(today, true);
      await flushMicrotasks();
      invalidateRangeData();
      lateAi.resolve({ ok: true, content: '{"0":["还在偷看屏幕"]}' });
      await pending;
      assert.equal(getQuip(0, today), null, "old AI payload must not survive data invalidation");
    } finally {
      invalidateRangeData();
      mockDocument.hidden = false;
      Date.now = originalNow;
    }
  }

  // =========================================================================
  // PART 2: Exact semantic parity between RawBucket[] and RangeSummary
  // =========================================================================

  function ts(year, month1, day, hour, minute = 0, second = 0) {
    return new Date(year, month1 - 1, day, hour, minute, second).getTime();
  }

  let nextId = 1;
  function bucket(partial) {
    return {
      id: nextId++,
      bucket_start: partial.bucket_start,
      duration_ms: partial.duration_ms ?? 5000,
      app_name: partial.app_name,
      app_bundle_id: partial.app_bundle_id,
      key_total: partial.key_total ?? 0,
      mouse_left: partial.mouse_left ?? 0,
      mouse_right: partial.mouse_right ?? 0,
      mouse_middle: partial.mouse_middle ?? 0,
      mouse_back: partial.mouse_back ?? 0,
      mouse_forward: partial.mouse_forward ?? 0,
      mouse_extra: partial.mouse_extra ?? 0,
      ...(partial.mouse_extra_buttons ? { mouse_extra_buttons: partial.mouse_extra_buttons } : {}),
      mouse_move_dist: partial.mouse_move_dist ?? 0,
      scroll_dist: partial.scroll_dist ?? 0,
      ...(partial.long_press_count !== undefined ? { long_press_count: partial.long_press_count } : {}),
      ...(partial.long_press_duration_ms !== undefined ? { long_press_duration_ms: partial.long_press_duration_ms } : {}),
      ...(partial.input_available !== undefined ? { input_available: partial.input_available } : {}),
    };
  }

  // Rich synthetic dataset inside week 2026-04-06..2026-04-12 (and also inside month 2026-04)
  const syntheticBuckets = [
    // Day 1 (2026-04-06 Mon): complete input coverage, overlapping intervals, pure mouse-move idle,
    // all 6 mouse buttons + extra_buttons merge, contiguous long press carry-over, >1000ms break,
    // app switch break, multi-key release, and 0-duration bucket.
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha Old",
      mouse_move_dist: 6000, // pure mouse move -> NOT active, capped moveEvents
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 5), // contiguous gap = 0
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha Old",
      mouse_move_dist: 800,
      scroll_dist: 600,
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 11), // gap = 1000ms (<= 1000, carries back!)
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 12,
      mouse_left: 3,
      mouse_right: 2,
      mouse_middle: 1,
      mouse_back: 2,
      mouse_forward: 1,
      mouse_extra: 3,
      mouse_extra_buttons: { 6: 2, 9: 1 },
      long_press_count: 1,
      long_press_duration_ms: 12_000,
    }),
    // Gap > 1000ms (1001ms) for same app: carry-over must stop here
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 17) + 1,
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      mouse_extra: 4,
      mouse_extra_buttons: { 6: 3, 11: 1 },
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 22) + 1,
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      long_press_count: 1,
      long_press_duration_ms: 15_000,
    }),
    // App switch immediately adjacent: App B long press must NOT bleed into App A
    bucket({
      bucket_start: ts(2026, 4, 6, 9, 0, 27) + 1,
      duration_ms: 5000,
      app_bundle_id: "com.app.b",
      app_name: "Beta",
      key_total: 5,
      long_press_count: 1,
      long_press_duration_ms: 12_000,
    }),
    // Overlapping interval: App B [10:00:00, 10:00:05) active + App C [10:00:03, 10:00:08) idle + App B [10:00:04, 10:00:06) active
    bucket({
      bucket_start: ts(2026, 4, 6, 10, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.b",
      app_name: "Beta",
      mouse_left: 4,
      mouse_move_dist: 1200,
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 10, 0, 3),
      duration_ms: 5000,
      app_bundle_id: "com.app.c",
      app_name: "Gamma",
      mouse_move_dist: 500, // idle
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 10, 0, 4),
      duration_ms: 2000,
      app_bundle_id: "com.app.b",
      app_name: "Beta",
      mouse_right: 2,
    }),
    // Multi-key release (long_press_count = 2) + zero-duration bucket
    bucket({
      bucket_start: ts(2026, 4, 6, 11, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.c",
      app_name: "Gamma",
      key_total: 2,
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 11, 0, 5),
      duration_ms: 5000,
      app_bundle_id: "com.app.c",
      app_name: "Gamma",
      long_press_count: 2,
      long_press_duration_ms: 11_000,
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 11, 0, 10),
      duration_ms: 0,
      app_bundle_id: "com.app.zero",
      app_name: "ZeroDur",
      key_total: 7,
    }),
    // Night boundary (21:59 non-night, 23:30 night)
    bucket({
      bucket_start: ts(2026, 4, 6, 21, 59, 55),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 3,
    }),
    bucket({
      bucket_start: ts(2026, 4, 6, 23, 30, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 8,
      mouse_back: 1,
    }),

    // Day 2 (2026-04-07 Tue): 01:15 night + 02:00 non-night + partial input_available
    bucket({
      bucket_start: ts(2026, 4, 7, 1, 15, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 10,
      input_available: true,
    }),
    bucket({
      bucket_start: ts(2026, 4, 7, 2, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 0,
      input_available: false,
    }),
    bucket({
      bucket_start: ts(2026, 4, 7, 14, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.b",
      app_name: "Beta",
      mouse_forward: 3,
      mouse_move_dist: 3800,
      input_available: true,
    }),

    // Day 4 (2026-04-09 Thu): all input_available = false -> "none"
    bucket({
      bucket_start: ts(2026, 4, 9, 15, 0, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.d",
      app_name: "Delta",
      input_available: false,
    }),
    bucket({
      bucket_start: ts(2026, 4, 9, 15, 0, 5),
      duration_ms: 5000,
      app_bundle_id: "com.app.d",
      app_name: "Delta",
      input_available: false,
    }),
  ];

  // Additional day later in the same month (for month-view verification)
  const monthExtraBuckets = [
    bucket({
      bucket_start: ts(2026, 4, 22, 16, 30, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.a",
      app_name: "Alpha",
      key_total: 40,
      mouse_left: 10,
      mouse_extra: 2,
      mouse_extra_buttons: { 7: 2 },
      mouse_move_dist: 7600,
      scroll_dist: 120,
      input_available: true,
    }),
    bucket({
      bucket_start: ts(2026, 4, 22, 23, 45, 0),
      duration_ms: 5000,
      app_bundle_id: "com.app.e",
      app_name: "Epsilon",
      scroll_dist: 40,
      input_available: true,
    }),
  ];

  function rawActivityIndex(apps, buckets) {
    const index = new Map(apps.slice(0, 6).map((app) => [app.app_bundle_id, new Set()]));
    for (const b of buckets) {
      const slots = index.get(b.app_bundle_id);
      if (!slots || !b.duration_ms) continue;
      slots.add(slotKey("week", b.bucket_start));
    }
    return index;
  }

  function verifyParity(label, kind, anchor, today, buckets, appIds) {
    const summary = buildRangeSummaryFromBuckets(buckets);

    // 1) appsFromSummary vs aggregateByApp
    const rawApps = aggregateByApp(buckets);
    const sumApps = appsFromSummary(summary);
    // Normalize tie-break order (identical foreground_ms may differ in insertion vs bundleId order)
    const sortApps = (arr) =>
      [...arr].sort(
        (a, b) => b.duration_ms - a.duration_ms || a.app_bundle_id.localeCompare(b.app_bundle_id)
      );
    assert.deepEqual(sortApps(sumApps), sortApps(rawApps), `${label}: appsFromSummary parity`);

    // 2) activityIndexFromSummary vs rawActivityIndex
    const rawAct = rawActivityIndex(sortApps(rawApps), buckets);
    const sumAct = activityIndexFromSummary(sortApps(sumApps), summary);
    assert.deepEqual(sumAct, rawAct, `${label}: activityIndexFromSummary parity`);

    // 3) nightUsage parity
    const rawNight = nightUsage(buckets);
    assert.equal(summary.night_ms, rawNight.ms, `${label}: night_ms parity`);
    assert.equal(summary.night_latest_ms, rawNight.latest, `${label}: night_latest_ms parity`);

    // 4) summarizeFromSummary, appDaysFromSummary, summarizeInputFromSummary across appId filters
    for (const appId of appIds) {
      const filtered = appId === null ? buckets : buckets.filter((b) => b.app_bundle_id === appId);
      const rawStats = summarize(kind, anchor, filtered, today, -1);
      const sumStats = summarizeFromSummary(kind, anchor, summary, appId, today);

      assert.equal(sumStats.days, rawStats.days, `${label} app=${appId}: days`);
      assert.equal(sumStats.foregroundMs, rawStats.foregroundMs, `${label} app=${appId}: foregroundMs`);
      assert.equal(sumStats.activeMs, rawStats.activeMs, `${label} app=${appId}: activeMs`);
      assertClose(sumStats.dailyMs, rawStats.dailyMs, 1e-9, `${label} app=${appId}: dailyMs`);
      assert.equal(sumStats.coverage, rawStats.coverage, `${label} app=${appId}: coverage`);
      assert.equal(sumStats.keys, rawStats.keys, `${label} app=${appId}: keys`);
      assert.equal(sumStats.clicks, rawStats.clicks, `${label} app=${appId}: clicks`);
      assert.equal(sumStats.left, rawStats.left, `${label} app=${appId}: left`);
      assert.equal(sumStats.right, rawStats.right, `${label} app=${appId}: right`);
      assertClose(sumStats.meters, rawStats.meters, 1e-12, `${label} app=${appId}: meters`);
      assert.deepEqual(sumStats.peak, rawStats.peak, `${label} app=${appId}: peak`);
      assert.deepEqual(sumStats.slots, rawStats.slots, `${label} app=${appId}: slots`);

      if (appId === null) {
        // appDaysFromSummary vs appDays
        const rawAppDays = appDays(buckets, rawStats.slots);
        const sumAppDays = appDaysFromSummary(summary, sumStats.slots);
        assert.deepEqual(sumAppDays, rawAppDays, `${label}: appDaysFromSummary parity`);
      }

      // summarizeInputFromSummary vs summarizeInput
      const rawInput = summarizeInput(filtered, kind, anchor);
      const sumInput = summarizeInputFromSummary(summary, kind, anchor, appId);
      assert.equal(sumInput.keys, rawInput.keys, `${label} app=${appId}: input.keys`);
      assert.equal(sumInput.clicks, rawInput.clicks, `${label} app=${appId}: input.clicks`);
      assertClose(sumInput.meters, rawInput.meters, 1e-12, `${label} app=${appId}: input.meters`);
      assert.equal(sumInput.ratio, rawInput.ratio, `${label} app=${appId}: input.ratio`);
      assert.deepEqual(sumInput.mouse, rawInput.mouse, `${label} app=${appId}: input.mouse`);
      assert.equal(sumInput.slots.length, rawInput.slots.length, `${label} app=${appId}: input.slots.length`);
      for (let i = 0; i < rawInput.slots.length; i += 1) {
        assert.equal(sumInput.slots[i].label, rawInput.slots[i].label, `${label} app=${appId}: slot[${i}].label`);
        assert.equal(sumInput.slots[i].keys, rawInput.slots[i].keys, `${label} app=${appId}: slot[${i}].keys`);
        assert.equal(sumInput.slots[i].clicks, rawInput.slots[i].clicks, `${label} app=${appId}: slot[${i}].clicks`);
        assertClose(sumInput.slots[i].meters, rawInput.slots[i].meters, 1e-12, `${label} app=${appId}: slot[${i}].meters`);
      }
    }
  }

  // Week parity (non-empty)
  verifyParity(
    "week-populated",
    "week",
    "2026-04-06",
    "2026-04-10",
    syntheticBuckets,
    [null, "com.app.a", "com.app.b", "com.app.c", "com.app.d", "missing.app"]
  );

  // Month parity (non-empty)
  verifyParity(
    "month-populated",
    "month",
    "2026-04-01",
    "2026-04-20",
    [...syntheticBuckets, ...monthExtraBuckets],
    [null, "com.app.a", "com.app.b", "missing.app"]
  );

  // Empty range parity (week & month)
  verifyParity("week-empty", "week", "2026-04-06", "2026-04-10", [], [null, "com.app.a"]);
  verifyParity("month-empty", "month", "2026-04-01", "2026-04-20", [], [null, "com.app.a"]);

  // The service starts before the user pairs a browser. Only a saved source
  // or retained history should enable Websites, even when IPC replies race.
  {
    const { useBrowserFusionAvailability, notifyBrowserDataChanged } =
      await server.ssrLoadModule("/src/data/browserFusion.ts");
    let onSourcesChanged;
    let availability = { enabled: true, hasSources: false, hasRecords: false };
    globalThis.__TAURI_INTERNALS__.transformCallback = callback => callback;
    globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    invokeLog.length = 0;
    invokeHandler = async (cmd, args) => {
      if (cmd === "plugin:event|listen") {
        assert.equal(args.event, "browser-sources-changed");
        onSourcesChanged = args.handler;
        return 1;
      }
      if (cmd === "plugin:event|unlisten") return;
      assert.equal(cmd, "browser_fusion_availability");
      return availability;
    };
    const sidebar = mountHook(useBrowserFusionAvailability);
    const overview = mountHook(useBrowserFusionAvailability);
    await flushMicrotasks();
    assert.equal(sidebar.snapshot(), false);
    assert.equal(invokeLog.filter(({ cmd }) => cmd === "browser_fusion_availability").length, 1);

    const stale = makeDeferred();
    availability = stale.promise;
    notifyBrowserDataChanged();
    availability = { enabled: true, hasSources: true, hasRecords: false };
    await onSourcesChanged();
    stale.resolve({ enabled: true, hasSources: false, hasRecords: false });
    await flushMicrotasks();
    assert.equal(sidebar.snapshot(), true);
    assert.equal(overview.snapshot(), true);
    overview.unmount();

    availability = { enabled: true, hasSources: false, hasRecords: true };
    notifyBrowserDataChanged();
    await flushMicrotasks();
    assert.equal(sidebar.snapshot(), true);
    availability = { enabled: true, hasSources: false, hasRecords: false };
    notifyBrowserDataChanged();
    await flushMicrotasks();
    assert.equal(sidebar.snapshot(), false);
    sidebar.unmount();
    await flushMicrotasks();
    assert.equal(invokeLog.at(-1).cmd, "plugin:event|unlisten");
    delete globalThis.__TAURI_INTERNALS__.transformCallback;
    delete globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__;
  }

  // Complete website lists are clipped locally; keep timestamps and durations
  // consistent with a backend query, without modifying the unbrushed data.
  {
    const { clipWebsiteSegments } = await server.ssrLoadModule("/src/data/browserFusion.ts");
    const visit = (startedAt, endedAt) => ({
      domain: "example.com", sourceId: "s", appName: "Chrome", appBundleId: "com.google.Chrome",
      startedAt, endedAt, durationMs: endedAt - startedAt,
    });
    const original = Object.freeze(visit(0, 1_200_000));
    assert.deepEqual(clipWebsiteSegments([original], 600_000, 1_200_000), [visit(600_000, 1_200_000)]);
    assert.deepEqual(clipWebsiteSegments([original], 1_000, 2_000), [visit(1_000, 2_000)]);
    assert.deepEqual(clipWebsiteSegments([visit(20, 30), visit(10, 20), visit(0, 10)], 10, 20), [visit(10, 20)]);
  }

  console.log("Range cache, live polling, AI quip gating, invalidation, and summary parity checks passed.");
} finally {
  await server.close();
}
