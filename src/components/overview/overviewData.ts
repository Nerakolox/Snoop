import { tr, weekdayLabel } from "../../i18n";
import {
  computeIntensity, intensityFromEvents, isActiveBucket, mouseClicks,
  MOUSE_PIXELS_PER_METER, unionDurationMs, type AppStat,
} from "../../analytics";
import { parseAnchor } from "../../data/ranges";
import type { RangeDayAppRollup, RangeDayRollup, RangeSummary, RawBucket } from "../../data/types";
import type { RangeKind } from "../../store/context";

export const HOUR = 3_600_000;

function hasInput(row: RawBucket | RangeDayRollup) {
  return row.key_total > 0 || row.mouse_move_dist > 0 || row.scroll_dist > 0
    || ("day" in row ? rollupClicks(row) : mouseClicks(row)) > 0;
}

function inputCoverage(buckets: RawBucket[]): "complete" | "partial" | "none" {
  if (!buckets.some(bucket => bucket.input_available === false)) return "complete";
  return buckets.some(bucket => bucket.input_available !== false || hasInput(bucket)) ? "partial" : "none";
}

function coverageFromFlags(hasAvailable: boolean, hasUnavailable: boolean): "complete" | "partial" | "none" {
  if (!hasUnavailable) return "complete";
  return hasAvailable ? "partial" : "none";
}

function rollupClicks(
  r: Pick<RangeDayRollup, "mouse_left" | "mouse_right" | "mouse_middle" | "mouse_back" | "mouse_forward" | "mouse_extra">,
): number {
  return r.mouse_left + r.mouse_right + r.mouse_middle + r.mouse_back + r.mouse_forward + r.mouse_extra;
}

export function coverageLabel(coverage: ReturnType<typeof inputCoverage>) {
  return coverage === "none" ? tr("未采集输入") : coverage === "partial" ? tr("仅部分时段有输入数据") : "";
}

export function slotKey(kind: RangeKind, timestamp: number) {
  const date = new Date(timestamp);
  return kind === "day" ? date.getHours() : date.setHours(0, 0, 0, 0);
}

// 主图、输入趋势和速记用同一组时间切片。按本地日历递进，避免跨夏令时偏移。
export function summarize(kind: RangeKind, anchor: string, buckets: RawBucket[], today: string, hour: number) {
  const start = parseAnchor(anchor);
  const month = start.getMonth();
  const year = start.getFullYear();
  const hourly = kind === "day";
  const todayMs = parseAnchor(today).getTime();
  const count = hourly ? 24 : kind === "week" ? 7 : new Date(year, month + 1, 0).getDate();
  const groups = new Map<number, RawBucket[]>();
  for (const bucket of buckets) {
    const key = slotKey(kind, bucket.bucket_start);
    const group = groups.get(key);
    if (group) group.push(bucket);
    else groups.set(key, [bucket]);
  }

  const slots = Array.from({ length: count }, (_, index) => {
    const date = hourly ? start : new Date(year, month, start.getDate() + index);
    const key = hourly ? index : date.getTime();
    const group = groups.get(key) ?? [];
    const weekday = weekdayLabel(date.getDay());
    const label = hourly ? `${String(index).padStart(2, "0")}:00` : tr("{0}月{1}日", date.getMonth() + 1, date.getDate());
    let keys = 0, left = 0, right = 0, clicks = 0, distance = 0;
    for (const bucket of group) {
      keys += bucket.key_total;
      left += bucket.mouse_left;
      right += bucket.mouse_right;
      clicks += mouseClicks(bucket);
      distance += bucket.mouse_move_dist;
    }
    return {
      key, index, label, weekday,
      coverage: inputCoverage(group),
      current: hourly ? index === hour : key === todayMs,
      future: hourly ? anchor > today || (anchor === today && index > hour) : key > todayMs,
      foregroundMs: unionDurationMs(group),
      activeMs: unionDurationMs(group.filter(isActiveBucket)),
      intensity: computeIntensity(group),
      keys, left, right, clicks,
      meters: distance / MOUSE_PIXELS_PER_METER,
    };
  });
  const sum = (metric: "keys" | "left" | "right" | "clicks" | "meters") =>
    slots.reduce((total, slot) => total + slot[metric], 0);
  const peak = slots.reduce((a, b) => a.activeMs >= b.activeMs ? a : b);
  const foregroundMs = unionDurationMs(buckets);
  const days = hourly ? Number(buckets.length > 0) : groups.size;
  const coverage = inputCoverage(buckets);
  return {
    slots, days, foregroundMs, coverage,
    activeMs: unionDurationMs(buckets.filter(isActiveBucket)),
    dailyMs: days ? foregroundMs / days : 0,
    peak: coverage === "complete" && peak.activeMs ? peak : null,
    keys: sum("keys"), clicks: sum("clicks"), left: sum("left"), right: sum("right"), meters: sum("meters"),
  };
}

export type Summary = ReturnType<typeof summarize>;
export type Slot = Summary["slots"][number];

export function appsFromSummary(summary: RangeSummary): AppStat[] {
  return summary.apps.map((a) => ({
    app_bundle_id: a.app_bundle_id,
    app_name: a.app_name,
    duration_ms: a.foreground_ms,
    key_total: a.key_total,
    mouse_total: a.mouse_total,
    intensity: intensityFromEvents(a.intensity_events, a.foreground_ms),
    bucket_count: a.bucket_count,
  }));
}

export function summarizeFromSummary(
  kind: Exclude<RangeKind, "day">,
  anchor: string,
  summary: RangeSummary,
  appId: string | null,
  today: string,
): Summary {
  const start = parseAnchor(anchor);
  const month = start.getMonth();
  const year = start.getFullYear();
  const todayMs = parseAnchor(today).getTime();
  const count = kind === "week" ? 7 : new Date(year, month + 1, 0).getDate();

  const byDay = new Map<number, RangeDayRollup | RangeDayAppRollup>();
  let days: number;
  let foregroundMs: number;
  let activeMs: number;
  let coverage: "complete" | "partial" | "none";

  if (appId === null) {
    for (const d of summary.days) {
      byDay.set(parseAnchor(d.day).getTime(), d);
    }
    days = summary.days.length;
    foregroundMs = summary.foreground_ms;
    activeMs = summary.active_ms;
    coverage = coverageFromFlags(summary.has_input_available || summary.days.some(hasInput), summary.has_input_unavailable);
  } else {
    const matching = summary.day_apps.filter((r) => r.app_bundle_id === appId);
    for (const r of matching) {
      byDay.set(parseAnchor(r.day).getTime(), r);
    }
    const app = summary.apps.find((a) => a.app_bundle_id === appId);
    days = matching.length;
    foregroundMs = app?.foreground_ms ?? 0;
    activeMs = app?.active_ms ?? 0;
    coverage = coverageFromFlags(
      matching.some((r) => r.has_input_available || hasInput(r)),
      matching.some((r) => r.has_input_unavailable),
    );
  }

  const slots = Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month, start.getDate() + index);
    const key = date.getTime();
    const d = byDay.get(key);
    const weekday = weekdayLabel(date.getDay());
    const label = tr("{0}月{1}日", date.getMonth() + 1, date.getDate());
    return {
      key,
      index,
      label,
      weekday,
      coverage: d ? coverageFromFlags(d.has_input_available || hasInput(d), d.has_input_unavailable) : ("complete" as const),
      current: key === todayMs,
      future: key > todayMs,
      foregroundMs: d?.foreground_ms ?? 0,
      activeMs: d?.active_ms ?? 0,
      intensity: d ? intensityFromEvents(d.intensity_events, d.intensity_duration_ms) : (0 as const),
      keys: d?.key_total ?? 0,
      left: d?.mouse_left ?? 0,
      right: d?.mouse_right ?? 0,
      clicks: d ? rollupClicks(d) : 0,
      meters: (d?.mouse_move_dist ?? 0) / MOUSE_PIXELS_PER_METER,
    };
  });

  const sum = (metric: "keys" | "left" | "right" | "clicks" | "meters") =>
    slots.reduce((total, slot) => total + slot[metric], 0);
  const peak = slots.reduce((a, b) => (a.activeMs >= b.activeMs ? a : b));
  return {
    slots,
    days,
    foregroundMs,
    coverage,
    activeMs,
    dailyMs: days ? foregroundMs / days : 0,
    peak: coverage === "complete" && peak.activeMs ? peak : null,
    keys: sum("keys"),
    clicks: sum("clicks"),
    left: sum("left"),
    right: sum("right"),
    meters: sum("meters"),
  };
}

export function activityIndexFromSummary(apps: AppStat[], summary: RangeSummary): Map<string, Set<number>> {
  const index = new Map(apps.slice(0, 6).map((app) => [app.app_bundle_id, new Set<number>()]));
  for (const r of summary.day_apps) {
    const slots = index.get(r.app_bundle_id);
    if (!slots || r.foreground_ms <= 0) continue;
    slots.add(parseAnchor(r.day).getTime());
  }
  return index;
}
