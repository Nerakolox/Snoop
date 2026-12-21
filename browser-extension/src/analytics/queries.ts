import { domainMatchesIgnored } from "../core/domain";
import { assertRange, requireDomain } from "../data-management/normalization";
import type { AnalyticsQuery } from "../data-management/types";
import type { DomainStats, SiteSegment, TimelineItem } from "../shared/types";

/** Project settled history into a view. No settings or filter changes are persisted. */
export function materializeVisibleSegments(
  segments: readonly SiteSegment[],
  query: AnalyticsQuery = {},
): SiteSegment[] {
  if (query.from !== undefined || query.to !== undefined) assertRange(query);
  const domain = query.domain === undefined ? undefined : requireDomain(query.domain);
  const pauses = [...(query.pausedIntervals ?? [])].sort((a, b) => a.from - b.from);
  for (const pause of pauses) assertRange(pause);
  const visible: SiteSegment[] = [];
  let pauseIndex = 0;
  let cursor = query.from ?? 0;
  for (const row of [...segments].sort((a, b) => a.startedAt - b.startedAt)) {
    if (row.incognito || (domain && domain !== row.domain) ||
        (query.ignoredDomains && domainMatchesIgnored(row.domain, query.ignoredDomains))) continue;
    const end = Math.min(query.to ?? row.endedAt, row.endedAt);
    cursor = Math.max(cursor, row.startedAt);
    if (cursor >= end) continue;
    // One profile has one foreground site. Consume overlapping pauses only once.
    while (pauseIndex < pauses.length && pauses[pauseIndex].from < end) {
      const pause = pauses[pauseIndex];
      if (pause.from > cursor) visible.push({ ...row, startedAt: cursor, endedAt: pause.from });
      cursor = Math.max(cursor, pause.to);
      pauseIndex++;
    }
    if (cursor < end) visible.push({ ...row, startedAt: cursor, endedAt: end });
    cursor = Math.max(cursor, end);
  }
  return visible;
}

export function queryTimeline(segments: readonly SiteSegment[], query: AnalyticsQuery = {}): TimelineItem[] {
  return materializeVisibleSegments(segments, query).map(({ id, domain, startedAt, endedAt, incognito }) => ({
    id, domain, startedAt, endedAt, incognito, durationMs: endedAt - startedAt,
  }));
}

type Totals = Pick<DomainStats, "durationMs" | "segmentCount" | "share">;

function add(buckets: Map<string, Totals>, key: string, durationMs: number) {
  const bucket = buckets.get(key) ?? { durationMs: 0, segmentCount: 0, share: 0 };
  bucket.durationMs += durationMs;
  bucket.segmentCount++;
  buckets.set(key, bucket);
}

function withShares(buckets: Map<string, Totals>) {
  const total = [...buckets.values()].reduce((sum, row) => sum + row.durationMs, 0);
  for (const row of buckets.values()) row.share = row.durationMs / total;
  return [...buckets];
}

export function aggregateByDomain(segments: readonly SiteSegment[], query: AnalyticsQuery = {}): DomainStats[] {
  const buckets = new Map<string, Totals>();
  for (const row of materializeVisibleSegments(segments, query)) {
    add(buckets, row.domain, row.endedAt - row.startedAt);
  }
  return withShares(buckets).map(([domain, totals]) => ({ domain, ...totals }))
    .sort((a, b) => b.durationMs - a.durationMs || a.domain.localeCompare(b.domain));
}

export function aggregateByDate(segments: readonly SiteSegment[], query: AnalyticsQuery = {}) {
  const buckets = new Map<string, Totals>();
  const utc = query.timeZone === "UTC";
  for (const row of materializeVisibleSegments(segments, query)) {
    let start = row.startedAt;
    while (start < row.endedAt) {
      const date = new Date(start);
      const local = utc ? date : new Date(start - date.getTimezoneOffset() * 60_000);
      const key = local.toISOString().slice(0, 10);
      // Advance to the next calendar midnight, not 24 hours across a DST change.
      const midnight = utc ? date.setUTCHours(24, 0, 0, 0) : date.setHours(24, 0, 0, 0);
      const end = Math.min(midnight, row.endedAt);
      add(buckets, key, end - start);
      start = end;
    }
  }
  return withShares(buckets).map(([date, totals]) => ({ date, ...totals }));
}

export function totalDurationMs(segments: readonly SiteSegment[], query: AnalyticsQuery = {}): number {
  return materializeVisibleSegments(segments, query).reduce((sum, row) => sum + (row.endedAt - row.startedAt), 0);
}
