import { aggregateByDomain, exportData, queryTimeline } from '../analytics';
import { prepareDeletion, prepareImport, prepareRetention } from '../data-management';
import { assertRange, retentionCutoff } from '../data-management/normalization';
import { DATA_SCHEMA_VERSION } from '../shared/constants';
import type { DeleteOptions, ExportOptions } from '../shared/messages';
import { pruneFavicons } from './favicon';
import type { SiteSegment, StatsRange } from '../shared/types';
import type { ExtensionDatabase } from './database';
import type { ActivityTracker } from './tracker';

export class History {
  constructor(private readonly db: ExtensionDatabase, private readonly tracker: ActivityTracker) {}

  private policy() {
    return { now: Date.now(), retentionDays: this.tracker.getSettings().retentionDays };
  }

  // Polls are read-only projections. Never split an active session just because
  // the user opened the popup or the dashboard refreshed.
  private async visible(range: StatsRange) {
    assertRange(range);
    const { now, retentionDays } = this.policy();
    const from = Math.max(range.from, retentionCutoff(retentionDays, now));
    if (from >= range.to) return [];
    const rows = await this.db.listSegments({ from, to: range.to });
    const active = this.tracker.getActiveSession();
    if (active && now > active.startedAt) {
      rows.push({ id: 'current', domain: active.domain, startedAt: active.startedAt,
        endedAt: now, incognito: false, createdAt: now, schemaVersion: DATA_SCHEMA_VERSION });
    }
    return rows.filter(row => row.endedAt > from).map(row =>
      row.startedAt < from ? { ...row, startedAt: from } : row);
  }

  async faviconDomains() {
    const rows = await this.visible({ from: 0, to: Date.now() });
    return new Set(rows.map(row => row.domain));
  }

  async stats(range: StatsRange) {
    return aggregateByDomain(await this.visible(range), range);
  }

  async timeline(range: StatsRange, domain?: string) {
    return queryTimeline(await this.visible(range), { ...range, domain });
  }

  async export(options: ExportOptions) {
    if (options.range !== undefined) assertRange(options.range);
    await this.tracker.checkpoint(Date.now());
    return exportData(await this.db.listSegments(options.range), options, this.policy());
  }

  async import(payload: unknown) {
    await this.tracker.checkpoint(Date.now());
    const existing = await this.db.listSegments();
    let prepared;
    try {
      prepared = prepareImport(payload, existing, this.policy());
    } catch {
      throw new Error('无法导入，请选择由 Snoop 导出的有效 JSON 明细备份。');
    }
    await this.db.applyChanges([], prepared.segments);
    return { imported: prepared.imported, skipped: prepared.skipped };
  }

  private async applyDeletion(before: SiteSegment[], { remove, insert }: ReturnType<typeof prepareDeletion>) {
    await this.db.applyChanges(remove, insert);
    if (!remove.length) return;
    const removed = new Set(remove);
    const keep = new Set(insert.map(row => row.domain));
    for (const row of before) if (!removed.has(row.id)) keep.add(row.domain);
    const active = this.tracker.getActiveSession();
    if (active) keep.add(active.domain);
    await pruneFavicons(keep);
  }

  async prune() {
    const { now, retentionDays } = this.policy();
    const to = retentionCutoff(retentionDays, now);
    if (!to) return;
    if ((this.tracker.getActiveSession()?.startedAt ?? now) < to) await this.tracker.checkpoint(now);
    const before = await this.db.listSegments();
    await this.applyDeletion(before, prepareRetention(before, { now, retentionDays }));
  }

  async delete(options: DeleteOptions) {
    // Validate before changing runtime state. No implicit fallback to 'delete all'.
    if (options.reset && options.all !== true) throw new Error('重置必须明确清空全部记录');
    prepareDeletion([], options);
    // A reset must not leave a new live session that writes itself back after clear.
    if (options.reset === true) await this.tracker.stop(Date.now());
    else await this.tracker.checkpoint(Date.now());
    if (options.all === true) {
      const count = await this.db.clearSegments();
      await pruneFavicons(new Set());
      if (options.reset === true) {
        await this.tracker.replaceSettings({ paused: true, ignoredDomains: [], retentionDays: null, timeZone: 'local' });
      }
      return count;
    }
    const before = await this.db.listSegments();
    const changes = prepareDeletion(before, options);
    await this.applyDeletion(before, changes);
    return changes.remove.length;
  }
}
