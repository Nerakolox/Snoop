/**
 * 数据访问层 —— 对 Tauri `invoke` 的薄封装。
 * 本层只负责"取数"：拼参数、调 command、直返原始数据。
 * 任何业务加工（合并会话、区域分类、强度分档等）都交给 analytics 层做。
 *
 * 为什么保留 snake_case 参数名：Tauri 会把 JS 传入的对象键
 * 转成 Rust 侧参数名，我们直接沿用 snake_case 就无需在两端各写一遍映射。
 */

import { invoke } from "@tauri-apps/api/core";
import type {
  RangeSummary,
  RawAppRank,
  RawBucket,
  RawHourBucket,
  RawKeyAppCount,
  RawKeyDetail,
  RawKeyHourBucket,
  TimeRange,
  UnmappedKey,
} from "./types";

// ---- 全量查询（兼容旧 Dev 页 & 快速排查） -----------------------------------

export function fetchAllBuckets(): Promise<RawBucket[]> {
  return invoke<RawBucket[]>("get_buckets");
}

export function fetchKeyDetailsOfBucket(bucketId: number): Promise<RawKeyDetail[]> {
  return invoke<RawKeyDetail[]>("get_key_details", { bucketId });
}

export function fetchTodayKeyTotal(): Promise<number> {
  return invoke<number>("get_today_key_total");
}

export function fetchAllAppRanking(): Promise<RawAppRank[]> {
  return invoke<RawAppRank[]>("get_app_ranking");
}

// ---- 范围查询（页面对接会走这一组） ------------------------------------------

export function fetchBucketsInRange(range: TimeRange): Promise<RawBucket[]> {
  return invoke<RawBucket[]>("get_buckets_in_range", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function fetchRangeSummary(range: TimeRange): Promise<RangeSummary> {
  return invoke<RangeSummary>("get_range_summary", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function fetchKeyDetailsInRange(
  range: TimeRange,
  appBundleId?: string
): Promise<RawKeyDetail[]> {
  return invoke<RawKeyDetail[]>("get_key_details_in_range", {
    startMs: range.start_ms,
    endMs: range.end_ms,
    appBundleId: appBundleId ?? null,
  });
}

/** 单个按键在范围内按本地整点聚合的次数，用于单键时段分布迷你柱。 */
export function fetchKeyHourlyDistribution(
  keyCode: string,
  range: TimeRange,
  appBundleId?: string
): Promise<RawKeyHourBucket[]> {
  return invoke<RawKeyHourBucket[]>("get_key_hourly_distribution", {
    keyCode,
    startMs: range.start_ms,
    endMs: range.end_ms,
    appBundleId: appBundleId ?? null,
  });
}

/** 单个按键在范围内按 App 聚合的次数（降序），用于单键跨应用 Top N。 */
export function fetchKeyAppDistribution(
  keyCode: string,
  range: TimeRange
): Promise<RawKeyAppCount[]> {
  return invoke<RawKeyAppCount[]>("get_key_app_distribution", {
    keyCode,
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function fetchAppRankingInRange(range: TimeRange): Promise<RawAppRank[]> {
  return invoke<RawAppRank[]>("get_app_ranking_in_range", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function fetchHourlyActivity(range: TimeRange): Promise<RawHourBucket[]> {
  return invoke<RawHourBucket[]>("get_hourly_activity", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function fetchHourlyHeartbeats(range: TimeRange): Promise<Array<{ hour_start: number; has_heartbeat: boolean }>> {
  return invoke<Array<{ hour_start: number; has_heartbeat: boolean }>>("get_hourly_heartbeats", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

export function hasHeartbeatInRange(range: TimeRange): Promise<boolean> {
  return invoke<boolean>("has_heartbeat_in_range", {
    startMs: range.start_ms,
    endMs: range.end_ms,
  });
}

// ---- 未映射按键（采集层翻译失败、按平台原始键名累计） --------------------------

export function fetchUnmappedKeys(): Promise<UnmappedKey[]> {
  return invoke<UnmappedKey[]>("get_unmapped_keys");
}

export function clearUnmappedKeys(): Promise<number> {
  return invoke<number>("clear_unmapped_keys");
}
