/**
 * 泳道量化渲染 —— 把一条 lane 的 block 压进等宽虚拟时间格,每格定一个显示档,再 RLE 合并。
 *
 * 原始采样由 intensity.ts 分档。这里计算时间格的颜色，保留均值和峰值供明细展示。
 *
 * 网格锚定在虚拟时间轴上(而非视口):quantizeLaneVirtual 对整条虚拟时间轴一次性量化并缓存,
 * 格子边界是虚拟时间的整数倍、与当前视口无关。拖拽平移视口时不重新量化，只用 sliceQuantized
 * 从缓存结果里取落在视口内的段、换算成当前视口下的百分比。只有缩放跨越格宽档位时才应重算。
 */
import type { Segment, TimeBlock } from "./timeline";
import { timeToVirt, virtToTime } from "./timeline";

/** 内部显示色阶为 0–4。空白格没有记录，不输出。 */
export type QuantLevel = 0 | 1 | 2 | 3 | 4;

/** 量化后的一段连续同档区间 —— 锚定在虚拟时间轴上，与视口无关，可跨帧安全缓存。 */
export type VirtQuantizedSegment = {
  /** 该段起始格在虚拟时间轴上的索引 —— 拖拽平移时保持不变，供 React key 使用 */
  startCell: number;
  /** 该段跨越的格数 */
  cellSpan: number;
  startVirt: number;
  endVirt: number;
  /** 首尾格实际有记录的边界。压缩空白相邻的格子可能横跨很长的无记录区间。 */
  startMs: number;
  endMs: number;
  level: QuantLevel;
  /** 该段合并后的总前台时长(真实 ms,供 hover 气泡) */
  foregroundMs: number;
  /** 该段加权平均强度档(0..4,未做覆盖率衰减的原始平均,供 hover 气泡) */
  avgIntensity: number;
  peakLevel: QuantLevel;
};

/** 换算到当前视口百分比坐标后的渲染段 —— 每帧从 VirtQuantizedSegment[] 切片得出。 */
export type QuantizedSegment = {
  /** 透传自 VirtQuantizedSegment，供 React key 使用（比数组下标稳定） */
  startCell: number;
  startPct: number;
  widthPct: number;
  startMs: number;
  endMs: number;
  level: QuantLevel;
  foregroundMs: number;
  avgIntensity: number;
  peakLevel: QuantLevel;
};

/** 常规视图优先用 2 分钟格，不足 3px 时退到 5 分钟。
 * 放大到两小时以内后使用更细的档位，最小格宽对应单个原始桶。 */
export function pickCellWidthVirt(viewSpanVirt: number, width = 940): number {
  const minute = 60_000;
  if (viewSpanVirt <= 0) return 2 * minute;
  if (viewSpanVirt <= 30 * minute) return 5_000;
  if (viewSpanVirt <= 60 * minute) return 15_000;
  if (viewSpanVirt <= 120 * minute) return 30_000;
  return 2 * minute / viewSpanVirt * width >= 3 ? 2 * minute : 5 * minute;
}

/**
 * 对整条虚拟时间轴量化一条 lane 的 block，格子边界锚定在虚拟时间轴的 cellWidthVirt 整数倍上。
 * 结果与视口无关，缓存键应为 (blocks 数据版本, segments, totalVirt, cellWidthVirt)。
 */
export function quantizeLaneVirtual(
  blocks: TimeBlock[],
  segments: Segment[],
  totalVirt: number,
  cellWidthVirt: number
): VirtQuantizedSegment[] {
  if (totalVirt <= 0 || cellWidthVirt <= 0) return [];
  const cellCount = Math.max(1, Math.ceil(totalVirt / cellWidthVirt));

  // 每个格的真实时间边界(压缩模式下相邻格的真实时长不等)
  const cellStart = new Array<number>(cellCount);
  const cellEnd = new Array<number>(cellCount);
  const firstActivity = new Float64Array(cellCount).fill(Infinity);
  const lastActivity = new Float64Array(cellCount).fill(-Infinity);
  for (let i = 0; i < cellCount; i++) {
    const vs = i * cellWidthVirt;
    const ve = Math.min(totalVirt, (i + 1) * cellWidthVirt);
    cellStart[i] = virtToTime(vs, segments);
    cellEnd[i] = virtToTime(ve, segments);
  }

  const foregroundMs = new Float64Array(cellCount);
  const weighted = new Float64Array(cellCount);
  const peaks = new Uint8Array(cellCount);
  const highMs = new Float64Array(cellCount);
  const topMs = new Float64Array(cellCount);

  for (const b of blocks) {
    const v0 = Math.max(0, timeToVirt(b.start_ms, segments));
    const v1 = Math.min(totalVirt, timeToVirt(b.end_ms, segments));
    if (v1 <= v0) continue;
    const i0 = Math.max(0, Math.floor(v0 / cellWidthVirt));
    const i1 = Math.min(cellCount - 1, Math.floor((v1 - 1e-9) / cellWidthVirt));
    for (let i = i0; i <= i1; i++) {
      const start = Math.max(b.start_ms, cellStart[i]);
      const end = Math.min(b.end_ms, cellEnd[i]);
      // 合并同档采样时允许微小的采集间隙，间隙不能算入前台时长。
      const overlap = (end - start) * Math.min(1, b.duration_ms / (b.end_ms - b.start_ms));
      if (overlap > 0) {
        firstActivity[i] = Math.min(firstActivity[i], start);
        lastActivity[i] = Math.max(lastActivity[i], end);
        foregroundMs[i] += overlap;
        weighted[i] += overlap * b.intensity;
        peaks[i] = Math.max(peaks[i], b.intensity);
        if (b.intensity >= 3) highMs[i] += overlap;
        if (b.intensity === 4) topMs[i] += overlap;
      }
    }
  }

  const result: VirtQuantizedSegment[] = [];
  let runStart = -1;
  let runLevel: QuantLevel = 0;
  let runForeground = 0;
  let runWeighted = 0;
  let runPeak: QuantLevel = 0;

  const flush = (endCell: number) => {
    if (runStart < 0) return;
    result.push({
      startCell: runStart,
      cellSpan: endCell - runStart,
      startVirt: runStart * cellWidthVirt,
      endVirt: Math.min(totalVirt, endCell * cellWidthVirt),
      startMs: firstActivity[runStart],
      endMs: lastActivity[endCell - 1],
      level: runLevel,
      foregroundMs: runForeground,
      avgIntensity: runForeground > 0 ? runWeighted / runForeground : 0,
      peakLevel: runPeak,
    });
    runStart = -1;
    runForeground = 0;
    runWeighted = 0;
  };

  for (let i = 0; i < cellCount; i++) {
    // 没记录的格子留空，有记录的格子按覆盖率和时间加权均值着色。
    let level: QuantLevel | null;
    if (foregroundMs[i] === 0) {
      level = null;
    } else if (weighted[i] === 0) {
      level = 0;
    } else {
      const avg = weighted[i] / foregroundMs[i]; // 0..4
      const cellDur = cellEnd[i] - cellStart[i];
      const cov = cellDur > 0 ? Math.min(1, foregroundMs[i] / cellDur) : 0;
      // 高强度占到一格的四分之一（最多要求 30 秒）就保留高档颜色。
      // 单个短样本仍可在明细中看到峰值，但不会把整格染成最高档。
      const threshold = Math.min(30_000, cellDur / 4);
      const sustained = topMs[i] >= threshold ? 4 : highMs[i] >= threshold ? 3 : 1;
      level = Math.max(sustained, Math.min(4, Math.round(avg * (0.4 + 0.6 * cov)))) as QuantLevel;
    }

    if (level === null) {
      flush(i);
      continue;
    }
    if (level !== runLevel) flush(i);
    if (runStart < 0) {
      runStart = i;
      runLevel = level;
      runPeak = 0;
    }
    runForeground += foregroundMs[i];
    runWeighted += weighted[i];
    runPeak = Math.max(runPeak, peaks[i]) as QuantLevel;
  }
  flush(cellCount);
  return result;
}

/**
 * 把锚定在虚拟时间轴上的量化结果切到当前视口，换算成百分比坐标供渲染。
 * 纯位置换算，不重新分档 —— 拖拽平移时同一格颜色恒定，只有位置随 toPct 平移。
 * 视口外的部分不裁剪 pct 范围，交给 `.swimlane-track` 的 overflow:hidden 处理，
 * 与真实 block 的裁剪方式保持一致。
 */
export function sliceQuantized(
  full: VirtQuantizedSegment[],
  viewRange: { start: number; end: number },
  toPct: (virt: number) => number
): QuantizedSegment[] {
  if (viewRange.end <= viewRange.start) return [];
  const result: QuantizedSegment[] = [];
  for (const seg of full) {
    if (seg.endVirt <= viewRange.start || seg.startVirt >= viewRange.end) continue;
    const left = toPct(seg.startVirt);
    const width = toPct(seg.endVirt) - left;
    if (width <= 0) continue;
    result.push({
      startCell: seg.startCell,
      startMs: seg.startMs,
      endMs: seg.endMs,
      startPct: left,
      widthPct: width,
      level: seg.level,
      foregroundMs: seg.foregroundMs,
      avgIntensity: seg.avgIntensity,
      peakLevel: seg.peakLevel,
    });
  }
  return result;
}

/** 把 RLE 合并后的 segments 展开回逐格强度数组（长度 cellCount，无覆盖的格记 0）。
 *  供需要"相邻格比较"的场景使用（如聚合条的突变检测），不改变量化本身的定档逻辑。 */
export function segmentsToCellLevels(segments: QuantizedSegment[], cellCount: number): number[] {
  const W = 100 / cellCount;
  const levels = new Array<number>(cellCount).fill(0);
  for (const s of segments) {
    const i0 = Math.round(s.startPct / W);
    const span = Math.max(1, Math.round(s.widthPct / W));
    for (let i = i0; i < i0 + span && i < cellCount; i++) {
      if (i >= 0) levels[i] = s.level;
    }
  }
  return levels;
}
