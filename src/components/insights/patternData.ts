import { tr } from "../../i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { aggregateDowHourGrid, unionDurationMs } from "../../analytics";
import {
  fetchHourlyActivity, fetchHourlyHeartbeats, fetchRangeSummary, parseAnchor, toMs,
  type RangeSummary, type RawBucket, type RawHourBucket, type TimeRange,
} from "../../data";
import type { RangeKind } from "../../store/context";
import { slotKey, type Slot } from "../overview/overviewData";

export const weekdayOf = (ms: number) => (new Date(ms).getDay() + 6) % 7;
export const isNight = (hour: number) => hour >= 22 || hour < 2;
export const hourText = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
export function dateText(ms: number) {
  const date = new Date(ms);
  return tr("{0}月{1}日", date.getMonth() + 1, date.getDate());
}

// 小时采集和最近两周独立于前台记录缓存。换周期时只展示属于当前查询的结果。
function useQuery<T>(range: TimeRange, read: (range: TimeRange) => Promise<T>) {
  const [snapshot, setSnapshot] = useState<{ range: TimeRange; data: T | null }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    read(range).then((data) => {
      if (!cancelled) setSnapshot({ range, data });
    }).catch((error) => {
      if (cancelled) return;
      console.error(tr("读取规律数据失败"), error);
      setSnapshot({ range, data: null });
    });
    return () => { cancelled = true; };
  }, [range, read, attempt]);

  const retry = useCallback(() => { setSnapshot(undefined); setAttempt((n) => n + 1); }, []);
  const data = snapshot?.range === range ? snapshot.data : undefined;
  return useMemo(() => ({ data, retry }), [data, retry]);
}

function makeRhythm(hours: RawHourBucket[], beats: Map<number, boolean>, range: TimeRange) {
  const grid = aggregateDowHourGrid(hours, beats, range.start_ms, range.end_ms).flat();
  const extra = grid.map(() => ({ ms: 0, latest: 0, count: 0 }));
  for (const hour of hours) {
    const id = weekdayOf(hour.hour_start) * 24 + new Date(hour.hour_start).getHours();
    const cell = extra[id];
    cell.ms += hour.duration_ms;
    cell.latest = Math.max(cell.latest, hour.hour_start);
    cell.count++;
  }
  // 月视图按星期合并。格子下钻到实际有数据的最近一次，不能直接取月末的同一星期。
  const cells = grid.map((cell, index) => ({
    ...cell, ...extra[index], index, day: Math.floor(index / 24), hour: index % 24,
  }));
  const active = cells.filter((cell) => cell.state === "active" && cell.ms > 0);
  const peak = active.sort((a, b) => b.intensity - a.intensity || b.ms - a.ms)[0];
  const longest = active.sort((a, b) => b.ms - a.ms)[0];
  return { cells, peak, longest };
}

async function readRhythm(range: TimeRange) {
  const [hours, heartbeats] = await Promise.all([fetchHourlyActivity(range), fetchHourlyHeartbeats(range)]);
  const beats = new Map<number, boolean>();
  for (const hb of heartbeats) if (hb.has_heartbeat) beats.set(hb.hour_start, true);
  return makeRhythm(hours, beats, range);
}

export type Rhythm = ReturnType<typeof makeRhythm>;
export type HourCell = Rhythm["cells"][number];

export function useRhythm(kind: RangeKind, anchor: string) {
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  return useQuery(range, readRhythm);
}

async function readRatios(range: TimeRange) {
  const summary = await fetchRangeSummary(range);
  const daily = new Map<number, Map<string | null, { keys: number; clicks: number }>>();
  for (const date = new Date(range.start_ms); date.getTime() < range.end_ms; date.setDate(date.getDate() + 1)) {
    daily.set(date.getTime(), new Map());
  }
  for (const r of summary.day_apps) {
    const day = daily.get(parseAnchor(r.day).getTime());
    if (!day) continue;
    const clicks = r.mouse_left + r.mouse_right + r.mouse_middle + r.mouse_back + r.mouse_forward + r.mouse_extra;
    for (const id of [null, r.app_bundle_id]) {
      const total = day.get(id) ?? { keys: 0, clicks: 0 };
      total.keys += r.key_total;
      total.clicks += clicks;
      day.set(id, total);
    }
  }
  return Array.from(daily, ([ms, totals]) => ({ ms, totals }));
}

export function useRatioHistory(today: string) {
  const range = useMemo(() => {
    const date = parseAnchor(today);
    const end_ms = date.setDate(date.getDate() + 1);
    return { start_ms: date.setDate(date.getDate() - 14), end_ms };
  }, [today]);
  return useQuery(range, readRatios);
}

export function nightUsage(buckets: RawBucket[]) {
  const night = buckets.filter((bucket) => isNight(new Date(bucket.bucket_start).getHours()));
  return {
    ms: unionDurationMs(night),
    latest: night.reduce((t, b) => Math.max(t, b.bucket_start), 0),
  };
}

// 每款应用的逐日分布只在记录快照变化时计算，扫过整张图时直接索引。
export function appDays(buckets: RawBucket[], slots: Slot[]) {
  const grouped = new Map<string, Map<number, RawBucket[]>>();
  for (const bucket of buckets) {
    const id = bucket.app_bundle_id;
    if (!grouped.has(id)) grouped.set(id, new Map());
    const days = grouped.get(id)!;
    const day = slotKey("week", bucket.bucket_start);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(bucket);
  }
  const result = new Map<string, number[]>();
  for (const [id, days] of grouped) {
    result.set(id, slots.map((slot) => unionDurationMs(days.get(slot.key) ?? [])));
  }
  return result;
}

export function appDaysFromSummary(summary: RangeSummary, slots: Slot[]): Map<string, number[]> {
  const grouped = new Map<string, Map<number, number>>();
  for (const r of summary.day_apps) {
    let days = grouped.get(r.app_bundle_id);
    if (!days) {
      days = new Map();
      grouped.set(r.app_bundle_id, days);
    }
    days.set(parseAnchor(r.day).getTime(), r.foreground_ms);
  }
  const result = new Map<string, number[]>();
  for (const [id, days] of grouped) {
    result.set(id, slots.map((slot) => days.get(slot.key) ?? 0));
  }
  return result;
}
