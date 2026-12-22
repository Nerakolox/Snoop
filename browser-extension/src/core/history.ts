import { aggregateByDomain, exportData, queryTimeline } from '../analytics';
import { materializeVisibleSegments } from '../analytics/queries';
import { prepareDeletion, prepareImport, prepareRetention } from '../data-management';
import { assertRange, retentionCutoff } from '../data-management/normalization';
import { DATA_SCHEMA_VERSION, MAX_OBSERVATION_GAP_MS } from '../shared/constants';
import type { DeleteOptions, ExportOptions } from '../shared/messages';
import { pruneFavicons } from './favicon';
import type { SiteSegment, StatsRange } from '../shared/types';
import type { ExtensionDatabase } from './database';
import type { ActivityTracker } from './tracker';
import type { MaintenanceIntent } from '../sync/storage';

export class History {
  constructor(
    private readonly db: ExtensionDatabase,
    private readonly tracker: ActivityTracker,
    private readonly now: () => number = Date.now,
  ) {}

  private policy(now = this.now()) {
    return { now, retentionDays: this.tracker.getSettings().retentionDays };
  }

  private async readDisjointSegments(range?: StatsRange) {
    const rows = await this.db.listSegments(range);
    // The endedAt index makes overlaps detectable between neighbors. Resolve old
    // clock rollbacks by original start time before clipping or filtering by domain.
    return rows.some((row, i) => i > 0 && row.startedAt < rows[i - 1].endedAt)
      ? materializeVisibleSegments(rows)
      : rows;
  }

  // Polls are read-only projections. Never split an active session just because
  // the user opened the popup or the dashboard refreshed.
  private async visible(range: StatsRange, at = this.now()) {
    assertRange(range);
    const { now, retentionDays } = this.policy(at);
    const from = Math.max(range.from, retentionCutoff(retentionDays, now));
    if (from >= range.to) return [];
    const rows = await this.readDisjointSegments({ from, to: range.to });
    const active = this.tracker.getActiveSession();
    if (active) {
      const continuous = now >= active.lastObservedAt && now - active.lastObservedAt <= MAX_OBSERVATION_GAP_MS;
      const endedAt = continuous ? now : Math.min(now, active.lastObservedAt);
      if (endedAt > active.startedAt) {
        rows.push({ id: '#current', domain: active.domain, startedAt: active.startedAt,
          endedAt, incognito: false, createdAt: now, schemaVersion: DATA_SCHEMA_VERSION });
      }
    }
    return rows.filter(row => row.endedAt > from).map(row =>
      row.startedAt < from ? { ...row, startedAt: from } : row);
  }

  async faviconDomains(at = this.now()) {
    const rows = await this.visible({ from: 0, to: at }, at);
    return new Set(rows.map(row => row.domain));
  }

  async stats(range: StatsRange, at = this.now()) {
    return aggregateByDomain(await this.visible(range, at), range);
  }

  async timeline(range: StatsRange, domain?: string, at = this.now()) {
    return queryTimeline(await this.visible(range, at), { ...range, domain });
  }

  async export(options: ExportOptions, at = this.now()) {
    if (options.range !== undefined) assertRange(options.range);
    await this.tracker.checkpoint(at);
    const segments = await this.readDisjointSegments(options.range);
    const policy = this.policy(at);
    const exportedAt = segments.reduce((max, row) => Math.max(max, row.createdAt), policy.now);
    const cutAt = !options.summary
      ? Math.max(options.range?.from ?? 0, retentionCutoff(policy.retentionDays, policy.now))
      : 0;
    const usedIds = cutAt > 0 && segments.some(row => row.startedAt < cutAt && row.endedAt > cutAt)
      ? new Set(await this.db.listIdsWithPrefix(`split:${cutAt}:`))
      : undefined;
    return exportData(segments, options, { ...policy, exportedAt, usedIds });
  }

  async import(payload: unknown, at = this.now()) {
    await this.tracker.checkpoint(at);
    const existing = await this.db.listSegments();
    let prepared;
    try {
      prepared = prepareImport(payload, existing, { now: at, retentionDays: this.tracker.getSettings().retentionDays });
    } catch {
      throw new Error('无法导入，请选择由 Snoop 导出的有效 JSON 明细备份。');
    }
    await this.db.applyChanges([], prepared.segments);
    await this.tracker.syncWatermark();
    return { imported: prepared.imported, skipped: prepared.skipped };
  }

  private async applyDeletion(before: SiteSegment[], { remove, insert }: ReturnType<typeof prepareDeletion>) {
    await this.db.applyChanges(remove, insert, true);
    if (!remove.length) return;
    await this.tracker.syncWatermark();
    const removed = new Set(remove);
    const keep = new Set(insert.map(row => row.domain));
    for (const row of before) if (!removed.has(row.id)) keep.add(row.domain);
    const active = this.tracker.getActiveSession();
    if (active) keep.add(active.domain);
    await pruneFavicons(keep);
  }

  async prune(at = this.now()) {
    const { now, retentionDays } = this.policy(at);
    const to = retentionCutoff(retentionDays, now);
    if (!to) return;
    const intent = { kind: 'prune', retentionDays: retentionDays!, at } as const;
    await this.db.beginMaintenance(intent);
    await this.finishMaintenance(intent);
  }

  async delete(options: DeleteOptions, at = this.now()) {
    // Validate before changing runtime state. No implicit fallback to 'delete all'.
    if (options.reset && options.all !== true) throw new Error('重置必须明确清空全部记录');
    prepareDeletion([], options);
    const intent = { kind: 'delete', options, at } as const;
    await this.db.beginMaintenance(intent);
    return this.finishMaintenance(intent);
  }

  async recoverMaintenance() {
    const intent = await this.db.getMaintenance();
    if (!intent) return;
    // An interrupted maintenance operation cannot project a fresh observation
    // into the past. Settle only the saved observation boundary first.
    const active = this.tracker.getActiveSession();
    if (active) await this.tracker.stop(Math.min(active.lastObservedAt, intent.at));
    await this.finishMaintenance(intent, true);
    await this.tracker.reconcile(this.now());
  }

  private async finishMaintenance(intent: MaintenanceIntent, recovering = false): Promise<number> {
    const { at } = intent;
    if (intent.kind === 'prune') {
      const retentionDays = intent.retentionDays;
      const cutoff = retentionCutoff(retentionDays, at);
      if (!recovering && (this.tracker.getActiveSession()?.startedAt ?? at) < cutoff) {
        await this.tracker.checkpoint(at);
      }
      const before = await this.db.listSegments();
      const changes = prepareRetention(before, { now: at, retentionDays });
      await this.applyDeletion(before, changes);
      return changes.remove.length;
    }
    const { options } = intent;
    // A reset must not leave a new live session that writes itself back after clear.
    if (!recovering) {
      if (options.reset === true) await this.tracker.stop(at);
      else await this.tracker.checkpoint(at);
    }
    if (options.all === true) {
      const count = await this.db.clearSegments(true);
      await this.tracker.syncWatermark();
      await pruneFavicons(new Set());
      if (options.reset === true) {
        await this.tracker.reloadSettings();
      }
      return count;
    }
    const before = await this.db.listSegments();
    const changes = prepareDeletion(before, options);
    await this.applyDeletion(before, changes);
    return changes.remove.length;
  }
}
