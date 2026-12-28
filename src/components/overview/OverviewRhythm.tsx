import { tr } from "../../i18n";
import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { formatIntensity, intensityVar } from "../../analytics";
import { fetchHourlyHeartbeats } from "../../data/client";
import { toMs } from "../../data/ranges";
import { useContextState, type RangeKind } from "../../store/context";
import { formatDurationCompact } from "../../utils/format";
import { coverageLabel, HOUR, type Slot } from "./overviewData";
import "./OverviewRhythm.css";

interface RhythmProps {
  kind: RangeKind;
  anchor: string;
  slots: Slot[];
  highlight: ReadonlySet<number> | null;
  cursor: number | null;
  onOpen: (slot: Slot) => void;
  onCursor: (index: number | null) => void;
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const index = items.indexOf(event.target as HTMLButtonElement);
  const last = items.length - 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? last
    : event.key === "ArrowLeft" ? Math.max(0, index - 1) : Math.min(last, index + 1);
  items[next]?.focus();
}

export default function OverviewRhythm({ kind, anchor, slots, highlight, cursor, onCursor, onOpen }: RhythmProps) {
  const { appId } = useContextState();
  const hourly = kind === "day";
  const currentHour = hourly ? slots.find((s) => s.current)?.key : undefined;
  const [focus, setFocus] = useState<number | null>(null);
  const [heartbeat, setHeartbeat] = useState<{ anchor: string; hours: Set<number> } | null>(null);

  // 心跳是全局采集状态。筛选应用时，其他应用的心跳不能充当所选应用的记录。
  const checkHeartbeat = hourly && !appId;
  useEffect(() => {
    if (!checkHeartbeat) return;
    let cancelled = false;
    fetchHourlyHeartbeats(toMs("day", anchor))
      .then((rows) => {
        if (cancelled) return;
        const hours = new Set<number>();
        for (const row of rows) if (row.has_heartbeat) hours.add(new Date(row.hour_start).getHours());
        setHeartbeat({ anchor, hours });
      })
      .catch((error) => console.error(tr("概览心跳数据获取失败"), error));
    return () => { cancelled = true; };
  }, [checkHeartbeat, anchor, currentHour]);

  const hours = checkHeartbeat && heartbeat?.anchor === anchor ? heartbeat.hours : null;
  const emptyLabel = appId ? tr("该应用无记录") : hours ? tr("未采集") : tr("无记录");
  const tabStop = slots.find((s) => s.key === focus && !s.future)
    ?? slots.find((s) => s.current)
    ?? slots.find((s) => s.foregroundMs > 0)
    ?? slots[0];
  const ceiling = Math.max(hourly ? HOUR : 2 * HOUR, ...slots.map((s) => s.foregroundMs));
  const scale = hourly && ceiling <= HOUR ? HOUR : Math.ceil(ceiling / (2 * HOUR)) * 2 * HOUR;
  const labels = hourly ? [tr("60分"), tr("30分")] : [`${scale / HOUR}h`, `${scale / HOUR / 2}h`];
  const ticks = hourly ? [0, 6, 12, 18, 24] : [1, 5, 10, 15, 20, 25, slots.length];
  // 从底部滑入裁切区，改变时长时保持柱顶圆角和图表比例。
  const barPosition = (ms: number) => `translateY(${(1 - (ms ? Math.max(.025, ms / scale) : 0)) * 100}%)`;

  const cells = slots.map((slot) => {
    const { key, label, foregroundMs, activeMs, intensity, future } = slot;
    const state = future ? "future" : foregroundMs ? "data" : hours?.has(key) ? "idle" : "empty";
    const missing = coverageLabel(slot.coverage);
    const activity = missing || (!activeMs ? tr("无输入") : tr("强度 {0}", formatIntensity(intensity)));
    const detail = future ? tr("未到来") : state === "idle" ? tr("有采集，无输入") : !foregroundMs ? emptyLabel
      : tr("前台 {0}，活跃 {1}，{2}", formatDurationCompact(foregroundMs), slot.coverage === "none" ? "—" : formatDurationCompact(activeMs), activity);
    const title = hourly ? `${label} – ${String(key + 1).padStart(2, "0")}:00` : `${label} ${slot.weekday}`;
    return { ...slot, title, state, activity, detail };
  });
  const active = cursor == null ? null : cells[cursor];
  const pointer = cursor == null ? 0 : (cursor + .5) / slots.length;
  return (
    <div className="ov-rhythm" data-kind={kind} style={{ "--slots": slots.length } as CSSProperties}>
      <div className="ov-rhythm__axis" aria-hidden>
        <span>{labels[0]}</span><span>{labels[1]}</span><span>0</span>
      </div>
      <div
        className="ov-rhythm__cells"
        role="toolbar"
        aria-label={hourly ? tr("每小时前台和活跃时长") : tr("每日前台和活跃时长")}
        onPointerLeave={() => onCursor(null)}
        onBlur={() => onCursor(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCursor(null);
          else moveFocus(e);
        }}
      >
        {cells.map(({ key, current, title, state, future, detail, foregroundMs, activeMs }, index) => (
          <button
            key={key}
            type="button"
            className="ov-rhythm__cell"
            data-state={state}
            data-linked={highlight ? highlight.has(key) : undefined}
            data-pointed={cursor === index || undefined}
            aria-label={tr("{0}，{1}", title, detail)}
            aria-description={future ? undefined : hourly ? tr("在时间线中查看") : tr("查看当日概览")}
            aria-current={current ? hourly ? "time" : "date" : undefined}
            disabled={future}
            tabIndex={tabStop.key === key ? 0 : -1}
            onPointerEnter={() => onCursor(future ? null : index)}
            onFocus={() => { setFocus(key); onCursor(index); }}
            onClick={() => onOpen(slots[index])}
          >
            <span className="ov-rhythm__bars" style={{ animationDelay: `${index * 12}ms` }}>
              <span className="ov-rhythm__total" style={{ transform: barPosition(foregroundMs) }} />
              <span className="ov-rhythm__active" style={{ transform: barPosition(activeMs) }} />
            </span>
          </button>
        ))}
        {active && (
          <div
            key={pointer < .5 ? "right" : "left"}
            className="ov-rhythm__tip"
            aria-hidden
            style={{ transform: `translateX(calc(${pointer * 100}cqi + ${pointer < .5 ? "14px" : "-100% - 14px"}))` }}
          >
            <strong>{active.title}</strong>
            {active.foregroundMs > 0 ? (
              <>
                <span>{tr("前台时长")} <b>{formatDurationCompact(active.foregroundMs)}</b></span>
                <span>{tr("活跃输入")} <b>{active.coverage === "none" ? "—" : formatDurationCompact(active.activeMs)}</b></span>
                <span className="ov-rhythm__intensity">
                  <i style={{ background: intensityVar(active.intensity) }} />{active.activity}
                </span>
              </>
            ) : <span>{active.detail}</span>}
          </div>
        )}
      </div>
      <div className="ov-rhythm__ticks" aria-hidden>
        {kind === "week"
          ? slots.map(({ key, weekday, current }) => <span key={key} data-current={current}>{weekday}</span>)
          : ticks.map((tick) => (
            <span key={tick} style={{ gridColumn: hourly ? Math.min(tick + 1, slots.length) : tick }}>
              {hourly ? `${String(tick).padStart(2, "0")}:00` : tick}
            </span>
          ))}
      </div>
    </div>
  );
}
