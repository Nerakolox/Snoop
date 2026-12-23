import { useMemo, useSyncExternalStore } from "react";
import { isWindowHidden } from "../utils/windowVisibility";
import { RECENT_ACTIVITY_WINDOW_MS } from "../analytics/constants";
import { fetchBucketsInRange } from "./client";
import { formatAnchor, parseAnchor } from "./ranges";
import type { RawBucket } from "./types";
import { readCachedDayBuckets, registerRangeInvalidator, subscribeToRangePolling } from "./useRangeData";

function recentActivityStore(today: string) {
  const dayStart = parseAnchor(today).getTime();
  let snapshot: RawBucket[] | null = null;

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      let generation = 0;
      let pending = false;

      function publish(buckets: RawBucket[] | null) {
        if (snapshot === buckets) return;
        snapshot = buckets;
        listener();
      }

      function cancel() {
        generation += 1;
        pending = false;
      }

      function isCurrent(now: number) {
        return !isWindowHidden() && formatAnchor(new Date(now)) === today;
      }

      async function refresh() {
        if (pending) return;
        const now = Date.now();
        if (!isCurrent(now)) {
          publish(null);
          return;
        }

        const requestGeneration = generation;
        pending = true;
        const range = {
          start_ms: Math.max(dayStart, now - RECENT_ACTIVITY_WINDOW_MS),
          end_ms: now,
        };

        try {
          let buckets = await readCachedDayBuckets(today, range, true);
          if (requestGeneration !== generation || !isCurrent(Date.now())) return;
          buckets ??= await fetchBucketsInRange(range);
          const receivedAt = Date.now();
          if (requestGeneration !== generation || !isCurrent(receivedAt)) return;
          // 后端按 bucket_start 升序返回。复用日视图时从尾部截取，避免每轮扫描全天。
          let end = buckets.length;
          while (end > 0 && buckets[end - 1].bucket_start >= receivedAt) end -= 1;
          let start = end;
          const cutoff = receivedAt - RECENT_ACTIVITY_WINDOW_MS;
          while (start > 0 && buckets[start - 1].bucket_start > cutoff) start -= 1;
          publish(buckets.slice(start, end));
        } catch {
          if (requestGeneration === generation) publish(null);
        } finally {
          if (requestGeneration === generation) pending = false;
        }
      }

      const disconnectPoll = subscribeToRangePolling((hidden) => {
        if (hidden) cancel();
        else void refresh();
      });
      const disconnectInvalidation = registerRangeInvalidator(() => {
        cancel();
        publish(null);
        if (!isWindowHidden()) void refresh();
      });
      return () => {
        cancel();
        disconnectPoll();
        disconnectInvalidation();
      };
    },
  };
}

/** null 表示尚无当前快照，空数组表示查询成功但没有近期活动。 */
export function useRecentActivity(today: string): RawBucket[] | null {
  const store = useMemo(() => recentActivityStore(today), [today]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
