import { normalizeSiteFromUrl } from "../core/domain";
import { DATA_SCHEMA_VERSION } from "../shared/constants";
import type { SiteSegment, StatsRange } from "../shared/types";

export function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

export function assertRange(range: Partial<StatsRange>): asserts range is StatsRange {
  if (!isTimestamp(range.from) || !isTimestamp(range.to) || range.to <= range.from) {
    throw new RangeError("日期范围无效，结束时间必须晚于开始时间。");
  }
}

/** Do not let URL parsing silently turn a path, port, username or subdomain into a history key. */
export function requireDomain(value: unknown): string {
  if (typeof value === "string" && /^[\p{L}\p{N}\p{M}.-]+$/u.test(value) && !value.endsWith(".")) {
    const site = normalizeSiteFromUrl(`https://${value}`);
    if (site && site.host === site.domain) return site.domain;
  }
  throw new TypeError("请提供有效的可注册域名。");
}

export function hasFields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const fields = ["id", "domain", "startedAt", "endedAt", "incognito", "schemaVersion", "createdAt"];

/** Strict in both directions: no extra fields or private sessions, no future observations. */
export function validateSegments(rows: readonly unknown[], exportedAt: number): SiteSegment[] {
  const byId = new Map<string, SiteSegment>();
  const domains = new Map<string, string>();
  for (const row of rows) {
    if (!hasFields(row, fields) || row.schemaVersion !== DATA_SCHEMA_VERSION || row.incognito !== false ||
        typeof row.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(row.id) ||
        typeof row.domain !== "string" || !isTimestamp(row.startedAt) || !isTimestamp(row.endedAt) ||
        !isTimestamp(row.createdAt) || row.startedAt >= row.endedAt || row.endedAt > row.createdAt ||
        row.createdAt > exportedAt) {
      throw new TypeError("网站记录的格式或时间无效。");
    }
    const domain = domains.get(row.domain) ?? requireDomain(row.domain);
    domains.set(row.domain, domain);
    const previous = byId.get(row.id);
    if (previous && (previous.domain !== domain || previous.startedAt !== row.startedAt ||
        previous.endedAt !== row.endedAt || previous.createdAt !== row.createdAt)) {
      throw new TypeError("同一片段 ID 对应多条不同的网站记录。");
    }
    byId.set(row.id, {
      id: row.id, domain, startedAt: row.startedAt, endedAt: row.endedAt, createdAt: row.createdAt,
      schemaVersion: DATA_SCHEMA_VERSION, incognito: false,
    });
  }

  // Sorting once makes duplicate and overlap checks linear, including nested intervals.
  const sorted = [...byId.values()].sort((a, b) => a.startedAt - b.startedAt);
  return sorted.filter((row, index) => {
    const previous = sorted[index - 1];
    if (!previous || previous.endedAt <= row.startedAt) return true;
    if (sameObservation(previous, row)) return false;
    throw new TypeError("网站记录的时间区间重叠。");
  });
}

export function sameObservation(a: SiteSegment, b: SiteSegment): boolean {
  return a.startedAt === b.startedAt && a.endedAt === b.endedAt && a.domain === b.domain;
}

/** A foreground timeline has at most one row spanning a given cut. */
export function splitId(segments: readonly SiteSegment[], at: number, usedIds?: ReadonlySet<string>): string {
  const ids = new Set(segments.map(row => row.id));
  let suffix = 0;
  while (ids.has(`split:${at}:${suffix}`) || usedIds?.has(`split:${at}:${suffix}`)) suffix++;
  return `split:${at}:${suffix}`;
}

/** Rolling 24-hour days. null disables expiry; zero must never silently wipe the database. */
export function retentionCutoff(days: number | null | undefined, now: number): number {
  if (!isTimestamp(now)) throw new RangeError("当前时间无效。");
  if (days === null || days === undefined) return 0;
  if (!Number.isSafeInteger(days) || days < 1 || days > 36_500) {
    throw new RangeError("保留期限应为 1 至 36500 天，或不设期限。");
  }
  return Math.max(0, now - days * 86_400_000);
}
