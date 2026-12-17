import { tr } from "../../i18n";
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { Clock3 } from "lucide-react";
import {
  createSpikeQuipPicker, formatIntensity, intensityVar, quantizeLaneVirtual,
  type AppLane, type Intensity, type SegmentsData, type TimeBlock,
} from "../../analytics";
import type { TimeScale } from "../../hooks/useTimeScale";
import AppIcon from "../AppIcon";
import { Duration } from "../overview/OverviewMetrics";
import Tooltip from "../shared/Tooltip";
import SpikePopover, { type SpikePopoverAnchor } from "./SpikePopover";
import { intervalText } from "./TimelineTooltip";
import { fitRange, MIN_SPAN, type ViewRange } from "./useTimelineView";

type Props = {
  trackRef: RefObject<HTMLDivElement | null>;
  blocks: TimeBlock[];
  lanes: AppLane[];
  mapping: SegmentsData;
  view: ViewRange;
  scale: TimeScale;
  cellWidth: number;
  duration: number;
  highlight?: AppLane;
  trackWidth: number;
  onMove: (view: ViewRange, smooth?: boolean) => void;
  onStop: () => void;
};

// 沿用泳道的虚拟时间格和强度算法。柱子和突增标记都锚定在原格，平移时不重新对齐。
function activityBars(blocks: TimeBlock[], mapping: SegmentsData, cellWidth: number) {
  const runs = quantizeLaneVirtual(blocks, mapping.segments, mapping.totalVirt, cellWidth);
  return runs.flatMap((run) => Array.from({ length: run.cellSpan }, (_, offset) => ({
    index: run.startCell + offset,
    run,
    start: run.startVirt + offset * cellWidth,
    end: Math.min(run.endVirt, run.startVirt + (offset + 1) * cellWidth),
    level: run.level,
  })));
}

// 只在点开时统计这个连续同档时段的前台应用，避免把整段归给第一个应用。
function leadingApp(lanes: AppLane[], start: number, end: number) {
  let longest = 0;
  let app: AppLane | undefined;
  for (const lane of lanes) {
    let duration = 0;
    for (const block of lane.blocks) {
      if (block.start_ms >= end) break;
      if (block.end_ms > start) duration += Math.min(end, block.end_ms) - Math.max(start, block.start_ms);
    }
    if (duration > longest) {
      longest = duration;
      app = lane;
    }
  }
  return app;
}

export default memo(function AggregateLane({
  trackRef, blocks, lanes, mapping, view, scale, cellWidth, duration, highlight, trackWidth, onMove, onStop,
}: Props) {
  const bars = useMemo(() => activityBars(blocks, mapping, cellWidth), [blocks, mapping, cellWidth]);
  const highlighted = useMemo(() => highlight ? activityBars(highlight.blocks, mapping, cellWidth) : null,
    [highlight, mapping, cellWidth]);
  const visible = useMemo(() => (highlighted ?? bars).filter((bar) => bar.end > view.start && bar.start < view.end),
    [highlighted, bars, view]);
  const [popover, setPopover] = useState<SpikePopoverAnchor | null>(null);
  const [pickSpikeQuip] = useState(createSpikeQuipPicker);
  const [brush, setBrush] = useState<[number, number] | null>(null);
  const start = useRef<number | null>(null);
  const span = view.end - view.start;
  const peak = Math.max(0, ...visible.map((bar) => bar.level));
  const width = Math.max(1, trackWidth);
  const gap = Math.min(1.65, cellWidth / span * width * .28);
  const spikes: { x: number; time: number; end: number; previous: Intensity | null; level: Exclude<Intensity, 0> }[] = [];
  function column(bar: typeof bars[number]) {
    const x = scale.toPct(bar.start);
    const w = scale.toPct(bar.end) - x;
    const h = 7 + bar.level * 12;
    return <rect key={bar.index} x={x * width / 100 + gap / 2} y={56 - h}
      width={Math.max(.4, w * width / 100 - gap)} height={h} rx="1.7" fill={intensityVar(bar.level)} />;
  }

  visible.forEach((bar, i) => {
    const prev = visible[i - 1];
    const previous = prev?.index === bar.index - 1 ? prev.level : null;
    const x = scale.toPct(bar.start);
    const w = scale.toPct(bar.end) - x;
    const center = x + w / 2;
    if (bar.level && bar.start > view.start && center < 100 && bar.level > (previous ?? 0) * 1.8 && bar.level > peak * .45) {
      const last = spikes[spikes.length - 1];
      // 保留相邻突增中最强的一个，避免多个按钮的命中区叠在一起。
      if (!last || (center - last.x) * width / 100 >= 20 || bar.level > last.level) {
        if (last && (center - last.x) * width / 100 < 20) spikes.pop();
        spikes.push({ x: center, time: bar.run.startMs, end: bar.run.endMs, previous, level: bar.level });
      }
    }
  });

  useEffect(() => { setPopover(null); }, [view, mapping, highlight]);
  useEffect(() => {
    if (!popover) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPopover(null); };
    const onOutside = (e: globalThis.PointerEvent) => {
      if (!(e.target as Element).closest(".swimlane-spike-marker, .swimlane-spike-popover")) setPopover(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onOutside);
    };
  }, [popover]);

  function pct(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100));
  }

  function finishBrush(e: PointerEvent<HTMLDivElement>) {
    if (start.current === null || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const from = start.current;
    const to = pct(e);
    start.current = null;
    setBrush(null);
    const click = Math.abs(to - from) * width / 100 < 5;
    const center = view.start + (from + to) / 200 * span;
    const size = Math.max(MIN_SPAN, click ? span / 2 : Math.abs(to - from) / 100 * span);
    onMove(fitRange(center - size / 2, size, mapping.totalVirt), true);
  }

  return (
    <div className="swimlane-agg-row">
      <div className="swimlane-total">
        <span>{highlight ? (
          <><AppIcon bundleId={highlight.app_bundle_id} appName={highlight.app_name} size={16} />
            <b>{highlight.app_name || highlight.app_bundle_id}</b></>
        ) : <><Clock3 size={15} />{tr("全天前台时长")}</>}</span>
        <strong><Duration ms={highlight?.total_duration_ms ?? duration} /></strong>
      </div>
      <div
        className="swimlane-agg-track"
        ref={trackRef}
        role="group"
        aria-label={tr("{0}的活跃强度，点击放大或拖动框选时段", highlight?.app_name || tr("所有应用"))}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
          onStop();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = pct(e);
        }}
        onPointerMove={(e) => {
          if (start.current === null || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const end = pct(e);
          setBrush([Math.min(start.current, end), Math.max(start.current, end)]);
        }}
        onPointerUp={finishBrush}
        onLostPointerCapture={() => { start.current = null; setBrush(null); }}
      >
        <svg viewBox={`0 0 ${width} 56`} preserveAspectRatio="none" aria-hidden>
          <g opacity={highlight ? .19 : 1}>
            {(highlighted ? bars.filter((bar) => bar.end > view.start && bar.start < view.end) : visible).map(column)}
          </g>
          {highlighted && <g className="swimlane-highlight">{visible.map(column)}</g>}
        </svg>
        {spikes.map(({ x, time, end, previous, level }) => {
          const interval = intervalText(time, end);
          const change = previous === null ? tr("前段无记录，当前 {0}", formatIntensity(level)) : tr("从 {0}升至 {1}", formatIntensity(previous), formatIntensity(level));
          return (
            <Tooltip key={time} content={popover ? null : tr("活跃突增 · {0}", change)}>
              <button
                type="button"
                className="swimlane-spike-marker"
                aria-label={tr("{0} 活跃突增，{1}", interval, change)}
                aria-expanded={popover?.time === time}
                style={{ left: `${x}%` }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setPopover(popover?.time === time ? null : {
                    time, interval, previous, level,
                    app: highlight ?? leadingApp(lanes, time, end),
                    text: pickSpikeQuip(time, previous === null ? "start" : level, highlight?.app_bundle_id),
                    anchorX: rect.left + rect.width / 2, anchorY: rect.bottom,
                  });
                }}
              />
            </Tooltip>
          );
        })}
        {brush && (
          <div className="swimlane-brush" style={{ left: `${brush[0]}%`, width: `${brush[1] - brush[0]}%` }} />
        )}
      </div>
      {popover && <SpikePopover anchor={popover} onClose={() => setPopover(null)} />}
    </div>
  );
});
