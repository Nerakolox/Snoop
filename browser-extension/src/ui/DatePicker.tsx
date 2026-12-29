import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { shiftDate } from './format';
import { useIndicator } from './Motion';
import { usePopover } from './Popover';
import { canStep, dayLabel, periodDays, periodLabel, samePeriod, stepPeriod, switchKind, type Kind, type Period } from './period';
import '../ui-styles/controls.css';

const earliest = '1970-01-01';
const kinds: Record<Kind, { name: string; unit: string; now: string }> = {
  day: { name: '日', unit: '天', now: '今天' }, week: { name: '周', unit: '周', now: '本周' }, month: { name: '月', unit: '月', now: '本月' },
};
const clampDay = (day: string, today: string) => day > today ? today : day < earliest ? earliest : day;
function shiftMonth(day: string, months: number) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

type Pick = { mode: Kind; onPick: (day: string) => void } | { mode: 'range'; onRange: (first: string, last: string) => void };

/** 日历面板：日 / 周 / 月点一下即选，范围点两下。方向键移动，PageUp / PageDown 翻页。 */
function Calendar({ today, selected, ...pick }: { today: string; selected?: [string, string] } & Pick) {
  const byMonth = pick.mode === 'month';
  const [cursor, setCursor] = useState(clampDay(selected?.[1] ?? today, today));
  const [months, setMonths] = useState(byMonth);
  const [start, setStart] = useState<string>();
  const [hover, setHover] = useState<string>();
  const grid = useRef<HTMLDivElement>(null);
  const [year, month] = cursor.split('-').map(Number);
  // 打开和键盘移动时，焦点跟着光标走。
  const follow = useRef(true);
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [cursor, months]);
  const cells = useMemo(() => {
    const first = `${cursor.slice(0, 7)}-01`;
    const offset = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => shiftDate(first, i - offset));
  }, [cursor.slice(0, 7)]);

  const page = (dir: number) => setCursor(clampDay(shiftMonth(cursor, dir * (months ? 12 : 1)), today));
  function choose(day: string) {
    if (pick.mode !== 'range') return pick.onPick(day);
    if (!start) { setStart(day); setCursor(day); return; }
    pick.onRange(start < day ? start : day, start < day ? day : start);
  }
  function chooseMonth(index: number) {
    const day = `${year}-${String(index + 1).padStart(2, '0')}-01`;
    if (byMonth) return choose(day);
    follow.current = true;
    setCursor(clampDay(day, today)); setMonths(false);
  }
  function onKeyDown(e: KeyboardEvent) {
    const steps: Record<string, number> = months ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }
      : { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const paging = e.key === 'PageUp' ? -1 : e.key === 'PageDown' ? 1 : 0;
    if (!steps[e.key] && !paging) return;
    e.preventDefault();
    follow.current = true;
    if (paging) page(paging);
    else setCursor(clampDay(months ? shiftMonth(cursor, steps[e.key]) : shiftDate(cursor, steps[e.key]), today));
  }
  const end = hover ?? cursor;
  const [from, to] = pick.mode === 'range' && start ? (start < end ? [start, end] : [end, start]) : selected ?? ['', ''];
  const nextBlocked = months ? year >= +today.slice(0, 4) : cursor.slice(0, 7) >= today.slice(0, 7);
  const unit = months ? '年' : '月';
  return <div className="calendar">
    <div className="calendar-head">
      <button type="button" className="web-icon" aria-label={`上一${unit}`} onClick={() => page(-1)}><ChevronLeft size={16} aria-hidden /></button>
      <button type="button" className="calendar-title" aria-live="polite" disabled={byMonth} onClick={() => { follow.current = true; setMonths(!months); }}>
        {year}年{!months && `${month}月`}{!byMonth && <ChevronDown size={13} aria-hidden />}
      </button>
      <button type="button" className="web-icon" aria-label={`下一${unit}`} disabled={nextBlocked} onClick={() => page(1)}><ChevronRight size={16} aria-hidden /></button>
    </div>
    {months ? <div ref={grid} className="calendar-months" onKeyDown={onKeyDown}>{Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      return <button key={key} type="button" tabIndex={i + 1 === month ? 0 : -1} disabled={key > today.slice(0, 7)}
        aria-current={key === today.slice(0, 7) ? 'date' : undefined}
        aria-pressed={byMonth && !!selected && key === selected[0].slice(0, 7)} onClick={() => chooseMonth(i)}>{i + 1}月</button>;
    })}</div> : <>
      <div className="calendar-week" aria-hidden>{['一', '二', '三', '四', '五', '六', '日'].map(d => <span key={d}>{d}</span>)}</div>
      <div ref={grid} className="calendar-days" data-mode={pick.mode} onKeyDown={onKeyDown} onPointerLeave={() => setHover(undefined)}>{cells.map(day => {
        const inside = day >= from && day <= to;
        return <button key={day} type="button" tabIndex={day === cursor ? 0 : -1} disabled={day > today || day < earliest}
          data-other={day.slice(0, 7) !== cursor.slice(0, 7)} data-edge={day === from ? (day === to ? 'both' : 'first') : day === to ? 'last' : undefined}
          aria-label={dayLabel(day, today)} aria-current={day === today ? 'date' : undefined} aria-pressed={inside}
          onPointerEnter={() => setHover(day)} onClick={() => choose(day)}>{+day.slice(8)}</button>;
      })}</div>
    </>}
    {pick.mode === 'range' && <p className="calendar-hint" role="status">{start ? '再点一天作为结束' : '点一天作为开始'}</p>}
  </div>;
}

function Shortcuts({ today, choose }: { today: string; choose: (first: string, last: string) => void }) {
  return <>{[7, 30].map(days => <button key={days} type="button" onClick={() => choose(shiftDate(today, 1 - days), today)}>近 {days} 天</button>)}</>;
}

export function DateControls({ period, today, utc, change }: {
  period: Period; today: string; utc: boolean; change: (period: Period) => void;
}) {
  const { open, setOpen, close, root, trigger } = usePopover();
  const [ranging, setRanging] = useState(false);
  const range = period.kind === 'range';
  const { name, dates } = periodLabel(period, today);
  const current = range ? { kind: 'day' as const } : { kind: period.kind };
  const atCurrent = samePeriod(period, current);
  const step = (dir: 1 | -1) => {
    const label = `${dir < 0 ? '上' : '下'}${range ? '一段' : `一${kinds[period.kind].unit}`}`;
    const enabled = canStep(period, dir, today);
    const Arrow = dir < 0 ? ChevronLeft : ChevronRight;
    return <button type="button" className="web-icon" aria-label={label} aria-disabled={!enabled} data-tip={enabled ? label : dir > 0 ? '没有未来的数据' : '没有更早的日期'}
      onClick={() => { if (enabled) change(stepPeriod(period, dir, today)); }}><Arrow size={17} aria-hidden /></button>;
  };
  const choose = (next: Period) => { change(next); close(); };
  const selected = periodDays(period, today);
  return <div className="web-dates">
    <div ref={useIndicator<HTMLDivElement>(period.kind)} className="web-segmented" role="group" aria-label="统计周期" onKeyDown={e => {
      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      if (!dir) return;
      const buttons = [...e.currentTarget.querySelectorAll('button')];
      const next = buttons[buttons.indexOf(e.target as HTMLButtonElement) + dir];
      next?.focus(); next?.click();
    }}>
      {(Object.keys(kinds) as Kind[]).map(kind => <button key={kind} type="button" aria-pressed={period.kind === kind}
        onClick={() => { if (period.kind !== kind) change(switchKind(period, kind, today)); }}>{kinds[kind].name}</button>)}
    </div>
    <div ref={root} className="date-step">
      {step(-1)}
      <button ref={trigger} type="button" className="date-label" aria-haspopup="dialog" aria-expanded={open}
        aria-label={`选择日期，当前${name} ${dates}`} onClick={() => { setRanging(range); setOpen(!open); }}>
        <CalendarDays size={15} aria-hidden /><b>{dates}</b>{name && <span>{name}</span>}{utc && <span>UTC</span>}
      </button>
      {step(1)}
      {open && <div className="popover date-popover" role="dialog" aria-label="选择日期">
        {ranging ? <Calendar key="range" mode="range" today={today} selected={range ? selected : undefined}
          onRange={(first, last) => choose({ kind: 'range', first, last })} />
          : <Calendar key={period.kind} mode={range ? 'day' : period.kind} today={today} selected={[selected[0], selected[1]]}
            onPick={day => choose(switchKind({ kind: 'day', day }, range ? 'day' : period.kind, today))} />}
        <div className="calendar-foot">
          <Shortcuts today={today} choose={(first, last) => choose({ kind: 'range', first, last })} />
          <button type="button" aria-pressed={ranging} onClick={() => setRanging(!ranging)}>自选范围</button>
        </div>
      </div>}
    </div>
    <button type="button" className="date-now" disabled={atCurrent} onClick={() => change(current)}>{kinds[current.kind].now}</button>
  </div>;
}

/** 表单里的日期范围，值通过隐藏字段 start / end 提交。 */
export function RangeField({ label, today, onChange }: { label: string; today: string; onChange?: (range?: [string, string]) => void }) {
  const { open, setOpen, close, root, trigger } = usePopover();
  const [value, setValue] = useState<[string, string]>();
  const update = (range?: [string, string]) => { setValue(range); onChange?.(range); close(); };
  const choose = (first: string, last: string) => update([first, last]);
  return <div ref={root} className="range-field">
    <button ref={trigger} type="button" className="range-trigger" aria-haspopup="dialog" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
      <CalendarDays aria-hidden />{value ? `${dayLabel(value[0], today)}${value[0] === value[1] ? '' : ` – ${dayLabel(value[1], today)}`}` : <span>选择日期范围</span>}
    </button>
    {value && <><input type="hidden" name="start" value={value[0]} /><input type="hidden" name="end" value={value[1]} /></>}
    {open && <div className="popover date-popover" role="dialog" aria-label={label}>
      <Calendar mode="range" today={today} selected={value} onRange={choose} />
      <div className="calendar-foot">
        <Shortcuts today={today} choose={choose} />
        <button type="button" disabled={!value} onClick={() => update()}>清空</button>
      </div>
    </div>}
  </div>;
}
