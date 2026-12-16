import { useEffect, useState } from "react";
import { ArrowRight, Clock3, Keyboard, MousePointer2, Route, type LucideIcon } from "lucide-react";
import {
  aggregateByDay,
  daysWithDataOf,
  durationByHourFromBuckets,
  isActiveBucket,
  MOUSE_PIXELS_PER_METER,
  ratioVerdict,
  unionDurationMs,
  type AppStat,
} from "../../analytics";
import { fetchKeyDetailsInRange } from "../../data/client";
import { toMs } from "../../data/ranges";
import type { RawBucket } from "../../data/types";
import { displayLabelByCode } from "../../keyboardLayout";
import { useContextActions, type RangeKind } from "../../store/context";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";

const HOUR = 3_600_000;

function compactCount(value: number) {
  if (value < 10_000) return value.toLocaleString("zh-CN");
  const [base, suffix] = value < 1e8 ? [1e4, "万"] as const : [1e8, "亿"] as const;
  return Number((value / base).toFixed(1)) + suffix;
}

// 峰值按有实际输入的时长比较。日视图比较小时，周、月比较自然日。
function activePeak(kind: RangeKind, active: RawBucket[]) {
  if (!active.length) return null;
  if (kind === "day") {
    const hours = durationByHourFromBuckets(active);
    const ms = Math.max(...hours);
    return { label: `${String(hours.indexOf(ms)).padStart(2, "0")}:00`, ms };
  }
  const peak = aggregateByDay(active).reduce((a, b) => a.foreground_ms >= b.foreground_ms ? a : b);
  const day = new Date(peak.day_ms);
  return { label: `${day.getMonth() + 1}月${day.getDate()}日`, ms: peak.foreground_ms };
}

export function summarize(kind: RangeKind, buckets: RawBucket[]) {
  let keys = 0, left = 0, right = 0, middle = 0, distance = 0;
  for (const bucket of buckets) {
    keys += bucket.key_total;
    left += bucket.mouse_left;
    right += bucket.mouse_right;
    middle += bucket.mouse_middle;
    distance += bucket.mouse_move_dist;
  }
  const active = buckets.filter(isActiveBucket);
  const foregroundMs = unionDurationMs(buckets);
  const activeMs = unionDurationMs(active);
  const days = daysWithDataOf(buckets);
  return {
    foregroundMs, activeMs, days,
    dailyMs: days ? foregroundMs / days : 0,
    peak: activePeak(kind, active),
    keys, left, right, clicks: left + right + middle,
    meters: distance / MOUSE_PIXELS_PER_METER,
  };
}

type Summary = ReturnType<typeof summarize>;

function MetricTitle({ icon: Icon, label, target }: { icon: LucideIcon; label: string; target: string }) {
  return (
    <span className="ov-metric-heading">
      <span className="ov-icon"><Icon size={15} strokeWidth={1.85} aria-hidden /></span>
      {label}
      <span className="ov-drill" aria-hidden><span>{target}</span><ArrowRight size={14} /></span>
    </span>
  );
}

function Duration({ ms }: { ms: number }) {
  const hours = Math.floor(ms / HOUR);
  const minutes = Math.floor(ms / 60_000) % 60;
  if (ms > 0 && ms < 60_000) {
    return <>{Math.round(ms / 1000) || "<1"}<small>秒</small></>;
  }
  return (
    <>
      {hours > 0 && <>{hours}<small>小时</small></>}
      {(minutes > 0 || hours === 0) && <>{minutes}<small>分</small></>}
    </>
  );
}

export function Foreground({ stats, kind }: { stats: Summary; kind: RangeKind }) {
  const actions = useContextActions();
  const toast = useToast();
  const { foregroundMs, activeMs, dailyMs, days } = stats;
  const percent = foregroundMs ? activeMs / foregroundMs * 100 : 0;
  const percentLabel = !foregroundMs ? "—" : percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`;
  return (
    <button
      type="button"
      className="ov-foreground"
      aria-description="查看时间线"
      onClick={() => {
        actions.navigate({ page: "timeline", focusHour: null });
        toast.show({ message: "已跳转到时间线", undoLabel: "返回" });
      }}
    >
      <MetricTitle icon={Clock3} label="前台时长" target="查看时间线" />
      <span className="ov-foreground-line">
        <span className="ov-number"><Duration ms={foregroundMs} /></span>
        <Tooltip content="有按键、点击或滚动的时长，占前台时长的比例">
          <span className="ov-active">
            <span className="ov-active-meta">
              <span>活跃输入 <b>{formatDurationCompact(activeMs)}</b></span>
              <span>{percentLabel}</span>
            </span>
            <span className="ov-active-track"><span style={{ width: `${percent}%` }} /></span>
          </span>
        </Tooltip>
      </span>
      {kind !== "day" && days > 0 && (
        <span className="ov-average">日均 {formatDurationCompact(dailyMs)} · 按有记录的 {days} 天计算</span>
      )}
    </button>
  );
}

function verdict(hours: number) {
  if (hours >= 9) return "妥妥的爆肝档，悠着点喵";
  if (hours >= 6) return "认真档，稳扎稳打喵";
  if (hours >= 3) return "正常档，张弛有度喵";
  return "摸鱼档，劳逸结合也不错喵";
}

export function CatNote({ stats, kind, period, appName, topApp }: {
  stats: Summary;
  kind: RangeKind;
  period: string;
  appName?: string;
  topApp?: AppStat;
}) {
  const { dailyMs, foregroundMs, activeMs, peak } = stats;
  const empty = !stats.days;
  const hours = dailyMs / HOUR;
  const app = appName || topApp?.app_name || topApp?.app_bundle_id;
  const title = kind === "day" ? "猫的每日速记" : kind === "week" ? "猫的每周速记" : "猫的每月速记";
  return (
    <aside className="ov-panel ov-note" aria-label={title}>
      <div className="ov-note-heading">
        <svg width="38" height="38" viewBox="-144 -144 288 288" aria-hidden>
          <g transform="rotate(-8)">
            <SnoopCatFace expression={empty ? "sleeping" : hours >= 9 ? "surprised" : "awake"} outlineWidth={7} />
          </g>
        </svg>
        <div>
          <h2>{title}</h2>
          <span>{period} · 本地观察</span>
        </div>
      </div>
      <p className="ov-note-copy">
        {empty ? (
          appName ? <>这段时间没有 <strong>{appName}</strong> 的记录，清除筛选可以看看其他应用。</>
            : "这段时间还没有活动记录，等你回来，我再接着记。"
        ) : appName ? (
          <><strong>{appName}</strong> 在前台停留了 <b>{formatDurationCompact(foregroundMs)}</b>，
            {activeMs > 0 ? <>其中有 <b>{formatDurationCompact(activeMs)}</b> 记录到按键、点击或滚动。</>
              : "没有按键、点击或滚动记录。"}</>
        ) : topApp && foregroundMs > 0 ? (
          <>你用 <strong>{app}</strong> 的时间最长，共 <b>{formatDurationCompact(topApp.duration_ms)}</b>，占前台时长的 <b>{formatSharePct(topApp.duration_ms / foregroundMs * 100)}</b>。</>
        ) : "这段时间的记录还很短，稍后再来看看喵。"}
      </p>
      {!empty && <span className="ov-note-verdict">{verdict(hours)}</span>}
      <div className="ov-note-foot">
        <span>{kind === "day" ? "活跃高峰" : "最活跃的一天"}</span>
        <strong>{peak ? `${peak.label} · ${formatDurationCompact(peak.ms)}` : "暂无输入"}</strong>
      </div>
    </aside>
  );
}

function useTopKey(kind: RangeKind, anchor: string, appId: string | null, keys: number) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    setLabel("");
    if (!keys) return;
    let cancelled = false;
    fetchKeyDetailsInRange(toMs(kind, anchor), appId ?? undefined)
      .then((rows) => {
        if (cancelled || rows.length === 0) return;
        const top = rows.reduce((a, b) => a.count >= b.count ? a : b);
        if (top.count) setLabel(`最常按 ${displayLabelByCode(top.key_code)} · ${compactCount(top.count)} 次`);
      })
      .catch((error) => console.error("概览按键明细加载失败", error));
    return () => { cancelled = true; };
  }, [kind, anchor, appId, keys]);
  return label;
}

export function InputMetrics({ stats, kind, anchor, appId }: {
  stats: Summary;
  kind: RangeKind;
  anchor: string;
  appId: string | null;
}) {
  const actions = useContextActions();
  const toast = useToast();
  const { keys, clicks, meters, left, right } = stats;
  const topKey = useTopKey(kind, anchor, appId, keys);
  const ratio = keys ? clicks / keys : null;
  const metrics = [
    {
      icon: Keyboard, label: "总按键", target: "输入热力",
      value: compactCount(keys), unit: "次", full: `${keys.toLocaleString()} 次`,
      detail: keys ? topKey || "查看按键分布" : "暂无按键记录",
    },
    {
      icon: MousePointer2, label: "总点击", target: "键鼠统计",
      value: compactCount(clicks), unit: "次", full: `${clicks.toLocaleString()} 次`,
      detail: ratio === null ? "暂无键鼠比" : `键鼠比 ${ratio.toFixed(2)} · ${ratioVerdict(ratio)}`,
    },
    {
      icon: Route, label: "鼠标里程", target: "输入详情",
      value: meters >= 1000 ? (meters / 1000).toFixed(1) : String(Math.round(meters)),
      unit: meters >= 1000 ? "公里" : "米", full: `约 ${Math.round(meters).toLocaleString()} 米`,
      detail: `左键 ${compactCount(left)} · 右键 ${compactCount(right)}`,
    },
  ];
  function goToInput() {
    actions.navigate({ page: "input", selectedKey: null });
    toast.show({ message: "已跳转到输入", undoLabel: "返回" });
  }
  return (
    <section className="ov-inputs" aria-label="键鼠输入">
      {metrics.map(({ icon, label, target, value, unit, full, detail }) => (
        <button type="button" className="ov-panel ov-input" key={label} onClick={goToInput} aria-description={`查看${target}`}>
          <MetricTitle icon={icon} label={label} target={target} />
          <Tooltip content={full}>
            <span className="ov-number">{value}<small>{unit}</small></span>
          </Tooltip>
          <span className="ov-input-detail" title={detail}>{detail}</span>
        </button>
      ))}
    </section>
  );
}
