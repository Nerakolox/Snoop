import { tr, weekdayLabel } from "../../i18n";
import { computeIntensity, isActiveBucket, mouseClicks, MOUSE_PIXELS_PER_METER, unionDurationMs } from "../../analytics";
import { parseAnchor } from "../../data/ranges";
import type { RawBucket } from "../../data/types";
import type { RangeKind } from "../../store/context";

export const HOUR = 3_600_000;

function inputCoverage(buckets: RawBucket[]): "complete" | "partial" | "none" {
  if (!buckets.some(bucket => bucket.input_available === false)) return "complete";
  return buckets.some(bucket => bucket.input_available !== false) ? "partial" : "none";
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
