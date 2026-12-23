import { tr, monthYear, isEnglish, isChinese } from "../i18n";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Copy, Minus, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  useContextState,
  useContextActions,
  useHistoryDepth,
  useToday,
  KIND_LABEL,
  PAGE_KIND_CAP,
  PAGE_TOPBAR_CAP,
  adaptKind,
  normalizeAnchor,
  type AdaptedRange,
  type RangeKind,
} from "../store/context";
import { parseAnchor } from "../data/ranges";
import { isWindowHidden, onWindowVisibilityChange } from "../utils/windowVisibility";
import AppFilter from "./topbar/AppFilter";
import TopBarTools from "./topbar/TopBarTools";
import DatePicker from "./shared/DatePicker";
import Tooltip from "./shared/Tooltip";

const isWindows =
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

const KIND_ORDER: RangeKind[] = ["day", "week", "month"];
const REPORT_KINDS = [...KIND_ORDER, "year"] as const;
const CURRENT_LABEL = { get day() { return tr("今天"); }, get week() { return tr("本周"); }, get month() { return tr("本月"); } };
const PERIOD_LABEL = { day: "天", week: "周", month: "个月" };

function periodLabel(kind: RangeKind, anchor: string, today: string) {
  const start = parseAnchor(anchor);
  const year = start.getFullYear();
  const month = start.getMonth() + 1;
  if (kind === "month") return monthYear(year, month);

  if (isEnglish()) {
    const end = new Date(year, start.getMonth(), start.getDate() + 6);
    const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
    const suffix = year !== parseAnchor(today).getFullYear() ? `, ${year}` : "";
    if (kind === "day") return format.format(start) + suffix;
    if (year !== end.getFullYear()) {
      return `${format.format(start)}, ${year} – ${format.format(end)}, ${end.getFullYear()}`;
    }
    const last = end.getMonth() === start.getMonth() ? end.getDate() : format.format(end);
    return `${format.format(start)} – ${last}${suffix}`;
  }
  const includeYear = year !== parseAnchor(today).getFullYear();
  if (kind === "day") return includeYear
    ? tr("{0}年{1}月{2}日", year, month, start.getDate())
    : tr("{0}月{1}日", month, start.getDate());
  const end = new Date(year, start.getMonth(), start.getDate() + 6);
  const prefix = includeYear ? tr("{0}年", year) : "";
  return prefix + (end.getMonth() === start.getMonth()
    ? tr("{0}月{1} – {2}日", month, start.getDate(), end.getDate())
    : tr("{0}月{1} – {2}月{3}日", month, start.getDate(), end.getMonth() + 1, end.getDate()));
}

function KindSwitch({ kind }: { kind: RangeKind }) {
  const { page, annualArchive } = useContextState();
  const actions = useContextActions();
  const cap = PAGE_KIND_CAP[page];
  const kinds = page === "report" ? REPORT_KINDS : KIND_ORDER;
  const activeKind = annualArchive ? "year" : kind;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = buttons[(index + offset + buttons.length) % buttons.length];
    next.focus();
    next.click();
  }

  return (
    <div className="topbar__kind" data-tour="time-range" role="group" aria-label={tr("时间粒度")} onKeyDown={onKeyDown}>
      <span
        className="topbar__kind-indicator"
        aria-hidden
        style={{ transform: `translateX(calc(${kinds.findIndex((k) => k === activeKind)} * (100% + var(--kind-gap))))` }}
      />
      {kinds.map((k) => {
        const enabled = k === "year" || cap.includes(k);
        const title = enabled ? undefined : tr("当前页面仅支持按{0}查看", cap.map((c) => KIND_LABEL[c]).join(tr("、")));
        return (
          <Tooltip key={k} content={title}>
            <button
              type="button"
              data-tauri-drag-region="false"
              className="topbar__kind-btn"
              aria-pressed={activeKind === k}
              aria-description={title}
              disabled={!enabled}
              onClick={() => actions.setKind(k)}
            >
              {k === "year" ? tr("年") : KIND_LABEL[k]}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

function PeriodNavigation({ range }: { range: AdaptedRange }) {
  const { kind, anchor } = range;
  const { page } = useContextState();
  const actions = useContextActions();
  const today = useToday();
  const atCurrentAnchor = normalizeAnchor(kind, today) === anchor;
  const unit = isEnglish() ? kind : isChinese() ? PERIOD_LABEL[kind] : KIND_LABEL[kind];
  const previous = tr("上一{0}", unit);
  const next = tr("下一{0}", unit);

  return (
    <>
      <div className="topbar__period" data-kind={kind} role="group" aria-label={tr("日期导航")}>
        <Tooltip content={previous}>
          <button
            type="button"
            data-tauri-drag-region="false"
            className="topbar__nav-btn"
            onClick={() => actions.stepAnchor(-1)}
            aria-label={previous}
          >
            <ChevronLeft size={16} />
          </button>
        </Tooltip>
        <DatePicker
          key={page}
          value={anchor}
          onChange={actions.setAnchor}
          hint={kind === "day" ? undefined : tr("选择日期，查看所在{0}", KIND_LABEL[kind])}
          triggerLabel={
            <>
              <CalendarDays size={15} aria-hidden />
              <span className="topbar__anchor-label">{periodLabel(kind, anchor, today)}</span>
            </>
          }
        />
        <Tooltip content={atCurrentAnchor ? tr("没有未来的数据") : next}>
          <button
            type="button"
            data-tauri-drag-region="false"
            className="topbar__nav-btn"
            onClick={() => actions.stepAnchor(1)}
            disabled={atCurrentAnchor}
            aria-label={next}
          >
            <ChevronRight size={16} />
          </button>
        </Tooltip>
      </div>
      <button
        type="button"
        data-tauri-drag-region="false"
        className="topbar__today-btn"
        onClick={actions.goToday}
        disabled={atCurrentAnchor}
      >
        {CURRENT_LABEL[kind]}
      </button>
    </>
  );
}

export default function TopBar() {
  const state = useContextState();
  const { page, annualArchive } = state;
  const range = adaptKind(page, state, useToday());
  const actions = useContextActions();
  const historyDepth = useHistoryDepth();
  const { timeRange, appFilter } = PAGE_TOPBAR_CAP[page];

  return (
    <div className="topbar" data-tauri-drag-region>
      {timeRange && <KindSwitch kind={range.kind} />}
      {timeRange && !annualArchive && <PeriodNavigation range={range} />}
      <AppFilter visible={appFilter && !annualArchive} range={range} />
      <TopBarTools />
      <div className="topbar__spacer" data-tauri-drag-region />
      <TopBarTools placement="trailing" />

      <Tooltip content={tr("返回上一步")}>
        <button
          type="button"
          data-tauri-drag-region="false"
          className="topbar__back-btn"
          onClick={actions.back}
          disabled={historyDepth === 0}
          aria-label={tr("返回")}
        >
          <ArrowLeft size={17} />
        </button>
      </Tooltip>

      {isWindows && <WindowControls />}
    </div>
  );
}

type WindowAction = "minimize" | "toggleMaximize" | "close";

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [active, setActive] = useState<{ action: WindowAction; trigger: "hover" | "focus" } | null>(null);

  function dismiss() {
    setActive(null);
  }

  useEffect(() => {
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    function updateMaximized() {
      win.isMaximized().then((value) => {
        if (!disposed) setMaximized(value);
      }).catch(() => {});
    }

    updateMaximized();
    const stopWatching = onWindowVisibilityChange(dismiss);
    window.addEventListener("blur", dismiss);
    win
      .onResized(updateMaximized)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      stopWatching();
      window.removeEventListener("blur", dismiss);
      unlisten?.();
    };
  }, []);

  const win = getCurrentWindow();

  // 窗口隐藏或改变位置时可能收不到 mouseleave，恢复时 :hover 也可能仍为真。
  // 等新的指针移动才重新高亮。鼠标点击不抢焦点，Tab 仍可立即显示提示。
  function control(action: WindowAction, label: string, icon: ReactNode) {
    const trigger = active?.action === action ? active.trigger : null;
    return (
      <Tooltip content={label} trigger={trigger}>
        <button
          className={action === "close" ? "topbar__winbtn topbar__winbtn--close" : "topbar__winbtn"}
          data-tauri-drag-region="false"
          data-hovered={trigger === "hover" || undefined}
          aria-label={label}
          onPointerMove={(event) => {
            if (trigger !== "hover" && !event.buttons && !isWindowHidden()) {
              setActive({ action, trigger: "hover" });
            }
          }}
          onPointerLeave={() => { if (trigger === "hover") dismiss(); }}
          onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible") && !isWindowHidden()) {
              setActive({ action, trigger: "focus" });
            }
          }}
          onBlur={() => { if (trigger === "focus") dismiss(); }}
          onClick={() => {
            dismiss();
            void win[action]();
          }}
        >
          {icon}
        </button>
      </Tooltip>
    );
  }

  return (
    <div className="topbar__winctrls">
      {control("minimize", tr("最小化"), <Minus size={14} strokeWidth={1.5} />)}
      {control(
        "toggleMaximize",
        maximized ? tr("还原") : tr("最大化"),
        maximized ? <Copy size={12} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />,
      )}
      {control("close", tr("关闭"), <X size={14} strokeWidth={1.5} />)}
    </div>
  );
}
