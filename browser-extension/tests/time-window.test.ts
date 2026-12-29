import assert from 'node:assert/strict';
import test from 'node:test';
// Motion 在加载时读取系统的动态效果偏好。
(globalThis as Record<string, unknown>).matchMedia = () => ({ matches: true });
const { clampWindow, fitWindow, minSpan, windowTicks, zoomWindow } = await import('../src/ui/timeWindow');
const { calendarRange } = await import('../src/ui/format');

const hour = 3_600_000;
const day = calendarRange('2026-12-10', '2026-12-10', 'UTC');
const at = (h: number) => day.from + h * hour;

test('zoom keeps the point under the cursor and stays inside the day', () => {
  const win = zoomWindow(day, day, .5, .25);
  assert.deepEqual(win, { from: at(3), to: at(15) });
  assert.equal(win.from + (win.to - win.from) * .25, at(6));
  assert.deepEqual(zoomWindow(day, { from: at(0), to: at(2) }, 4, 1), { from: at(0), to: at(8) });
  assert.deepEqual(zoomWindow(day, win, 100), day);
  const closest = zoomWindow(day, win, 1e-6);
  assert.equal(closest.to - closest.from, minSpan);
  assert.deepEqual(fitWindow(day, at(30), hour), { from: at(23), to: at(24) });
});

test('a saved window from another day is ignored, an overlapping one is pulled inside', () => {
  assert.equal(clampWindow(day, { from: at(-5), to: at(-3) }), undefined);
  assert.equal(clampWindow(day, { from: at(-1), to: at(30) }), undefined);
  assert.deepEqual(clampWindow(day, { from: at(23), to: at(25) }), { from: at(22), to: at(24) });
});

test('ticks fall on round local times and refine with the zoom level', () => {
  assert.deepEqual(windowTicks(day, day, 'UTC').map(t => t.label),
    ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', '24:00']);
  const near = windowTicks(day, { from: at(9.6), to: at(10.6) }, 'UTC');
  assert.deepEqual(near.map(t => t.label), ['09:40', '09:50', '10:00', '10:10', '10:20', '10:30']);
  assert.ok(near.every(t => t.at >= 0 && t.at <= 1));
  const week = calendarRange('2026-12-07', '2026-12-13', 'UTC');
  const whole = windowTicks(week, week, 'UTC');
  assert.deepEqual(whole.map(t => t.label), ['12/07', '12/08', '12/09', '12/10', '12/11', '12/12', '12/13']);
  assert.ok(Math.abs(whole[0].at - 1 / 14) < 1e-9);
  assert.deepEqual(windowTicks(week, { from: at(12), to: at(36) }, 'UTC').map(t => t.label).slice(3, 5), ['21:00', '12/11']);
});
