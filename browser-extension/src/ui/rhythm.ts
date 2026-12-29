import type { DomainStats, StatsRange, TimelineItem } from '../shared/types';
import { activityBars, calendarRange, dateKey, formatClock, type Bar, type Zone } from './format';

export interface Slice { hourly: boolean; first: number; last: number }
export interface Series { name: string; color: string; values: number[] }
export type Site = DomainStats & { longest: number };

export const tones = ['var(--iris)', 'var(--mint)', 'var(--apricot)', 'var(--blue)', 'var(--rose)', 'var(--slate)'];
/** 图例里合并的小网站。 */
export const rest = '其他';
export const siteHref = (domain: string) => `#site/${encodeURIComponent(domain)}`;

export function readSlice(value: string | null): Slice | undefined {
  const match = /^(hour|day)\.(\d{1,2})\.(\d{1,2})$/.exec(value ?? '');
  if (!match) return;
  const hourly = match[1] === 'hour', first = +match[2], last = +match[3];
  if (first <= last && last < (hourly ? 24 : 31)) return { hourly, first, last };
}

export function sliceLabel(bars: Bar[], { first, last, hourly }: Slice) {
  if (first === last) return bars[first].label;
  return hourly ? `${bars[first].tick}:00 – ${String(last + 1).padStart(2, '0')}:00`
    : `${bars[first].firstDay} 至 ${bars[last].lastDay}`;
}

// Group durations after clipping, so the table, readout and story always describe the same slice.
export function summarize(items: TimelineItem[], whole?: number) {
  const bySite = new Map<string, Site>();
  let total = 0, longest: TimelineItem | undefined;
  for (const item of items) {
    const { domain, durationMs } = item;
    total += durationMs;
    if (!longest || longest.durationMs < durationMs) longest = item;
    const site = bySite.get(domain) ?? { domain, durationMs: 0, longest: 0, segmentCount: 0, share: 0 };
    site.durationMs += durationMs;
    site.segmentCount++;
    site.longest = Math.max(site.longest, durationMs);
    bySite.set(domain, site);
  }
  const sites = [...bySite.values()].sort((a, b) => b.durationMs - a.durationMs || a.domain.localeCompare(b.domain));
  for (const site of sites) site.share = site.durationMs / (whole ?? total);
  return { sites, total, longest, average: items.length ? total / items.length : 0, count: items.length };
}

// Build all timelines in the same pass. A selected wall-clock interval applies to every day.
// Join consecutive pieces of the same record, but never join across an excluded interval.
// A search narrows what is listed, not what a share is measured against.
export function rhythm(every: TimelineItem[], range: StatsRange, zone: Zone, hourly: boolean, slice?: Slice, filter = '') {
  const items = filter ? every.filter(item => item.domain.includes(filter)) : every;
  const bySite = new Map<string, number[]>();
  const clipped: TimelineItem[] = [];
  let sitePeak = 0;
  const bars = activityBars(items, range, zone, hourly, (item, index, start, end) => {
    let values = bySite.get(item.domain);
    if (!values) { values = []; bySite.set(item.domain, values); }
    values[index] = (values[index] ?? 0) + end - start;
    sitePeak = Math.max(sitePeak, values[index]);
    if (!slice || index < slice.first || index > slice.last) return;
    const last = clipped.at(-1);
    if (last && last.id === item.id && last.domain === item.domain && last.endedAt === start) {
      last.endedAt = end;
      last.durationMs += end - start;
    } else {
      clipped.push({ ...item, startedAt: start, endedAt: end, durationMs: end - start });
    }
  });
  const selection = slice?.hourly === hourly && slice.last < bars.length ? slice : undefined;
  const visible = selection ? clipped : items;
  const whole = !filter ? undefined : selection
    ? activityBars(every, range, zone, hourly).slice(selection.first, selection.last + 1).reduce((sum, bar) => sum + bar.duration, 0)
    : every.reduce((sum, item) => sum + item.durationMs, 0);
  const summary = summarize(visible, whole);
  // Keep site colours and the full chart stable while brushing a smaller time range.
  const all = selection ? summarize(items).sites : summary.sites;
  const maxSites = all.length > tones.length ? tones.length - 1 : tones.length;
  const series: Series[] = all.slice(0, maxSites).map(({ domain }, i) => ({
    name: domain, color: tones[i], values: bars.map((_, j) => bySite.get(domain)?.[j] ?? 0),
  }));
  if (all.length > maxSites) {
    const values = bars.map((bar, j) => bar.duration - series.reduce((sum, s) => sum + s.values[j], 0));
    series.push({ name: rest, color: tones[maxSites], values });
  }
  const laneRange = selection ? focusRange(range, zone, selection, bars) : range;
  return { ...summary, bars, bySite, sitePeak, visible, series, selection, hourly, all, laneRange,
    groups: dwellGroups(visible), route: frequentRoute(visible) };
}

// Zoom the timeline to a contiguous selection. Across multiple days an hour
// filter is recurring rather than contiguous; leave those dates on the axis.
export function focusRange(range: StatsRange, zone: Zone, slice: Slice, bars: Bar[]): StatsRange {
  const first = bars[slice.first].firstDay, last = bars[slice.last].lastDay;
  if (!slice.hourly) return calendarRange(first, last, zone);
  if (first !== last) return range;
  const boundary = (day: string, hour: number) => Date.parse(
    `${day}T${String(hour).padStart(2, '0')}:00:00${zone === 'UTC' ? 'Z' : ''}`);
  const from = boundary(first, slice.first), to = boundary(first, slice.last + 1);
  return from < range.from && to > range.from ? { from: range.from, to } : { from, to };
}

// Only report a route if the same ordered pair appears at least twice. Long breaks
// do not represent a switch, nor do adjacent fragments of a single site.
export function frequentRoute(items: TimelineItem[]) {
  const counts = new Map<string, number>();
  let best: { from: string; to: string; count: number } | undefined;
  for (let i = 1; i < items.length; i++) {
    const from = items[i - 1].domain, to = items[i].domain;
    if (from === to || items[i].startedAt - items[i - 1].endedAt > 300_000) continue;
    const key = `${from}/${to}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > (best?.count ?? 1)) best = { from, to, count };
  }
  return best;
}
export type Rhythm = ReturnType<typeof rhythm>;

// 按日历日切开跨零点的片段，使每天的合计与时长趋势图一致。最近的日期在前。
export function splitByDay(items: TimelineItem[], zone: Zone) {
  const days = new Map<string, { day: string; total: number; items: TimelineItem[] }>();
  for (const item of items) {
    let start = item.startedAt;
    while (start < item.endedAt) {
      const day = dateKey(start, zone);
      const end = Math.min(item.endedAt, calendarRange(day, day, zone).to);
      if (end <= start) break;
      let group = days.get(day);
      if (!group) { group = { day, total: 0, items: [] }; days.set(day, group); }
      group.total += end - start;
      group.items.push({ ...item, startedAt: start, endedAt: end, durationMs: end - start });
      start = end;
    }
  }
  const sorted = [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
  for (const group of sorted) group.items.sort((a, b) => b.startedAt - a.startedAt);
  return sorted;
}

/** 尚未到来的柱不画成 0：返回已经开始的柱数。 */
export function knownBars(bars: Bar[], hourly: boolean, now: number, zone: Zone) {
  const today = dateKey(now, zone);
  if (!hourly) return Math.max(1, bars.filter(bar => bar.firstDay <= today).length);
  const live = bars[0].firstDay === today && bars[0].lastDay === today;
  return live ? Number(formatClock(now, zone).slice(0, 2)) + 1 : bars.length;
}

export const dwellOf = (ms: number) => ms >= 1_200_000 ? 0 : ms >= 300_000 ? 1 : 2;

export function dwellGroups(items: TimelineItem[]) {
  // 停留时长是有序但非强度的数据，用中性阶，避免和网站身份色混淆。
  const groups = [
    { label: '长留', range: '≥ 20 分', color: 'var(--neutral-1)', count: 0, duration: 0 },
    { label: '小坐', range: '5–20 分', color: 'var(--neutral-3)', count: 0, duration: 0 },
    { label: '一瞥', range: '< 5 分', color: 'var(--neutral-5)', count: 0, duration: 0 },
  ];
  for (const { durationMs } of items) {
    const group = groups[dwellOf(durationMs)];
    group.count++;
    group.duration += durationMs;
  }
  return groups;
}
