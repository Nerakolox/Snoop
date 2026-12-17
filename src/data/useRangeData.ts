import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RangeKind } from "../store/context";
import { fetchBucketsInRange } from "./client";
import { toMs } from "./ranges";
import type { RawBucket, TimeRange } from "./types";

const CACHE_LIMIT = 12;
const REFRESH_MS = 30_000;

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
  expiresAt: number;
  inflight: Promise<void> | null;
  listeners: Set<() => void>;
}

const PENDING: Snapshot = { buckets: [], loading: true, error: null };
const entries = new Map<string, Entry>();
let generation = 0;
let subscriberCount = 0;
let timer: ReturnType<typeof setInterval> | undefined;

function entryFor(query: Query): Entry {
  const existing = entries.get(query.key);
  if (existing) return existing;
  const entry: Entry = {
    query,
    snapshot: PENDING,
    expiresAt: 0,
    inflight: null,
    listeners: new Set(),
  };
  entries.set(query.key, entry);
  return entry;
}

function trimCache() {
  for (const [key, entry] of entries) {
    if (entries.size <= CACHE_LIMIT) break;
    if (!entry.listeners.size && !entry.inflight) entries.delete(key);
  }
}

function publish(entry: Entry, snapshot: Snapshot) {
  entry.snapshot = snapshot;
  for (const listener of entry.listeners) listener();
}

function containsNow(range: TimeRange, now: number) {
  return range.start_ms <= now && now < range.end_ms;
}

function fetchEntry(entry: Entry, force = false) {
  if (entry.inflight) return;
  const now = Date.now();
  if (!force && now < entry.expiresAt) return;

  const { kind, anchor, liveEnd } = entry.query;
  const range = toMs(kind, anchor);
  const current = containsNow(range, now);
  const fetchGeneration = generation;
  entry.inflight = fetchBucketsInRange(
    current && liveEnd ? { ...range, end_ms: now } : range
  )
    .then((buckets) => {
      if (fetchGeneration !== generation) return;
      // 跨日后原来的当期缓存也需要再读取一次，才能包含最后一批写入。
      entry.expiresAt = current ? Math.min(now + REFRESH_MS, range.end_ms) : Infinity;
      publish(entry, { buckets, loading: false, error: null });
    })
    .catch((error: unknown) => {
      if (fetchGeneration !== generation) return;
      entry.expiresAt = 0;
      publish(entry, {
        buckets: entry.snapshot.buckets,
        loading: false,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    })
    .finally(() => {
      if (fetchGeneration !== generation) return;
      entry.inflight = null;
      trimCache();
    });
}

function refreshCurrentRanges(resuming = false) {
  if (document.hidden) return;
  const now = Date.now();
  for (const entry of entries.values()) {
    const { kind, anchor } = entry.query;
    // 周/月只在订阅或恢复可见时检查 TTL，避免反复重读大范围。
    if (entry.listeners.size && (kind === "day" || resuming) && containsNow(toMs(kind, anchor), now)) {
      fetchEntry(entry, kind === "day");
    }
  }
}

function stopPolling() {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

function handleVisibilityChange() {
  stopPolling();
  if (!document.hidden) {
    refreshCurrentRanges(true);
    timer = setInterval(refreshCurrentRanges, REFRESH_MS);
  }
}

function subscribeToQuery(query: Query, listener: () => void) {
  const entry = entryFor(query);
  entry.listeners.add(listener);
  fetchEntry(entry);
  if (++subscriberCount === 1) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (!document.hidden) timer = setInterval(refreshCurrentRanges, REFRESH_MS);
  }

  return () => {
    entry.listeners.delete(listener);
    if (--subscriberCount === 0) {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      stopPolling();
    }
    trimCache();
  };
}

/** 清空旧快照，刷新已挂载的查询，并忽略失效前尚未完成的响应。 */
export function invalidateRangeData(): void {
  generation += 1;
  for (const [key, entry] of entries) {
    if (!entry.listeners.size) {
      entries.delete(key);
      continue;
    }
    entry.inflight = null;
    entry.expiresAt = 0;
    publish(entry, PENDING);
    fetchEntry(entry);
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
