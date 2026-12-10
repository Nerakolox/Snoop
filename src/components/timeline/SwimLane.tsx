/**
 * 单条 App 泳道 —— 左侧 App 名图标 + 右侧色块轨道。
 * 位置/可见性/样式计算由父组件通过 props 传入的函数完成，
 * 子组件只负责渲染。
 * 双模式：renderBlocks 为真渲染真实 block；为假渲染量化段（仅 hover，不点击/键盘）。
 */

import { memo, useMemo } from "react";
import AppIcon from "../AppIcon";
import type { AppLane, Segment } from "../../analytics";
import { quantizeLaneVirtual, sliceQuantized } from "../../analytics/quantize";
import type { HoverTarget } from "./TimelineTooltip";
import type { TimeScale } from "../../hooks/useTimeScale";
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
  onBlockClick: (e: React.MouseEvent, bundleId: string, appName: string) => void;
  onBlockKeyDown: (e: React.KeyboardEvent, bundleId: string, appName: string) => void;
};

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
  onBlockClick,
  onBlockKeyDown,
}: SwimLaneProps) {
  // 第一阶段：对整条虚拟时间轴量化并缓存，只在数据版本/格宽档位变化时重算，
  // 拖拽平移(仅 viewRange 变化)不会让这一层失效。
  const fullQuantized = useMemo(
    () => (renderBlocks ? null : quantizeLaneVirtual(lane.blocks, segments, totalVirt, cellWidthVirt)),
    [renderBlocks, lane.blocks, segments, totalVirt, cellWidthVirt]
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
    () => (renderBlocks ? lane.blocks.filter((block) => scale.isVisible(block.start_ms, block.end_ms)) : []),
    [renderBlocks, lane.blocks, scale]
  );
  return (
    <div className={`swimlane-row${dimmed ? " swimlane-row--dim" : ""}`}>
      <div className="swimlane-label">
        <AppIcon
          bundleId={lane.app_bundle_id}
          appName={lane.app_name}
          size={16}
        />
        <Tooltip content={lane.app_name}>
          <span className="swimlane-app-name">{lane.app_name}</span>
        </Tooltip>
      </div>
      <div className="swimlane-track">
        {renderBlocks
          ? visibleBlocks.map((block) => (
              <div
                key={block.start_ms}
                className="swimlane-block"
                role="button"
                tabIndex={0}
                style={{
                  ...scale.blockStyle(block.start_ms, block.end_ms),
                  background: `var(--intensity-${block.intensity})`,
                }}
                onMouseEnter={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  onHover({
                    kind: "block",
                    app: lane.app_name,
                    bundleId: lane.app_bundle_id,
                    block,
                    anchorX: rect.left + rect.width / 2,
                    anchorY: rect.top,
                  });
                }}
                onMouseLeave={() => onHover(null)}
                onClick={(e) => onBlockClick(e, lane.app_bundle_id, lane.app_name)}
                onKeyDown={(e) => onBlockKeyDown(e, lane.app_bundle_id, lane.app_name)}
              />
            ))
          : segmentsRender!.map((s) => (
              <div
                key={s.startCell}
                className={`swimlane-quant-seg${s.level === 0 ? " swimlane-quant-seg--idle" : ""}`}
                role="button"
                tabIndex={0}
                style={{
                  left: `${s.startPct}%`,
                  width: `${s.widthPct}%`,
                  background: `var(--intensity-${s.level})`,
                }}
                onMouseEnter={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  onHover({
                    kind: "segment",
                    app: lane.app_name,
                    bundleId: lane.app_bundle_id,
                    startMs: scale.pctToTime(s.startPct),
                    endMs: scale.pctToTime(s.startPct + s.widthPct),
                    foregroundMs: s.foregroundMs,
                    avgIntensity: s.avgIntensity,
                    anchorX: rect.left + rect.width / 2,
                    anchorY: rect.top,
                  });
                }}
                onMouseLeave={() => onHover(null)}
                onClick={(e) => onBlockClick(e, lane.app_bundle_id, lane.app_name)}
                onKeyDown={(e) => onBlockKeyDown(e, lane.app_bundle_id, lane.app_name)}
              />
            ))}
      </div>
    </div>
  );
});
