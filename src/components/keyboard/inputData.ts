import { tr } from "../../i18n";
import { useMemo } from "react";
import { mouseClicks, MOUSE_PIXELS_PER_METER } from "../../analytics";
import { parseAnchor, toMs, type RangeSummary, type RawBucket } from "../../data";
import { useKeyCounts } from "../../data/useKeyCounts";
import { useRangeData } from "../../data/useRangeData";
import { useRangeSummary } from "../../data/useRangeSummary";
import type { RangeKind } from "../../store/context";

type Counts = Record<string, number>;

/** 与概览共用活动缓存。按键查询跟随新快照刷新，切换范围时不展示上一个筛选的结果。 */
export function useInputData(kind: RangeKind, anchor: string, appId: string | null, active: boolean) {
  const isDay = kind === "day";
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  const raw = useRangeData(kind, anchor, appId, { enabled: active && isDay });
  const ranged = useRangeSummary(kind, anchor, { enabled: active && !isDay });
  const source: object = isDay ? raw.source : ranged.summary;
  const loading = isDay ? raw.loading : ranged.loading;
  const error = isDay ? raw.error : ranged.error;
  const refetch = isDay ? raw.refetch : ranged.refetch;
  const keys = useKeyCounts(source, range, appId, active && !loading);

  const stats = useMemo(
    () => isDay
      ? summarizeInput(raw.buckets, "day", anchor)
      : summarizeInputFromSummary(ranged.summary, kind, anchor, appId),
    [isDay, raw.buckets, ranged.summary, kind, anchor, appId],
  );
  const { counts } = keys;
  const allCounts = useMemo(() => Object.values(counts), [counts]);
  const retry = () => {
    if (error) refetch();
    if (keys.failed) keys.retry();
  };
  const appName = appId
    && (isDay
      ? raw.buckets[0]?.app_name || appId
      : ranged.summary.apps.find((a) => a.app_bundle_id === appId)?.app_name || appId);
  const hasBuckets = isDay
    ? raw.buckets.length > 0
    : appId
      ? ranged.summary.apps.some((a) => a.app_bundle_id === appId)
      : ranged.summary.bucket_count > 0;
  return {
    range, stats, counts, allCounts, retry,
    activityLoading: loading, keysLoading: keys.loading,
    activityFailed: !!error, keysFailed: keys.failed,
    appName,
    hasBuckets,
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
  let hasGap = false;
  for (const b of buckets) {
    if (b.input_available === false) hasGap = true;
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
  return { hasGap, keys, clicks, meters: pixels / MOUSE_PIXELS_PER_METER, ratio: keys ? clicks / keys : null, mouse, slots };
}

export type InputStats = ReturnType<typeof summarizeInput>;

export function summarizeInputFromSummary(
  summary: RangeSummary,
  kind: Exclude<RangeKind, "day">,
  anchor: string,
  appId: string | null,
): InputStats {
  const start = parseAnchor(anchor);
  const year = start.getFullYear(), month = start.getMonth();
  const length = kind === "week" ? 7 : new Date(year, month + 1, 0).getDate();
  const slotByDay = new Map<number, { label: string; keys: number; clicks: number; meters: number }>();
  const slots = Array.from({ length }, (_, i) => {
    const d = new Date(year, month, start.getDate() + i);
    const slot = { label: tr("{0}月{1}日", d.getMonth() + 1, d.getDate()), keys: 0, clicks: 0, meters: 0 };
    slotByDay.set(d.getTime(), slot);
    return slot;
  });
  const extraButtons: Counts = {};
  const mouse = { left: 0, right: 0, middle: 0, back: 0, forward: 0, extra: 0, extraButtons, scroll: 0 };
  let keys = 0, clicks = 0, pixels = 0;
  let hasGap = false;
  for (const r of summary.day_apps) {
    if (appId !== null && r.app_bundle_id !== appId) continue;
    if (r.has_input_unavailable) hasGap = true;
    keys += r.key_total;
    pixels += r.mouse_move_dist;
    mouse.left += r.mouse_left;
    mouse.right += r.mouse_right;
    mouse.middle += r.mouse_middle;
    mouse.forward += r.mouse_forward;
    mouse.back += r.mouse_back;
    mouse.extra += r.mouse_extra;
    if (r.mouse_extra_buttons) {
      for (const [number, count] of Object.entries(r.mouse_extra_buttons)) {
        extraButtons[number] = (extraButtons[number] ?? 0) + count;
      }
    }
    mouse.scroll += r.scroll_dist;
    const count = r.mouse_left + r.mouse_right + r.mouse_middle + r.mouse_back + r.mouse_forward + r.mouse_extra;
    clicks += count;
    const slot = slotByDay.get(parseAnchor(r.day).getTime());
    if (slot) {
      slot.keys += r.key_total;
      slot.clicks += count;
      slot.meters += r.mouse_move_dist / MOUSE_PIXELS_PER_METER;
    }
  }
  return { hasGap, keys, clicks, meters: pixels / MOUSE_PIXELS_PER_METER, ratio: keys ? clicks / keys : null, mouse, slots };
}
