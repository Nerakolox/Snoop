import { tr, compactCount, getLocale } from "../../i18n";
import { useId, useMemo } from "react";
import { ArrowUpRight, Keyboard, MousePointer2, Route } from "lucide-react";
import { ratioVerdict } from "../../analytics";
import { useKeyCounts } from "../../data/useKeyCounts";
import type { RawBucket } from "../../data/types";
import { toMs } from "../../data/ranges";
import { displayLabelByCode } from "../../keyboardLayout";
import { useContextActions, type RangeKind } from "../../store/context";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";
import { coverageLabel, HOUR, type Summary } from "./overviewData";

export function Duration({ ms }: { ms: number }) {
  const hours = Math.floor(ms / HOUR);
  const minutes = Math.floor(ms / 60_000) % 60;
  if (ms > 0 && ms < 60_000) {
    return <>{Math.round(ms / 1000) || "<1"}<small>{tr("秒")}</small></>;
  }
  return (
    <>
      {hours > 0 && <>{hours}<small>{tr("小时")}</small></>}
      {(minutes > 0 || hours === 0) && <>{minutes}<small>{tr("分")}</small></>}
    </>
  );
}

export function Foreground({ stats }: { stats: Summary }) {
  const actions = useContextActions();
  const toast = useToast();
  const { foregroundMs, activeMs } = stats;
  const missing = coverageLabel(stats.coverage);
  const percent = foregroundMs ? activeMs / foregroundMs * 100 : 0;
  const percentLabel = !foregroundMs ? "—" : percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`;
  return (
    <button
      type="button"
      className="ov-foreground"
      aria-description={tr("查看时间线")}
      onClick={() => {
        actions.navigate({ page: "timeline", focusHour: null });
        toast.show({ message: tr("已跳转到时间线"), undoLabel: tr("返回") });
      }}
    >
      <span className="ov-total">
        <span className="ov-total__label">{tr("前台时长")}</span>
        <span className="ov-number" key={Math.floor(foregroundMs / 60000)}><Duration ms={foregroundMs} /></span>
      </span>
      <Tooltip content={missing || tr("有按键、点击或滚动的时长，占前台时长的比例")}>
        <span className="ov-total ov-total--active">
          <span className="ov-total__label">{missing || tr("活跃输入")} {!missing && <b>{percentLabel}</b>}</span>
          <span className="ov-number" key={Math.floor(activeMs / 60000)}>{missing ? "—" : <Duration ms={activeMs} />}</span>
        </span>
      </Tooltip>
      <span className="ov-drill">{tr("时间线")} <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden /></span>
    </button>
  );
}

function useTopKey(source: RawBucket[], kind: RangeKind, anchor: string, appId: string | null, keys: number) {
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  const { counts } = useKeyCounts(source, range, appId, keys > 0);
  return useMemo(() => {
    if (!keys) return "";
    let best = "";
    for (const code in counts) {
      if (counts[code] > (counts[best] ?? 0)) best = code;
    }
    return best ? tr("最常按 {0} · {1} 次", displayLabelByCode(best), compactCount(counts[best])) : "";
  }, [keys, counts]);
}

function Sparkline({ values, cursor, count }: { values: number[]; cursor: number | null; count: number }) {
  const id = useId();
  const max = Math.max(...values);
  const points = values.map((v, i) => ({
    x: 4 + i / (count - 1) * 104,
    y: 36 - (max ? v / max * 31 : 0),
  }));
  // 横向的贝塞尔手柄让每段都落在两端数值之间，不会越过零值或画出虚假的峰。
  const line = points.map(({ x, y }, i) => {
    if (!i) return `M${x} ${y}`;
    const prev = points[i - 1];
    const mid = (prev.x + x) / 2;
    return `C${mid} ${prev.y} ${mid} ${y} ${x} ${y}`;
  }).join("");
  const last = points[points.length - 1];
  const point = cursor == null ? null : points[cursor];
  return (
    <svg className="ov-spark" viewBox="0 0 112 42" aria-hidden>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".25" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {last && last.x < 108 && (
        <path d={`M${last.x} 36H108`} stroke="currentColor" strokeDasharray="2 4" opacity=".35" />
      )}
      {max > 0 && <path d={`${line}V42H4Z`} fill={`url(#${id})`} />}
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {last && last.x < 108 && <circle cx={last.x} cy={last.y} r="2.3" fill="currentColor" />}
      {point && <circle cx={point.x} cy={point.y} r="3.5" fill="currentColor" stroke="var(--color-surface)" strokeWidth="1.5" />}
    </svg>
  );
}

export function InputMetrics({ source, stats, kind, anchor, appId, cursor }: {
  source: RawBucket[];
  stats: Summary;
  cursor: number | null;
  kind: RangeKind;
  anchor: string;
  appId: string | null;
}) {
  const actions = useContextActions();
  const toast = useToast();
  const { keys, clicks, meters, left, right } = stats;
  const topKey = useTopKey(source, kind, anchor, appId, keys);
  const missing = coverageLabel(stats.coverage);
  const ratio = keys ? clicks / keys : null;
  const slot = cursor == null ? null : stats.slots[cursor];
  const elapsed = stats.slots.filter((s) => !s.future);
  const metrics = [
    {
      field: "keys", icon: Keyboard, label: tr("总按键"), target: tr("输入热力"),
      value: compactCount(keys), unit: tr("次"), full: tr("{0} 次", keys.toLocaleString(getLocale())),
      detail: keys ? topKey || tr("查看按键分布") : tr("暂无按键记录"),
    },
    {
      field: "clicks", icon: MousePointer2, label: tr("总点击"), target: tr("键鼠统计"),
      value: compactCount(clicks), unit: tr("次"), full: tr("{0} 次", clicks.toLocaleString(getLocale())),
      detail: ratio === null ? tr("暂无键鼠比") : tr("键鼠比 {0} · {1}", ratio.toFixed(2), ratioVerdict(ratio)),
    },
    {
      field: "meters", icon: Route, label: tr("鼠标里程"), target: tr("输入详情"),
      value: meters >= 1000 ? (meters / 1000).toFixed(1) : String(Math.round(meters)),
      unit: meters >= 1000 ? tr("公里") : tr("米"), full: tr("约 {0} 米", Math.round(meters).toLocaleString(getLocale())),
      detail: tr("左键 {0} · 右键 {1}", compactCount(left), compactCount(right)),
    },
  ] as const;
  function goToInput() {
    actions.navigate({ page: "input", selectedKey: null });
    toast.show({ message: tr("已跳转到输入"), undoLabel: tr("返回") });
  }
  return (
    <section className="ov-panel ov-inputs" aria-label={tr("键鼠输入")}>
      {metrics.map(({ field, icon: Icon, label, target, value, unit, full, detail }) => (
        <button type="button" className="ov-input" data-metric={field} key={field} onClick={goToInput} aria-description={tr("查看{0}", target)}>
          <span className="ov-input-label">
            <Icon size={17} strokeWidth={1.65} aria-hidden />{label}
            <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
          </span>
          {missing ? <>
            <span className="ov-number">—</span>
            <span className="ov-input-detail">{missing}</span>
          </> : <>
            <Tooltip content={full}>
              <span className="ov-number" key={value}>{value}<small>{unit}</small></span>
            </Tooltip>
            <span className="ov-input-detail" data-preview={!!slot}>
              {slot ? `${slot.label} · ${Math.round(slot[field]).toLocaleString(getLocale())} ${field === "meters" ? tr("米") : tr("次")}` : detail}
            </span>
            <Sparkline values={elapsed.map((slot) => slot[field])} count={stats.slots.length} cursor={cursor} />
          </>}
        </button>
      ))}
    </section>
  );
}
