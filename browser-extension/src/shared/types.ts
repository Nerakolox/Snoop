import type { DATA_SCHEMA_VERSION } from "./constants";

export type DataSchemaVersion = typeof DATA_SCHEMA_VERSION;

export interface SiteSegment {
  id: string;
  domain: string;
  startedAt: number;
  endedAt: number;
  incognito: boolean;
  schemaVersion: DataSchemaVersion;
  createdAt: number;
}

export interface ActiveSession {
  domain: string;
  startedAt: number;
  lastObservedAt: number;
  incognito: boolean;
  windowId: number;
  tabId: number;
}

export interface RuntimeRecord {
  key: string;
  activeSession: ActiveSession | null;
}

export interface ExtensionSettings {
  onboarded: boolean;
  paused: boolean;
  trackIncognito: boolean;
  ignoredDomains: string[];
  retentionDays: number | null;
  timeZone: "local" | "UTC";
}

export interface ActivityContext {
  host?: string;
  domain: string;
  incognito: boolean;
  windowId: number;
  tabId: number;
}

export interface CurrentActivity {
  context: Pick<ActivityContext, "domain" | "host"> | null;
  session: Pick<ActiveSession, "domain" | "startedAt"> | null;
  observedAt: number;
}

export interface DomainStats {
  domain: string;
  durationMs: number;
  segmentCount: number;
  share: number;
}

export interface TimelineItem {
  id: string;
  domain: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  incognito: boolean;
}

export interface StatsRange {
  from: number;
  to: number;
}

export interface ExtensionStatus {
  version: string;
  now: number;
  settings: ExtensionSettings;
  current: CurrentActivity;
  desktop?: { phase: import('../sync/api').SyncPhase; paused: boolean; ignoredDomains: string[] };
}
