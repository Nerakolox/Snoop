import { tr } from "../../i18n";
import { useEffect, useMemo, useState } from "react";
import { mouseClicks, MOUSE_PIXELS_PER_METER } from "../../analytics";
import { fetchKeyDetailsInRange, parseAnchor, toMs, type RawBucket } from "../../data";
import { useRangeData } from "../../data/useRangeData";
import type { RangeKind } from "../../store/context";

type Counts = Record<string, number>;
const EMPTY_COUNTS: Counts = {};

/** 与概览共用活动缓存。按键查询跟随新快照刷新，切换范围时不展示上一个筛选的结果。 */
export function useInputData(kind: RangeKind, anchor: string, appId: string | null) {
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  const { buckets, loading, error, refetch } = useRangeData(kind, anchor, appId);
  const [snapshot, setSnapshot] = useState<{
    range: typeof range;
    appId: string | null;
    counts: Counts;
    failed: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  const current = snapshot?.range === range && snapshot.appId === appId ? snapshot : undefined;

  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    fetchKeyDetailsInRange(range, appId ?? undefined)
      .then((details) => {
        if (cancelled) return;
        const counts: Counts = {};
        for (const { key_code, count } of details) {
          if (count > 0) counts[key_code] = (counts[key_code] ?? 0) + count;
        }
        setSnapshot({ range, appId, counts, failed: false });
      })
      .catch(() => {
        if (!cancelled) setSnapshot({ range, appId, counts: EMPTY_COUNTS, failed: true });
      });
    return () => { cancelled = true; };
  }, [range, appId, loading, buckets, attempt]);

  const stats = useMemo(() => summarizeInput(buckets, kind, anchor), [buckets, kind, anchor]);
  const counts = current?.counts ?? EMPTY_COUNTS;
  const allCounts = useMemo(() => Object.values(counts), [counts]);
  const retry = () => {
    if (error) refetch();
    if (current?.failed) {
      setSnapshot(undefined);
      setAttempt((v) => v + 1);
    }
  };
  return {
    range, stats, counts, allCounts, retry,
    activityLoading: loading, keysLoading: !current,
    activityFailed: !!error, keysFailed: current?.failed ?? false,
    appName: appId && (buckets[0]?.app_name || appId),
    hasBuckets: buckets.length > 0,
  };
}

export function summarizeInput(buckets: RawBucket[], kind: RangeKind, anchor: string) {
  const start = parseAnchor(anchor);
  const year = start.getFullYear(), month = start.getMonth();
  const hourly = kind === "day";
  const length = hourly ? 24 : kind === "week" ? 7 : new Date(year, month + 1, 0).getDate();
  const slots = Array.from({ length }, (_, i) => {
    const d = new Date(year, month, start.getDate() + i);
    const label = hourly ? `${String(i).padStart(2, "0")}:00` : tr("{0}月{1}日", d.getMonth() + 1, d.getDate());
    return { label, keys: 0, clicks: 0, meters: 0 };
  });
  const extraButtons: Counts = {};
  const mouse = { left: 0, right: 0, middle: 0, back: 0, forward: 0, extra: 0, extraButtons, scroll: 0 };
  let keys = 0, clicks = 0, pixels = 0;
  for (const b of buckets) {
    keys += b.key_total;
    pixels += b.mouse_move_dist;
    mouse.left += b.mouse_left;
    mouse.right += b.mouse_right;
    mouse.middle += b.mouse_middle;
    mouse.forward += b.mouse_forward ?? 0;
    mouse.back += b.mouse_back ?? 0;
    mouse.extra += b.mouse_extra ?? 0;
    if (b.mouse_extra_buttons) {
      for (const [number, count] of Object.entries(b.mouse_extra_buttons)) {
        extraButtons[number] = (extraButtons[number] ?? 0) + count;
      }
    }
    mouse.scroll += b.scroll_dist;
    const d = new Date(b.bucket_start);
    const i = hourly ? d.getHours() : kind === "week" ? (d.getDay() - start.getDay() + 7) % 7 : d.getDate() - 1;
    const slot = slots[i];
    slot.keys += b.key_total;
    const count = mouseClicks(b);
    clicks += count;
    slot.clicks += count;
    slot.meters += b.mouse_move_dist / MOUSE_PIXELS_PER_METER;
  }
  return { keys, clicks, meters: pixels / MOUSE_PIXELS_PER_METER, ratio: keys ? clicks / keys : null, mouse, slots };
}

export type InputStats = ReturnType<typeof summarizeInput>;
