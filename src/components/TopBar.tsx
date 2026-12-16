import { useEffect, useState, type KeyboardEvent } from "react";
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
import AppFilter from "./topbar/AppFilter";
import TopBarTools from "./topbar/TopBarTools";
import DatePicker from "./shared/DatePicker";
import Tooltip from "./shared/Tooltip";

const isWindows =
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

const KIND_ORDER: RangeKind[] = ["day", "week", "month"];
const REPORT_KINDS = [...KIND_ORDER, "year"] as const;
const CURRENT_LABEL = { day: "今天", week: "本周", month: "本月" };
const PERIOD_LABEL = { day: "天", week: "周", month: "个月" };

function periodLabel(kind: RangeKind, anchor: string, today: string) {
  const start = parseAnchor(anchor);
  const year = start.getFullYear();
  const month = start.getMonth() + 1;
  if (kind === "month") return `${year}年${month}月`;

  const prefix = year === parseAnchor(today).getFullYear() ? "" : `${year}年`;
  const day = `${prefix}${month}月${start.getDate()}`;
  if (kind === "day") return `${day}日`;
  const end = new Date(year, start.getMonth(), start.getDate() + 6);
  const endMonth = end.getMonth() === start.getMonth() ? "" : `${end.getMonth() + 1}月`;
  return `${day} – ${endMonth}${end.getDate()}日`;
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
    <div className="topbar__kind" role="group" aria-label="时间粒度" onKeyDown={onKeyDown}>
      <span
        className="topbar__kind-indicator"
        aria-hidden
        style={{ transform: `translateX(calc(${kinds.findIndex((k) => k === activeKind)} * (100% + var(--kind-gap))))` }}
      />
      {kinds.map((k) => {
        const enabled = k === "year" || cap.includes(k);
        const title = enabled ? undefined : `当前页面仅支持按${cap.map((c) => KIND_LABEL[c]).join("、")}查看`;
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
              {k === "year" ? "年" : KIND_LABEL[k]}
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
  const previous = `上一${PERIOD_LABEL[kind]}`;
  const next = `下一${PERIOD_LABEL[kind]}`;

  return (
    <>
      <div className="topbar__period" data-kind={kind} role="group" aria-label="日期导航">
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
          hint={kind === "day" ? undefined : `选择日期，查看所在${KIND_LABEL[kind]}`}
          triggerLabel={
            <>
              <CalendarDays size={15} aria-hidden />
              <span className="topbar__anchor-label">{periodLabel(kind, anchor, today)}</span>
            </>
          }
        />
        <Tooltip content={atCurrentAnchor ? "没有未来的数据" : next}>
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

      <Tooltip content="返回上一步">
        <button
          type="button"
          data-tauri-drag-region="false"
          className="topbar__back-btn"
          onClick={actions.back}
          disabled={historyDepth === 0}
          aria-label="返回"
        >
          <ArrowLeft size={17} />
        </button>
      </Tooltip>

      {isWindows && <WindowControls />}
    </div>
  );
}

function WindowControls() {
  const [maximized, setMaximized] = useState(false);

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
    win
      .onResized(updateMaximized)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const win = getCurrentWindow();

  return (
    <div className="topbar__winctrls">
      <Tooltip content="最小化">
        <button
          className="topbar__winbtn"
          data-tauri-drag-region="false"
          onClick={() => win.minimize()}
          aria-label="最小化"
        >
          <Minus size={14} strokeWidth={1.5} />
        </button>
      </Tooltip>
      <Tooltip content={maximized ? "还原" : "最大化"}>
        <button
          className="topbar__winbtn"
          data-tauri-drag-region="false"
          onClick={() => win.toggleMaximize()}
          aria-label={maximized ? "还原" : "最大化"}
        >
          {maximized ? <Copy size={12} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />}
        </button>
      </Tooltip>
      <Tooltip content="关闭">
        <button
          className="topbar__winbtn topbar__winbtn--close"
          data-tauri-drag-region="false"
          onClick={() => win.close()}
          aria-label="关闭"
        >
          <X size={14} strokeWidth={1.5} />
        </button>
      </Tooltip>
    </div>
  );
}
