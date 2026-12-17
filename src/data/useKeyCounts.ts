import { useEffect, useState } from "react";
import { fetchKeyDetailsInRange } from "./client";
import type { RawBucket, TimeRange } from "./types";

type Counts = Record<string, number>;
type Entry = { pending: Promise<Counts>; counts?: Counts };
const snapshots = new WeakMap<RawBucket[], Map<string, Entry>>();
const EMPTY: Counts = {};

function load(source: RawBucket[], key: string, range: TimeRange, appId: string | null) {
  let entries = snapshots.get(source);
  if (!entries) {
    entries = new Map();
    snapshots.set(source, entries);
  }
  const cached = entries.get(key);
  if (cached) return cached.pending;

  const entry: Entry = {
    pending: fetchKeyDetailsInRange(range, appId ?? undefined).then(details => {
      const counts: Counts = {};
      for (const { key_code, count } of details) {
        if (count > 0) counts[key_code] = (counts[key_code] ?? 0) + count;
      }
      entry.counts = counts;
      return counts;
    }).catch(error => {
      entries.delete(key);
      throw error;
    }),
  };
  entries.set(key, entry);
  return entry.pending;
}

export function useKeyCounts(source: RawBucket[], range: TimeRange, appId: string | null, enabled: boolean) {
  const key = JSON.stringify([range.start_ms, range.end_ms, appId]);
  const [result, setResult] = useState<{ source: RawBucket[]; key: string; counts: Counts | null }>();
  const current = result?.source === source && result.key === key ? result : undefined;
  const cached = snapshots.get(source)?.get(key)?.counts;
  useEffect(() => {
    if (!enabled || cached || current) return;
    let cancelled = false;
    load(source, key, range, appId).then(
      counts => { if (!cancelled) setResult({ source, key, counts }); },
      () => { if (!cancelled) setResult({ source, key, counts: null }); }
    );
    return () => { cancelled = true; };
  }, [source, key, range, appId, enabled, cached, current]);

  return {
    counts: cached ?? current?.counts ?? EMPTY,
    loading: !cached && !current,
    failed: !cached && current?.counts === null,
    retry: () => setResult(undefined),
  };
}
