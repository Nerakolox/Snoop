import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { computeIntensity, intensityVar, isActiveBucket, unionDurationMs } from "../../analytics";
import { fetchHourlyHeartbeats } from "../../data/client";
import { formatAnchor, parseAnchor, toMs } from "../../data/ranges";
import type { RawBucket } from "../../data/types";
import { normalizeAnchor, useContextActions, useContextState, useToday, type RangeKind } from "../../store/context";
import { formatDuration } from "../../utils/format";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";
import "./OverviewRhythm.css";

interface RhythmProps {
  kind: RangeKind;
  anchor: string;
  buckets: RawBucket[];
  /** 日视图按小时，周月视图按本地零点时间戳。 */
  highlight: ReadonlySet<number> | null;
}

const WEEKDAYS = "日一二三四五六";
const CURRENT_TITLES = { day: "今日节奏", week: "本周节奏", month: "本月节奏" };
const PAST_TITLES = { day: "当日节奏", week: "当周节奏", month: "当月节奏" };

function shortDuration(ms: number) {
  if (ms < 60_000) return ms < 1000 ? "<1秒" : `${Math.floor(ms / 1000)}秒`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}分`;
  return `${Number((ms / 3_600_000).toFixed(1))}h`;
}

// 使用本地日历逐日递进，夏令时切换的周也固定有七个零点。
function rhythmCells(kind: RangeKind, anchor: string, buckets: RawBucket[]) {
  const start = parseAnchor(anchor);
  const month = start.getMonth();
  const year = start.getFullYear();
  const hourly = kind === "day";
  const count = hourly ? 24 : kind === "week" ? 7 : new Date(year, month + 1, 0).getDate();
  const groups = new Map<number, RawBucket[]>();
  for (const bucket of buckets) {
    const date = new Date(bucket.bucket_start);
    const key = hourly ? date.getHours() : date.setHours(0, 0, 0, 0);
    const group = groups.get(key);
    if (group) group.push(bucket);
    else groups.set(key, [bucket]);
  }

  return Array.from({ length: count }, (_, i) => {
    const date = hourly ? start : new Date(year, month, start.getDate() + i);
    const key = hourly ? i : date.getTime();
    const group = groups.get(key) ?? [];
    const weekday = `周${WEEKDAYS[date.getDay()]}`;
    const label = hourly
      ? `${String(i).padStart(2, "0")}:00`
      : `${date.getMonth() + 1}月${date.getDate()}日 ${weekday}`;
    return {
      key,
      label,
      weekday,
      duration: unionDurationMs(group),
      intensity: computeIntensity(group),
      hasInput: group.some(isActiveBucket),
    };
  });
}

function RhythmLegend() {
  return (
    <span className="ov-rhythm__legend">
      弱
      {([1, 2, 3, 4] as const).map((level) => (
        <span key={level} style={{ background: intensityVar(level) }} />
      ))}
      强
      <span className="ov-rhythm__idle" />低活跃
      <span className="ov-rhythm__empty" />无记录
      <span className="ov-rhythm__future" />未到
    </span>
  );
}

function ticksFor(hourly: boolean, count: number) {
  return hourly
    ? [0, 6, 12, 18, 24].map((label) => ({ label, column: Math.min(label + 1, count) }))
    : [1, 5, 10, 15, 20, 25, count].map((label) => ({ label, column: label }));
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

export default function OverviewRhythm({ kind, anchor, buckets, highlight }: RhythmProps) {
  const actions = useContextActions();
  const toast = useToast();
  const { appId } = useContextState();
  const today = useToday();
  const currentAnchor = normalizeAnchor(kind, today);
  const current = currentAnchor === anchor;
  const hourly = kind === "day";
  const currentHour = current && hourly ? new Date().getHours() : -1;
  const now = hourly ? currentHour : parseAnchor(today).getTime();
  const cells = useMemo(() => rhythmCells(kind, anchor, buckets), [kind, anchor, buckets]);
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
      .catch((error) => console.error("概览心跳数据获取失败", error));
    return () => { cancelled = true; };
  }, [checkHeartbeat, anchor, currentHour]);

  const hours = checkHeartbeat && heartbeat?.anchor === anchor ? heartbeat.hours : null;
  const emptyLabel = appId ? "该应用无记录" : hours ? "未采集" : "无记录";
  const title = current ? CURRENT_TITLES[kind] : PAST_TITLES[kind];
  const hint = highlight
    ? `该应用出现于 ${highlight.size} ${hourly ? "个时段" : "天"}`
    : !hourly ? "点击日期查看当天" : appId ? "点击时段查看时间线" : "悬停应用查看对应时段";
  const tabStop = cells.find((cell) => cell.key === focus && (!current || cell.key <= now))
    ?? cells.find((cell) => cell.key === now)
    ?? cells.find((cell) => cell.duration > 0)
    ?? cells[0];

  function drillInto(key: number, label: string) {
    if (hourly) {
      actions.navigate({ page: "timeline", focusHour: key });
      toast.show({ message: `已跳转到 ${label} 的时间线`, undoLabel: "返回" });
    } else {
      actions.navigate({ kind: "day", anchor: formatAnchor(new Date(key)) });
      toast.show({ message: `已切换到 ${label}`, undoLabel: "返回" });
    }
  }

  const columns = { gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` };
  return (
    <section className="ov-rhythm" data-kind={kind}>
      <div className="ov-rhythm__head">
        <h3>{title}</h3>
        <span className="ov-rhythm__hint">{hint}</span>
        <RhythmLegend />
      </div>
      <div className="ov-rhythm__cells" style={columns} role="toolbar" aria-label={title} onKeyDown={moveFocus}>
        {cells.map(({ key, label, weekday, duration, intensity, hasInput }) => {
          const future = anchor > currentAnchor || (current && key > now);
          const idle = duration === 0 && hours?.has(key);
          const state = future ? "future" : duration > 0 ? "data" : idle ? "idle" : "empty";
          const activity = intensity > 0 ? `强度 ${intensity} 档` : hasInput ? "低活跃" : "无输入";
          const detail = future ? "未到来"
            : duration > 0 ? `前台 ${formatDuration(duration)} · ${activity}`
            : idle ? "有采集，无输入" : emptyLabel;
          const tip = `${label} · ${detail}`;
          return (
            <Tooltip key={key} content={tip} delay={120}>
              <button
                type="button"
                className={`ov-rhythm__cell ov-rhythm__${state}`}
                data-linked={highlight ? highlight.has(key) : undefined}
                data-level={intensity}
                aria-label={tip}
                aria-description={future ? undefined : hourly ? "在时间线中查看" : "查看当日概览"}
                aria-current={key === now ? hourly ? "time" : "date" : undefined}
                disabled={future}
                tabIndex={tabStop.key === key ? 0 : -1}
                onFocus={() => setFocus(key)}
                onClick={() => drillInto(key, label)}
                style={state === "data" ? { background: intensityVar(intensity) } : undefined}
              >
                {kind === "week" && (
                  <>
                    <span>{weekday}</span>
                    <strong>{!future && duration > 0 ? shortDuration(duration) : "—"}</strong>
                  </>
                )}
              </button>
            </Tooltip>
          );
        })}
      </div>
      {kind !== "week" && (
        <div className="ov-rhythm__ticks" style={columns} aria-hidden>
          {ticksFor(hourly, cells.length).map(({ label, column }) => (
            <span key={label} style={{ gridColumn: column }}>{label}</span>
          ))}
        </div>
      )}
    </section>
  );
}
