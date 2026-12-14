import type { DailyEntry } from "./types";

const DAY = 86_400_000;

// 以本地日期标签排周，UTC 只用于整天加减，避免夏令时让格子错位。
export function buildCalendar(daily: DailyEntry[]) {
  if (!daily.length) return [];
  const start = Date.parse(daily[0].date);
  const last = Date.parse(daily[daily.length - 1].date);
  const offset = (new Date(start).getUTCDay() + 6) % 7;
  const byDate = new Map(daily.map((d) => [d.date, d]));
  const max = Math.max(...daily.map((d) => d.active_ms), 1);
  return Array.from({ length: (last - start) / DAY + 1 }, (_, i) => {
    const date = new Date(start + i * DAY).toISOString().slice(0, 10);
    const entry = byDate.get(date);
    const level = entry ? Math.ceil(4 * entry.active_ms / max) : -1;
    const week = Math.floor((i + offset) / 7);
    const weekday = (i + offset) % 7;
    return { date, entry, level, week, weekday };
  });
}
