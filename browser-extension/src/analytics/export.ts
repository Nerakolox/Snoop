import { assertRange, retentionCutoff, splitId, validateSegments } from "../data-management/normalization";
import type { ExportPolicy, SiteDataExport } from "../data-management/types";
import { DATA_SCHEMA_VERSION } from "../shared/constants";
import type { ExportOptions, Filter } from "../shared/messages";
import type { DomainStats, SiteSegment } from "../shared/types";
import { aggregateByDomain, materializeVisibleSegments } from "./queries";

type Summary = Omit<SiteDataExport, "format" | "segments"> & {
  format: "snoop-browser-site-summary";
  domains: DomainStats[];
};

/** Only the detail format can be restored. Settings are not part of either format. */
export function createExportPayload(
  segments: readonly SiteSegment[],
  { range, domain, summary = false }: Filter & { summary?: boolean } = {},
  { now = Date.now(), exportedAt = now, retentionDays = null, usedIds }: ExportPolicy = {},
): SiteDataExport | Summary {
  if (typeof summary !== "boolean") throw new TypeError("导出选项无效。");
  if (range !== undefined) assertRange(range);
  const cutoff = retentionCutoff(retentionDays, now);
  const rows = validateSegments(segments, exportedAt).filter(row => row.endedAt > cutoff);
  if (rows.length) {
    // Only the first non-expired row can straddle the cutoff. Independent date
    // exports of adjacent halves must not reuse the same primary key on restore.
    const leftCut = Math.max(cutoff, range?.from ?? 0);
    if (!summary && leftCut > 0) {
      const crossing = rows.find(row => row.startedAt < leftCut && row.endedAt > leftCut);
      if (crossing) crossing.id = splitId(segments, leftCut, usedIds);
    }
    rows[0].startedAt = Math.max(cutoff, rows[0].startedAt);
  }
  const query = { from: range?.from, to: range?.to, domain };
  const meta = { version: DATA_SCHEMA_VERSION, exportedAt } as const;
  return summary
    ? { ...meta, format: "snoop-browser-site-summary", domains: aggregateByDomain(rows, query) }
    : { ...meta, format: "snoop-browser-site-data", segments: materializeVisibleSegments(rows, query) };
}

export function exportToJson(...args: Parameters<typeof createExportPayload>): string {
  return JSON.stringify(createExportPayload(...args));
}

export function exportToCsv(...args: Parameters<typeof createExportPayload>): string {
  const payload = createExportPayload(...args);
  // All text fields are validated DNS names or bounded, alphanumeric-leading IDs;
  // no arbitrary text, spreadsheet formulas, delimiters or newlines enter the CSV.
  if (payload.format === "snoop-browser-site-summary") {
    return ["domain,durationMs,segmentCount,share", ...payload.domains.map(row =>
      [row.domain, row.durationMs, row.segmentCount, row.share].join(","))].join("\r\n");
  }
  return ["id,domain,startedAt,endedAt,durationMs,createdAt", ...payload.segments.map(row =>
    [row.id, row.domain, row.startedAt, row.endedAt, row.endedAt - row.startedAt, row.createdAt].join(","))].join("\r\n");
}

/** Message-facing entry point. Only the caller supplies the clock and retention policy. */
export function exportData(segments: readonly SiteSegment[], options: ExportOptions, policy?: ExportPolicy): string {
  if (typeof options.summary !== "boolean") throw new TypeError("请选择导出明细或汇总。");
  if (options.format === "json") return exportToJson(segments, options, policy);
  if (options.format === "csv") return exportToCsv(segments, options, policy);
  throw new TypeError("导出格式必须是 JSON 或 CSV。");
}
