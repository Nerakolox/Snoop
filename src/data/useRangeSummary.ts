import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RangeKind } from "../store/context";
import { fetchRangeSummary } from "./client";
import { toMs } from "./ranges";
import type { RangeSummary, TimeRange } from "./types";
import { registerRangeInvalidator } from "./useRangeData";

export const SUMMARY_CACHE_LIMIT = 24;
const REFRESH_MS = 30_000;

export const EMPTY_RANGE_SUMMARY: RangeSummary = Object.freeze({
  bucket_count: 0,
  foreground_ms: 0,
  active_ms: 0,
  has_input_available: false,
  has_input_unavailable: false,
  night_ms: 0,
  night_latest_ms: 0,
  days: [],
  apps: [],
  day_apps: [],
});

interface Snapshot {
  summary: RangeSummary;
  loading: boolean;
  error: Error | null;
}

interface Query {
  key: string;
  kind: RangeKind;
  anchor: string;
}

interface Entry {
  query: Query;
  snapshot: Snapshot;
  expiresAt: number;
  inflight: Promise<void> | null;
  listeners: Set<() => void>;
}

const PENDING: Snapshot = { summary: EMPTY_RANGE_SUMMARY, loading: true, error: null };
const entries = new Map<string, Entry>();
let generation = 0;
let subscriberCount = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let visibilityListening = false;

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
  const shouldListen = subscriberCount > 0;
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
    expiresAt: 0,
    inflight: null,
    listeners: new Set(),
  };
  entries.set(query.key, entry);
  return entry;
}

function trimCache() {
  if (entries.size <= SUMMARY_CACHE_LIMIT) return;
  for (const [key, entry] of Array.from(entries.entries())) {
    if (entries.size <= SUMMARY_CACHE_LIMIT) break;
    if (!isEvictable(entry)) continue;
    entries.delete(key);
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
  touchEntry(entry);
  if (entry.inflight) return;
  const now = Date.now();
  if (!force && now < entry.expiresAt) return;

  const { kind, anchor } = entry.query;
  const range = toMs(kind, anchor);
  const current = containsNow(range, now);
  const fetchGeneration = generation;
  entry.inflight = fetchRangeSummary(range).then(
    (summary) => {
      if (fetchGeneration !== generation) return;
      entry.inflight = null;
      // 跨日后原来的当期缓存也需要再读取一次，才能包含最后一批写入。
      entry.expiresAt = current ? Math.min(now + REFRESH_MS, range.end_ms) : Infinity;
      try {
        publish(entry, { summary, loading: false, error: null });
      } finally {
        trimCache();
      }
    },
    (error: unknown) => {
      if (fetchGeneration !== generation) return;
      entry.inflight = null;
      entry.expiresAt = 0;
      try {
        publish(entry, {
          summary: entry.snapshot.summary,
          loading: false,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      } finally {
        trimCache();
      }
    }
  );
}

function refreshCurrentRanges(resuming = false) {
  if (isDocumentHidden()) return;
  const now = Date.now();
  for (const entry of Array.from(entries.values())) {
    const { kind, anchor } = entry.query;
    // 周/月只在订阅或恢复可见时检查 TTL，避免反复扫描大范围。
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
  if (isDocumentHidden()) return;
  if (subscriberCount > 0) {
    refreshCurrentRanges(true);
    timer = setInterval(() => refreshCurrentRanges(), REFRESH_MS);
  }
}

function subscribeToQuery(query: Query, listener: () => void) {
  const entry = entryFor(query);
  entry.listeners.add(listener);
  fetchEntry(entry);
  if (++subscriberCount === 1) {
    syncVisibilityListener();
    if (!isDocumentHidden()) timer = setInterval(() => refreshCurrentRanges(), REFRESH_MS);
  } else {
    syncVisibilityListener();
  }
  trimCache();

  return () => {
    entry.listeners.delete(listener);
    if (--subscriberCount === 0) {
      stopPolling();
      syncVisibilityListener();
    }
    trimCache();
  };
}

/** 清空旧汇总快照，刷新已挂载的查询，并忽略失效前尚未完成的响应。 */
export function invalidateRangeSummary(): void {
  generation += 1;
  for (const [key, entry] of Array.from(entries.entries())) {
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

registerRangeInvalidator(invalidateRangeSummary);

export function useRangeSummary(
  kind: RangeKind,
  anchor: string,
  opts?: { enabled?: boolean }
): { summary: RangeSummary; loading: boolean; error: Error | null; refetch: () => void } {
  const enabled = opts?.enabled !== false;
  const query = useMemo(
    () => ({ key: `${kind}|${anchor}`, kind, anchor }),
    [kind, anchor]
  );
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? subscribeToQuery(query, listener) : () => {}),
    [query, enabled]
  );
  const getSnapshot = useCallback(
    () => entries.get(query.key)?.snapshot ?? PENDING,
    [query]
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const refetch = useCallback(() => fetchEntry(entryFor(query), true), [query]);

  return { ...snapshot, refetch };
}
