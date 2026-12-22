import type { DomainStats, ExtensionSettings, ExtensionStatus, StatsRange, TimelineItem } from './types';

export interface Filter {
  range?: StatsRange;
  domain?: string;
}
export interface DeleteOptions extends Filter {
  all?: boolean;
  reset?: boolean;
}
export interface ExportOptions extends Filter {
  format: 'json' | 'csv';
  summary: boolean;
}
export interface FaviconRefresh {
  total: number;
  done: number;
  updated: number;
  unavailable: number;
}
export type ExtensionMessage =
  | import('../sync/api').SyncMessage
  | { type: 'get_status' }
  | { type: 'refresh_favicons' }
  | { type: 'set_paused'; paused: boolean }
  | { type: 'set_retention'; days: number | null }
  | { type: 'set_time_zone'; timeZone: ExtensionSettings['timeZone'] }
  | { type: 'ignore_domain'; domain: string }
  | { type: 'remove_ignored_domain'; domain: string }
  | { type: 'get_site_stats'; range: StatsRange }
  | { type: 'get_timeline'; range: StatsRange; domain?: string }
  | { type: 'export_data'; options: ExportOptions }
  | { type: 'import_data'; payload: unknown }
  | { type: 'delete_data'; options: DeleteOptions };

export interface MessageDataByType {
  sync_connect: import('../sync/api').SyncStatus;
  sync_status: import('../sync/api').SyncStatus;
  sync_disconnect: import('../sync/api').SyncStatus;
  sync_preview: import('../sync/storage').HistoryPreview;
  sync_authorize: import('../sync/api').SyncStatus;
  sync_history: import('../sync/api').SyncStatus;
  sync_skip: import('../sync/api').SyncStatus;
  get_status: ExtensionStatus;
  refresh_favicons: FaviconRefresh;
  set_paused: ExtensionSettings;
  set_retention: ExtensionSettings;
  set_time_zone: ExtensionSettings;
  ignore_domain: ExtensionSettings;
  remove_ignored_domain: ExtensionSettings;
  get_site_stats: DomainStats[];
  get_timeline: TimelineItem[];
  export_data: string;
  import_data: { imported: number; skipped: number };
  delete_data: number;
}
export type MessageResponse<T> = { ok: true; data: T } | { ok: false; error: string };
