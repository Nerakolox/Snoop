import type { RawBucket } from "../data/types";
import { mouseClicks, sampleLevels } from "./intensity";
import type { Intensity } from "./types";

export type TimeBlock = {
  start_ms: number;
  end_ms: number;
  duration_ms: number;
  intensity: Intensity;
  key_total: number;
  mouse_total: number;
};

export type AppLane = {
  app_name: string;
  app_bundle_id: string;
  color: string;
  blocks: TimeBlock[];
  total_duration_ms: number;
};

export type AppVisit = {
  lane: AppLane;
  startMs: number;
  endMs: number;
  foregroundMs: number;
  avgIntensity: number;
  peakLevel: Intensity;
  linked: boolean;
};

const CONTINUITY_MS = 1000;

export type GapRange = { start_ms: number; end_ms: number };

export type Segment = {
  time_start: number;
  time_end: number;
  virt_start: number;
  virt_end: number;
  type: "data" | "gap";
};

export type VirtGap = {
  time_start: number;
  time_end: number;
  virt_start: number;
  virt_end: number;
};

export type SegmentsData = {
  segments: Segment[];
  virtGaps: VirtGap[];
  totalVirt: number;
  compressed: boolean;
};

export type Tick = { time_ms: number; virt: number; label: string };

export const COMPRESS_THRESHOLD_MS = 2 * 60 * 60 * 1000;
export const COMPRESSED_GAP_VIRT_MS = 2 * 60 * 60 * 1000;

const COLOR_PALETTE = [
  "#4A90E2", "#7B68EE", "#50C878", "#FF6B6B", "#FFA500",
  "#20B2AA", "#DA70D6", "#FFD700", "#FF69B4", "#40E0D0",
  "#9370DB", "#3CB371",
];

function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash = hash & hash;
  }
  return Math.abs(hash);
}

function getAppColor(bundleId: string): string {
  return COLOR_PALETTE[hashCode(bundleId) % COLOR_PALETTE.length];
}

export function buildAppLanes(buckets: RawBucket[]): AppLane[] {
  if (buckets.length === 0) return [];
  const sorted = buckets.filter((b) => b.duration_ms > 0).sort((a, b) => a.bucket_start - b.bucket_start);
  const laneMap = new Map<string, AppLane>();
  const levels = sampleLevels(sorted);

  for (const [i, b] of sorted.entries()) {
    const key = b.app_bundle_id;
    if (!laneMap.has(key)) {
      laneMap.set(key, {
        app_name: b.app_name,
        app_bundle_id: b.app_bundle_id,
        color: getAppColor(b.app_bundle_id),
        blocks: [],
        total_duration_ms: 0,
      });
    }
    const lane = laneMap.get(key)!;
    const mouse_total = mouseClicks(b);
    const lastBlock = lane.blocks[lane.blocks.length - 1];
    const gap = lastBlock ? b.bucket_start - lastBlock.end_ms : Infinity;

    // 先按原始采样分档，再合并连续同档区间。放大后仍能看到游戏中的短时峰值。
    if (lastBlock && gap <= CONTINUITY_MS && sorted[i - 1].app_bundle_id === key && lastBlock.intensity === levels[i]) {
      lastBlock.end_ms = Math.max(lastBlock.end_ms, b.bucket_start + b.duration_ms);
      lastBlock.duration_ms += b.duration_ms;
      lastBlock.key_total += b.key_total;
      lastBlock.mouse_total += mouse_total;
    } else {
      const block: TimeBlock = {
        start_ms: b.bucket_start,
        end_ms: b.bucket_start + b.duration_ms,
        duration_ms: b.duration_ms,
        intensity: levels[i],
        key_total: b.key_total,
        mouse_total,
      };
      lane.blocks.push(block);
    }
    lane.total_duration_ms += b.duration_ms;
  }

  const lanes = Array.from(laneMap.values());
  lanes.sort((a, b) => b.total_duration_ms - a.total_duration_ms);
  return lanes;
}

export function buildAppVisits(lanes: AppLane[]): AppVisit[] {
  const ordered = lanes.flatMap((lane) => lane.blocks.map((block) => ({ lane, block })))
    .sort((left, right) => left.block.start_ms - right.block.start_ms);
  const visits: AppVisit[] = [];
  for (const { lane, block } of ordered) {
    const last = visits[visits.length - 1];
    const gap = last ? block.start_ms - last.endMs : Infinity;
    if (last?.lane === lane && gap <= CONTINUITY_MS) {
      const combined = last.foregroundMs + block.duration_ms;
      last.avgIntensity = (last.avgIntensity * last.foregroundMs + block.intensity * block.duration_ms) / combined;
      last.foregroundMs = combined;
      last.endMs = Math.max(last.endMs, block.end_ms);
      if (block.intensity > last.peakLevel) last.peakLevel = block.intensity;
    } else {
      visits.push({
        lane, startMs: block.start_ms, endMs: block.end_ms, foregroundMs: block.duration_ms,
        avgIntensity: block.intensity, peakLevel: block.intensity,
        linked: gap >= 0 && gap <= CONTINUITY_MS,
      });
    }
  }
  return visits;
}

export function computeGlobalGaps(
  lanes: AppLane[],
  fullStart: number,
  fullEnd: number,
  threshold: number
): GapRange[] {
  const intervals: Array<[number, number]> = [];
  for (const l of lanes) {
    for (const b of l.blocks) intervals.push([b.start_ms, b.end_ms]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    if (merged.length && s <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
    } else {
      merged.push([s, e]);
    }
  }
  const gaps: GapRange[] = [];
  let cursor = fullStart;
  for (const [s, e] of merged) {
    if (s - cursor > threshold) gaps.push({ start_ms: cursor, end_ms: s });
    cursor = Math.max(cursor, e);
  }
  if (fullEnd - cursor > threshold) gaps.push({ start_ms: cursor, end_ms: fullEnd });
  return gaps;
}

export function buildSegments(
  fullStart: number,
  fullEnd: number,
  gaps: GapRange[],
  compressed: boolean
): SegmentsData {
  const totalTime = fullEnd - fullStart;
  if (!compressed || gaps.length === 0) {
    return {
      segments: [{ time_start: fullStart, time_end: fullEnd, virt_start: 0, virt_end: totalTime, type: "data" }],
      virtGaps: [],
      totalVirt: totalTime,
      compressed,
    };
  }
  const segs: Segment[] = [];
  const virtGaps: VirtGap[] = [];
  let virtCursor = 0;
  let timeCursor = fullStart;
  for (const g of gaps) {
    if (g.start_ms > timeCursor) {
      const dur = g.start_ms - timeCursor;
      segs.push({ time_start: timeCursor, time_end: g.start_ms, virt_start: virtCursor, virt_end: virtCursor + dur, type: "data" });
      virtCursor += dur;
    }
    const gapVirtStart = virtCursor;
    segs.push({ time_start: g.start_ms, time_end: g.end_ms, virt_start: virtCursor, virt_end: virtCursor + COMPRESSED_GAP_VIRT_MS, type: "gap" });
    virtCursor += COMPRESSED_GAP_VIRT_MS;
    virtGaps.push({ time_start: g.start_ms, time_end: g.end_ms, virt_start: gapVirtStart, virt_end: virtCursor });
    timeCursor = g.end_ms;
  }
  if (timeCursor < fullEnd) {
    segs.push({ time_start: timeCursor, time_end: fullEnd, virt_start: virtCursor, virt_end: virtCursor + (fullEnd - timeCursor), type: "data" });
    virtCursor += fullEnd - timeCursor;
  }
  return { segments: segs, virtGaps, totalVirt: virtCursor, compressed };
}

export function timeToVirt(t: number, segs: Segment[]): number {
  if (segs.length === 0) return 0;
  if (t <= segs[0].time_start) return segs[0].virt_start;
  const last = segs[segs.length - 1];
  if (t >= last.time_end) return last.virt_end;
  for (const s of segs) {
    if (t >= s.time_start && t <= s.time_end) {
      const timeSpan = s.time_end - s.time_start;
      const virtSpan = s.virt_end - s.virt_start;
      if (timeSpan === 0) return s.virt_start;
      if (s.type === "data") return s.virt_start + (t - s.time_start);
      return s.virt_start + ((t - s.time_start) / timeSpan) * virtSpan;
    }
  }
  return last.virt_end;
}

export function virtToTime(v: number, segs: Segment[]): number {
  if (segs.length === 0) return 0;
  if (v <= segs[0].virt_start) return segs[0].time_start;
  const last = segs[segs.length - 1];
  if (v >= last.virt_end) return last.time_end;
  for (const s of segs) {
    if (v >= s.virt_start && v <= s.virt_end) {
      const timeSpan = s.time_end - s.time_start;
      const virtSpan = s.virt_end - s.virt_start;
      if (virtSpan === 0) return s.time_start;
      if (s.type === "data") return s.time_start + (v - s.virt_start);
      return s.time_start + ((v - s.virt_start) / virtSpan) * timeSpan;
    }
  }
  return last.time_end;
}

/** 从本地午夜起取整。压缩空白里不放刻度，两端为裁切和“现在”预留空间。 */
export function buildTicks(segments: Segment[], viewStart: number, viewEnd: number, width = 940): Tick[] {
  const span = viewEnd - viewStart;
  if (!segments.length || span <= 0 || width <= 0) return [];
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360]
    .find((minutes) => minutes * 60_000 / span * width >= 62) ?? 360;
  const interval = step * 60_000;
  const midnight = new Date(segments[0].time_start).setHours(0, 0, 0, 0);
  const ticks: Tick[] = [];
  for (const seg of segments) {
    if (seg.type !== "data" || seg.virt_end < viewStart || seg.virt_start > viewEnd) continue;
    const first = Math.max(seg.time_start, seg.time_start + viewStart - seg.virt_start);
    const start = midnight + Math.ceil((first - midnight) / interval) * interval;
    for (let time = start; time <= seg.time_end; time += interval) {
      const virt = seg.virt_start + (time - seg.time_start);
      const px = (virt - viewStart) / span * width;
      if (px > width - 58) break;
      const prev = ticks[ticks.length - 1];
      if (px < 18 || (prev && (virt - prev.virt) / span * width < 52)) continue;
      const d = new Date(time);
      const h = String(d.getHours()).padStart(2, "0");
      const m = String(d.getMinutes()).padStart(2, "0");
      ticks.push({ time_ms: time, virt, label: `${h}:${m}` });
    }
  }
  return ticks;
}
