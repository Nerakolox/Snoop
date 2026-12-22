import { tr } from "../i18n";
import type { Intensity } from "./types";
import type { RawBucket } from "../data/types";

/** 内部沿用 0–4（色阶和猫的状态），界面统一标为 1–5。 */
export function intensityRank(level: number): number {
  return Math.round((level + 1) * 10) / 10;
}

export function formatIntensity(level: number): string {
  return tr("{0} 档", intensityRank(level));
}

/** 每分钟折算操作数。高两档对应持续每秒 3 次和 6 次，低两条分界保持不变。 */
export const THRESHOLDS_EPM = [20, 80, 180, 360] as const;

export function bucketIntensityFromEpm(epm: number): Intensity {
  if (epm >= THRESHOLDS_EPM[3]) return 4;
  if (epm >= THRESHOLDS_EPM[2]) return 3;
  if (epm >= THRESHOLDS_EPM[1]) return 2;
  if (epm >= THRESHOLDS_EPM[0]) return 1;
  return 0;
}

type InputTotals = Pick<RawBucket,
  "duration_ms" | "key_total" | "mouse_left" | "mouse_right" | "mouse_middle" | "mouse_move_dist" | "scroll_dist"
> & Partial<Pick<RawBucket, "mouse_back" | "mouse_forward" | "mouse_extra" | "long_press_duration_ms">>;

export function mouseClicks(b: InputTotals): number {
  return (b.mouse_left ?? 0) + (b.mouse_right ?? 0) + (b.mouse_middle ?? 0) + (b.mouse_back ?? 0) + (b.mouse_forward ?? 0) + (b.mouse_extra ?? 0);
}

// 连续信号只作为辅助。分段保留小数，避免将每个采样里不足一次的位移全部舍掉。
// 位移和滚轮合计每秒最多 2 次，长按每秒最多 1 次。单靠这些信号不会到顶。
function contributions(b: InputTotals, heldMs = b.long_press_duration_ms ?? 0) {
  const seconds = Math.max(0, b.duration_ms) / 1000;
  const moveEvents = Math.min((b.mouse_move_dist ?? 0) / 400, seconds * 2);
  const scrollEvents = Math.min((b.scroll_dist ?? 0) / 60, seconds * 2 - moveEvents);
  const holdEvents = Math.min(heldMs / 1000, seconds);
  return { keys: b.key_total ?? 0, clicks: mouseClicks(b), moveEvents, scrollEvents, holdEvents };
}

function operationRate(events: number, ms: number): number {
  // 应用切换时可能仅留下几十毫秒，单次点击不能因此被外推为满档。
  return ms > 0 ? events * 60_000 / Math.max(ms, 1000) : 0;
}

export function intensityFromEvents(events: number, ms: number): Intensity {
  return bucketIntensityFromEpm(operationRate(events, ms));
}

type Contributions = ReturnType<typeof contributions>;

function eventTotal(parts: Contributions) {
  return parts.keys + parts.clicks + parts.moveEvents + parts.scrollEvents + parts.holdEvents;
}

export function computeIntensityFromTotals(totals: InputTotals): Intensity {
  return bucketIntensityFromEpm(operationRate(eventTotal(contributions(totals)), totals.duration_ms));
}

export const computeBucketIntensity = computeIntensityFromTotals;

// 长按只在松开时入库。单次跨桶长按向前分摊，遇到切应用或记录中断就停。
// 多键同时松开没有各自的起止时间，只在当前桶内计入，避免凭空延长活跃时段。
function forEachSample(sorted: RawBucket[], visit: (index: number, parts: Contributions) => void) {
  let remaining = 0;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const b = sorted[i];
    const next = sorted[i + 1];
    if (next && (next.app_bundle_id !== b.app_bundle_id || next.bucket_start - b.bucket_start - b.duration_ms > 1000)) {
      remaining = 0;
    }
    const held = b.long_press_duration_ms ?? 0;
    if (b.long_press_count === 1) remaining = Math.max(remaining, held);
    visit(i, contributions(b, Math.max(held, remaining)));
    remaining = Math.max(0, remaining - b.duration_ms);
  }
}

export function sampleLevels(sorted: RawBucket[]): Intensity[] {
  const levels = new Array<Intensity>(sorted.length);
  forEachSample(sorted, (i, parts) => {
    levels[i] = bucketIntensityFromEpm(operationRate(eventTotal(parts), sorted[i].duration_ms));
  });
  return levels;
}

function summarizeInputs(buckets: RawBucket[], foregroundMs?: number) {
  let totalMs = 0;
  const breakdown = { keys: 0, clicks: 0, moveEvents: 0, scrollEvents: 0, holdEvents: 0 };
  const sorted = buckets.every((b, i) => !i || b.bucket_start >= buckets[i - 1].bucket_start)
    ? buckets : [...buckets].sort((a, b) => a.bucket_start - b.bucket_start);
  forEachSample(sorted, (i, parts) => {
    if (sorted[i].duration_ms <= 0) return;
    totalMs += sorted[i].duration_ms;
    breakdown.keys += parts.keys;
    breakdown.clicks += parts.clicks;
    breakdown.moveEvents += parts.moveEvents;
    breakdown.scrollEvents += parts.scrollEvents;
    breakdown.holdEvents += parts.holdEvents;
  });
  const totalEvents = eventTotal(breakdown);
  const epm = operationRate(totalEvents, foregroundMs ?? totalMs);
  return { totalMs, totalEvents, epm, intensity: bucketIntensityFromEpm(epm), breakdown };
}

export const debugEpm = summarizeInputs;

/** 跨多个采样时用总量和时长计算速率，不能对档位取平均。 */
export function computeIntensity(buckets: RawBucket[], foregroundMs?: number): Intensity {
  return summarizeInputs(buckets, foregroundMs).intensity;
}

type PercentileThresholds = { p40: number; p60: number; p80: number };

/** 同一组按键次数排序一次，供所有键复用分档阈值。 */
export function computePercentileThresholds(allCounts: readonly number[]): PercentileThresholds | null {
  const sorted = allCounts.filter((c) => c > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return {
    p40: sorted[Math.floor(sorted.length * 0.4)],
    p60: sorted[Math.floor(sorted.length * 0.6)],
    p80: sorted[Math.floor(sorted.length * 0.8)],
  };
}

export function bucketWithThresholds(n: number, thresholds: PercentileThresholds | null): Intensity {
  if (n <= 0 || thresholds === null) return 0;
  if (n >= thresholds.p80) return 4;
  if (n >= thresholds.p60) return 3;
  if (n >= thresholds.p40) return 2;
  return 1;
}

export function bucketByPercentile(n: number, allCounts: readonly number[]): Intensity {
  if (n <= 0) return 0;
  return bucketWithThresholds(n, computePercentileThresholds(allCounts));
}

export function bucketSimple(n: number, max: number): Intensity {
  if (n <= 0) return 0;
  const pct = n / (max || 1);
  if (pct >= 0.7) return 4;
  if (pct >= 0.5) return 3;
  if (pct >= 0.3) return 2;
  return 1;
}

/** CSS 强度变量引用。 */
export function intensityVar(level: Intensity): string {
  return `var(--intensity-${level})`;
}
