import type { ExtensionSettings, StatsRange, TimelineItem } from "../shared/types";

export type Zone = ExtensionSettings["timeZone"];
const pad = (value: number) => String(value).padStart(2, "0");

export function formatDuration(ms: number, compact = false): string {
  if (ms > 0 && ms < 1000) return "<1 秒";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  return [h && `${h} 小时`, m && `${m} 分`, !compact && !h && seconds % 60 && `${seconds % 60} 秒`]
    .filter(Boolean).join(" ");
}

export function formatPercent(share: number): string {
  return share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;
}

// 用同一套日历字段格式化标签和日期输入，避免本地午夜被转成 UTC 前一天。
function wallClock(ms: number, zone: Zone) {
  return new Date(zone === "UTC" ? ms : ms - new Date(ms).getTimezoneOffset() * 60_000);
}

export function dateKey(ms: number, zone: Zone): string {
  return wallClock(ms, zone).toISOString().slice(0, 10);
}

export function formatDate(ms: number, zone: Zone = "local"): string {
  const d = wallClock(ms, zone);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

export function formatClock(ms: number, zone: Zone = "local", seconds = false): string {
  const d = wallClock(ms, zone);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds ? `:${pad(d.getUTCSeconds())}` : ""}`;
}

// 日期加减在日历上做，转换成毫秒时才应用时区。夏令时切换日不一定是 24 小时。
export function shiftDate(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function midnight(key: string, zone: Zone) {
  return Date.parse(`${key}T00:00:00${zone === "UTC" ? "Z" : ""}`);
}

export function calendarRange(first: string, last: string, zone: Zone): StatsRange {
  const from = midnight(first, zone);
  const to = midnight(shiftDate(last, 1), zone);
  return { from: from < 0 && first >= "1970-01-01" && to > 0 ? 0 : from, to };
}

export function rangeTitle(range: StatsRange, zone: Zone): string {
  const start = dateKey(range.from, zone);
  const end = dateKey(range.to - 1, zone);
  return start === end ? start : `${start} 至 ${end}`;
}

export interface Bar {
  firstDay: string;
  lastDay: string;
  label: string;
  tick: string;
  duration: number;
}

// 只在 UI 层对已经裁剪过的片段分桶，既不改变原片段，也不按开始时间整段归属。
export function activityBars(items: TimelineItem[], range: StatsRange, zone: Zone, hourly: boolean,
  visit?: (item: TimelineItem, index: number, start: number, end: number) => void,
): Bar[] {
  const first = dateKey(range.from, zone);
  const last = dateKey(range.to - 1, zone);
  const firstUtc = midnight(first, "UTC");
  const days = 1 + (midnight(last, "UTC") - firstUtc) / 86_400_000;
  const step = Math.ceil(days / 31);
  const bars: Bar[] = Array.from({ length: hourly ? 24 : Math.ceil(days / step) }, (_, i) => {
    if (hourly) return { firstDay: first, lastDay: last, tick: pad(i), label: `${pad(i)}:00 – ${pad(i + 1)}:00`, duration: 0 };
    const start = shiftDate(first, i * step);
    const end = shiftDate(first, Math.min((i + 1) * step, days) - 1);
    return { firstDay: start, lastDay: end, tick: start.slice(5).replace("-", "/"), label: start === end ? start : `${start} 至 ${end}`, duration: 0 };
  });
  const ends = hourly ? [] : bars.map((_, i) => midnight(shiftDate(first, Math.min((i + 1) * step, days)), zone));
  for (const item of items) {
    let cursor = Math.max(item.startedAt, range.from);
    const until = Math.min(item.endedAt, range.to);
    while (cursor < until) {
      const clock = wallClock(cursor, zone);
      const day = Math.floor((clock.getTime() - firstUtc) / 86_400_000);
      const index = hourly ? clock.getUTCHours() : Math.floor(day / step);
      // 重复的本地小时合并到同一柱，跳过的小时保留为零。
      const boundary = hourly
        ? cursor + (60 - clock.getUTCMinutes()) * 60_000 - clock.getUTCSeconds() * 1000 - clock.getUTCMilliseconds()
        : ends[index];
      const end = Math.min(boundary, until);
      if (end <= cursor || !bars[index]) break;
      bars[index].duration += end - cursor;
      visit?.(item, index, cursor, end);
      cursor = end;
    }
  }
  return bars;
}
