import assert from 'node:assert/strict';
import test from 'node:test';
import { canStep, fitPeriod, periodDays, periodLabel, readPeriod, readWindow, stepPeriod, switchKind, writePeriod, type Period } from '../src/ui/period';

const today = '2026-12-29'; // 周二
const read = (query: string) => readPeriod(new URLSearchParams(query));

test('weeks start on Monday and months cover every calendar day', () => {
  assert.deepEqual(periodDays({ kind: 'day' }, today), [today, today]);
  assert.deepEqual(periodDays({ kind: 'week' }, today), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(periodDays({ kind: 'week', day: '2026-12-27' }, today), ['2026-12-21', '2026-12-27']);
  assert.deepEqual(periodDays({ kind: 'month', day: '2024-02-10' }, today), ['2024-02-01', '2024-02-29']);
  assert.deepEqual(periodDays({ kind: 'week', day: '1970-01-01' }, today), ['1970-01-01', '1970-01-04']);
});

test('stepping crosses month ends, returns to the live period and never enters the future', () => {
  assert.deepEqual(stepPeriod({ kind: 'day' }, -1, today), { kind: 'day', day: '2026-12-28' });
  assert.deepEqual(stepPeriod({ kind: 'day', day: '2026-12-28' }, 1, today), { kind: 'day' });
  assert.deepEqual(stepPeriod({ kind: 'month', day: '2026-03-01' }, -1, today), { kind: 'month', day: '2026-02-01' });
  assert.deepEqual(stepPeriod({ kind: 'week', day: '2026-12-21' }, 1, today), { kind: 'week' });
  for (const kind of ['day', 'week', 'month'] as const) {
    assert.equal(canStep({ kind }, 1, today), false);
    assert.deepEqual(stepPeriod({ kind }, 1, today), { kind });
  }
  assert.equal(canStep({ kind: 'day', day: '1970-01-01' }, -1, today), false);
  const range: Period = { kind: 'range', first: '2026-12-20', last: '2026-12-26' };
  assert.deepEqual(stepPeriod(range, -1, today), { kind: 'range', first: '2026-12-13', last: '2026-12-19' });
  assert.deepEqual(stepPeriod(range, 1, today), { kind: 'range', first: '2026-12-23', last: today });
});

test('changing granularity keeps today when it is in range, otherwise the first day', () => {
  assert.deepEqual(switchKind({ kind: 'month' }, 'day', today), { kind: 'day' });
  assert.deepEqual(switchKind({ kind: 'month', day: '2026-11-01' }, 'day', today), { kind: 'day', day: '2026-11-01' });
  assert.deepEqual(switchKind({ kind: 'day', day: '2026-11-18' }, 'week', today), { kind: 'week', day: '2026-11-16' });
  assert.deepEqual(switchKind({ kind: 'range', first: '2026-12-01', last: today }, 'week', today), { kind: 'week' });
});

test('future, stale and malformed links resolve to a usable period and survive a round trip', () => {
  assert.deepEqual(fitPeriod({ kind: 'day', day: '2030-01-01' }, today), { kind: 'day' });
  assert.deepEqual(fitPeriod({ kind: 'range', first: '2027-01-01', last: '2027-02-01' }, today), { kind: 'range', first: today, last: today });
  assert.deepEqual(read('period=week'), { kind: 'week' }); // 旧版链接
  for (const bad of ['', 'by=year', 'day=2026-02-30', 'from=2026-02-02&to=2026-02-01', 'from=x&to=y']) assert.deepEqual(read(bad), { kind: 'day' });
  for (const period of [{ kind: 'day' }, { kind: 'week', day: '2026-12-21' }, { kind: 'month' }, { kind: 'range', first: '2026-12-01', last: '2026-12-09' }] as Period[]) {
    const params = new URLSearchParams('period=yesterday&q=kit');
    writePeriod(params, period);
    assert.deepEqual(readPeriod(params), period);
    assert.equal(params.get('q'), 'kit');
  }
  assert.deepEqual(readWindow('10-20'), { from: 10, to: 20 });
  for (const bad of ['20-10', '5-5', '-1-4', 'a-b', null]) assert.equal(readWindow(bad), undefined);
});

test('labels name the current and previous period and only add a foreign year', () => {
  assert.deepEqual(periodLabel({ kind: 'day' }, today), { name: '今天', dates: '12月29日' });
  assert.deepEqual(periodLabel({ kind: 'day', day: '2026-12-28' }, today), { name: '昨天', dates: '12月28日' });
  assert.deepEqual(periodLabel({ kind: 'day', day: '2025-12-28' }, today), { name: '周日', dates: '2025年12月28日' });
  assert.equal(periodLabel({ kind: 'week' }, today).dates, '12月28日 – 2027年1月3日');
  assert.equal(periodLabel({ kind: 'month', day: '2026-11-01' }, today).name, '上月');
});
