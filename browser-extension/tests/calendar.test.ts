import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityBars, calendarRange, dateKey, shiftDate } from '../src/ui/format';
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
