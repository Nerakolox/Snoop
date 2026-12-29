import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TimelineItem } from '../src/shared/types';
import { calendarRange } from '../src/ui/format';
import { dwellGroups, frequentRoute, readSlice, rhythm, sliceLabel, splitByDay } from '../src/ui/rhythm';

const hour = 3_600_000;
const day = calendarRange('2026-12-01', '2026-12-01', 'UTC');
function item(startedAt: number, endedAt: number, domain = 'kit.dev'): TimelineItem {
  return { id: `${domain}-${startedAt}`, domain, startedAt, endedAt, durationMs: endedAt - startedAt, incognito: false };
}

test('brush clips partially covered records, rejoins contiguous pieces, and keeps the whole chart context', () => {
  const at = (h: number) => day.from + h * hour;
  const items = [item(at(7), at(9.5)), item(at(9.5), at(11.5), 'paper.dev'), item(at(13), at(14))];
  const base = rhythm(items, day, 'UTC', true);
  const result = rhythm(items, day, 'UTC', true, readSlice('hour.8.10'));
  assert.deepEqual(result.laneRange, { from: at(8), to: at(11) });
  assert.equal(result.count, 2);
  assert.equal(result.visible[0].startedAt, at(8));
  assert.equal(result.visible[1].endedAt, at(11));
  assert.equal(result.average, 1.5 * hour);
  assert.equal(result.sites[0].share, .5);
  assert.equal(result.longest?.durationMs, 1.5 * hour);
  assert.equal(result.total, 3 * hour);
  assert.deepEqual(result.series, base.series);
  assert.equal(items[0].startedAt, at(7));
  assert.equal(sliceLabel(result.bars, result.selection!), '08:00 – 11:00');
});

test('multi-day hour filters do not merge separate slices of the same record', () => {
  const range = calendarRange('2026-12-01', '2026-12-03', 'UTC');
  const data = rhythm([item(range.from, range.to)], range, 'UTC', true, readSlice('hour.23.23'));
  assert.equal(data.count, 3);
  assert.equal(data.total, 3 * hour);
  assert.equal(data.laneRange, range);
  assert.equal(new Set(data.visible.map(row => row.startedAt)).size, 3);
  const daily = rhythm([item(range.from, range.to)], range, 'UTC', false, readSlice('day.1.2'));
  assert.equal(daily.count, 1);
  assert.equal(daily.total, 48 * hour);
  assert.deepEqual(daily.laneRange, calendarRange('2026-12-02', '2026-12-03', 'UTC'));
});

test('repeated local hour remains one selected segment, skipped hour contributes nothing', t => {
  const original = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; });
  const range = calendarRange('2026-11-01', '2026-11-01', 'local');
  const fall = rhythm([item(range.from, range.to)], range, 'local', true, readSlice('hour.1.1'));
  assert.equal(fall.total, 2 * hour);
  assert.equal(fall.laneRange.to - fall.laneRange.from, 2 * hour);
  assert.equal(fall.count, 1);
  const march = calendarRange('2026-03-08', '2026-03-08', 'local');
  const spring = rhythm([item(march.from, march.to)], march, 'local', true, readSlice('hour.2.2'));
  assert.equal(spring.total, 0);
  assert.equal(spring.count, 0);
  assert.equal(spring.average, 0);
});

test('chart groups additional sites without dropping time; invalid or stale filters cannot hide data', () => {
  for (const value of ['hour.1.24', 'hour.7.6', 'day.-1.1', 'day.0.31', 'minute.1.1', null]) assert.equal(readSlice(value), undefined);
  const items = Array.from({ length: 9 }, (_, i) => item(day.from + i * hour, day.from + (i + .5) * hour, `s${i}.dev`));
  const data = rhythm(items, day, 'UTC', false, readSlice('day.2.4'));
  assert.equal(data.selection, undefined);
  assert.equal(data.series.length, 6);
  assert.equal(data.series.at(-1)?.name, '其他');
  assert.equal(data.series.reduce((sum, s) => sum + s.values[0], 0), 4.5 * hour);
  assert.equal(data.visible.length, 9);
});

test('dwell boundaries and repeated ordered routes only use the actual selected records', () => {
  const minute = 60_000;
  const groups = dwellGroups([1, 5, 19, 20].map(n => item(0, n * minute)));
  assert.deepEqual(groups.map(g => g.count), [1, 2, 1]);
  assert.deepEqual(groups.map(g => g.duration), [20 * minute, 24 * minute, minute]);
  const sequence = [item(0, 5), item(5, 10, 'b.dev'), item(10, 20)];
  assert.equal(frequentRoute(sequence), undefined);
  assert.equal(frequentRoute([...sequence, item(6 * minute, 7 * minute, 'b.dev')]), undefined);
  assert.deepEqual(frequentRoute([...sequence, item(25, 35, 'b.dev')]), { from: 'kit.dev', to: 'b.dev', count: 2 });
});

test('adjacent brushed slices with the same id but different domains are never merged', () => {
  const at = (h: number) => day.from + h * hour;
  const first: TimelineItem = { id: 'shared-id', domain: 'alpha.dev', startedAt: at(9), endedAt: at(10), durationMs: hour, incognito: false };
  const second: TimelineItem = { id: 'shared-id', domain: 'beta.dev', startedAt: at(10), endedAt: at(11), durationMs: hour, incognito: false };
  const data = rhythm([first, second], day, 'UTC', true, readSlice('hour.9.10'));
  assert.equal(data.count, 2);
  assert.deepEqual(data.visible.map(row => [row.domain, row.durationMs]), [
    ['alpha.dev', hour],
    ['beta.dev', hour],
  ]);
  assert.deepEqual(data.sites.map(site => [site.domain, site.durationMs]), [
    ['alpha.dev', hour],
    ['beta.dev', hour],
  ]);
});

test('hourly brush on 1970-01-01 in positive timezone keeps non-negative laneRange', t => {
  const original = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  t.after(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; });
  const range = calendarRange('1970-01-01', '1970-01-01', 'local');
  const data = rhythm([item(range.from, range.from + 2 * hour, 'epoch.dev')], range, 'local', true, readSlice('hour.0.10'));
  assert.equal(data.laneRange.from, 0);
  assert.equal(data.laneRange.to, 3 * hour);
  assert.equal(data.total, 2 * hour);
  assert.equal(data.count, 1);
});

test('searching narrows the sites but shares stay relative to all sites in the range or selection', () => {
  const at = (h: number) => day.from + h * hour;
  const items = [item(at(8), at(9)), item(at(9), at(12), 'paper.dev'), item(at(14), at(18), 'paper.dev')];
  const whole = rhythm(items, day, 'UTC', true, undefined, 'kit');
  assert.deepEqual(whole.sites.map(site => [site.domain, site.share]), [['kit.dev', 1 / 8]]);
  assert.equal(whole.total, hour);
  const brushed = rhythm(items, day, 'UTC', true, readSlice('hour.8.9'), 'kit');
  assert.equal(brushed.total, hour);
  assert.equal(brushed.sites[0].share, .5);
});

test('daily grouping splits records at midnight so each day matches the trend chart', () => {
  const range = calendarRange('2026-12-01', '2026-12-02', 'UTC');
  const items = [item(range.from + 23 * hour, range.from + 26 * hour)];
  const days = splitByDay(items, 'UTC');
  assert.deepEqual(days.map(d => [d.day, d.total, d.items.length]), [['2026-12-02', 2 * hour, 1], ['2026-12-01', hour, 1]]);
  assert.deepEqual(rhythm(items, range, 'UTC', false).bars.map(bar => bar.duration), [hour, 2 * hour]);
});
