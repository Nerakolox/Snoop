import type { DomainStats, StatsRange, TimelineItem } from '../shared/types';
import { activityBars, calendarRange, type Bar, type Zone } from './format';

export interface Slice { hourly: boolean; first: number; last: number }
export interface Series { name: string; color: string; values: number[] }
export type Site = DomainStats & { longest: number };

export const tones = ['var(--iris)', 'var(--mint)', 'var(--apricot)', 'var(--blue)', 'var(--rose)', 'var(--slate)'];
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
export function summarize(items: TimelineItem[]) {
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
  for (const site of sites) site.share = site.durationMs / total;
  return { sites, total, longest, average: items.length ? total / items.length : 0, count: items.length };
}

// Build all timelines in the same pass. A selected wall-clock interval applies to every day.
// Join consecutive pieces of the same record, but never join across an excluded interval.
export function rhythm(items: TimelineItem[], range: StatsRange, zone: Zone, hourly: boolean, slice?: Slice) {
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
  const summary = summarize(visible);
  // Keep site colours and the full chart stable while brushing a smaller time range.
  const all = selection ? summarize(items).sites : summary.sites;
  const maxSites = all.length > tones.length ? tones.length - 1 : tones.length;
  const series: Series[] = all.slice(0, maxSites).map(({ domain }, i) => ({
    name: domain, color: tones[i], values: bars.map((_, j) => bySite.get(domain)?.[j] ?? 0),
  }));
  if (all.length > maxSites) {
    const values = bars.map((bar, j) => bar.duration - series.reduce((sum, s) => sum + s.values[j], 0));
    series.push({ name: '其他', color: tones[maxSites], values });
  }
  const laneRange = selection ? focusRange(range, zone, selection, bars) : range;
  return { ...summary, bars, bySite, sitePeak, visible, series, selection, hourly, all, laneRange,
    groups: dwellGroups(visible), route: frequentRoute(visible) };
}

// Zoom the timeline to a contiguous selection. Across multiple days an hour
// filter is recurring rather than contiguous; leave those dates on the axis.
function focusRange(range: StatsRange, zone: Zone, slice: Slice, bars: Bar[]): StatsRange {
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

export function dwellGroups(items: TimelineItem[]) {
  const groups = [
    { label: '长留', range: '≥ 20 分', color: tones[0], count: 0, duration: 0 },
    { label: '小坐', range: '5–20 分', color: tones[1], count: 0, duration: 0 },
    { label: '一瞥', range: '< 5 分', color: tones[2], count: 0, duration: 0 },
  ];
  for (const { durationMs } of items) {
    const group = groups[durationMs >= 1_200_000 ? 0 : durationMs >= 300_000 ? 1 : 2];
    group.count++;
    group.duration += durationMs;
  }
  return groups;
}
