import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityBars, calendarRange, dateKey, rangeTitle, shiftDate } from '../src/ui/format';
import type { TimelineItem } from '../src/shared/types';

function interval(startedAt: number, endedAt: number): TimelineItem {
  return { id: 'example', domain: 'example.com', startedAt, endedAt, durationMs: endedAt - startedAt, incognito: false };
}

test('local March and November clocks: hourly chart counts exactly 23 or 25 hours', t => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const hour = 3_600_000;
  for (const [day, hours] of [['2026-03-08', 23], ['2026-11-01', 25]] as const) {
    const range = calendarRange(day, day, 'local');
    assert.equal(range.to - range.from, hours * hour);
    const bars = activityBars([interval(range.from - hour, range.to + hour)], range, 'local', true);
    assert.equal(bars.length, 24);
    assert.equal(bars[1].duration, hours === 25 ? 2 * hour : hour);
    assert.equal(bars[2].duration, hours === 23 ? 0 : hour);
    assert.equal(bars.reduce((sum, bar) => sum + bar.duration, 0), range.to - range.from);
  }
});

test('UTC leap day and long custom periods split across groups without dropping the last day', () => {
  assert.equal(shiftDate('2024-03-01', -1), '2024-02-29');
  const range = calendarRange('2024-02-29', '2024-03-31', 'UTC');
  assert.equal(dateKey(range.to - 1, 'UTC'), '2024-03-31');
  const bars = activityBars([interval(range.from, range.to)], range, 'UTC', false);
  assert.equal(bars.length, 16);
  assert.equal(bars.at(-1)?.label, '2024-03-30 至 2024-03-31');
  assert.equal(bars.reduce((sum, bar) => sum + bar.duration, 0), range.to - range.from);
});

test('1970-01-01 boundary clamps negative midnight in positive timezones while preserving labels and buckets', t => {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const hour = 3_600_000;

  // UTC+8 single day 1970-01-01: local 00:00 is -8h, clamped to epoch 0 (local 08:00..24:00 = 16h)
  const single = calendarRange('1970-01-01', '1970-01-01', 'local');
  assert.equal(single.from, 0);
  assert.equal(single.to, 16 * hour);
  assert.equal(rangeTitle(single, 'local'), '1970-01-01');
  const hourly = activityBars([interval(single.from, single.to)], single, 'local', true);
  assert.equal(hourly.length, 24);
  for (let h = 0; h < 8; h++) assert.equal(hourly[h].duration, 0);
  for (let h = 8; h < 24; h++) assert.equal(hourly[h].duration, hour);
  assert.equal(hourly.reduce((sum, bar) => sum + bar.duration, 0), single.to - single.from);

  // UTC+8 multi-day starting at 1970-01-01
  const multi = calendarRange('1970-01-01', '1970-01-03', 'local');
  assert.equal(multi.from, 0);
  assert.equal(rangeTitle(multi, 'local'), '1970-01-01 至 1970-01-03');
  const daily = activityBars([interval(multi.from, multi.to)], multi, 'local', false);
  assert.deepEqual(daily.map(bar => bar.firstDay), ['1970-01-01', '1970-01-02', '1970-01-03']);
  assert.deepEqual(daily.map(bar => bar.duration), [16 * hour, 24 * hour, 24 * hour]);
  assert.equal(daily.reduce((sum, bar) => sum + bar.duration, 0), multi.to - multi.from);

  // Pre-1970 dates must stay negative so callers reject them rather than clamping silently
  const preEpoch = calendarRange('1969-12-31', '1970-01-01', 'local');
  assert.ok(preEpoch.from < 0);

  // UTC 1970-01-01 stays a full 24h day starting at epoch 0
  const utc = calendarRange('1970-01-01', '1970-01-01', 'UTC');
  assert.deepEqual(utc, { from: 0, to: 24 * hour });
  assert.equal(rangeTitle(utc, 'UTC'), '1970-01-01');
  const utcHourly = activityBars([interval(utc.from, utc.to)], utc, 'UTC', true);
  assert.equal(utcHourly.reduce((sum, bar) => sum + bar.duration, 0), 24 * hour);
});
