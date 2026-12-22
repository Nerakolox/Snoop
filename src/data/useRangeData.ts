import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RangeKind } from "../store/context";
import { fetchBucketsInRange } from "./client";
import { toMs } from "./ranges";
import type { RawBucket, TimeRange } from "./types";

export const CACHE_LIMIT = 12;
export const CACHE_MAX_ROWS = 40_000;
export const CACHE_MAX_BYTES = 24 * 1024 * 1024;
export const HIDDEN_CACHE_MAX_ROWS = 10_000;
export const HIDDEN_CACHE_MAX_BYTES = 6 * 1024 * 1024;
const REFRESH_MS = 30_000;

const BUCKET_BASE_BYTES = 320;
const EXTRA_BUTTONS_BASE_BYTES = 96;
const EXTRA_BUTTON_ENTRY_BYTES = 48;

export interface RangeCacheBudget {
  maxEntries: number;
  maxRows: number;
  maxBytes: number;
}

export interface RangeCacheEntryStats {
  key: string;
  rows: number;
  bytes: number;
  active: boolean;
  inflight: boolean;
}

export interface RangeCacheStats {
  entryCount: number;
  activeEntryCount: number;
  totalRows: number;
  totalBytes: number;
  entries: RangeCacheEntryStats[];
}

const ACTIVE_BUDGET: RangeCacheBudget = {
  maxEntries: CACHE_LIMIT,
  maxRows: CACHE_MAX_ROWS,
  maxBytes: CACHE_MAX_BYTES,
};

const HIDDEN_BUDGET: RangeCacheBudget = {
  maxEntries: CACHE_LIMIT,
  maxRows: HIDDEN_CACHE_MAX_ROWS,
  maxBytes: HIDDEN_CACHE_MAX_BYTES,
};

interface Snapshot {
  buckets: RawBucket[];
  loading: boolean;
  error: Error | null;
}

interface Query {
  key: string;
  kind: RangeKind;
  anchor: string;
  liveEnd: boolean;
}

interface Entry {
  query: Query;
  snapshot: Snapshot;
  rows: number;
  bytes: number;
  expiresAt: number;
  inflight: Promise<RawBucket[] | null> | null;
  listeners: Set<() => void>;
}

const PENDING: Snapshot = { buckets: [], loading: true, error: null };
const entries = new Map<string, Entry>();
const invalidators = new Set<() => void>();
const pollListeners = new Set<(hidden: boolean) => void>();
let generation = 0;
let subscriberCount = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let visibilityListening = false;

export function estimateBucketBytes(b: RawBucket): number {
  let bytes =
    BUCKET_BASE_BYTES +
    2 *
      ((b.app_name?.length ?? 0) +
        (b.app_bundle_id?.length ?? 0) +
        (b.imported_period?.length ?? 0));
  if (b.mouse_extra_buttons) {
    bytes +=
      EXTRA_BUTTONS_BASE_BYTES +
      Object.keys(b.mouse_extra_buttons).length * EXTRA_BUTTON_ENTRY_BYTES;
  }
  return bytes;
}

export function estimateBucketsBytes(buckets: RawBucket[]): number {
  let total = 0;
  for (let i = 0; i < buckets.length; i += 1) {
    total += estimateBucketBytes(buckets[i]);
  }
  return total;
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function isEvictable(entry: Entry): boolean {
  return entry.listeners.size === 0 && entry.inflight === null;
}

function touchEntry(entry: Entry) {
  const { key } = entry.query;
  if (entries.get(key) !== entry) return;
  entries.delete(key);
  entries.set(key, entry);
}

function syncVisibilityListener() {
  if (typeof document === "undefined") return;
  const shouldListen = subscriberCount > 0 || entries.size > 0 || pollListeners.size > 0;
  if (shouldListen && !visibilityListening) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityListening = true;
  } else if (!shouldListen && visibilityListening) {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    visibilityListening = false;
  }
}

function entryFor(query: Query): Entry {
  const existing = entries.get(query.key);
  if (existing) {
    touchEntry(existing);
    return existing;
  }
  const entry: Entry = {
    query,
    snapshot: PENDING,
    rows: 0,
    bytes: 0,
    expiresAt: 0,
    inflight: null,
    listeners: new Set(),
  };
  entries.set(query.key, entry);
  syncVisibilityListener();
  return entry;
}

function trimCache(budget?: RangeCacheBudget) {
  const { maxEntries, maxRows, maxBytes } =
    budget ?? (isDocumentHidden() ? HIDDEN_BUDGET : ACTIVE_BUDGET);

  let totalRows = 0;
  let totalBytes = 0;
  for (const entry of entries.values()) {
    totalRows += entry.rows;
    totalBytes += entry.bytes;
  }

  // Phase 1: 超出条目上限时，按最久未使用（LRU）顺序驱逐非活跃条目。
  if (entries.size > maxEntries) {
    for (const [key, entry] of Array.from(entries.entries())) {
      if (entries.size <= maxEntries) break;
      if (!isEvictable(entry)) continue;
      entries.delete(key);
      totalRows -= entry.rows;
      totalBytes -= entry.bytes;
    }
  }

  // Phase 2: 超出行数或内存预算时，优先驱逐体积最大的非活跃快照，同体积按 LRU 打破平局。
  if (totalRows > maxRows || totalBytes > maxBytes) {
    const candidates: Array<{ key: string; entry: Entry; order: number }> = [];
    let order = 0;
    for (const [key, entry] of entries) {
      if (isEvictable(entry) && (entry.rows > 0 || entry.bytes > 0)) {
        candidates.push({ key, entry, order });
      }
      order += 1;
    }
    candidates.sort(
      (a, b) =>
        b.entry.bytes - a.entry.bytes ||
        b.entry.rows - a.entry.rows ||
        a.order - b.order
    );
    for (const { key, entry } of candidates) {
      if (totalRows <= maxRows && totalBytes <= maxBytes) break;
      entries.delete(key);
      totalRows -= entry.rows;
      totalBytes -= entry.bytes;
    }
  }

  syncVisibilityListener();
}

function publish(entry: Entry, snapshot: Snapshot) {
  entry.snapshot = snapshot;
  for (const listener of entry.listeners) listener();
}

function containsNow(range: TimeRange, now: number) {
  return range.start_ms <= now && now < range.end_ms;
}

function fetchEntry(entry: Entry, force = false) {
  touchEntry(entry);
  if (entry.inflight) return;
  const now = Date.now();
  if (!force && now < entry.expiresAt) return;

  const { kind, anchor, liveEnd } = entry.query;
  const range = toMs(kind, anchor);
  const current = containsNow(range, now);
  const fetchGeneration = generation;
  entry.inflight = fetchBucketsInRange(
    current && liveEnd ? { ...range, end_ms: now } : range
  ).then(
    (buckets) => {
      if (fetchGeneration !== generation) return null;
      entry.inflight = null;
      // 跨日后原来的当期缓存也需要再读取一次，才能包含最后一批写入。
      entry.expiresAt = current ? Math.min(now + REFRESH_MS, range.end_ms) : Infinity;
      entry.rows = buckets.length;
      entry.bytes = estimateBucketsBytes(buckets);
      try {
        publish(entry, { buckets, loading: false, error: null });
      } finally {
        trimCache();
      }
      return buckets;
    },
    (error: unknown) => {
      if (fetchGeneration !== generation) return null;
      entry.inflight = null;
      entry.expiresAt = 0;
      try {
        publish(entry, {
          buckets: entry.snapshot.buckets,
          loading: false,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      } finally {
        trimCache();
      }
      return null;
    }
  );
}

/** 复用整天查询，不创建新订阅或刷新旧缓存。 */
export function readCachedDayBuckets(
  anchor: string,
  range: TimeRange,
  activeOnly: boolean,
): Promise<RawBucket[] | null> | undefined {
  const entry = entries.get(`day|${anchor}|false`);
  if (!entry || (activeOnly && entry.listeners.size === 0)) return;
  const day = toMs("day", anchor);
  if (day.start_ms > range.start_ms || day.end_ms < range.end_ms) return;
  if (entry.inflight) return entry.inflight;
  if (Date.now() < entry.expiresAt) return Promise.resolve(entry.snapshot.buckets);
}

function refreshCurrentRanges(resuming = false) {
  if (isDocumentHidden()) return;
  const now = Date.now();
  for (const entry of Array.from(entries.values())) {
    const { kind, anchor } = entry.query;
    // 周/月只在订阅或恢复可见时检查 TTL，避免反复重读大范围。
    if (entry.listeners.size && (kind === "day" || resuming) && containsNow(toMs(kind, anchor), now)) {
      fetchEntry(entry, kind === "day");
    }
  }
  for (const listener of pollListeners) listener(false);
}

function stopPolling() {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

function syncPolling() {
  syncVisibilityListener();
  if (isDocumentHidden() || (subscriberCount === 0 && pollListeners.size === 0)) {
    stopPolling();
  } else if (timer === undefined) {
    timer = setInterval(() => refreshCurrentRanges(), REFRESH_MS);
  }
}

function handleVisibilityChange() {
  stopPolling();
  if (isDocumentHidden()) {
    for (const listener of pollListeners) listener(true);
    trimCache(HIDDEN_BUDGET);
  } else {
    refreshCurrentRanges(true);
  }
  syncPolling();
}

function subscribeToQuery(query: Query, listener: () => void) {
  const entry = entryFor(query);
  entry.listeners.add(listener);
  fetchEntry(entry);
  subscriberCount += 1;
  syncPolling();
  trimCache();

  return () => {
    entry.listeners.delete(listener);
    subscriberCount -= 1;
    syncPolling();
    trimCache();
  };
}

/** 与页面共享刷新节奏，让侧栏等到同一轮的页面查询发出后再尝试复用。 */
export function subscribeToRangePolling(listener: (hidden: boolean) => void): () => void {
  pollListeners.add(listener);
  syncPolling();
  queueMicrotask(() => {
    if (pollListeners.has(listener) && !isDocumentHidden()) listener(false);
  });
  return () => {
    pollListeners.delete(listener);
    syncPolling();
  };
}

export function registerRangeInvalidator(fn: () => void): () => void {
  invalidators.add(fn);
  return () => {
    invalidators.delete(fn);
  };
}

export function getRangeCacheStats(): RangeCacheStats {
  let activeEntryCount = 0;
  let totalRows = 0;
  let totalBytes = 0;
  const list: RangeCacheEntryStats[] = [];
  for (const [key, entry] of entries) {
    const active = entry.listeners.size > 0;
    if (active) activeEntryCount += 1;
    totalRows += entry.rows;
    totalBytes += entry.bytes;
    list.push({
      key,
      rows: entry.rows,
      bytes: entry.bytes,
      active,
      inflight: entry.inflight !== null,
    });
  }
  return {
    entryCount: entries.size,
    activeEntryCount,
    totalRows,
    totalBytes,
    entries: list,
  };
}

/** 仅用于测试环境重置缓存与订阅状态。 */
export function resetRangeDataCacheForTest(): void {
  generation += 1;
  stopPolling();
  entries.clear();
  subscriberCount = 0;
  syncVisibilityListener();
}

/** 清空旧快照，刷新已挂载的查询，并忽略失效前尚未完成的响应。 */
export function invalidateRangeData(): void {
  generation += 1;
  for (const [key, entry] of Array.from(entries.entries())) {
    if (!entry.listeners.size) {
      entries.delete(key);
      continue;
    }
    entry.inflight = null;
    entry.expiresAt = 0;
    entry.rows = 0;
    entry.bytes = 0;
    publish(entry, PENDING);
    fetchEntry(entry);
  }
  syncVisibilityListener();
  for (const invalidate of Array.from(invalidators)) {
    invalidate();
  }
}

interface UseRangeDataOpts {
  enabled?: boolean;
  /** 区间含当前时刻时将结束边界截到 now。 */
  liveEnd?: boolean;
}

interface UseRangeDataResult extends Snapshot {
  source: RawBucket[];
  refetch: () => void;
}

export function useRangeData(
  kind: RangeKind,
  anchor: string,
  appId: string | null,
  opts?: UseRangeDataOpts
): UseRangeDataResult {
  const liveEnd = opts?.liveEnd === true;
  const enabled = opts?.enabled !== false;
  const query = useMemo(
    () => ({ key: `${kind}|${anchor}|${liveEnd}`, kind, anchor, liveEnd }),
    [kind, anchor, liveEnd]
  );
  const subscribe = useCallback((listener: () => void) =>
    enabled ? subscribeToQuery(query, listener) : () => {}, [query, enabled]);
  const getSnapshot = useCallback(() => entries.get(query.key)?.snapshot ?? PENDING, [query]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const buckets = useMemo(
    () => appId === null ? snapshot.buckets : snapshot.buckets.filter((b) => b.app_bundle_id === appId),
    [snapshot.buckets, appId]
  );
  const refetch = useCallback(() => fetchEntry(entryFor(query), true), [query]);

  return { ...snapshot, source: snapshot.buckets, buckets, refetch };
}
