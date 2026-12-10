/**
 * 规律 —— 跨天使用回顾（原「洞察」）
 * 以周/月为粒度：顶部两张卡（活跃对比 · 键鼠比）+ 活跃趋势柱状图 +
 * App 排行（带环比）+ 星期 x 24 小时作息热力网格 + 猫发现的规律。
 */

import { useEffect, useMemo, useState } from "react";
import DeltaBadge from "../components/DeltaBadge";
import Tooltip from "../components/shared/Tooltip";
import {
  fetchBucketsInRange,
  fetchHourlyActivity,
  fetchHourlyHeartbeats,
  type RawBucket,
} from "../data";
import {
  aggregateByApp,
  aggregateDowHourGrid,
  daysWithDataOf,
  intensityVar,
  moodLabelOf,
  ratioToSliderPos,
  ratioVerdict,
  statsByDayFromBuckets,
  unionDurationMs,
  type DowHourCell,
  type Intensity,
} from "../analytics";
import AppIcon from "../components/AppIcon";
import CategoryPicker from "../components/shared/CategoryPicker";
import PageShell from "../components/PageShell";
import { useToast } from "../components/shared/Toast";
import { formatAnchor, parseAnchor, toMs } from "../data/ranges";
import { useRangeData } from "../data/useRangeData";
import {
  adaptKind,
  normalizeAnchor,
  shiftAnchor,
  useToday,
  useContextActions,
  useContextState,
  type RangeKind,
} from "../store/context";
import { anchorLabel, fmtHours } from "../utils/format";

type WeekApp = {
  name: string;
  bundleId: string;
  hours: number;
  intensity: Intensity;
  /** 当期/基期用量，单位分钟，供 DeltaBadge 自行判断环比 */
  currentMin: number;
  previousMin: number;
};

const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

// ---- 工具 -------------------------------------------------------------------

/** JS getDay(): 周日=0..周六=6 → 周一为第一列的索引 0..6，与 analytics/aggregate.ts 的 mondayIndex 同一约定 */
function mondayIndex(dayMs: number): number {
  const dow = new Date(dayMs).getDay();
  return dow === 0 ? 6 : dow - 1;
}

function dateLabelOf(dayMs: number): string {
  const d = new Date(dayMs);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 范围内该 dow(0=周一) 的最后一天，不晚于今天；没有则返回 null。
 * `today` 传全局当日基准（useToday()），不要自己读钟。
 */
function lastDateOfDow(
  dowIndex: number,
  startMs: number,
  endMs: number,
  today: string
): string | null {
  const nowDayMs = parseAnchor(today).getTime();
  const cur = new Date(endMs);
  cur.setHours(0, 0, 0, 0);
  cur.setDate(cur.getDate() - 1); // endMs 是闭右开，范围内最后一天是 endMs 前一天
  while (cur.getTime() >= startMs) {
    if (mondayIndex(cur.getTime()) === dowIndex && cur.getTime() <= nowDayMs) {
      return formatAnchor(cur);
    }
    cur.setDate(cur.getDate() - 1);
  }
  return null;
}

// ---- 页头 -------------------------------------------------------------------

function PatternsHeader({
  kind,
  anchor,
  note,
  daysWithData,
  appId,
  appName,
}: {
  kind: RangeKind;
  anchor: string;
  note: string | null;
  daysWithData: number;
  appId: string | null;
  appName?: string;
}) {
  const today = useToday();
  return (
    <div className="ins-header">
      <div className="ins-header-titlerow">
        <h1 className="ins-header-title">规律</h1>
        {note !== null && <span className="ins-header-note">{note}</span>}
      </div>
      <p className="ins-header-subtitle">
        {anchorLabel(kind, anchor, today)} · {daysWithData} 天数据
        {appId ? ` · 已筛选 ${appName ?? appId}` : ""}
      </p>
    </div>
  );
}

// ---- 渲染 -------------------------------------------------------------------

export default function Insights() {
  const { kind, anchor, appId } = useContextState();
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();

  const { kind: viewKind, anchor: viewAnchor, note } = adaptKind("patterns", { kind, anchor }, today);

  // 全量（未按 app 过滤）——App 排行要看全站数据
  const { buckets: allBuckets } = useRangeData(viewKind, viewAnchor, null);
  // 按当前筛选过滤——顶部两张卡、趋势图的数字用它
  const buckets = useMemo(
    () => (appId === null ? allBuckets : allBuckets.filter((b) => b.app_bundle_id === appId)),
    [allBuckets, appId]
  );

  // 基期，供所有 DeltaBadge 环比用
  const prevAnchor = shiftAnchor(viewKind, viewAnchor, -1);
  const { buckets: prevAllBuckets } = useRangeData(viewKind, prevAnchor, null);
  const prevBuckets = useMemo(
    () => (appId === null ? prevAllBuckets : prevAllBuckets.filter((b) => b.app_bundle_id === appId)),
    [prevAllBuckets, appId]
  );

  const vsLabel = viewKind === "week" ? "vs 上周" : "vs 上月";
  const baseThreshold = viewKind === "week" ? 120 : 600;

  const range = useMemo(() => toMs(viewKind, viewAnchor), [viewKind, viewAnchor]);
  const todayMs = useMemo(() => parseAnchor(today).getTime(), [today]);

  const daysWithData = daysWithDataOf(buckets);
  const appName =
    appId === null
      ? undefined
      : allBuckets.find((b) => b.app_bundle_id === appId)?.app_name ?? appId;

  const isCurrentAnchor = viewAnchor === normalizeAnchor(viewKind, today);

  function goToApp(bundleId: string, name: string) {
    actions.navigate({ page: "overview", appId: bundleId });
    toast.show({ message: `已筛选 ${name}，全站生效`, undoLabel: "取消筛选" });
  }

  function goToDay(dayMs: number) {
    const dayAnchor = formatAnchor(new Date(dayMs));
    actions.navigate({ kind: "day", anchor: dayAnchor });
    toast.show({ message: `已切换到 ${dateLabelOf(dayMs)}`, undoLabel: "返回" });
  }

  // ---- 作息画像：星期 × 24 小时，任意范围通用（月粒度下同一格对应 4~5 天） ---

  const [hourlyGrid, setHourlyGrid] = useState<DowHourCell[][]>(
    Array.from({ length: 7 }, () =>
      Array(24).fill({ intensity: 0, state: "no_data" as const, sampleDays: 0 })
    )
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchHourlyActivity(range), fetchHourlyHeartbeats(range)])
      .then(([hourly, heartbeatList]) => {
        if (cancelled) return;
        const heartbeatMap = new Map<number, boolean>();
        for (const hb of heartbeatList) {
          heartbeatMap.set(hb.hour_start, hb.has_heartbeat);
        }
        setHourlyGrid(aggregateDowHourGrid(hourly, heartbeatMap, range.start_ms, range.end_ms));
      })
      .catch((e) => console.error("规律页作息数据获取失败:", e));
    return () => {
      cancelled = true;
    };
  }, [range]);

  function goToRhythmCell(ri: number, ci: number) {
    const dayAnchor = lastDateOfDow(ri, range.start_ms, range.end_ms, today);
    if (dayAnchor === null) return;
    actions.navigate({ page: "timeline", kind: "day", anchor: dayAnchor, focusHour: ci });
    toast.show({ message: "已跳转到时间线", undoLabel: "返回" });
  }

  // ---- 卡 A · 前台时长对比 ------------------------------------------------------

  const foregroundDurationMs = useMemo(() => unionDurationMs(buckets), [buckets]);
  const prevForegroundDurationMs = useMemo(() => unionDurationMs(prevBuckets), [prevBuckets]);
  const foregroundCurrentMin = Math.round(foregroundDurationMs / 60_000);
  const foregroundPreviousMin = Math.round(prevForegroundDurationMs / 60_000);
  const avgForegroundMs = daysWithData > 0 ? foregroundDurationMs / daysWithData : 0;

  // ---- 卡 B · 键鼠比 --------------------------------------------------------

  const { clicks, keys } = useMemo(() => {
    let c = 0;
    let k = 0;
    for (const b of buckets) {
      c += (b.mouse_left || 0) + (b.mouse_right || 0) + (b.mouse_middle || 0);
      k += b.key_total || 0;
    }
    return { clicks: c, keys: k };
  }, [buckets]);
  const ratio = keys > 0 ? clicks / keys : 0;
  const ratioPos = ratioToSliderPos(ratio);
  const ratioLabel = keys > 0 ? ratioVerdict(ratio) : null;

  // 近 14 天键鼠比趋势——恒相对“今天”，与当前查看的范围无关，故不能走 useRangeData
  const trendRange = useMemo(() => {
    const end = parseAnchor(today);
    end.setDate(end.getDate() + 1);
    const start = new Date(end);
    start.setDate(start.getDate() - 14);
    return { start_ms: start.getTime(), end_ms: end.getTime() };
  }, [today]);
  const [trendSource, setTrendSource] = useState<{ range: typeof trendRange; buckets: RawBucket[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchBucketsInRange(trendRange)
      .then((raw) => {
        if (!cancelled) setTrendSource({ range: trendRange, buckets: raw });
      })
      .catch((e) => console.error("近 14 天键鼠比趋势获取失败:", e));
    return () => {
      cancelled = true;
    };
  }, [trendRange]);
  const trend14 = useMemo(() => {
    if (trendSource?.range !== trendRange) return [];
    const byDay = new Map<number, { keys: number; clicks: number }>();
    for (const b of trendSource.buckets) {
      if (appId !== null && b.app_bundle_id !== appId) continue;
      const d = new Date(b.bucket_start);
      d.setHours(0, 0, 0, 0);
      const dayMs = d.getTime();
      const slot = byDay.get(dayMs) ?? { keys: 0, clicks: 0 };
      slot.keys += b.key_total || 0;
      slot.clicks += (b.mouse_left || 0) + (b.mouse_right || 0) + (b.mouse_middle || 0);
      byDay.set(dayMs, slot);
    }
    const days: Array<{ dayMs: number; ratio: number }> = [];
    for (const date = new Date(trendRange.start_ms); date.getTime() < trendRange.end_ms; date.setDate(date.getDate() + 1)) {
      const dayMs = date.getTime();
      const totals = byDay.get(dayMs);
      const ratio = totals && totals.keys > 0 ? totals.clicks / totals.keys : 0;
      days.push({ dayMs, ratio });
    }
    return days;
  }, [appId, trendRange, trendSource]);
  const maxTrend14Ratio = Math.max(...trend14.map((d) => d.ratio), 0.0001);

  // ---- 前台时长趋势柱状图 --------------------------------------------------------

  const dailyStats = useMemo(
    () => statsByDayFromBuckets(buckets, range.start_ms, range.end_ms),
    [buckets, range]
  );
  const maxDayForegroundMs = Math.max(...dailyStats.map((d) => d.foregroundMs), 1);

  // 逐日三态 + 未来/今天，与概览页节奏图同源：柱高编码时长、填充色编码活跃强度。
  // intensity 直接取 statsByDayFromBuckets 已算好的值（analytics/intensity.ts 的 EPM 速率分档），
  // 组件内不另写阈值。
  const trendDays = useMemo(
    () =>
      dailyStats.map((d) => {
        const hasBucket = d.foregroundMs > 0; // 有前台桶
        const active = d.intensity > 0; // 有活跃输入
        const hasData = active;
        return {
          dayMs: d.dayMs,
          foregroundMs: d.foregroundMs,
          hasData,
          idle: hasBucket && !active,
          noData: !hasBucket,
          future: d.dayMs > todayMs,
          isToday: d.dayMs === todayMs,
          intensity: d.intensity,
        };
      }),
    [dailyStats, todayMs]
  );

  // ---- App 排行 --------------------------------------------------------------

  const apps = useMemo<WeekApp[]>(() => {
    const cur = aggregateByApp(allBuckets);
    const prev = aggregateByApp(prevAllBuckets);
    return cur.slice(0, 6).map((a) => {
      const prevApp = prev.find((p) => p.app_bundle_id === a.app_bundle_id);
      return {
        name: a.app_name || a.app_bundle_id,
        bundleId: a.app_bundle_id,
        hours: a.duration_ms / (60 * 60 * 1000),
        intensity: a.intensity,
        currentMin: a.duration_ms / (60 * 1000),
        previousMin: prevApp ? prevApp.duration_ms / (60 * 1000) : 0,
      };
    });
  }, [allBuckets, prevAllBuckets]);

  // ---- 猫发现的规律 -----------------------------------------------------------

  /** 统计类规律至少要看这么多天数据，太少容易是噪音 */
  const CAT_RULE_MIN_DAYS = 3;

  type RhythmPeak = { ri: number; ci: number; intensity: Intensity };
  const topRhythmCell = useMemo<RhythmPeak | null>(() => {
    if (daysWithData < CAT_RULE_MIN_DAYS) return null;
    let best: RhythmPeak | null = null;
    hourlyGrid.forEach((row, ri) => {
      row.forEach((cell, ci) => {
        if (cell.state !== "active" || cell.intensity <= 0) return;
        if (!best || cell.intensity > best.intensity) {
          best = { ri, ci, intensity: cell.intensity };
        }
      });
    });
    return best;
  }, [hourlyGrid, daysWithData]);

  const topRhythmAnchor = useMemo(() => {
    if (!topRhythmCell) return null;
    return lastDateOfDow(topRhythmCell.ri, range.start_ms, range.end_ms, today);
  }, [topRhythmCell, range, today]);

  const homeAppShare = useMemo(() => {
    if (apps.length === 0) return null;
    const totalMs = unionDurationMs(allBuckets);
    if (totalMs <= 0) return null;
    const top = apps[0];
    return { app: top, pct: ((top.hours * 3_600_000) / totalMs) * 100 };
  }, [apps, allBuckets]);

  const nightOwl = useMemo(() => {
    if (daysWithData < CAT_RULE_MIN_DAYS) return null;
    let nightMs = 0;
    let totalMs = 0;
    let lastDataMs = 0;
    for (const b of allBuckets) {
      const h = new Date(b.bucket_start).getHours();
      const dur = b.duration_ms || 0;
      totalMs += dur;
      if (h >= 22 || h < 2) nightMs += dur;
      if (b.bucket_start > lastDataMs) lastDataMs = b.bucket_start;
    }
    if (totalMs <= 0) return null;
    return { pct: (nightMs / totalMs) * 100, anchor: formatAnchor(new Date(lastDataMs)) };
  }, [allBuckets, daysWithData]);

  type CatRule = { key: string; title: string; body: string; onClick: () => void };
  const catRules: CatRule[] = [];

  if (topRhythmCell && topRhythmAnchor) {
    catRules.push({
      key: "peak",
      title: "你的高产时段",
      body: `周${DAY_LABELS[topRhythmCell.ri]} ${topRhythmCell.ci}:00 前后强度常年拉满第 ${topRhythmCell.intensity} 档，猫都替你紧张喵。`,
      onClick: () => {
        actions.navigate({
          page: "timeline",
          kind: "day",
          anchor: topRhythmAnchor,
          focusHour: topRhythmCell.ci,
        });
        toast.show({ message: "已跳转到时间线", undoLabel: "返回" });
      },
    });
  }

  if (homeAppShare) {
    catRules.push({
      key: "home",
      title: "你几乎住在这里",
      body: `${homeAppShare.app.name} 占了 ${homeAppShare.pct.toFixed(0)}% 的前台时长，是当之无愧的第二个家喵。`,
      onClick: () => {
        actions.navigate({ page: "overview", appId: homeAppShare.app.bundleId });
        toast.show({ message: `已筛选 ${homeAppShare.app.name}，全站生效`, undoLabel: "取消筛选" });
      },
    });
  }

  if (keys > 0 && ratioLabel) {
    catRules.push({
      key: "ratio",
      title: "键鼠画像",
      body: `键鼠比 ${ratio.toFixed(2)}，判定为「${ratioLabel}」，去输入页看细账喵？`,
      onClick: () => {
        actions.navigate({ page: "input" });
        toast.show({ message: "已跳转到输入页", undoLabel: "返回" });
      },
    });
  }

  if (nightOwl) {
    catRules.push({
      key: "night-owl",
      title: "夜猫子指数",
      body: `22 点到次日 2 点贡献了 ${nightOwl.pct.toFixed(1)}% 的前台时长，早点睡喵～`,
      onClick: () => {
        actions.navigate({ page: "timeline", kind: "day", anchor: nightOwl.anchor, focusHour: 23 });
        toast.show({ message: "已跳转到时间线", undoLabel: "返回" });
      },
    });
  }

  return (
    <PageShell
      className="ins-page"
      header={
        <PatternsHeader
          kind={viewKind}
          anchor={viewAnchor}
          note={note}
          daysWithData={daysWithData}
          appId={appId}
          appName={appName}
        />
      }
    >
      {/* ⓪ 顶部两张卡：前台时长对比 · 键鼠比 */}
      <section className="ins-top-cards">
        <div className="panel ins-card">
          <h3 className="panel-title">前台时长对比</h3>
          <div className="ins-card-value">{fmtHours(foregroundDurationMs / (60 * 60 * 1000))} 小时</div>
          <DeltaBadge
            current={foregroundCurrentMin}
            previous={foregroundPreviousMin}
            vsLabel={vsLabel}
            baseThreshold={baseThreshold}
          />
          <div className="ins-card-sub">
            {daysWithData > 0 ? (
              <>
                日均 {fmtHours(avgForegroundMs / (60 * 60 * 1000))} 小时 ·{" "}
                <Tooltip content="平均值只除以有采集数据的天数，不含缺数据的天，避免被拉低">
                  <span className="ins-card-sub-hint">分母 {daysWithData} 天</span>
                </Tooltip>
              </>
            ) : (
              "暂无数据"
            )}
          </div>
        </div>

        <div className="panel ins-card">
          <Tooltip content="鼠标点击次数 ÷ 按键次数。比值 <0.08 判定「键盘型」，>0.25「鼠标型」，中间「均衡型」">
            <h3 className="panel-title panel-title--hint">键鼠比</h3>
          </Tooltip>
          {keys === 0 ? (
            <p className="ins-card-empty">无按键数据</p>
          ) : (
            <div className="ratio-card">
              <div className="ratio-number">
                {ratio.toFixed(2)}
                <span className="ratio-tag">{ratioLabel}</span>
              </div>
              <div className="ratio-slider">
                <div className="ratio-slider-track">
                  <div className="ratio-slider-thumb" style={{ left: `${ratioPos * 100}%` }} />
                </div>
                <div className="ratio-slider-ends">
                  <span>偏键盘</span>
                  <span>偏鼠标</span>
                </div>
              </div>
            </div>
          )}
          {/* 容器本身不再包 Tooltip：柱子之间只留 3px 缝隙，几乎贴满整个区域，
             容器级和逐柱两层 hover 同时触发会叠两个提示框，改成只保留信息量更大的逐柱提示 */}
          <div className="ins-trend14" aria-label="近 14 天键鼠比趋势（不随范围变化）">
            {trend14.map((d) => (
              <Tooltip
                key={d.dayMs}
                content={`${dateLabelOf(d.dayMs)} · ${d.ratio > 0 ? d.ratio.toFixed(2) : "暂无数据"}`}
              >
                <div className="ins-trend14-bar-wrap">
                  {d.ratio > 0 ? (
                    <div
                      className="ins-trend14-bar"
                      style={{ height: `${Math.max((d.ratio / maxTrend14Ratio) * 100, 4)}%` }}
                    />
                  ) : (
                    <div className="ins-trend14-bar--empty" />
                  )}
                </div>
              </Tooltip>
            ))}
          </div>
        </div>
      </section>

      {/* ②③ 中间左右分栏：趋势图 · App 排行 */}
      <div className="ins-split">
        {/* ② 前台时长趋势 */}
        <section className="panel ins-trend-panel">
          <h3 className="panel-title">
            {isCurrentAnchor ? (viewKind === "week" ? "本周" : "本月") : "该范围"}前台时长趋势
          </h3>
          <div className="ins-trend">
            {/* 绘图区：高度吃满面板剩余空间（不足 180px 时兜底），柱子 1fr 平分容器宽度、柱间固定 3px gap */}
            <div
              className="ins-trend-bars"
              style={{ gridTemplateColumns: `repeat(${trendDays.length}, 1fr)` }}
            >
              {trendDays.map((d) => {
                const pct = d.hasData ? (d.foregroundMs / maxDayForegroundMs) * 100 : 0;
                const tip = d.hasData
                  ? `${dateLabelOf(d.dayMs)} · ${fmtHours(d.foregroundMs / (60 * 60 * 1000))}h · 强度 ${d.intensity}（${moodLabelOf(d.intensity)}）`
                  : d.future
                    ? `${dateLabelOf(d.dayMs)} · 未到来`
                    : d.idle
                      ? `${dateLabelOf(d.dayMs)} · 无输入`
                      : `${dateLabelOf(d.dayMs)} · 无采集数据`;
                return (
                  <Tooltip key={d.dayMs} content={tip}>
                    <button type="button" className="ins-trend-col" onClick={() => goToDay(d.dayMs)}>
                      {d.hasData ? (
                        <div
                          className={`ins-trend-bar${d.isToday ? " ins-trend-bar--today" : ""}`}
                          style={{ height: `${pct}%`, background: intensityVar(d.intensity) }}
                        />
                      ) : (
                        <div
                          className={`ins-trend-bar--empty${
                            d.future
                              ? " ins-trend-bar--future"
                              : d.idle
                                ? " ins-trend-bar--idle"
                                : " ins-trend-bar--no-data"
                          }`}
                        />
                      )}
                    </button>
                  </Tooltip>
                );
              })}
            </div>
            {/* 标签行：绘图区下方独立占位（sibling），与绘图区共用同一份列模板，不挤占柱高 */}
            <div
              className="ins-trend-labels"
              style={{ gridTemplateColumns: `repeat(${trendDays.length}, 1fr)` }}
            >
              {trendDays.map((d, i) => {
                const showLabel = viewKind === "week" || i % 5 === 0 || i === trendDays.length - 1;
                const label =
                  viewKind === "week"
                    ? DAY_LABELS[mondayIndex(d.dayMs)]
                    : String(new Date(d.dayMs).getDate());
                return (
                  <span key={d.dayMs} className="ins-trend-label">
                    {showLabel ? label : ""}
                  </span>
                );
              })}
            </div>
          </div>
        </section>

        {/* ③ App 排行 + 环比 */}
        <section className="panel ins-apps-panel">
          <h3 className="panel-title">App 排行 · 环比</h3>
          <div className="ins-apps">
            {apps.length === 0 && (
              <div style={{ color: "var(--color-text-3)", padding: "12px 0" }}>
                这段范围还没有足够的数据
              </div>
            )}
            {apps.map((a) => {
              const pct = apps[0] ? (a.hours / apps[0].hours) * 100 : 0;
              const dim = appId !== null && appId !== a.bundleId;
              return (
                <div key={a.bundleId} className="app-row-wrap">
                  <button
                    type="button"
                    className={`ins-app-row drillable${dim ? " ins-app-row--dim" : ""}`}
                    onClick={() => goToApp(a.bundleId, a.name)}
                  >
                    <Tooltip content={a.name}>
                      <div className="ins-app-name">
                        <AppIcon bundleId={a.bundleId} appName={a.name} size={18} />
                        <span>{a.name}</span>
                      </div>
                    </Tooltip>
                    <div className="app-row-track">
                      <div
                        className="app-row-fill"
                        style={{
                          width: `${pct}%`,
                          background: intensityVar(a.intensity),
                        }}
                      />
                    </div>
                    <div className="ins-app-time">{fmtHours(a.hours)}h</div>
                    <DeltaBadge
                      current={a.currentMin}
                      previous={a.previousMin}
                      vsLabel={vsLabel}
                      baseThreshold={baseThreshold}
                    />
                  </button>
                  {/* 规律页本身不展示分类聚合，改完无需重拉本页数据；概览 / 报告
                      下次渲染会从新的分类表快照取值。 */}
                  <CategoryPicker appId={a.bundleId} appName={a.name} />
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ④ 作息画像 —— 星期 × 24 小时 */}
      <section className="panel ins-rhythm-panel">
        <h3 className="panel-title">
          作息画像
          {appId !== null && (
            <Tooltip content="此视图基于 get_hourly_heartbeats，与前台 App 无关">
              <span className="ins-rhythm-note">不受应用筛选影响</span>
            </Tooltip>
          )}
        </h3>
        <div className="ins-rhythm">
          <div className="ins-rhythm-days" aria-hidden>
            {DAY_LABELS.map((d) => (
              <span key={d} className="ins-rhythm-day">
                {d}
              </span>
            ))}
          </div>
          <div className="ins-rhythm-body">
            <div className="ins-rhythm-grid">
              {hourlyGrid.map((row, ri) =>
                row.map((cell, ci) => {
                  const dayLabel = `周${DAY_LABELS[ri]}`;
                  const hourLabel = `${ci}:00`;
                  const sampleSuffix = cell.sampleDays > 1 ? ` · 合并 ${cell.sampleDays} 天` : "";

                  if (cell.state === "active") {
                    return (
                      <Tooltip
                        key={`${ri}-${ci}`}
                        content={`${dayLabel} ${hourLabel} · 强度 ${cell.intensity}（${moodLabelOf(cell.intensity)}）${sampleSuffix}`}
                      >
                        <button
                          type="button"
                          className="ins-rhythm-cell"
                          style={{ background: intensityVar(cell.intensity) }}
                          onClick={() => goToRhythmCell(ri, ci)}
                        />
                      </Tooltip>
                    );
                  }

                  const bg = cell.state === "idle" ? "#D1D5DB" : "#F3F4F6"; // 挂机=中性灰实心 / 未采集=极浅底色
                  const stateLabel = cell.state === "idle" ? "挂机（无输入）" : "未采集";
                  return (
                    <Tooltip key={`${ri}-${ci}`} content={`${dayLabel} ${hourLabel} · ${stateLabel}${sampleSuffix}`}>
                      <div
                        className={`ins-rhythm-cell ${cell.state === "no_data" ? "ins-rhythm-cell--no-data" : ""}`}
                        style={{ background: bg }}
                      />
                    </Tooltip>
                  );
                })
              )}
            </div>
            <div className="ins-rhythm-scale">
              <span
                className="ins-rhythm-tick ins-rhythm-tick--edge-start"
                style={{ gridColumn: 1 }}
              >
                0
              </span>
              <span className="ins-rhythm-tick" style={{ gridColumn: 7 }}>
                6
              </span>
              <span className="ins-rhythm-tick" style={{ gridColumn: 13 }}>
                12
              </span>
              <span className="ins-rhythm-tick" style={{ gridColumn: 19 }}>
                18
              </span>
              <span
                className="ins-rhythm-tick ins-rhythm-tick--edge-end"
                style={{ gridColumn: 24 }}
              >
                24
              </span>
            </div>
          </div>
        </div>

        {/* 图例 */}
        <div className="ins-rhythm-legend">
          <div className="ins-legend-item">
            <Tooltip content="按每分钟操作次数换算成 4 档：偶尔戳一下 → 摸鱼型输入 → 稳定工作 → 猛敲峰值，颜色越深强度越高">
              <div className="ins-legend-gradient">
                <span style={{ background: intensityVar(1) }}></span>
                <span style={{ background: intensityVar(2) }}></span>
                <span style={{ background: intensityVar(3) }}></span>
                <span style={{ background: intensityVar(4) }}></span>
              </div>
            </Tooltip>
            <span className="ins-legend-label">活跃</span>
          </div>
          <div className="ins-legend-item">
            <span className="ins-legend-sample" style={{ background: "#D1D5DB" }}></span>
            <span className="ins-legend-label">挂机</span>
          </div>
          <div className="ins-legend-item">
            <span className="ins-legend-sample ins-legend-sample--no-data" style={{ background: "#F3F4F6", border: "1px solid #E5E7EB" }}></span>
            <span className="ins-legend-label">未采集</span>
          </div>
        </div>
      </section>

      {/* ⑤ 猫发现的规律 */}
      <section className="panel ins-rules-panel">
        <h3 className="panel-title">猫发现的规律</h3>
        {catRules.length === 0 ? (
          <p className="ins-card-empty">数据还不够，猫还没发现规律喵～</p>
        ) : (
          <div className="ins-rules">
            {catRules.map((r) => (
              <button
                key={r.key}
                type="button"
                className="ins-rule-card"
                onClick={r.onClick}
              >
                <div className="ins-rule-title">{r.title}</div>
                <p className="ins-rule-body">{r.body}</p>
              </button>
            ))}
          </div>
        )}
      </section>
    </PageShell>
  );
}
