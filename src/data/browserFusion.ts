import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { RangeKind } from "../store/context";

export type BrowserFamily = "chrome" | "edge";

export interface BrowserAppOption {
  bundleId: string;
  appName: string;
}

export interface BrowserSourceStatus {
  sourceId: string;
  origin: string;
  connected: boolean;
  bindingActive: boolean;
  domain: string | null;
  startedAt: number | null;
  recordCount: number;
  lastSyncAt: number | null;
  conflictMs: number;
  rulesVersion: number;
  rulesAckedThrough: number;
  detectedBundleId: string | null;
  detectedFamily: BrowserFamily | null;
  manualBundleId: string | null;
  label: string | null;
}

export interface BrowserSyncStatus {
  listening: boolean;
  ignoredDomains: string[];
  browserApps: BrowserAppOption[];
  pending: { connectionId: string; code: string }[];
  sources: BrowserSourceStatus[];
}

export interface ClearBrowserRangeResult {
  deletedRecords: number;
  trimmedRecords: number;
}

export interface BrowserFusionAvailability {
  enabled: boolean;
  hasSources: boolean;
  hasRecords: boolean;
}

export interface WebsiteBrowserSummary {
  bundleId: string;
  appName: string;
  family: BrowserFamily | null;
  foregroundMs: number;
  attributedMs: number;
  unattributedMs: number;
}

export interface WebsiteSourceOption {
  sourceId: string;
  label: string | null;
  browserBundleId: string | null;
  family: BrowserFamily | null;
  recordCount: number;
}

export interface WebsiteDomainSummary {
  domain: string;
  durationMs: number;
  shareOfAttributed: number;
  shareOfBrowser: number;
  segmentCount: number;
  browsers: string[];
  lastVisitedAt: number;
}

export interface WebsiteDwellSummary {
  glanceMs: number;
  glanceCount: number;
  sitMs: number;
  sitCount: number;
  deepMs: number;
  deepCount: number;
}

export interface WebsiteTrendDomainSlice {
  domain: string;
  durationMs: number;
}

export interface WebsiteTrendBucket {
  key: string;
  label: string;
  startMs: number;
  endMs: number;
  browserForegroundMs: number;
  attributedMs: number;
  unattributedMs: number;
  byDomain: WebsiteTrendDomainSlice[];
}

export interface WebsiteFusedSegment {
  domain: string;
  appBundleId: string;
  appName: string;
  sourceId: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
}

export type DwellTier = "glance" | "sit" | "deep";

export interface WebsiteVisitFilter {
  browserBundleId: string | null;
  sourceId: string | null;
  domain: string | null;
  tier: DwellTier | null;
}

/** 一页停留记录，最近的在前。只有 total 和 visits 受 tier 影响。 */
export interface WebsiteVisits {
  total: number;
  dwell: WebsiteDwellSummary;
  longest: WebsiteFusedSegment | null;
  mostFrequent: { domain: string; count: number } | null;
  visits: WebsiteFusedSegment[];
}

export interface WebsiteRangeSummary {
  startMs: number;
  endMs: number;
  kind: RangeKind;
  browserForegroundMs: number;
  attributedMs: number;
  unattributedMs: number;
  uniqueDomains: number;
  segmentCount: number;
  dwell: WebsiteDwellSummary;
  browsers: WebsiteBrowserSummary[];
  sources: WebsiteSourceOption[];
  domains: WebsiteDomainSummary[];
  trend: WebsiteTrendBucket[];
}

export interface WebsiteTimelineBlock {
  startedAt: number;
  endedAt: number;
  durationMs: number;
  sourceId: string;
}

export interface WebsiteTimelineDomain {
  domain: string;
  durationMs: number;
  blocks: WebsiteTimelineBlock[];
}

export interface WebsiteTimelineGapBlock {
  startedAt: number;
  endedAt: number;
  durationMs: number;
}

export interface BrowserWebsiteLane {
  appBundleId: string;
  appName: string;
  browserForegroundMs: number;
  attributedMs: number;
  unattributedMs: number;
  domains: WebsiteTimelineDomain[];
  unattributedBlocks: WebsiteTimelineGapBlock[];
}

export interface WebsiteTimelineData {
  lanes: BrowserWebsiteLane[];
}

export interface WebsiteReportBrowser {
  bundleId: string;
  appName: string;
  foregroundMs: number;
  attributedMs: number;
  unattributedMs: number;
}

export interface WebsiteReportDomain {
  domain: string;
  durationMs: number;
  shareOfAttributed: number;
  shareOfBrowser: number;
  segmentCount: number;
}

export interface WebsiteReportSnapshot {
  reportDate: string;
  reportType: RangeKind;
  generatedAtMs: number;
  browserForegroundMs: number;
  attributedMs: number;
  unattributedMs: number;
  uniqueDomains: number;
  browsers: WebsiteReportBrowser[];
  topDomains: WebsiteReportDomain[];
}

const listeners = new Set<() => void>();

export function notifyBrowserDataChanged(): void {
  resetSiteIconCache();
  for (const listener of listeners) listener();
}

export function subscribeBrowserDataChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ── Pure-local Site Favicon Cache (browser.db `site_icons`) ──────────────────
const SITE_ICON_MISS_TTL_MS = 30_000;
const SITE_ICON_BATCH_CAP = 200;

export const siteIconCache = new Map<string, string | null>();
const siteIconMissedAt = new Map<string, number>();
const siteIconListeners = new Set<() => void>();
let siteIconVersion = 0;

let pendingBatchDomains = new Set<string>();
let pendingBatchPromise: Promise<void> | null = null;
const inflightDomains = new Map<string, Promise<void>>();

function subscribeSiteIcons(listener: () => void): () => void {
  siteIconListeners.add(listener);
  return () => {
    siteIconListeners.delete(listener);
  };
}

function getSiteIconVersion(): number {
  return siteIconVersion;
}

function emitSiteIconChange(): void {
  siteIconVersion += 1;
  for (const listener of siteIconListeners) listener();
}

export function resetSiteIconCache(): void {
  siteIconCache.clear();
  siteIconMissedAt.clear();
  inflightDomains.clear();
  pendingBatchDomains.clear();
  pendingBatchPromise = null;
  emitSiteIconChange();
}

/** undefined means not yet fetched (or expired miss); null means confirmed absent; string is data URL. */
export function getCachedSiteIcon(domain: string): string | null | undefined {
  const key = domain.trim();
  if (!key) return null;
  const cached = siteIconCache.get(key);
  if (cached === undefined) return undefined;
  if (cached === null) {
    const missedAt = siteIconMissedAt.get(key) ?? 0;
    if (Date.now() - missedAt >= SITE_ICON_MISS_TTL_MS) {
      return undefined;
    }
  }
  return cached;
}

export function fetchSiteIcons(domains: string[]): Promise<Record<string, string>> {
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const raw of domains) {
    const domain = raw.trim();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    clean.push(domain);
    if (clean.length >= SITE_ICON_BATCH_CAP) break;
  }
  if (!clean.length) return Promise.resolve({});
  return invoke<Record<string, string>>("browser_site_icons", { domains: clean }).catch(() => ({}));
}

function flushSiteIconBatch(): Promise<void> {
  if (pendingBatchPromise) return pendingBatchPromise;
  const batchPromise = Promise.resolve().then(async () => {
    pendingBatchPromise = null;
    const domains = [...pendingBatchDomains];
    pendingBatchDomains = new Set<string>();
    if (!domains.length) return;

    const requestedVersion = siteIconVersion;
    let changed = false;
    for (let i = 0; i < domains.length; i += SITE_ICON_BATCH_CAP) {
      const slice = domains.slice(i, i + SITE_ICON_BATCH_CAP);
      const fetched = await fetchSiteIcons(slice);
      if (requestedVersion !== siteIconVersion) return;
      const now = Date.now();
      for (const domain of slice) {
        const prev = siteIconCache.get(domain);
        const next = fetched[domain] ?? null;
        siteIconCache.set(domain, next);
        if (next === null) {
          siteIconMissedAt.set(domain, now);
        } else {
          siteIconMissedAt.delete(domain);
        }
        if (prev !== next) changed = true;
      }
    }
    if (changed) emitSiteIconChange();
  }).finally(() => {
    for (const [domain, promise] of inflightDomains) {
      if (promise === batchPromise) inflightDomains.delete(domain);
    }
  });
  pendingBatchPromise = batchPromise;
  return batchPromise;
}

export async function loadSiteIcons(domains: readonly string[]): Promise<Record<string, string>> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of domains) {
    const domain = raw.trim();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    unique.push(domain);
  }
  if (!unique.length) return {};

  const waits = new Set<Promise<void>>();
  for (const domain of unique) {
    if (getCachedSiteIcon(domain) !== undefined) continue;
    const existing = inflightDomains.get(domain);
    if (existing) {
      waits.add(existing);
      continue;
    }
    pendingBatchDomains.add(domain);
    const promise = flushSiteIconBatch();
    inflightDomains.set(domain, promise);
    waits.add(promise);
  }

  if (waits.size > 0) {
    await Promise.all(waits);
  }

  const out: Record<string, string> = {};
  for (const domain of unique) {
    const hit = siteIconCache.get(domain);
    if (hit) out[domain] = hit;
  }
  return out;
}

export function useSiteIcons(domains: readonly string[]): Record<string, string> {
  const version = useSyncExternalStore(subscribeSiteIcons, getSiteIconVersion);
  const domainsKey = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of domains) {
      const domain = raw.trim();
      if (!domain || seen.has(domain)) continue;
      seen.add(domain);
      list.push(domain);
    }
    list.sort();
    return list.join("\0");
  }, [domains]);

  useEffect(() => {
    if (!domainsKey) return;
    void loadSiteIcons(domainsKey.split("\0"));
  }, [domainsKey, version]);

  return useMemo(() => {
    void version;
    const out: Record<string, string> = {};
    if (!domainsKey) return out;
    for (const domain of domainsKey.split("\0")) {
      const hit = siteIconCache.get(domain);
      if (hit) out[domain] = hit;
    }
    return out;
  }, [domainsKey, version]);
}

export function fetchBrowserSyncStatus(): Promise<BrowserSyncStatus | null> {
  return invoke<BrowserSyncStatus | null>("browser_sync_status");
}

export async function decideBrowserSync(connectionId: string, approved: boolean): Promise<void> {
  await invoke("browser_sync_decide", { connectionId, approved });
  notifyBrowserDataChanged();
}

export async function clearBrowserSync(sourceId: string | null): Promise<void> {
  await invoke("browser_sync_clear", { sourceId });
  notifyBrowserDataChanged();
}

export async function revokeBrowserSync(sourceId: string): Promise<void> {
  await invoke("browser_sync_revoke", { sourceId });
  notifyBrowserDataChanged();
}

export async function updateBrowserSource(
  sourceId: string,
  patch: { label?: string | null; manualBundleId?: string | null }
): Promise<void> {
  await invoke("browser_sync_update_source", {
    sourceId,
    ...(patch.label !== undefined ? { label: patch.label } : {}),
    ...(patch.manualBundleId !== undefined ? { manualBundleId: patch.manualBundleId } : {}),
  });
  notifyBrowserDataChanged();
}

export async function setBrowserIgnoredDomains(domains: string[]): Promise<string[]> {
  const result = await invoke<string[]>("browser_sync_set_ignored_domains", { domains });
  notifyBrowserDataChanged();
  return result;
}

export async function clearBrowserRange(
  startMs: number,
  endMs: number,
  sourceId?: string | null
): Promise<ClearBrowserRangeResult> {
  const result = await invoke<ClearBrowserRangeResult>("browser_sync_clear_range", {
    startMs,
    endMs,
    sourceId: sourceId ?? null,
  });
  notifyBrowserDataChanged();
  return result;
}

export function exportBrowserWebsites(
  format: "json" | "csv",
  startMs?: number | null,
  endMs?: number | null,
  sourceId?: string | null
): Promise<string | null> {
  return invoke<string | null>("browser_sync_export", {
    format,
    startMs: startMs ?? null,
    endMs: endMs ?? null,
    sourceId: sourceId ?? null,
  });
}

// 引导复用页面和侧栏已发出的查询，不额外轮询。未收到首个结果时不能假定用户还没配对。
const statusListeners = new Set<() => void>();
let fusionStatus: BrowserFusionAvailability | null = null;
let latestStatusRequest = 0;

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

export function useBrowserFusionStatus(): BrowserFusionAvailability | null {
  return useSyncExternalStore(subscribeStatus, () => fusionStatus);
}

export async function fetchBrowserFusionAvailability(): Promise<BrowserFusionAvailability> {
  const request = ++latestStatusRequest;
  const next = await invoke<BrowserFusionAvailability>("browser_fusion_availability").catch(() => ({
    enabled: false,
    hasSources: false,
    hasRecords: false,
  }));
  if (request === latestStatusRequest && (next.enabled !== fusionStatus?.enabled ||
      next.hasSources !== fusionStatus.hasSources || next.hasRecords !== fusionStatus.hasRecords)) {
    fusionStatus = next;
    for (const listener of statusListeners) listener();
  }
  return next;
}

// 侧栏和概览共用一次查询。enabled 只表示桌面服务就绪，配对后才有来源。
const availabilityListeners = new Set<() => void>();
let fusionAvailable = false;
let stopWatchingAvailability: (() => void) | undefined;

function watchAvailability() {
  let disposed = false;
  let revision = 0;
  async function refresh() {
    if (disposed) return;
    const request = ++revision;
    const { hasSources, hasRecords } = await fetchBrowserFusionAvailability();
    if (disposed || request !== revision) return;
    const next = hasSources || hasRecords;
    if (next === fusionAvailable) return;
    fusionAvailable = next;
    for (const listener of availabilityListeners) listener();
  }

  // 先订阅再读取，避免漏掉启动时在主库之后才就绪的网站库。
  const unlisten = listen("browser-sources-changed", refresh);
  void unlisten.then(refresh, refresh);
  const offData = subscribeBrowserDataChanged(refresh);
  const onResume = () => {
    if (!document.hidden) void refresh();
  };
  window.addEventListener("focus", onResume);
  document.addEventListener("visibilitychange", onResume);
  return () => {
    disposed = true;
    unlisten.then(off => off()).catch(() => {});
    offData();
    window.removeEventListener("focus", onResume);
    document.removeEventListener("visibilitychange", onResume);
  };
}

function subscribeAvailability(listener: () => void) {
  availabilityListeners.add(listener);
  stopWatchingAvailability ??= watchAvailability();
  return () => {
    availabilityListeners.delete(listener);
    if (availabilityListeners.size === 0) {
      stopWatchingAvailability?.();
      stopWatchingAvailability = undefined;
    }
  };
}

export function useBrowserFusionAvailability(): boolean {
  return useSyncExternalStore(subscribeAvailability, () => fusionAvailable);
}

export function fetchWebsiteRangeSummary(params: {
  startMs: number;
  endMs: number;
  kind: RangeKind;
  browserBundleId?: string | null;
  sourceId?: string | null;
}): Promise<WebsiteRangeSummary> {
  return invoke<WebsiteRangeSummary>("browser_fusion_summary", {
    startMs: params.startMs,
    endMs: params.endMs,
    kind: params.kind,
    browserBundleId: params.browserBundleId ?? null,
    sourceId: params.sourceId ?? null,
  });
}

export function fetchWebsiteVisits(
  startMs: number,
  endMs: number,
  filter: WebsiteVisitFilter,
  offset: number,
  limit: number
): Promise<WebsiteVisits> {
  return invoke<WebsiteVisits>("browser_fusion_visits", { startMs, endMs, filter, offset, limit });
}

export function fetchWebsiteTimeline(startMs: number, endMs: number): Promise<WebsiteTimelineData> {
  return invoke<WebsiteTimelineData>("browser_fusion_timeline", { startMs, endMs });
}

export function fetchReportWebsites(
  reportDate: string,
  reportType: "day" | "week" | "month" | "year"
): Promise<WebsiteReportSnapshot | null> {
  return invoke<WebsiteReportSnapshot | null>("get_report_websites", {
    reportDate,
    reportType,
  }).catch(() => null);
}
