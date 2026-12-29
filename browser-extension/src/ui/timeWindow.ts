import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StatsRange } from '../shared/types';
import { dateKey, formatClock, shiftDate, type Zone } from './format';
import { reduceMotion } from './Motion';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
export const minSpan = 10 * minute;

// 范围很长时限制放大倍数，避免轨道宽到超出浏览器的布局上限。
const closest = (base: StatsRange) => Math.max(minSpan, (base.to - base.from) / 4000);

/** 把窗口收进 base：先保证宽度，再平移到边界以内。 */
export function fitWindow(base: StatsRange, from: number, width: number): StatsRange {
  const whole = base.to - base.from;
  const span = Math.min(whole, Math.max(closest(base), width));
  const left = Math.max(base.from, Math.min(base.to - span, from));
  return { from: Math.round(left), to: Math.round(left + span) };
}

export function zoomWindow(base: StatsRange, win: StatsRange, factor: number, pivot = .5): StatsRange {
  const width = win.to - win.from;
  const next = Math.min(base.to - base.from, Math.max(closest(base), width * factor));
  return fitWindow(base, win.from + (width - next) * pivot, next);
}

/** 网址里的窗口可能来自别的日期，和当前范围没有交集就忽略。 */
export function clampWindow(base: StatsRange, saved?: StatsRange): StatsRange | undefined {
  if (!saved || saved.to <= base.from || saved.from >= base.to) return;
  const win = fitWindow(base, saved.from, saved.to - saved.from);
  return isWhole(base, win) ? undefined : win;
}

export const isWhole = (base: StatsRange, win: StatsRange) => win.to - win.from >= base.to - base.from - 1;

/** 让一段记录落在窗口中间，两侧留出上下文。 */
export function around(from: number, to: number): StatsRange {
  const pad = Math.max(15 * minute, (to - from) / 2);
  return { from: Math.max(0, from - pad), to: to + pad };
}

export function windowTicks(base: StatsRange, win: StatsRange, zone: Zone): { at: number; label: string }[] {
  const width = win.to - win.from;
  const first = dateKey(win.from, zone), last = dateKey(win.to - 1, zone);
  const days = 1 + Math.round((Date.parse(last) - Date.parse(first)) / day);
  // 看多天时刻度落在当天正中，和上方按天的图表对齐。
  if (days > 1 && (width > 4 * day || isWhole(base, win))) {
    const every = Math.ceil(days / 7);
    return Array.from({ length: Math.ceil(days / every) }, (_, i) => {
      const key = shiftDate(first, i * every);
      const noon = Date.parse(`${key}T12:00:00${zone === 'UTC' ? 'Z' : ''}`);
      return { at: (noon - win.from) / width, label: key.slice(5).replace('-', '/') };
    }).filter(({ at }) => at > 0 && at < 1);
  }
  const step = [5, 10, 15, 30, 60, 120, 180, 360, 720].find(n => width / (n * minute) <= 8.5) ?? 720;
  const [, m, s] = formatClock(win.from, zone, true).split(':').map(Number);
  const unit = Math.min(step, 60) * minute;
  const ticks: { at: number; label: string }[] = [];
  for (let ms = win.from - win.from % 1000 - (m * 60 + s) * 1000; ms <= win.to; ms += unit) {
    if (ms < win.from) continue;
    const clock = formatClock(ms, zone);
    if (step > 60 && Number(clock.slice(0, 2)) % (step / 60)) continue;
    const midnight = clock === '00:00';
    ticks.push({ at: (ms - win.from) / width,
      label: midnight && ms === win.to ? '24:00' : midnight && days > 1 ? dateKey(ms, zone).slice(5).replace('-', '/') : clock });
  }
  return ticks;
}

/** 可缩放、平移的时间窗口。操作即时生效，停下后才写回网址。 */
export function useTimeWindow(base: StatsRange, saved: StatsRange | undefined, save: (win?: StatsRange) => void) {
  const key = [base.from, base.to, saved?.from, saved?.to].join('/');
  const [live, setLive] = useState<{ key: string; win: StatsRange }>();
  // 网址一变就以网址为准；留着旧窗口，清除筛选后它会重新冒出来。
  if (live && live.key !== key) setLive(undefined);
  const win = live?.key === key ? live.win : clampWindow(base, saved) ?? base;
  const [node, attach] = useState<HTMLElement | null>(null);
  const latest = useRef({ base, win, save, key });
  useLayoutEffect(() => { latest.current = { base, win, save, key }; });
  const frame = useRef(0), timer = useRef(0);
  const stop = useCallback(() => cancelAnimationFrame(frame.current), []);
  // 换日期或离开页面时，未写回的窗口作废，不带进下一个范围。
  useEffect(() => () => { stop(); clearTimeout(timer.current); }, [key, stop]);

  const commit = useCallback((target: StatsRange) => {
    const { key, base } = latest.current;
    const next = { from: Math.round(target.from), to: Math.round(target.to) };
    latest.current.win = next;
    setLive({ key, win: next });
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => latest.current.save(isWhole(base, next) ? undefined : next), 250);
  }, []);

  const move = useCallback((target: StatsRange, smooth = false) => {
    stop();
    if (!smooth || reduceMotion()) return commit(target);
    const origin = latest.current.win, started = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - started) / 260)), u = 1 - (1 - t) ** 3;
      commit(t === 1 ? target : { from: origin.from + (target.from - origin.from) * u, to: origin.to + (target.to - origin.to) * u });
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [commit, stop]);

  const zoom = useCallback((factor: number) => move(zoomWindow(latest.current.base, latest.current.win, factor), true), [move]);
  const pan = useCallback((share: number, smooth = false) => {
    const { base, win } = latest.current, width = win.to - win.from;
    move(fitWindow(base, win.from + share * width, width), smooth);
  }, [move]);
  const reset = useCallback(() => move(latest.current.base, true), [move]);

  useEffect(() => {
    if (!node) return;
    let scrolled = 0;
    const onScroll = () => { scrolled = performance.now(); };
    function onWheel(e: WheelEvent) {
      const track = node!.querySelector('.web-axis > div');
      if (!track || !(e.target instanceof Element)) return;
      const { base, win } = latest.current;
      const zooming = e.ctrlKey || e.metaKey;
      const sideways = !zooming && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY));
      // 标尺上可直接滚轮缩放；页面滚动途中经过标尺时不截停。
      const ruler = !!e.target.closest('.web-axis > div') && performance.now() - scrolled > 250;
      if (!zooming && !(sideways ? !isWhole(base, win) : ruler)) return;
      e.preventDefault();
      const rect = track.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.width : 1;
      stop();
      if (sideways) return pan((e.deltaX || e.deltaY) * unit / rect.width);
      const pivot = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      commit(zoomWindow(base, win, Math.exp(Math.max(-.5, Math.min(.5, e.deltaY * unit * .0026))), pivot));
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('scroll', onScroll);
      node.removeEventListener('wheel', onWheel);
    };
  }, [node, commit, pan, stop]);

  return { node, attach, win, whole: isWhole(base, win), nearest: win.to - win.from <= closest(base), move, pan, zoom, reset, stop };
}
