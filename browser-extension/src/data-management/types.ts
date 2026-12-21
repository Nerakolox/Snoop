import type { DataSchemaVersion, ExtensionSettings, SiteSegment, StatsRange } from "../shared/types";

/** Millisecond [from, to) boundaries. Omit both to query all history. */
export interface AnalyticsQuery extends Partial<StatsRange> {
  domain?: string;
  timeZone?: ExtensionSettings["timeZone"];
  pausedIntervals?: readonly StatsRange[];
  /** Explicit view filter only. Current collection rules never rewrite history. */
  ignoredDomains?: readonly string[];
}

export interface HistoryOptions {
  /** Trusted clock, not a timestamp supplied by the backup. */
  now?: number;
  retentionDays?: number | null;
}

export interface ExportPolicy extends HistoryOptions {
  /** A local clock rollback can put the backup timestamp ahead of the retention clock. */
  exportedAt?: number;
  /** Additional existing segment IDs (e.g. outside a queried range) that split IDs must avoid. */
  usedIds?: ReadonlySet<string>;
}

export interface SiteDataExport {
  format: "snoop-browser-site-data";
  version: DataSchemaVersion;
  exportedAt: number;
  segments: SiteSegment[];
}
