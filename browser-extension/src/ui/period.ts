import type { StatsRange } from '../shared/types';
import { calendarRange, dateKey, shiftDate, type Zone } from './format';

export type Kind = 'day' | 'week' | 'month';
/** 不带 day 表示跟随今天：跨零点后自动进入新的一天、一周或一月。 */
export type Period = { kind: Kind; day?: string } | { kind: 'range'; first: string; last: string };

const earliest = '1970-01-01';
const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const dayCount = (first: string, last: string) => 1 + (Date.parse(last) - Date.parse(first)) / 86_400_000;
const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && shiftDate(day, 0) === day;

/** 周期覆盖的首尾两天。周从周一开始，和桌面端一致。 */
export function periodDays(period: Period, today: string): [string, string] {
  if (period.kind === 'range') return [period.first, period.last];
  const day = period.day ?? today;
  if (period.kind === 'day') return [day, day];
  let first: string, last: string;
  if (period.kind === 'week') {
    first = shiftDate(day, -weekday(day));
    last = shiftDate(first, 6);
  } else {
    first = `${day.slice(0, 7)}-01`;
    last = shiftDate(`${shiftDate(first, 31).slice(0, 7)}-01`, -1);
  }
  return [first < earliest ? earliest : first, last];
}

/** 收进今天以内；包含今天的日、周、月改为跟随今天。 */
export function fitPeriod(period: Period, today: string): Period {
  if (period.kind === 'range') {
    if (period.last <= today) return period;
    return { kind: 'range', first: period.first > today ? today : period.first, last: today };
  }
  if (!period.day) return period;
  const [first, last] = periodDays(period, today);
  return last >= today ? { kind: period.kind } : { kind: period.kind, day: first };
}

export function periodRange(period: Period, today: string, zone: Zone): StatsRange {
  return calendarRange(...periodDays(period, today), zone);
}

export const canStep = (period: Period, dir: 1 | -1, today: string) => {
  const [first, last] = periodDays(period, today);
  return dir < 0 ? first > earliest : last < today;
};

export function stepPeriod(period: Period, dir: 1 | -1, today: string): Period {
  if (!canStep(period, dir, today)) return period;
  const [first, last] = periodDays(period, today);
  if (period.kind !== 'range') return fitPeriod({ kind: period.kind, day: shiftDate(dir < 0 ? first : last, dir) }, today);
  // 自定义范围按自身天数平移，到头时贴住边界，不改变长度。
  const days = dayCount(first, last);
  let next = shiftDate(first, dir * days);
  if (shiftDate(next, days - 1) > today) next = shiftDate(today, 1 - days);
  if (next < earliest) next = earliest;
  return { kind: 'range', first: next, last: shiftDate(next, days - 1) };
}

/** 换粒度时，范围里有今天就取今天，否则取首日。 */
export function switchKind(period: Period, kind: Kind, today: string): Period {
  const [first, last] = periodDays(period, today);
  return fitPeriod({ kind, day: first <= today && today <= last ? today : first }, today);
}

export function samePeriod(a: Period, b: Period) {
  if (a.kind === 'range' || b.kind === 'range') return a.kind === b.kind && 'first' in a && 'first' in b && a.first === b.first && a.last === b.last;
  return a.kind === b.kind && a.day === b.day;
}

export function readPeriod(params: URLSearchParams): Period {
  const first = params.get('from'), last = params.get('to');
  if (first && last) return isDay(first) && isDay(last) && first >= earliest && first <= last ? { kind: 'range', first, last } : { kind: 'day' };
  const kind = params.get('by') ?? params.get('period');
  const day = params.get('day');
  const anchor = day && isDay(day) && day >= earliest ? { day } : {};
  return kind === 'week' || kind === 'month' ? { kind, ...anchor } : { kind: 'day', ...anchor };
}

export function writePeriod(params: URLSearchParams, period: Period) {
  for (const key of ['period', 'by', 'day', 'from', 'to']) params.delete(key);
  if (period.kind === 'range') {
    params.set('from', period.first);
    params.set('to', period.last);
    return;
  }
  if (period.kind !== 'day') params.set('by', period.kind);
  if (period.day) params.set('day', period.day);
}

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
/** “12月29日”，不在今年时带上年份。 */
export function dayLabel(day: string, today: string) {
  const [year, month, date] = day.split('-').map(Number);
  return `${year === Number(today.slice(0, 4)) ? '' : `${year}年`}${month}月${date}日`;
}

export function periodLabel(period: Period, today: string): { name: string; dates: string } {
  const [first, last] = periodDays(period, today);
  const span = first === last ? dayLabel(first, today) : `${dayLabel(first, today)} – ${dayLabel(last, today)}`;
  if (period.kind === 'range') return { name: `${dayCount(first, last)} 天`, dates: span };
  const current = !period.day;
  const previous = !current && shiftDate(last, 1) === periodDays({ kind: period.kind }, today)[0];
  if (period.kind === 'day') return { name: current ? '今天' : previous ? '昨天' : weekdays[weekday(first)], dates: span };
  if (period.kind === 'week') return { name: current ? '本周' : previous ? '上周' : '', dates: span };
  return { name: current ? '本月' : previous ? '上月' : '', dates: `${first.slice(0, 4)}年${Number(first.slice(5, 7))}月` };
}

/** 时间线窗口写进网址：毫秒起止。 */
export function readWindow(value: string | null): StatsRange | undefined {
  const match = /^(\d{1,15})-(\d{1,15})$/.exec(value ?? '');
  if (match && +match[1] < +match[2]) return { from: +match[1], to: +match[2] };
}

export function windowLabel({ from, to }: StatsRange, zone: Zone, clock: (ms: number) => string) {
  const a = dateKey(from, zone), b = dateKey(to - 1, zone);
  const end = clock(to) === '00:00' ? '24:00' : clock(to);
  if (a === b) return `${clock(from)} – ${end}`;
  const day = (key: string) => key.slice(5).replace('-', '/');
  return clock(from) === '00:00' && end === '24:00' ? `${day(a)} – ${day(b)}` : `${day(a)} ${clock(from)} – ${day(b)} ${end}`;
}
