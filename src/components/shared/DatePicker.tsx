/**
 * DatePicker —— 自研日期选择器（替代原生 <input type="date">）。
 *
 * 视觉复用全局 token（颜色/圆角/间距/字体），与 Tab、按钮同一套语言，深浅双态
 * 自动跟随 `data-theme`。行为：月份切换 + 年份快速跳转、禁用未来日期（可选禁用
 * 无数据日期）、方向键移动 / Enter 选中 / Esc 关闭、点击外部关闭。
 *
 * 定位用「相对容器 + 绝对弹层」（与 TopBar 应用筛选菜单同款），不 portal 到 body：
 * 弹层需紧贴触发器、随其滚动，portal + 手动定位反而要处理更多边界。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { formatAnchor, parseAnchor } from "../../data/ranges";
import { useToday } from "../../store/context";

/** 周一起，与应用其它处（aggregate.ts 的 mondayIndex）同约定。 */
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

interface DatePickerProps {
  /** 'YYYY-MM-DD'；空串显示 placeholder */
  value: string;
  onChange: (date: string) => void;
  /** 最早可选日期（含，'YYYY-MM-DD'）。默认无下限。 */
  minDate?: string;
  /** 最晚可选日期（含）。默认今天（useToday，全局当日基准）。 */
  maxDate?: string;
  /** 额外禁用某日期（返回 true 禁用），如「无数据」的日期。 */
  isDateDisabled?: (date: string) => boolean;
  placeholder?: string;
  /** 顶栏可展示当前周期的文案，选值仍是本地日期。 */
  triggerLabel?: ReactNode;
  hint?: string;
}

export default function DatePicker({
  value,
  onChange,
  minDate,
  maxDate,
  isDateDisabled,
  placeholder = "选择日期",
  triggerLabel,
  hint,
}: DatePickerProps) {
  const today = useToday();
  const max = maxDate ?? today;

  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<string>(value || today);
  const [pickingYear, setPickingYear] = useState(false);
  // 视图始终取自光标，避免翻月后按 Enter 仍选中上个月的日期。
  const current = parseAnchor(cursor);
  const view = { year: current.getFullYear(), month: current.getMonth() };

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  function openPicker() {
    setCursor(value || today);
    setPickingYear(false);
    setOpen(true);
  }

  // 点击外部 / Esc 关闭。
  useEffect(() => {
    if (!open) return;
    function onOutside(e: Event) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onOutside);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onOutside);
    };
  }, [open]);

  // 打开后聚焦网格，方向键 / Enter 直接可用。
  useEffect(() => {
    if (open && !pickingYear) gridRef.current?.focus();
  }, [open, pickingYear]);

  function isDisabled(date: string): boolean {
    if (minDate && date < minDate) return true;
    if (date > max) return true;
    if (isDateDisabled && isDateDisabled(date)) return true;
    return false;
  }

  function select(date: string) {
    if (isDisabled(date)) return;
    onChange(date);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function moveCursor(date: Date) {
    const next = formatAnchor(date);
    if (next > max) setCursor(max);
    else if (minDate && next < minDate) setCursor(minDate);
    else setCursor(next);
  }

  function shiftMonth(delta: number) {
    const month = view.month + delta;
    const lastDay = new Date(view.year, month + 1, 0).getDate();
    moveCursor(new Date(view.year, month, Math.min(current.getDate(), lastDay)));
  }

  function onGridKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" || e.key === " ") {
      // 子按钮有原生键盘激活行为，不能让父网格再提交一次。
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      select(cursor);
      return;
    }
    if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      e.currentTarget.focus();
      shiftMonth(e.key === "PageUp" ? -1 : 1);
      return;
    }
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[e.key];
    if (!offset) return;
    e.preventDefault();
    e.currentTarget.focus();
    moveCursor(new Date(view.year, view.month, current.getDate() + offset));
  }

  // 6×7 网格：展示月首日对齐到周一起排。
  const cells = useMemo(() => {
    const first = new Date(view.year, view.month, 1);
    const offset = (first.getDay() + 6) % 7; // 周一=0
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
    return Array.from({ length: 42 }, (_, i) =>
      formatAnchor(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)),
    );
  }, [view.year, view.month]);

  // 年份快速跳转：以 max 年为上限，向下 20 年。
  const years = useMemo(() => {
    const top = parseAnchor(max).getFullYear();
    return Array.from({ length: 20 }, (_, i) => top - i);
  }, [max]);

  const maxD = parseAnchor(max);
  const canNextMonth =
    view.year < maxD.getFullYear() ||
    (view.year === maxD.getFullYear() && view.month < maxD.getMonth());

  const viewKey = `${view.year}-${String(view.month + 1).padStart(2, "0")}`;

  return (
    <div className="date-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`date-picker__trigger${value ? " has-value" : ""}`}
        onClick={() => (open ? setOpen(false) : openPicker())}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {triggerLabel ?? (
          <>
            <span className="date-picker__trigger-text">{value || placeholder}</span>
            <ChevronDown size={14} />
          </>
        )}
      </button>

      {open && (
        <div className="date-picker__popover" role="dialog" aria-label="选择日期">
          <div className="date-picker__head">
            <button
              type="button"
              className="date-picker__nav"
              onClick={() => shiftMonth(-1)}
              aria-label="上个月"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="date-picker__head-label"
              onClick={() => setPickingYear((v) => !v)}
              title="点击快速跳转年份"
            >
              {view.year}年{view.month + 1}月
            </button>
            <button
              type="button"
              className="date-picker__nav"
              onClick={() => shiftMonth(1)}
              disabled={!canNextMonth}
              aria-label="下个月"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {pickingYear ? (
            <div className="date-picker__years">
              {years.map((y) => (
                <button
                  key={y}
                  type="button"
                  className={`date-picker__year${y === view.year ? " is-active" : ""}`}
                  onClick={() => {
                    shiftMonth((y - view.year) * 12);
                    setPickingYear(false);
                  }}
                >
                  {y}
                </button>
              ))}
            </div>
          ) : (
            <>
              {hint && <div className="date-picker__hint">{hint}</div>}
              <div className="date-picker__weekdays">
                {WEEKDAYS.map((w) => (
                  <span key={w} className="date-picker__weekday">
                    {w}
                  </span>
                ))}
              </div>
              <div className="date-picker__grid" ref={gridRef} tabIndex={0} aria-label={cursor} onKeyDown={onGridKeyDown}>
                {cells.map((date) => {
                  if (!date.startsWith(viewKey)) {
                    return <span key={date} className="date-picker__cell date-picker__cell--muted" />;
                  }
                  const disabled = isDisabled(date);
                  const cls = [
                    "date-picker__cell",
                    date === today ? "is-today" : "",
                    date === value ? "is-selected" : "",
                    date === cursor ? "is-cursor" : "",
                    disabled ? "is-disabled" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <button
                      key={date}
                      type="button"
                      className={cls}
                      disabled={disabled}
                      tabIndex={-1}
                      aria-label={date}
                      aria-pressed={date === value}
                      onClick={() => select(date)}
                    >
                      {parseAnchor(date).getDate()}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
