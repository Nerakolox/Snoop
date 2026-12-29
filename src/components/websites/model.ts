import { tr, weekdayLabel } from "../../i18n";
import type { WebsiteRangeSummary } from "../../data/browserFusion";
import { formatAnchor, parseAnchor } from "../../data/ranges";
import type { RangeKind } from "../../store/context";

const HOUR_MS = 3_600_000;

/** 一次已完成的读取。画面始终按它自己的周期和筛选渲染，避免新日期配旧数据。 */
export interface LoadedView {
  key: string;
  kind: RangeKind;
  anchor: string;
  browserId: string | null;
  sourceId: string | null;
  summary: WebsiteRangeSummary;
}

/** 节奏图上的一格：日视图是一小时，周和月视图是一天。 */
export interface Slot {
  key: string;
  label: string;
  title: string;
  weekday: string;
  startMs: number;
  endMs: number;
  foregroundMs: number;
  attributedMs: number;
  current: boolean;
  future: boolean;
}

export interface Site {
  domain: string;
  /** 每一格里的时长，与 Slot 一一对应 */
  values: number[];
  totalMs: number;
  lastVisitedAt: number;
}

/** 上一个同类周期，用来写「比昨天多看了多少」。 */
export interface Prior {
  label: string;
  totalMs: number;
  sites: ReadonlyMap<string, number>;
}

export function buildSlots(view: LoadedView, today: string): Slot[] {
  const { kind, anchor, summary } = view;
  const buckets = new Map(summary.trend.map((bucket) => [bucket.key, bucket]));
  const start = parseAnchor(anchor);
  const hour = new Date().getHours();
  const count = kind === "day" ? 24 : kind === "week" ? 7
    : new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();

  return Array.from({ length: count }, (_, i) => {
    const at = kind === "day"
      ? new Date(start.getFullYear(), start.getMonth(), start.getDate(), i)
      : new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const next = kind === "day"
      ? at.getTime() + HOUR_MS
      : new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime();
    const two = String(i).padStart(2, "0");
    const key = kind === "day" ? two : formatAnchor(at);
    const bucket = buckets.get(key);
    const weekday = weekdayLabel(at.getDay());
    const label = kind === "day" ? `${two}:00` : tr("{0}月{1}日", at.getMonth() + 1, at.getDate());
    return {
      key,
      label,
      title: kind === "day" ? `${label} – ${String(i + 1).padStart(2, "0")}:00` : `${label} ${weekday}`,
      weekday,
      startMs: bucket?.startMs ?? at.getTime(),
      endMs: bucket?.endMs ?? next,
      foregroundMs: bucket?.browserForegroundMs ?? 0,
      attributedMs: bucket?.attributedMs ?? 0,
      current: kind === "day" ? anchor === today && i === hour : key === today,
      future: kind === "day" ? anchor > today || (anchor === today && i > hour) : key > today,
    };
  });
}

/** 本周期去过的网站，时长从长到短。 */
export function buildSites(summary: WebsiteRangeSummary, slots: Slot[]): Site[] {
  const index = new Map(slots.map((slot, i) => [slot.key, i]));
  const sites = new Map<string, Site>(summary.domains.map((d) => [d.domain, {
    domain: d.domain,
    values: new Array<number>(slots.length).fill(0),
    totalMs: d.durationMs,
    lastVisitedAt: d.lastVisitedAt,
  }]));
  for (const bucket of summary.trend) {
    const i = index.get(bucket.key);
    if (i === undefined) continue;
    for (const slice of bucket.byDomain) {
      const site = sites.get(slice.domain);
      if (site) site.values[i] = slice.durationMs;
    }
  }
  return [...sites.values()]
    .filter((site) => site.totalMs > 0)
    .sort((a, b) => b.totalMs - a.totalMs || a.domain.localeCompare(b.domain));
}

/** 某一格里从长到短的网站。 */
export function sitesInSlot(sites: Site[], slot: number): Site[] {
  return sites.filter((site) => site.values[slot] > 0).sort((a, b) => b.values[slot] - a.values[slot]);
}

export function peakOf(values: number[]): number {
  return values.indexOf(Math.max(...values));
}
