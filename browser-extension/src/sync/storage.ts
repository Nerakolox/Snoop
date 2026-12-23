import {
  ACTIVE_SESSION_KEY, DESKTOP_RULES_STORE, MAX_OBSERVATION_GAP_MS, OUTBOX_STORE,
  RUNTIME_STORE, SEGMENTS_STORE, SETTINGS_KEY, SETTINGS_STORE, SYNC_META_STORE,
} from "../shared/constants";
import type { ActiveSession, ExtensionSettings, RuntimeRecord, SiteSegment, StatsRange } from "../shared/types";
import type { DeleteOptions } from "../shared/messages";
import { assertRange, isTimestamp, retentionCutoff } from "../data-management/normalization";
import { normalizeDomainFromUrl, normalizeDomainInput, sortAndNormalizeIgnoredDomains } from "../core/domain";
import { requestResult, transactionWork, walkCursor } from "../core/idb";

export interface SyncBinding {
  desktopId: string;
  sourceId: string;
  streamId: string;
  token: string;
  installationId: string;
  profileInstanceId: string;
}

export interface DesktopRules {
  rulesVersion: number;
  paused: boolean;
  ignoredDomains: string[];
}

export type HistorySelection = "future" | "all" | StatsRange;
export interface HistoryPreview {
  count: number;
  skipped: number;
  from: number | null;
  to: number | null;
}

export type SyncItem =
  | { kind: "skip"; seq: number }
  | { kind: "fact"; seq: number; domain: string; startedAt: number; endedAt: number; importedAt?: number };

export interface ConnectionFailure {
  code: string;
  retryCount: number;
  failedSeq?: number;
}

export interface PendingConnectReload {
  at: number;
  windowId?: number;
  index?: number;
}

export interface SyncState {
  installationId: string;
  profileInstanceId: string;
  binding: SyncBinding | null;
  authorizedAt: number | null;
  nextSeq: number;
  sentThrough: number;
  ackedThrough: number;
  pendingCount: number;
  lastAckAt: number | null;
  interrupted: boolean;
  interruptedReason: "settlement" | "queue" | null;
  failure: ConnectionFailure | null;
  maintenance: boolean;
  rules: DesktopRules | null;
}

export type MaintenanceIntent =
  | { kind: "delete"; options: DeleteOptions; at: number }
  | { kind: "prune"; retentionDays: number; at: number };

type FactReference = {
  kind: "fact";
  streamId: string;
  seq: number;
  localSegmentId: string;
  from: number;
  to: number;
  rulesRevision: number | null;
  // When the user explicitly asked for this history. Only such facts may restore
  // time cleared on the desktop, and only if the request came after the clearing.
  importedAt?: number;
};

type OutboxRecord = FactReference | { kind: "skip"; streamId: string; seq: number };

type HistoryRange = StatsRange & { importedAt?: number };

interface SyncMeta extends Omit<SyncState, "maintenance" | "rules"> {
  key: "sync";
  maintenance: MaintenanceIntent | null;
  rulesRevision: number;
  activeRevision: number | null;
  activeSuppressed: boolean;
  activeHistory: { startedAt: number; ranges: HistoryRange[]; importedAt?: number } | null;
  pendingConnectReload?: PendingConnectReload | null;
}

// One record per domain with an acknowledged fact under the current binding.
// Separate from the metadata so that settling a session never rewrites the whole list.
interface SyncedDomain {
  key: string;
  ackedAt: number;
}

interface RulesRecord extends DesktopRules {
  streamId: string;
}

const META_KEY = "sync";
const DOMAIN_KEY_PREFIX = "domain:";
const SYNC_STORES = [SYNC_META_STORE, OUTBOX_STORE, DESKTOP_RULES_STORE, SETTINGS_STORE];
export const DEFAULT_SETTINGS: ExtensionSettings = {
  onboarded: false, paused: true, trackIncognito: false, ignoredDomains: [], retentionDays: null, timeZone: "local",
};

function newMeta(persistIds: boolean): SyncMeta {
  return {
    key: META_KEY, installationId: persistIds ? crypto.randomUUID() : "", profileInstanceId: persistIds ? crypto.randomUUID() : "",
    binding: null, authorizedAt: null, nextSeq: 1, sentThrough: 0, ackedThrough: 0, pendingCount: 0,
    lastAckAt: null, interrupted: false, interruptedReason: null, failure: null, maintenance: null, rulesRevision: 0,
    activeRevision: null, activeSuppressed: false, activeHistory: null,
  };
}

function saveMeta(tx: IDBTransaction, meta: SyncMeta): void {
  tx.objectStore(SYNC_META_STORE).put(meta);
}

async function readMeta(tx: IDBTransaction): Promise<SyncMeta> {
  const existing = await requestResult<SyncMeta | undefined>(tx.objectStore(SYNC_META_STORE).get(META_KEY));
  if (existing) return existing;
  const meta = newMeta(tx.mode === "readwrite");
  if (tx.mode === "readwrite") saveMeta(tx, meta);
  return meta;
}

async function readRules(tx: IDBTransaction, meta: SyncMeta): Promise<DesktopRules | null> {
  if (!meta.binding) return null;
  const record = await requestResult<RulesRecord | undefined>(tx.objectStore(DESKTOP_RULES_STORE).get(meta.binding.streamId));
  if (!record) return null;
  const { rulesVersion, paused, ignoredDomains } = record;
  return { rulesVersion, paused, ignoredDomains };
}

async function readSettings(tx: IDBTransaction): Promise<ExtensionSettings> {
  const record = await requestResult(tx.objectStore(SETTINGS_STORE).get(SETTINGS_KEY));
  return { ...DEFAULT_SETTINGS, ...record?.value, trackIncognito: false };
}

export function effectiveSettings(local: ExtensionSettings, desktop: DesktopRules | null): ExtensionSettings {
  return {
    ...local,
    paused: !local.onboarded || local.paused || (desktop?.paused ?? false),
    ignoredDomains: sortAndNormalizeIgnoredDomains([...local.ignoredDomains, ...(desktop?.ignoredDomains ?? [])]),
  };
}

function sameRules(a: Pick<DesktopRules, "paused" | "ignoredDomains">, b: Pick<DesktopRules, "paused" | "ignoredDomains">): boolean {
  return a.paused === b.paused && a.ignoredDomains.length === b.ignoredDomains.length &&
    a.ignoredDomains.every((rule, i) => rule === b.ignoredDomains[i]);
}

function normalizeRules(rules: DesktopRules): DesktopRules {
  if (!rules || !Number.isSafeInteger(rules.rulesVersion) || rules.rulesVersion < 0 ||
      typeof rules.paused !== "boolean" || !Array.isArray(rules.ignoredDomains) ||
      !rules.ignoredDomains.every(rule => typeof rule === "string" && normalizeDomainInput(rule) !== null)) {
    throw new TypeError("桌面采集规则无效");
  }
  return {
    rulesVersion: rules.rulesVersion, paused: rules.paused,
    ignoredDomains: sortAndNormalizeIgnoredDomains(rules.ignoredDomains),
  };
}

function updateRevision(meta: SyncMeta, previous: ExtensionSettings, next: ExtensionSettings): void {
  if (!sameRules(previous, next)) {
    if (meta.rulesRevision >= Number.MAX_SAFE_INTEGER) throw new RangeError("采集规则修订号已满");
    meta.rulesRevision++;
  }
}

function conservativeIgnore(domain: string, rules: readonly string[]): boolean {
  return rules.some(rule => normalizeDomainFromUrl(`https://${rule.replace(/^\*\./, "")}`) === domain);
}

function intersect(a: StatsRange, b: StatsRange): StatsRange | null {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  return to > from ? { from, to } : null;
}

function mergeRanges(items: StatsRange[]): StatsRange[] {
  const result: StatsRange[] = [];
  for (const item of items.sort((a, b) => a.from - b.from)) {
    const last = result.at(-1);
    if (last && item.from <= last.to) last.to = Math.max(last.to, item.to);
    else result.push({ ...item });
  }
  return result;
}

function activeImports(meta: SyncMeta, startedAt: number): HistoryRange[] {
  const history = meta.activeHistory;
  if (history?.startedAt !== startedAt) return [];
  // Older workers stored one timestamp for the entire selection. If they
  // combined several ranges, we cannot tell which one was confirmed last.
  if (history.importedAt !== undefined && history.ranges.length === 1) {
    return [{ ...history.ranges[0], importedAt: history.importedAt }];
  }
  return history.ranges;
}

// Keep the ranges sorted and disjoint. A new confirmation supersedes an
// earlier one only where they overlap, even when the session is still open.
function addImport(previous: HistoryRange[], range: StatsRange, importedAt: number): HistoryRange[] {
  const ranges: HistoryRange[] = [];
  for (const item of previous) {
    if (!intersect(item, range)) {
      ranges.push(item);
      continue;
    }
    if (item.from < range.from) ranges.push({ ...item, to: range.from });
    if (item.to > range.to) ranges.push({ ...item, from: range.to });
  }
  ranges.push({ ...range, importedAt });
  return ranges.sort((a, b) => a.from - b.from);
}

function appendFact(tx: IDBTransaction, meta: SyncMeta, localSegmentId: string, range: StatsRange,
  rulesRevision: number | null, importedAt?: number): void {
  if (!meta.binding || !Number.isSafeInteger(meta.nextSeq + 1)) throw new RangeError("同步序号已满");
  tx.objectStore(OUTBOX_STORE).add({
    kind: "fact", streamId: meta.binding.streamId, seq: meta.nextSeq++, localSegmentId,
    ...range, rulesRevision, ...(importedAt === undefined ? {} : { importedAt }),
  } satisfies FactReference);
  meta.pendingCount++;
}

function skipFact(tx: IDBTransaction, meta: SyncMeta, row: FactReference): void {
  tx.objectStore(OUTBOX_STORE).put({ kind: "skip", streamId: row.streamId, seq: row.seq } satisfies OutboxRecord);
  meta.pendingCount--;
}

async function invalidateIgnoredReferences(tx: IDBTransaction, meta: SyncMeta, settings: ExtensionSettings): Promise<void> {
  if (!meta.binding || !settings.ignoredDomains.length) return;
  await walkCursor(tx.objectStore(OUTBOX_STORE).openCursor(sequenceRange(meta)), async cursor => {
    const row: OutboxRecord = cursor.value;
    if (row.kind !== "fact" || row.rulesRevision === meta.rulesRevision) return;
    const local = await requestResult<SiteSegment | undefined>(tx.objectStore(SEGMENTS_STORE).get(row.localSegmentId));
    if (local && conservativeIgnore(local.domain, settings.ignoredDomains)) skipFact(tx, meta, row);
  });
  const active = await runtime(tx);
  if (active && conservativeIgnore(active.domain, settings.ignoredDomains)) {
    // A later relaxation must not upload an ambiguous session that crossed a
    // rule change. Fresh sessions are checked against their observed hostname.
    meta.activeSuppressed = true;
    meta.activeHistory = null;
  }
}

function sequenceRange(meta: SyncMeta, from = 1, to = Number.MAX_SAFE_INTEGER): IDBKeyRange {
  return IDBKeyRange.bound([meta.binding!.streamId, from], [meta.binding!.streamId, to]);
}

function syncedDomainRange(): IDBKeyRange {
  return IDBKeyRange.bound(DOMAIN_KEY_PREFIX, `${DOMAIN_KEY_PREFIX}\uffff`);
}

function requireStream(meta: SyncMeta, streamId: string): void {
  if (!meta.binding || meta.binding.streamId !== streamId) throw new Error("同步绑定已失效，请重新确认连接");
}

function validateTimestamp(at: number): void {
  if (!isTimestamp(at)) throw new RangeError("时间无效");
}

function validSegment(row: SiteSegment): boolean {
  return row.incognito === false && isTimestamp(row.startedAt) && isTimestamp(row.endedAt) &&
    row.startedAt < row.endedAt && normalizeDomainFromUrl(`https://${row.domain}`) === row.domain;
}

async function runtime(tx: IDBTransaction): Promise<ActiveSession | null> {
  const record = await requestResult<RuntimeRecord | undefined>(tx.objectStore(RUNTIME_STORE).get(ACTIVE_SESSION_KEY));
  return record?.activeSession ?? null;
}

function historyRange(selection: HistorySelection, at: number, settings: ExtensionSettings): StatsRange | null {
  validateTimestamp(at);
  if (selection === "future") return null;
  if (selection !== "all") assertRange(selection);
  return intersect(selection === "all" ? { from: 0, to: at } : selection,
    { from: retentionCutoff(settings.retentionDays, at), to: at });
}

function previewInclude(preview: HistoryPreview, range: StatsRange): void {
  preview.count++;
  preview.from = preview.from === null ? range.from : Math.min(preview.from, range.from);
  preview.to = preview.to === null ? range.to : Math.max(preview.to, range.to);
}

interface HistoryCandidate {
  id: string;
  domain: string;
  from: number;
  to: number;
}

async function collectHistory(tx: IDBTransaction, meta: SyncMeta, selection: HistorySelection, at: number,
  settings: ExtensionSettings, enqueue: boolean): Promise<HistoryPreview> {
  const preview: HistoryPreview = { count: 0, skipped: 0, from: null, to: null };
  const range = historyRange(selection, at, settings);
  if (!range) return preview;
  const candidates: HistoryCandidate[] = [];
  const index = tx.objectStore(SEGMENTS_STORE).index("endedAt");
  // Preserve original starts when resolving old overlaps. Only compact references
  // from the endedAt cursor are retained during this single snapshot transaction.
  await walkCursor(index.openCursor(IDBKeyRange.lowerBound(range.from, true)), cursor => {
    const row: SiteSegment = cursor.value;
    if (validSegment(row) && row.startedAt < range.to) {
      candidates.push({ id: row.id, domain: row.domain, from: row.startedAt, to: row.endedAt });
    }
  });
  if (candidates.some((row, i) => i > 0 && row.from < candidates[i - 1].to)) {
    candidates.sort((a, b) => a.from - b.from);
  }
  let watermark = 0;
  for (const row of candidates) {
    const disjoint = { from: Math.max(watermark, row.from), to: row.to };
    watermark = Math.max(watermark, row.to);
    const clipped = intersect(disjoint, range);
    if (!clipped) continue;
    if (conservativeIgnore(row.domain, settings.ignoredDomains)) {
      preview.skipped++;
      continue;
    }
    previewInclude(preview, clipped);
    if (enqueue) appendFact(tx, meta, row.id, clipped, null, at);
  }
  const active = await runtime(tx);
  if (active?.incognito === false && normalizeDomainFromUrl(`https://${active.domain}`) === active.domain &&
      isTimestamp(active.startedAt) && isTimestamp(active.lastObservedAt) && active.lastObservedAt >= active.startedAt) {
    const continuous = at >= active.lastObservedAt && at - active.lastObservedAt <= MAX_OBSERVATION_GAP_MS;
    const observedEnd = continuous ? at : Math.min(at, active.lastObservedAt);
    const clipped = intersect({ from: Math.max(watermark, active.startedAt), to: observedEnd }, range);
    if (clipped) {
      if (conservativeIgnore(active.domain, settings.ignoredDomains)) {
        preview.skipped++;
      } else {
        previewInclude(preview, clipped);
        if (enqueue) {
          const previous = activeImports(meta, active.startedAt);
          meta.activeHistory = { startedAt: active.startedAt, ranges: addImport(previous, clipped, at) };
        }
      }
    }
  }
  return preview;
}

export class SyncStorage {
  constructor(protected readonly dbPromise: Promise<IDBDatabase>) {}

  private async transaction<T>(stores: string[], mode: IDBTransactionMode,
    work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    return transactionWork(await this.dbPromise, stores, mode, work);
  }

  async getSyncState(): Promise<SyncState> {
    return this.transaction([SYNC_META_STORE, DESKTOP_RULES_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      return {
        installationId: meta.installationId, profileInstanceId: meta.profileInstanceId, binding: meta.binding,
        authorizedAt: meta.authorizedAt, nextSeq: meta.nextSeq, sentThrough: meta.sentThrough,
        ackedThrough: meta.ackedThrough, pendingCount: meta.pendingCount, lastAckAt: meta.lastAckAt,
        interrupted: meta.interrupted, interruptedReason: meta.interruptedReason, failure: meta.failure,
        maintenance: meta.maintenance !== null, rules: await readRules(tx, meta),
      };
    });
  }

  async setConnectionFailure(streamId: string, failure: ConnectionFailure | null): Promise<void> {
    await this.transaction([SYNC_META_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (meta.binding?.streamId !== streamId) return;
      if (!failure && !meta.failure) return;
      meta.failure = failure;
      saveMeta(tx, meta);
    });
  }

  async setPendingConnectReload(marker: PendingConnectReload | null): Promise<void> {
    if (marker) validateTimestamp(marker.at);
    await this.transaction([SYNC_META_STORE], "readwrite", async tx => {
      if (!marker) {
        const existing = await requestResult<SyncMeta | undefined>(tx.objectStore(SYNC_META_STORE).get(META_KEY));
        if (!existing?.pendingConnectReload) return;
        existing.pendingConnectReload = null;
        saveMeta(tx, existing);
        return;
      }
      const meta = await readMeta(tx);
      meta.pendingConnectReload = {
        at: marker.at,
        ...(typeof marker.windowId === "number" && Number.isSafeInteger(marker.windowId) && marker.windowId >= 0
          ? { windowId: marker.windowId } : {}),
        ...(typeof marker.index === "number" && Number.isSafeInteger(marker.index) && marker.index >= 0
          ? { index: marker.index } : {}),
      };
      saveMeta(tx, meta);
    });
  }

  async takePendingConnectReload(): Promise<PendingConnectReload | null> {
    return this.transaction([SYNC_META_STORE], "readwrite", async tx => {
      const existing = await requestResult<SyncMeta | undefined>(tx.objectStore(SYNC_META_STORE).get(META_KEY));
      const marker = existing?.pendingConnectReload ?? null;
      if (!existing || !marker) return null;
      existing.pendingConnectReload = null;
      saveMeta(tx, existing);
      return marker;
    });
  }

  async getDesktopRules(): Promise<DesktopRules | null> {
    return this.transaction([SYNC_META_STORE, DESKTOP_RULES_STORE], "readonly", async tx => readRules(tx, await readMeta(tx)));
  }

  protected async writeLocalSettings(tx: IDBTransaction, value: ExtensionSettings): Promise<void> {
    const meta = await readMeta(tx);
    const rules = await readRules(tx, meta);
    const previous = effectiveSettings(await readSettings(tx), rules);
    const revision = meta.rulesRevision;
    const next = effectiveSettings(value, rules);
    updateRevision(meta, previous, next);
    if (revision !== meta.rulesRevision) {
      await invalidateIgnoredReferences(tx, meta, next);
      saveMeta(tx, meta);
    }
    tx.objectStore(SETTINGS_STORE).put({ key: SETTINGS_KEY, value });
  }

  async putDesktopRules(streamId: string, snapshot: DesktopRules): Promise<DesktopRules> {
    const rules = normalizeRules(snapshot);
    return this.transaction([...SYNC_STORES, SEGMENTS_STORE, RUNTIME_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      requireStream(meta, streamId);
      const previous = await readRules(tx, meta);
      if (previous && (rules.rulesVersion < previous.rulesVersion ||
          (rules.rulesVersion === previous.rulesVersion && !sameRules(previous, rules)))) {
        throw new Error("桌面采集规则的版本无效");
      }
      if (previous?.rulesVersion === rules.rulesVersion) return previous;
      const local = await readSettings(tx);
      const next = effectiveSettings(local, rules);
      const revision = meta.rulesRevision;
      updateRevision(meta, effectiveSettings(local, previous), next);
      if (revision !== meta.rulesRevision) await invalidateIgnoredReferences(tx, meta, next);
      tx.objectStore(DESKTOP_RULES_STORE).put({ ...rules, streamId } satisfies RulesRecord);
      saveMeta(tx, meta);
      return rules;
    });
  }

  async disconnectSync(): Promise<void> {
    return this.transaction(SYNC_STORES, "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (meta.maintenance) throw new Error("请等待插件完成本地数据维护");
      const local = await readSettings(tx);
      updateRevision(meta, effectiveSettings(local, await readRules(tx, meta)), effectiveSettings(local, null));
      Object.assign(meta, {
        binding: null, authorizedAt: null, nextSeq: 1, sentThrough: 0, ackedThrough: 0,
        pendingCount: 0, lastAckAt: null, interrupted: false, interruptedReason: null, failure: null,
        activeHistory: null, activeSuppressed: false, pendingConnectReload: null,
      });
      tx.objectStore(SYNC_META_STORE).delete(syncedDomainRange());
      tx.objectStore(OUTBOX_STORE).clear();
      tx.objectStore(DESKTOP_RULES_STORE).clear();
      saveMeta(tx, meta);
    });
  }

  async previewHistory(selection: HistorySelection, at: number, snapshot?: DesktopRules): Promise<HistoryPreview> {
    return this.transaction([...SYNC_STORES, SEGMENTS_STORE, RUNTIME_STORE], "readonly", async tx => {
      const meta = await readMeta(tx);
      if (meta.maintenance) throw new Error("请等待插件完成本地数据维护");
      const rules = snapshot === undefined ? await readRules(tx, meta) : normalizeRules(snapshot);
      return collectHistory(tx, meta, selection, at, effectiveSettings(await readSettings(tx), rules), false);
    });
  }

  async authorizeSync(binding: SyncBinding, selection: HistorySelection, at: number,
    snapshot?: DesktopRules): Promise<HistoryPreview> {
    validateTimestamp(at);
    const rules = snapshot === undefined ? null : normalizeRules(snapshot);
    return this.transaction([...SYNC_STORES, SEGMENTS_STORE, RUNTIME_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (meta.maintenance) throw new Error("请等待插件完成本地数据维护");
      if (!binding || Object.values(binding).some(value => typeof value !== "string" || !value) ||
          !binding.desktopId || !binding.sourceId || !binding.streamId || !binding.token ||
          binding.installationId !== meta.installationId || binding.profileInstanceId !== meta.profileInstanceId) {
        throw new Error("同步绑定无效");
      }
      if (meta.binding?.streamId === binding.streamId) throw new Error("同步流已经授权");
      const local = await readSettings(tx);
      const nextSettings = effectiveSettings(local, rules);
      const revision = meta.rulesRevision;
      updateRevision(meta, effectiveSettings(local, await readRules(tx, meta)), nextSettings);
      tx.objectStore(SYNC_META_STORE).delete(syncedDomainRange());
      tx.objectStore(OUTBOX_STORE).clear();
      tx.objectStore(DESKTOP_RULES_STORE).clear();
      if (rules) tx.objectStore(DESKTOP_RULES_STORE).put({ ...rules, streamId: binding.streamId } satisfies RulesRecord);
      Object.assign(meta, {
        binding: {
          desktopId: binding.desktopId, sourceId: binding.sourceId, streamId: binding.streamId, token: binding.token,
          installationId: binding.installationId, profileInstanceId: binding.profileInstanceId,
        }, authorizedAt: at, nextSeq: 1, sentThrough: 0, ackedThrough: 0,
        pendingCount: 0, lastAckAt: null, interrupted: false, interruptedReason: null, failure: null,
        activeHistory: null, activeSuppressed: false, pendingConnectReload: null,
      });
      if (revision !== meta.rulesRevision) await invalidateIgnoredReferences(tx, meta, nextSettings);
      const preview = await collectHistory(tx, meta, selection, at, nextSettings, true);
      saveMeta(tx, meta);
      return preview;
    });
  }

  async enqueueHistory(selection: HistorySelection, at: number): Promise<HistoryPreview> {
    validateTimestamp(at);
    return this.transaction([...SYNC_STORES, SEGMENTS_STORE, RUNTIME_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (!meta.binding || meta.maintenance) throw new Error("尚未完成同步授权或本地数据维护");
      const settings = effectiveSettings(await readSettings(tx), await readRules(tx, meta));
      if (meta.interrupted) {
        if (meta.interruptedReason === "queue") throw new Error("同步队列不完整，请断开连接后重新配对");
        // Explicitly re-authorize a range after local-only settlement fallback.
        meta.authorizedAt = at;
        meta.activeHistory = null;
        meta.interrupted = false;
        meta.interruptedReason = null;
      }
      const preview = await collectHistory(tx, meta, selection, at, settings, true);
      saveMeta(tx, meta);
      return preview;
    });
  }

  protected async recordSettlement(tx: IDBTransaction, next: ActiveSession | null,
    segment?: SiteSegment): Promise<void> {
    const meta = await readMeta(tx);
    const previous = await runtime(tx);
    if (segment && validSegment(segment) && meta.binding && meta.authorizedAt !== null && !meta.interrupted) {
      const settings = effectiveSettings(await readSettings(tx), await readRules(tx, meta));
      const revision = previous?.startedAt === segment.startedAt ? meta.activeRevision : null;
      if (revision === meta.rulesRevision || !conservativeIgnore(segment.domain, settings.ignoredDomains)) {
        const range = { from: Math.max(segment.startedAt, retentionCutoff(settings.retentionDays, segment.createdAt)), to: segment.endedAt };
        // Automatic sharing fills only the gaps between explicit imports.
        // A suppressed session can still have individually authorized ranges.
        let cursor = meta.activeSuppressed ? range.to : Math.max(range.from, meta.authorizedAt);
        for (const scope of activeImports(meta, segment.startedAt)) {
          const clipped = intersect(range, scope);
          if (!clipped) continue;
          if (cursor < clipped.from) appendFact(tx, meta, segment.id, { from: cursor, to: clipped.from }, revision);
          appendFact(tx, meta, segment.id, clipped, null, scope.importedAt);
          cursor = Math.max(cursor, clipped.to);
        }
        if (cursor < range.to) appendFact(tx, meta, segment.id, { from: cursor, to: range.to }, revision);
      }
    }
    if (!previous || !next || previous.startedAt !== next.startedAt || previous.domain !== next.domain) {
      meta.activeRevision = next ? meta.rulesRevision : null;
      meta.activeSuppressed = false;
      meta.activeHistory = null;
      saveMeta(tx, meta);
    } else if (segment) saveMeta(tx, meta);
  }

  protected async markSettlementInterrupted(tx: IDBTransaction, next: ActiveSession | null): Promise<void> {
    const meta = await readMeta(tx);
    if (meta.binding) {
      meta.interrupted = true;
      if (meta.interruptedReason !== "queue") meta.interruptedReason = "settlement";
      meta.activeHistory = null;
    }
    meta.activeRevision = next ? meta.rulesRevision : null;
    meta.activeSuppressed = false;
    saveMeta(tx, meta);
  }

  async getSyncActivity(active: ActiveSession | null, at: number): Promise<{ domain: string; startedAt: number } | null> {
    validateTimestamp(at);
    return this.transaction([SYNC_META_STORE, DESKTOP_RULES_STORE, SETTINGS_STORE], "readonly", async tx => {
      const meta = await readMeta(tx);
      if (!active || active.incognito !== false || !isTimestamp(active.startedAt) || !isTimestamp(active.lastObservedAt) ||
          active.lastObservedAt < active.startedAt || normalizeDomainFromUrl(`https://${active.domain}`) !== active.domain ||
          !meta.binding || meta.authorizedAt === null || meta.maintenance || meta.interrupted || meta.activeSuppressed) return null;
      const settings = effectiveSettings(await readSettings(tx), await readRules(tx, meta));
      if (settings.paused || at < active.lastObservedAt || at - active.lastObservedAt > MAX_OBSERVATION_GAP_MS) return null;
      if (meta.activeRevision !== meta.rulesRevision && conservativeIgnore(active.domain, settings.ignoredDomains)) return null;
      const ranges = [{ from: Math.max(active.startedAt, meta.authorizedAt), to: at }];
      if (meta.activeHistory?.startedAt === active.startedAt) ranges.push(...meta.activeHistory.ranges);
      const allowed = mergeRanges(ranges.map(range => ({ from: Math.max(range.from, retentionCutoff(settings.retentionDays, at)), to: range.to }))
        .filter(range => range.from <= range.to)).at(-1);
      return allowed && allowed.to === at ? { domain: active.domain, startedAt: allowed.from } : null;
    });
  }

  async prepareSyncBatch(at: number, limit = 128): Promise<SyncItem[]> {
    validateTimestamp(at);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128) throw new RangeError("同步批次大小无效");
    const result = await this.transaction([...SYNC_STORES, SEGMENTS_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (!meta.binding || meta.maintenance || meta.interrupted) return [];
      if (meta.ackedThrough + 1 >= meta.nextSeq) return [];
      const settings = effectiveSettings(await readSettings(tx), await readRules(tx, meta));
      if (settings.paused) return [];
      const cutoff = retentionCutoff(settings.retentionDays, at);
      const store = tx.objectStore(OUTBOX_STORE);
      const items: SyncItem[] = [];
      const pendingBefore = meta.pendingCount;
      const nextBefore = meta.nextSeq;
      const sentBefore = meta.sentThrough;
      function interrupted() {
        meta.interrupted = true;
        meta.interruptedReason = "queue";
        saveMeta(tx, meta);
        return null;
      }
      for (let seq = meta.ackedThrough + 1; seq < meta.nextSeq && items.length < limit; seq++) {
        const row = await requestResult<OutboxRecord | undefined>(store.get([meta.binding.streamId, seq]));
        if (!row) return interrupted();
        if (row.kind === "skip") {
          items.push({ kind: "skip", seq });
          continue;
        }
        const local = await requestResult<SiteSegment | undefined>(tx.objectStore(SEGMENTS_STORE).get(row.localSegmentId));
        if (!local || !validSegment(local) || !isTimestamp(row.from) || !isTimestamp(row.to) ||
            row.from < local.startedAt || row.to > local.endedAt || row.from >= row.to) return interrupted();
        if (row.to <= cutoff ||
            (row.rulesRevision !== meta.rulesRevision && conservativeIgnore(local.domain, settings.ignoredDomains))) {
          skipFact(tx, meta, row);
          items.push({ kind: "skip", seq });
          continue;
        }
        const from = Math.max(row.from, cutoff);
        if (from !== row.from) {
          if (seq <= meta.sentThrough) {
            skipFact(tx, meta, row);
            appendFact(tx, meta, row.localSegmentId, { from, to: row.to }, row.rulesRevision, row.importedAt);
            items.push({ kind: "skip", seq });
            continue;
          }
          store.put({ ...row, from });
        }
        // Explicit imports use a null revision. An older worker could attach
        // importedAt to a whole automatic record, losing the selection bounds.
        // Keep that record in sequence without granting it restoration rights.
        items.push({ kind: "fact", seq, domain: local.domain, startedAt: from, endedAt: row.to,
          ...(row.rulesRevision === null && row.importedAt !== undefined ? { importedAt: row.importedAt } : {}) });
      }
      meta.sentThrough = Math.max(meta.sentThrough, items.at(-1)?.seq ?? 0);
      if (pendingBefore !== meta.pendingCount || nextBefore !== meta.nextSeq || sentBefore !== meta.sentThrough) saveMeta(tx, meta);
      return items;
    });
    if (!result) throw new Error("同步队列不完整，请重新确认同步范围");
    return result;
  }

  private async confirmSync(streamId: string, through: number, at: number): Promise<void> {
    validateTimestamp(at);
    await this.transaction([SYNC_META_STORE, OUTBOX_STORE, SEGMENTS_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      requireStream(meta, streamId);
      if (!Number.isSafeInteger(through) || through < meta.ackedThrough ||
          through > meta.sentThrough || meta.sentThrough >= meta.nextSeq) {
        throw new Error("桌面同步进度不一致，请重新确认连接");
      }
      if (through === meta.ackedThrough) return;
      await walkCursor(tx.objectStore(OUTBOX_STORE).openCursor(sequenceRange(meta, meta.ackedThrough + 1, through)), async cursor => {
        const row: OutboxRecord = cursor.value;
        if (row.kind === "fact") {
          meta.pendingCount--;
          const local = await requestResult<SiteSegment | undefined>(tx.objectStore(SEGMENTS_STORE).get(row.localSegmentId));
          if (local) {
            tx.objectStore(SYNC_META_STORE).put({ key: DOMAIN_KEY_PREFIX + local.domain, ackedAt: at } satisfies SyncedDomain);
          }
        }
        cursor.delete();
      });
      meta.ackedThrough = through;
      meta.lastAckAt = at;
      saveMeta(tx, meta);
    });
  }

  async ackSync(streamId: string, through: number, at: number): Promise<void> {
    return this.confirmSync(streamId, through, at);
  }

  async recoverSync(streamId: string, through: number, at: number): Promise<void> {
    return this.confirmSync(streamId, through, at);
  }

  async isSyncedDomain(domain: string): Promise<boolean> {
    return this.transaction([SYNC_META_STORE], "readonly", async tx =>
      await requestResult(tx.objectStore(SYNC_META_STORE).getKey(DOMAIN_KEY_PREFIX + domain)) !== undefined);
  }

  async listSyncedDomains(limit: number): Promise<string[]> {
    const rows = await this.transaction([SYNC_META_STORE], "readonly", tx =>
      requestResult<SyncedDomain[]>(tx.objectStore(SYNC_META_STORE).getAll(syncedDomainRange())));
    return rows.sort((a, b) => b.ackedAt - a.ackedAt).slice(0, limit).map(row => row.key.slice(DOMAIN_KEY_PREFIX.length));
  }

  async skipSyncItem(streamId: string, seq: number): Promise<void> {
    await this.transaction([SYNC_META_STORE, OUTBOX_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      requireStream(meta, streamId);
      if (!Number.isSafeInteger(seq) || seq <= meta.ackedThrough || seq >= meta.nextSeq) throw new Error("同步序号无效");
      const row = await requestResult<OutboxRecord | undefined>(tx.objectStore(OUTBOX_STORE).get([streamId, seq]));
      if (!row) throw new Error("同步记录不存在");
      if (row.kind === "fact") {
        skipFact(tx, meta, row);
        saveMeta(tx, meta);
      }
    });
  }

  async getMaintenance(): Promise<MaintenanceIntent | null> {
    return this.transaction([SYNC_META_STORE], "readonly", async tx => (await readMeta(tx)).maintenance);
  }

  async beginMaintenance(intent: MaintenanceIntent): Promise<void> {
    validateTimestamp(intent.at);
    await this.transaction([SYNC_META_STORE, SETTINGS_STORE], "readwrite", async tx => {
      const meta = await readMeta(tx);
      if (meta.maintenance) throw new Error("尚有未完成的数据维护");
      meta.maintenance = intent;
      if (intent.kind === "delete" && intent.options.reset === true) {
        const local = await readSettings(tx);
        tx.objectStore(SETTINGS_STORE).put({ key: SETTINGS_KEY, value: { ...local, paused: true } });
      }
      saveMeta(tx, meta);
    });
  }

  protected async repairOutbox(tx: IDBTransaction, remove: readonly string[],
    insert: readonly SiteSegment[], finishMaintenance: boolean): Promise<void> {
    if (!remove.length && !finishMaintenance) return;
    const meta = await readMeta(tx);
    if (meta.binding && remove.length) {
      const index = tx.objectStore(OUTBOX_STORE).index("localSegmentId");
      const segmentStore = tx.objectStore(SEGMENTS_STORE);
      const rules = effectiveSettings(await readSettings(tx), await readRules(tx, meta));
      const gone = new Set<string>();
      for (const id of remove) {
        const original = await requestResult<SiteSegment | undefined>(segmentStore.get(id));
        if (!original) continue;
        gone.add(original.domain);
        const survivors = insert.filter(row => row.domain === original.domain && row.createdAt === original.createdAt &&
          row.startedAt >= original.startedAt && row.endedAt <= original.endedAt &&
          (row.id === original.id || (row.endedAt === original.endedAt && row.id.startsWith(`split:${row.startedAt}:`))));
        const rows = await requestResult<FactReference[]>(index.getAll(id));
        for (const row of rows) {
          if (row.streamId !== meta.binding.streamId) continue;
          skipFact(tx, meta, row);
          if (row.rulesRevision !== meta.rulesRevision && conservativeIgnore(original.domain, rules.ignoredDomains)) continue;
          for (const survivor of survivors) {
            const range = intersect(row, { from: survivor.startedAt, to: survivor.endedAt });
            if (range) appendFact(tx, meta, survivor.id, range, row.rulesRevision, row.importedAt);
          }
        }
      }
      for (const row of insert) gone.delete(row.domain);
      if (gone.size) {
        const removed = new Set(remove);
        for (const row of await requestResult<SiteSegment[]>(segmentStore.getAll())) {
          if (!removed.has(row.id)) gone.delete(row.domain);
        }
      }
      for (const domain of gone) tx.objectStore(SYNC_META_STORE).delete(DOMAIN_KEY_PREFIX + domain);
    }
    if (finishMaintenance) meta.maintenance = null;
    saveMeta(tx, meta);
  }

  protected async clearOutbox(tx: IDBTransaction, finishMaintenance: boolean): Promise<void> {
    const meta = await readMeta(tx);
    if (finishMaintenance && meta.maintenance?.kind === "delete" && meta.maintenance.options.reset === true) {
      const local = await readSettings(tx);
      tx.objectStore(SETTINGS_STORE).put({ key: SETTINGS_KEY, value: { ...DEFAULT_SETTINGS, onboarded: local.onboarded } });
      tx.objectStore(RUNTIME_STORE).put({ key: ACTIVE_SESSION_KEY, activeSession: null } satisfies RuntimeRecord);
      tx.objectStore(SYNC_META_STORE).clear();
      tx.objectStore(OUTBOX_STORE).clear();
      tx.objectStore(DESKTOP_RULES_STORE).clear();
      return;
    }
    if (meta.binding) {
      await walkCursor(tx.objectStore(OUTBOX_STORE).openCursor(sequenceRange(meta)), cursor => {
        const row: OutboxRecord = cursor.value;
        if (row.kind === "fact") {
          cursor.update({ kind: "skip", streamId: row.streamId, seq: row.seq } satisfies OutboxRecord);
        }
      });
      meta.pendingCount = 0;
      meta.activeHistory = null;
      tx.objectStore(SYNC_META_STORE).delete(syncedDomainRange());
    }
    if (finishMaintenance) meta.maintenance = null;
    saveMeta(tx, meta);
  }
}
