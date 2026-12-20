import { memo, useEffect, useId, useMemo, useState } from "react";
import { ChevronRight, X, ZoomIn } from "lucide-react";
import { buildAppVisits, summarizeVisits, type AppLane, type AppVisit, type PathMark } from "../../analytics";
import type { TimeScale } from "../../hooks/useTimeScale";
import { tr } from "../../i18n";
import { formatDuration } from "../../utils/format";
import AppIcon from "../AppIcon";
import Tooltip from "../shared/Tooltip";
import { intervalText } from "./TimelineTooltip";
import { MIN_SPAN } from "./useTimelineView";

const tones = ["coral", "cyan", "blue", "indigo", "mint", "pink", "violet", "teal"];

export type PathRow = { color: string; marks: PathMark[] };

export const visitId = (visit: AppVisit) => `${visit.startMs}:${visit.lane.app_bundle_id}`;

export function useSwitchPath(enabled: boolean, lanes: AppLane[], scale: TimeScale, width: number) {
  const [selection, setSelection] = useState<string | null>(null);
  const visits = useMemo(() => enabled
    ? buildAppVisits(lanes).map(visit => ({ ...visit, id: visitId(visit) })) : [], [enabled, lanes]);
  const path = useMemo(() => {
    if (!enabled) return null;
    const rows = new Map<AppLane, PathRow>(lanes.map((lane, index) => [
      lane, { color: `var(--path-${tones[index % tones.length]})`, marks: [] },
    ]));
    const start = scale.pctToTime(0);
    const end = scale.pctToTime(100);
    const visible = visits.filter(visit => visit.endMs > start && visit.startMs < end);
    const span = scale.msPerPct * 100;
    // 只在同一像素区域挤入大量切换时显示概览。最大缩放下始终恢复每条记录。
    const msPerPixel = span / Math.max(1, width);
    const crowded = span > MIN_SPAN + 1 && (visible.length * 7 > width ||
      visible.some((visit, i) => i >= 6 && visit.endMs - visible[i - 6].startMs < msPerPixel * 12));
    const resolution = crowded ? 14 * msPerPixel : 0;
    const marks = summarizeVisits(visible, resolution);
    for (const mark of marks) rows.get(mark.lane)!.marks.push(mark);
    return { rows, visible, main: marks.filter(mark => !mark.dot), grouped: marks.some(mark => mark.dot) };
  }, [enabled, visits, lanes, scale, width]);
  const index = selection ? path?.visible.findIndex((visit) => visit.id === selection) ?? -1 : -1;
  const current = path?.visible[index];
  useEffect(() => {
    if (!current) setSelection(null);
  }, [current]);
  return { path, index, current, setSelection };
}

type Path = NonNullable<ReturnType<typeof useSwitchPath>["path"]>;

export const SwitchConnections = memo(function SwitchConnections({
  path, sorted, scale, width, current,
}: {
  path: Path; sorted: AppLane[]; scale: TimeScale; width: number; current?: AppVisit;
}) {
  const id = useId();
  if (!width) return null;
  const rows = new Map(sorted.map((lane, index) => [lane, index]));
  const position = (time: number) => scale.timeToPct(time) * width / 100;
  const center = (lane: AppLane) => rows.get(lane)! * 50 + 25;
  const gradients = new Map<string, React.ReactNode>();
  const connections = path.main.map((visit, order) => {
    const left = position(visit.startMs);
    const right = position(visit.endMs);
    const color = path.rows.get(visit.lane)!.color;
    const mid = center(visit.lane);
    const prev = path.main[order - 1];
    const emphasized = current && (visit.visits.includes(current) || prev?.visits.includes(current));
    let bridge;
    if (prev && visit.linked && prev.lane !== visit.lane) {
      const from = center(prev.lane);
      const direction = Math.sign(mid - from);
      const upper = direction > 0 ? prev : visit;
      const lower = direction > 0 ? visit : prev;
      const key = `${id}-${rows.get(upper.lane)}-${rows.get(lower.lane)}`;
      if (!gradients.has(key)) {
        gradients.set(key, (
          <linearGradient key={key} id={key} x1="0" y1="0" x2="0" y2="1">
            <stop offset=".2" stopColor={path.rows.get(upper.lane)!.color} />
            <stop offset=".8" stopColor={path.rows.get(lower.lane)!.color} />
          </linearGradient>
        ));
      }
      const start = position(prev.endMs);
      const bend = Math.min(5, (start - position(prev.startMs)) / 2, (right - left) / 2);
      const entry = from + direction * 16;
      const exit = mid - direction * 16;
      const fill = `url(#${key})`;
      bridge = <path fill={fill} d={`M${start-3-bend} ${from} H${start+3}
        L${left+3} ${exit-direction*bend} Q${left+3} ${exit} ${left+3+bend} ${exit}
        V${mid} H${left-3} L${start-3} ${entry+direction*bend}
        Q${start-3} ${entry} ${start-3-bend} ${entry} Z`} />;
    }
    return (
      <g key={visitId(visit)} opacity={current && !emphasized ? .72 : 1}>
        {bridge}
        <rect x={left - 3} y={mid - 16} width={right - left + 6} height="32" rx="7" fill={color} />
      </g>
    );
  });
  const height = sorted.length * 50;
  return (
    <div className="swimlane-path-layer" aria-hidden>
      <svg className="swimlane-connections" preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`}>
        <defs>{Array.from(gradients.values())}</defs>
        {connections}
      </svg>
      {current && (
        <div className="swimlane-playhead" style={{
          left: `${(Math.max(0, scale.timeToPct(current.startMs)) + Math.min(100, scale.timeToPct(current.endMs))) / 2}%`,
          color: path.rows.get(current.lane)!.color,
        }}>
          <span style={{ top: `${center(current.lane) / height * 100}%` }} />
        </div>
      )}
    </div>
  );
});

function VisitIcon({ visit }: { visit: AppVisit }) {
  const { app_bundle_id, app_name } = visit.lane;
  return <AppIcon bundleId={app_bundle_id} appName={app_name || app_bundle_id} size={17} />;
}

export function SwitchSummary({ visits, index, onClear, onZoom }: {
  visits: AppVisit[]; index: number; onClear: () => void; onZoom?: () => void;
}) {
  const current = visits[index];
  const previous = current?.linked && visits[index - 1];
  const next = visits[index + 1];
  return (
    <div className="swimlane-switch-summary">
      {current ? (
        <>
          <span className="swimlane-sequence">
            {previous && <span><VisitIcon visit={previous} /><ChevronRight size={12} /></span>}
            <VisitIcon visit={current} />
            <span className="swimlane-visit-name">{current.lane.app_name || current.lane.app_bundle_id}</span>
            {next?.linked && <span><ChevronRight size={12} /><VisitIcon visit={next} /></span>}
          </span>
          <span>{intervalText(current.startMs, current.endMs)}</span>
          <span className="swimlane-visit-duration">{formatDuration(current.foregroundMs)}</span>
          {onZoom && (
            <Tooltip content={tr("放大所选时段")}>
              <button type="button" aria-label={tr("放大所选时段")} onClick={onZoom}><ZoomIn size={15} /></button>
            </Tooltip>
          )}
          <button type="button" aria-label={tr("取消选择")} onClick={onClear}><X size={14} /></button>
        </>
      ) : <span>{tr("{0} 次切换", visits.reduce((count, visit, order) => count + Number(order > 0 && visit.linked), 0))}</span>}
    </div>
  );
}
