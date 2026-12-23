import { tr } from "../../i18n";
import { memo, useMemo, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronRight } from "lucide-react";
import { formatDurationCompact } from "../../utils/format";
import { formatIntensity, intensityVar, nearestVisit, type AppLane, type AppVisit, type Segment } from "../../analytics";
import type { BrowserWebsiteLane } from "../../data/browserFusion";
import AppIcon from "../AppIcon";
import { quantizeLaneVirtual, sliceQuantized } from "../../analytics/quantize";
import { intervalText, type HoverTarget } from "./TimelineTooltip";
import type { TimeScale } from "../../hooks/useTimeScale";
import type { PathRow } from "./SwitchPath";
import Tooltip from "../shared/Tooltip";

type SwimLaneProps = {
  lane: AppLane;
  scale: TimeScale;
  /** 时间<->虚拟坐标映射，量化网格锚定在这条虚拟时间轴上，与视口无关 */
  segments: Segment[];
  totalVirt: number;
  /** 当前视口的虚拟坐标范围，仅用于从缓存的全量结果里切出可见格 */
  viewRange: { start: number; end: number };
  /** 量化格宽（虚拟毫秒），随缩放取离散档位 */
  cellWidthVirt: number;
  onHover: (hovered: HoverTarget | null) => void;
  /** 存在全局 App 筛选且本泳道不是被选中的那个时为 true */
  dimmed?: boolean;
  /** 真：按真实 block 渲染；假：量化渲染 */
  renderBlocks: boolean;
  selected: boolean;
  index: number;
  onPreview: (id: string | null) => void;
  onSelect: (bundleId: string, appName: string) => void;
  path?: PathRow;
  current?: AppVisit;
  onVisit: (visit: AppVisit | null, zoom: boolean) => void;
  websiteLane?: BrowserWebsiteLane;
  websitesExpanded?: boolean;
  onToggleWebsites?: (bundleId: string) => void;
};

// Tab 每行只停一次，方向键逐段阅读，避免一整天的色块占用几百个 Tab 停靠点。
function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  e.stopPropagation();
  const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
  const index = buttons.indexOf(e.target as HTMLButtonElement);
  const next = buttons[index + (e.key === "ArrowLeft" ? -1 : 1)];
  next?.focus({ preventScroll: true });
}

export default memo(function SwimLane({
  lane,
  scale,
  segments,
  totalVirt,
  viewRange,
  cellWidthVirt,
  onHover,
  dimmed,
  renderBlocks,
  selected,
  index,
  onPreview,
  onSelect,
  path,
  current,
  onVisit,
  websiteLane,
  websitesExpanded = false,
  onToggleWebsites,
}: SwimLaneProps) {
  // 第一阶段：对整条虚拟时间轴量化并缓存，只在数据版本/格宽档位变化时重算，
  // 拖拽平移(仅 viewRange 变化)不会让这一层失效。
  const fullQuantized = useMemo(
    () => (renderBlocks || path ? null : quantizeLaneVirtual(lane.blocks, segments, totalVirt, cellWidthVirt)),
    [renderBlocks, path, lane.blocks, segments, totalVirt, cellWidthVirt]
  );

  // 第二阶段：按可见格区间（整数格索引，而非连续像素值）过滤，视口在同一格宽度内小幅移动时不重算。
  const firstCell = cellWidthVirt > 0 ? Math.floor(viewRange.start / cellWidthVirt) : 0;
  const endCell = cellWidthVirt > 0 ? Math.ceil(viewRange.end / cellWidthVirt) : 0;

  const visibleFull = useMemo(() => {
    if (!fullQuantized) return null;
    return fullQuantized.filter((s) => s.startCell + s.cellSpan > firstCell && s.startCell < endCell);
  }, [fullQuantized, firstCell, endCell]);

  // 第三阶段：纯位置换算(每帧都可能变化)，只做 pct 映射，不重新分档。
  const segmentsRender = useMemo(
    () => (visibleFull ? sliceQuantized(visibleFull, viewRange, scale.toPct) : null),
    [visibleFull, viewRange.start, viewRange.end, scale]
  );
  const visibleBlocks = useMemo(
    () => (renderBlocks && !path ? lane.blocks.filter((block) => scale.isVisible(block.start_ms, block.end_ms)) : []),
    [renderBlocks, path, lane.blocks, scale]
  );
  const name = lane.app_name || lane.app_bundle_id;
  const select = () => onSelect(lane.app_bundle_id, name);
  const action = selected ? tr("取消筛选") : tr("筛选应用");
  const domainCount = websiteLane?.domains.length ?? 0;
  const canExpandWebsites = !!(websiteLane && websiteLane.attributedMs > 0 && domainCount > 0 && !path && onToggleWebsites);
  const slices = path ? path.marks.map(mark => {
    let position = scale.blockStyle(mark.startMs, mark.endMs);
    if (mark.dot) {
      const center = scale.timeToPct((mark.dot.startMs + mark.dot.endMs) / 2);
      position = { left: `clamp(4px, ${center}%, 100% - 4px)`, width: "6px" };
    }
    return { ...mark, key: mark.startMs, level: mark.peakLevel, position };
  }) : renderBlocks
    ? visibleBlocks.map((block) => ({
        key: block.start_ms, startMs: block.start_ms, endMs: block.end_ms,
        foregroundMs: block.duration_ms, level: block.intensity, avgIntensity: block.intensity, peakLevel: block.intensity,
        position: scale.blockStyle(block.start_ms, block.end_ms),
      }))
    : segmentsRender!.map((s) => ({
        key: s.startCell, startMs: s.startMs, endMs: s.endMs,
        foregroundMs: s.foregroundMs, level: s.level, avgIntensity: s.avgIntensity, peakLevel: s.peakLevel,
        position: { left: `${s.startPct}%`, width: `${s.widthPct}%` },
      }));
  return (
    <div
      className="swimlane-row"
      data-dim={dimmed || undefined}
      data-selected={selected || undefined}
      style={{ "--delay": `${Math.min(index, 12) * 23}ms` } as CSSProperties}
      onKeyDown={moveFocus}
    >
      {canExpandWebsites ? (
        <div className="swimlane-label swimlane-label--expandable">
          <Tooltip content={websitesExpanded ? tr("收起网站明细") : tr("展开网站明细 · {0} 个网站", domainCount)} delay={350}>
            <button
              type="button"
              className="swimlane-expand-btn"
              aria-expanded={websitesExpanded}
              aria-label={websitesExpanded
                ? tr("收起 {0} 的网站明细", name)
                : tr("展开 {0} 的网站明细，共 {1} 个网站", name, domainCount)}
              onClick={(e) => {
                e.stopPropagation();
                onToggleWebsites(lane.app_bundle_id);
              }}
            >
              <ChevronRight size={13} className="swimlane-expand-icon" aria-hidden />
            </button>
          </Tooltip>
          <Tooltip content={`${name} · ${action}`} delay={650}>
            <button
              type="button"
              className="swimlane-label-main"
              onMouseEnter={() => onPreview(lane.app_bundle_id)}
              onMouseLeave={() => onPreview(null)}
              onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) onPreview(lane.app_bundle_id); }}
              onBlur={() => onPreview(null)}
              onClick={select}
              aria-pressed={selected}
              aria-label={tr("{0} {1}，全天前台 {2}", action, name, formatDurationCompact(lane.total_duration_ms))}
            >
              <span aria-hidden><AppIcon bundleId={lane.app_bundle_id} appName={name} size={22} /></span>
              <span className="swimlane-app-name">{name}</span>
              <span className="swimlane-duration">{formatDurationCompact(lane.total_duration_ms)}</span>
            </button>
          </Tooltip>
        </div>
      ) : (
        <Tooltip content={`${name} · ${action}`} delay={650}>
          <button
            type="button"
            className="swimlane-label"
            onMouseEnter={() => onPreview(lane.app_bundle_id)}
            onMouseLeave={() => onPreview(null)}
            onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) onPreview(lane.app_bundle_id); }}
            onBlur={() => onPreview(null)}
            onClick={select}
            aria-pressed={selected}
            aria-label={tr("{0} {1}，全天前台 {2}", action, name, formatDurationCompact(lane.total_duration_ms))}
          >
            <span aria-hidden><AppIcon bundleId={lane.app_bundle_id} appName={name} size={22} /></span>
            <span className="swimlane-app-name">{name}</span>
            <span className="swimlane-duration">{formatDurationCompact(lane.total_duration_ms)}</span>
          </button>
        </Tooltip>
      )}
      <div className="swimlane-track">
        {slices.map(({ key, startMs, endMs, foregroundMs, level, avgIntensity, peakLevel, position }, order) => {
          const mark = path?.marks[order];
          const active = !!(current && mark?.visits.includes(current));
          const average = formatIntensity(avgIntensity);
          const peak = formatIntensity(peakLevel);
          const strength = average === peak ? tr("强度 {0}", average) : tr("平均强度 {0}，峰值 {1}", average, peak);
          function preview(target: HTMLButtonElement) {
            const rect = target.getBoundingClientRect();
            const track = target.parentElement!.getBoundingClientRect();
            onHover({
              app: name, bundleId: lane.app_bundle_id, startMs, endMs, foregroundMs, avgIntensity, peakLevel,
              exact: renderBlocks && !path, switches: mark?.switches, visits: mark?.visits.length,
              anchorX: (Math.max(rect.left, track.left) + Math.min(rect.right, track.right)) / 2,
              anchorY: rect.top,
            });
          }
          return (
            <button
              key={key}
              type="button"
              tabIndex={-1}
              aria-label={tr("{0} {1}，{2}，{3}", mark?.switches ? tr("放大所选时段") :
                path ? formatDurationCompact(foregroundMs) : action, name, intervalText(startMs, endMs), strength)}
              aria-pressed={path ? active : selected}
              className="swimlane-block"
              data-idle={(!path && level === 0) || undefined}
              data-summary={mark?.switches ? (mark.dot ? "dot" : "main") : undefined}
              data-current={active || undefined}
              data-start={startMs}
              data-end={endMs}
              style={{ ...position, backgroundColor: path?.color ?? intensityVar(level) }}
              onMouseEnter={(e) => preview(e.currentTarget)}
              onMouseLeave={() => onHover(null)}
              onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) preview(e.currentTarget); }}
              onBlur={() => onHover(null)}
              onClick={mark ? (e) => {
                if (!mark.switches) return onVisit(active ? null : mark.visits[0], false);
                if (mark.dot) return onVisit(mark.dot, true);
                const bounds = e.currentTarget.parentElement!.getBoundingClientRect();
                const time = e.detail ? scale.pctToTime((e.clientX - bounds.left) / bounds.width * 100)
                  : (startMs + endMs) / 2;
                onVisit(nearestVisit(mark.visits, time), true);
              } : select}
            />
          );
        })}
      </div>
    </div>
  );
});
