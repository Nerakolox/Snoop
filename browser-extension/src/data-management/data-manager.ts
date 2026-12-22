import { DATA_SCHEMA_VERSION } from "../shared/constants";
import type { SiteSegment } from "../shared/types";
import type { DeleteOptions } from "../shared/messages";
import type { HistoryOptions } from "./types";
import {
  assertRange, hasFields, isTimestamp, requireDomain, retentionCutoff, sameObservation, splitId, validateSegments,
} from "./normalization";

/** Return only rows to insert. Compare against the caller's transaction snapshot; never replace local data. */
export function prepareImport(
  input: unknown,
  existing: readonly SiteSegment[] = [],
  { now = Date.now(), retentionDays }: HistoryOptions = {},
) {
  const payload: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (!hasFields(payload, ["format", "version", "exportedAt", "segments"]) ||
      payload.format !== "snoop-browser-site-data" || payload.version !== DATA_SCHEMA_VERSION ||
      !isTimestamp(payload.exportedAt) || payload.exportedAt > now || !Array.isArray(payload.segments)) {
    throw new TypeError("请使用有效的 Snoop 网站明细备份。");
  }
  const cutoff = retentionCutoff(retentionDays, now);
  const incoming = validateSegments(payload.segments, payload.exportedAt);
  const local = [...existing].sort((a, b) => a.startedAt - b.startedAt);
  const ids = new Map(local.map(row => [row.id, row]));
  const usedIds = cutoff > 0 ? new Set([...ids.keys(), ...incoming.map(row => row.id)]) : undefined;
  const segments: SiteSegment[] = [];
  let skippedDuplicates = payload.segments.length - incoming.length;
  let skippedConflicts = 0;
  let skippedExpired = 0;
  let cursor = 0;
  for (const row of incoming) {
    if (row.endedAt <= cutoff) {
      skippedExpired++;
      continue;
    }
    if (row.startedAt < cutoff) {
      row.id = splitId(local, cutoff, usedIds);
      usedIds!.add(row.id);
      row.startedAt = cutoff;
    }
    while (cursor < local.length && local[cursor].endedAt <= row.startedAt) cursor++;
    const neighbor = local[cursor];
    const conflict = ids.get(row.id) ?? (neighbor?.startedAt < row.endedAt ? neighbor : undefined);
    if (!conflict) segments.push(row);
    else if (sameObservation(conflict, row)) skippedDuplicates++;
    else skippedConflicts++;
  }
  return {
    segments, imported: segments.length, skipped: payload.segments.length - segments.length,
    skippedDuplicates, skippedConflicts, skippedExpired,
  };
}

/** Pass the pair to one applyChanges(remove, insert) transaction. Unaffected rows are omitted. */
export function prepareDeletion(segments: readonly SiteSegment[], filter: DeleteOptions) {
  const { range, all = false, reset = false } = filter;
  const scoped = range !== undefined || filter.domain !== undefined;
  if (typeof all !== "boolean" || typeof reset !== "boolean" || all === scoped || (reset && !all)) {
    throw new TypeError("请指定日期范围、域名，或明确选择清空全部记录。");
  }
  const domain = filter.domain === undefined ? undefined : requireDomain(filter.domain);
  if (range !== undefined) assertRange(range);
  const remove: string[] = [];
  const insert: SiteSegment[] = [];
  const usedIds = new Set(segments.map(row => row.id));
  for (const row of segments) {
    if (domain && row.domain !== domain) continue;
    if (range && (row.endedAt <= range.from || row.startedAt >= range.to)) continue;
    remove.push(row.id);
    if (!range) continue;
    if (row.startedAt < range.from) insert.push({ ...row, endedAt: range.from });
    if (row.endedAt > range.to) {
      const id = splitId(segments, range.to, usedIds);
      usedIds.add(id);
      insert.push({ ...row, id, startedAt: range.to });
    }
  }
  return { remove, insert };
}

export function prepareRetention(segments: readonly SiteSegment[], { now = Date.now(), retentionDays }: HistoryOptions) {
  const cutoff = retentionCutoff(retentionDays, now);
  return cutoff ? prepareDeletion(segments, { range: { from: 0, to: cutoff } }) : { remove: [], insert: [] };
}
