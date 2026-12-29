/**
 * 每日时间线。日期和应用筛选由顶栏驱动，取数始终覆盖所有应用。
 * 仅在完整的当日快照就绪后计算压缩段，避免跨页定位时把尚未加载的数据当作空白。
 */
import { tr } from "../i18n";
import { isWindowHidden, onWindowVisibilityChange } from "../utils/windowVisibility";
import {
  Fragment, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type PointerEvent, type Ref, type RefObject,
} from "react";
import {
  ArrowDown, ChevronDown, ChevronUp, Maximize2, Minimize2, Minus, Plus, RefreshCw, Route, Scan, ScanLine, ZoomIn,
} from "lucide-react";
import { fetchBucketsInRange } from "../data";
import { fetchWebsiteTimeline, subscribeBrowserDataChanged, type BrowserWebsiteLane } from "../data/browserFusion";
import { parseAnchor, toMs } from "../data/ranges";
import type { TimeRange } from "../data/types";
import {
  buildAppLanes, computeGlobalGaps, buildSegments, timeToVirt, buildTicks,
  COMPRESS_THRESHOLD_MS, THRESHOLDS_EPM, intensityVar, pickCellWidthVirt, quantizeLaneVirtual, type AppLane, type AppVisit, type GapRange,
} from "../analytics";
import PageShell from "../components/PageShell";
import TimelineTooltip, { type HoverTarget } from "../components/timeline/TimelineTooltip";
import SwimLane from "../components/timeline/SwimLane";
import WebsiteSubLanes from "../components/timeline/WebsiteSubLanes";
import { SwitchConnections, SwitchSummary, useSwitchPath, visitId } from "../components/timeline/SwitchPath";
import AggregateLane from "../components/timeline/AggregateLane";
import TaiSummary, { type TaiBucket, type TaiPeriod } from "../components/timeline/TaiSummary";
import { fitRange, MIN_SPAN, reducedMotion, useTimelineView } from "../components/timeline/useTimelineView";
import { SnoopCatFace } from "../components/shared/SnoopCatFace";
import { useToast } from "../components/shared/Toast";
import Tooltip from "../components/shared/Tooltip";
import { useTopBarTools } from "../components/topbar/TopBarToolsContext";
import { adaptKind, useContextActions, useContextState, useToday, type TimelineFocus } from "../store/context";
import { formatTime, formatDuration, formatDurationCompact, periodText } from "../utils/format";

const HOUR = 3_600_000;
type SetHover = (target: HoverTarget | null) => void;

function StrengthLegend() {
  const strengthScale = ([0, 1, 2, 3, 4] as const).map((level) => {
    const start = THRESHOLDS_EPM[level - 1];
    const range = level === 0 ? tr("低于 {0}", THRESHOLDS_EPM[0])
      : level === 4 ? tr("{0} 及以上", start) : tr("{0} 至不足 {1}", start, THRESHOLDS_EPM[level]);
    return { rank: level + 1, color: intensityVar(level), range };
  });
  const guide = (
    <div className="swimlane-strength-guide">
      <strong>{tr("每分钟折算操作数")}</strong>
      {strengthScale.map(({ rank, color, range }) => (
        <div key={rank}><i style={{ backgroundColor: color }} />{tr("{0} 档", rank)}<span>{range}</span></div>
      ))}
      <p>{tr("长按、移动和滚轮也计入强度。")}<br />{tr("空白表示没有记录。")}</p>
    </div>
  );
  return (
    <Tooltip content={guide}>
      <span className="swimlane-ramp" tabIndex={0} role="img" aria-label={tr("键鼠活跃强度")}
        aria-description={strengthScale.map((s) => tr("{0} 档每分钟 {1} 次", s.rank, s.range)).join(tr("，"))}>
        1
        {strengthScale.map(({ rank, color }) => <i key={rank} style={{ backgroundColor: color }} />)}
        5
      </span>
    </Tooltip>
  );
}

function TimelineHover({ hoverRef, bodyRef }: { hoverRef: Ref<SetHover>; bodyRef: RefObject<HTMLDivElement | null> }) {
  const [hovered, setHovered] = useState<HoverTarget | null>(null);
  useImperativeHandle(hoverRef, () => setHovered, []);
  const close = useCallback(() => setHovered(null), []);
  // 同一概览时段共用起点，只高亮对应的应用，不因悬停重绘整张时间线。
  useLayoutEffect(() => {
    if (!hovered?.switches || !bodyRef.current) return;
    const related = bodyRef.current.querySelectorAll(`[data-summary][data-start="${hovered.startMs}"]`);
    related.forEach(item => item.setAttribute("data-related", ""));
    return () => related.forEach(item => item.removeAttribute("data-related"));
  }, [hovered, bodyRef]);
  return hovered && <TimelineTooltip hovered={hovered} onClose={close} />;
}

function RestingCat() {
  return (
    <svg className="swimlane-cat" aria-hidden viewBox="0 0 80 60">
      <ellipse cx="37" cy="53" rx="31" ry="4" fill="currentColor" opacity=".13" />
      <g transform="translate(37 33) rotate(-6) scale(.236)">
        <SnoopCatFace expression="sleeping" outlineWidth={6} />
      </g>
      <g fill="#fbeed7" stroke="#49323a" strokeWidth="1.45" strokeLinecap="round">
        <path d="M11 50q0-10 10-9 9 0 9 9-1 4-10 3-9 1-9-3Zm6 2v-3m5 4v-3" />
        <path d="M45 50q0-10 10-9 9 0 9 9-1 4-10 3-9 1-9-3Zm7 2v-3m5 4v-3" />
      </g>
      <path className="swimlane-sleep" d="M60 15h5l-5 5h5m1-16h7l-7 7h7"
        stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" fill="none" />
    </svg>
  );
}

type Snapshot = {
  range: TimeRange;
  lanes: AppLane[];
  gaps: GapRange[];
  tai: TaiBucket[];
  websiteLanes: BrowserWebsiteLane[];
};

export default function Timeline() {
  const state = useContextState();
  const actions = useContextActions();
  const today = useToday();
  const { anchor, note } = adaptKind("timeline", state, today);
  const isToday = anchor === today;
  const [compressed, setCompressed] = useState(true);
  const [showPath, setShowPath] = useState(false);
  const [showTai, setShowTai] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const day = parseAnchor(anchor);
  const current = snapshot?.range.start_ms === day.getTime() ? snapshot : undefined;
  const hasLanes = !!current?.lanes.length;
  const hasTai = !!current?.tai.length;
  const hasRecords = hasLanes || hasTai;
  const hasGaps = hasLanes && !!current?.gaps.length;

  // 同一天后台刷新时保留上一次成功的图表。切日、失败和重试均不混入其他日期的数据。
  useEffect(() => {
    let cancelled = false;
    let request = 0;
    let timer: number | undefined;
    setFailed(undefined);
    async function refresh() {
      const id = ++request;
      const range = toMs("day", anchor, { liveEnd: true });
      try {
        const [raw, websiteData] = await Promise.all([
          fetchBucketsInRange(range),
          fetchWebsiteTimeline(range.start_ms, range.end_ms).catch(() => ({ lanes: [] })),
        ]);
        if (cancelled || id !== request) return;
        const typedRaw = raw as Array<typeof raw[number] & { imported_period?: TaiPeriod }>;
        const tai = typedRaw.filter((bucket): bucket is TaiBucket =>
          bucket.imported_period !== undefined && bucket.duration_ms > 0
        );
        const activity = typedRaw.filter((bucket) => bucket.imported_period === undefined);
        const lanes = buildAppLanes(activity);
        const gaps = computeGlobalGaps(lanes, range.start_ms, range.end_ms, COMPRESS_THRESHOLD_MS);
        setSnapshot({ range, lanes, gaps, tai, websiteLanes: websiteData?.lanes ?? [] });
        setFailed(undefined);
      } catch (error) {
        if (cancelled || id !== request) return;
        console.error(tr("时间线读取失败"), error);
        setFailed(anchor);
      }
    }
    function stopPolling() {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    }
    function startPolling() {
      if (!isToday || isWindowHidden() || timer !== undefined) return;
      timer = window.setInterval(() => {
        if (!isWindowHidden()) void refresh();
      }, 60_000);
    }
    function handleVisibilityChange() {
      stopPolling();
      if (!isWindowHidden()) {
        void refresh();
        startPolling();
      }
    }
    const unsubscribeBrowser = subscribeBrowserDataChanged(() => {
      void refresh();
    });
    void refresh();
    startPolling();
    const stopWatching = isToday ? onWindowVisibilityChange(handleVisibilityChange) : undefined;
    return () => {
      cancelled = true;
      stopPolling();
      unsubscribeBrowser();
      stopWatching?.();
    };
  }, [anchor, isToday, attempt]);

  useEffect(() => { setShowTai(false); }, [anchor]);

  useEffect(() => {
    if (!current || hasLanes) return;
    if (state.focusHour !== null) actions.setFocusHour(null);
    if (state.focusSpan) actions.clearFocusSpan();
  }, [state.focusHour, state.focusSpan, current, hasLanes, actions]);

  useTopBarTools([
    ...(note ? [{
      key: "note", priority: "high" as const,
      node: <span className="topbar__chip topbar__chip--readonly">{note}</span>,
    }] : []),
    ...(hasGaps ? [{
      key: "compress",
      node: (
        <Tooltip content={compressed ? tr("按实际时间显示所有空白") : tr("压缩超过 2 小时的空白时段")}>
          <button type="button" className="topbar__tool-btn" data-tauri-drag-region="false"
            onClick={() => setCompressed((value) => !value)}>
            {compressed ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
            <span>{compressed ? tr("展开空白") : tr("压缩空白")}</span>
          </button>
        </Tooltip>
      ),
    }] : []),
  ], [note, hasGaps, compressed]);

  const title = (
    <div className="swimlane-title">
      <h1>{tr("活动时间线")}</h1>
      <span>{periodText("day", anchor, today)}</span>
    </div>
  );
  const error = failed === anchor && (
    <div role="alert" className="swimlane-error">
      {hasRecords ? tr("刷新失败，仍显示上次的记录") : tr("时间线读取失败")}
      <button type="button" onClick={() => setAttempt((n) => n + 1)}><RefreshCw size={14} />{tr("重试")}</button>
    </div>
  );
  const taiHeader = (
    <div className="swimlane-heading">
      {title}
      {hasLanes && (
        <div className="swimlane-controls" role="group" aria-label={tr("Tai 汇总")}>
          <button type="button" className="swimlane-path-toggle" onClick={() => setShowTai(false)}
            aria-label={tr("返回活动时间线")}>
            <ScanLine size={16} />
            <span>{tr("返回活动时间线")}</span>
          </button>
        </div>
      )}
    </div>
  );

  if (current && hasTai && (!hasLanes || showTai)) {
    return (
      <PageShell className="swimlane-page" header={taiHeader} fill>
        {error}
        <TaiSummary
          buckets={current.tai}
          appId={state.appId}
          onClearFilter={() => actions.setApp(null)}
        />
      </PageShell>
    );
  }
  if (current && hasLanes) {
    return (
      <TimelineChart key={anchor} snapshot={current} isToday={isToday} title={title} error={error}
        compressed={compressed} onExpand={() => setCompressed(false)}
        showPath={showPath} onTogglePath={() => setShowPath((value) => !value)}
        onShowTai={hasTai ? () => setShowTai(true) : undefined} />
    );
  }
  return (
    <PageShell className="swimlane-page" header={title} fill>
      {error || (current ? (
        <div className="swimlane-empty" role="status">
          <RestingCat />
          <strong>{isToday ? tr("今天还没有活动记录") : tr("这天没有活动记录")}</strong>
          <span>{isToday ? tr("记录到应用活动后，时间线会自动更新") : tr("可以切换日期，查看其他天的活动")}</span>
          {!isToday && <button type="button" onClick={actions.goToday}>{tr("回到今天")}</button>}
        </div>
      ) : (
        <div className="swimlane-loading" role="status" aria-label={tr("正在读取时间线")}>
          {Array.from({ length: 9 }, (_, i) => <i key={i} />)}
        </div>
      ))}
    </PageShell>
  );
}

function TimelineChart({ snapshot, isToday, compressed, title, error, onExpand, showPath, onTogglePath, onShowTai }: {
  snapshot: Snapshot;
  isToday: boolean;
  compressed: boolean;
  title: React.ReactNode;
  error: React.ReactNode;
  onExpand: () => void;
  showPath: boolean;
  onTogglePath: () => void;
  onShowTai?: () => void;
}) {
  const { range, lanes, gaps, websiteLanes } = snapshot;
  const { appId, focusHour, focusSpan } = useContextState();
  const actions = useContextActions();
  const { show: showToast } = useToast();
  const [ascending, setAscending] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [expandedBrowsers, setExpandedBrowsers] = useState<Set<string>>(() => new Set());
  const [located, setLocated] = useState<TimelineFocus | null>(null);
  const selectedLane = appId ? lanes.find((l) => l.app_bundle_id === appId) : undefined;
  const missingApp = appId !== null && !selectedLane;
  const sorted = useMemo(() => ascending ? [...lanes].reverse() : lanes, [lanes, ascending]);
  const getWebsiteLane = useMemo(() => {
    const exact = new Map<string, BrowserWebsiteLane>();
    const lower = new Map<string, BrowserWebsiteLane>();
    for (const wl of websiteLanes) {
      if (wl.attributedMs <= 0) continue;
      exact.set(wl.appBundleId, wl);
      const key = wl.appBundleId.toLowerCase();
      if (!lower.has(key)) lower.set(key, wl);
    }
    return (bundleId: string): BrowserWebsiteLane | undefined =>
      exact.get(bundleId) ?? lower.get(bundleId.toLowerCase());
  }, [websiteLanes]);
  const duration = useMemo(() => lanes.reduce((sum, l) => sum + l.total_duration_ms, 0), [lanes]);
  const blocks = useMemo(() => lanes.flatMap((l) => l.blocks), [lanes]);
  const mapping = useMemo(() => buildSegments(range.start_ms, range.end_ms, gaps, compressed),
    [range, gaps, compressed]);
  const { totalVirt: total, segments } = mapping;
  const { chartRef, trackRef, view, scale, span, full, move, stop, reset, zoom, setZoom, maxZoom, zoomLevel }
    = useTimelineView(mapping);
  const [trackWidth, setTrackWidth] = useState(0);
  const { path, current, index: visitIndex, setSelection } =
    useSwitchPath(showPath, lanes, scale, trackWidth);
  const highlighted = preview ? lanes.find((lane) => lane.app_bundle_id === preview) : selectedLane;
  const bodyRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<SetHover>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; start: number; scroll: number; moved: boolean } | null>(null);
  const onHover = useCallback<SetHover>((target) => {
    if (!target || !drag.current) hoverRef.current?.(target);
  }, []);
  const toggleBrowserWebsites = useCallback((bundleId: string) => {
    setExpandedBrowsers((prev) => {
      const next = new Set(prev);
      if (next.has(bundleId)) next.delete(bundleId);
      else next.add(bundleId);
      return next;
    });
    onHover(null);
  }, [onHover]);

  // 开启切换路径模式时自动收起网站子泳道，确保跨行连线 SVG 几何精确对齐。
  useEffect(() => {
    if (showPath) {
      setExpandedBrowsers((prev) => (prev.size ? new Set() : prev));
    }
  }, [showPath]);

  // 按时间绘制全日缩略图。缩放只移动其上的选框，不重算整天的轨迹。
  const overview = useMemo(() => {
    if (full) return null;
    return quantizeLaneVirtual(blocks, segments, total, total / 120).map((s) => (
      <rect key={s.startCell} x={s.startCell} y={9 - 2 * s.level} width={s.cellSpan} height={3 + 2 * s.level} />
    ));
  }, [blocks, segments, total, full]);

  const [below, setBelow] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const updateCount = useCallback(() => {
    const body = bodyRef.current;
    const content = body?.firstElementChild;
    if (!body || !content?.clientHeight) return;
    // 只统计顶层应用泳道，避免展开网站子泳道时扭曲剩余应用计数。
    const viewBottom = body.scrollTop + body.clientHeight;
    const appRows = body.querySelectorAll<HTMLElement>(".swimlane-row:not(.swimlane-subrow)");
    let hiddenBelow = 0;
    for (const row of appRows) {
      if (row.offsetTop + row.offsetHeight > viewBottom + 1) hiddenBelow++;
    }
    setBelow(hiddenBelow);
    setScrolled(body.scrollTop > 1);
  }, []);
  useLayoutEffect(() => {
    function measure() {
      setTrackWidth(trackRef.current?.clientWidth ?? 0);
      const body = bodyRef.current;
      if (!body) return;
      // 将剩余空间均分给整数行，初始和滚到底时不裁半行。
      // 仅按顶层应用泳道高度计算，避免展开网站子泳道后改变主行高。
      body.style.removeProperty("--row-height");
      const height = body.clientHeight;
      const base = body.querySelector<HTMLElement>(".swimlane-row:not(.swimlane-subrow)")?.offsetHeight;
      if (base && height && base * lanes.length > height) {
        const rows = Math.max(1, Math.round(height / base));
        body.style.setProperty("--row-height", `${height / rows}px`);
      }
      updateCount();
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [trackRef, updateCount, error, missingApp, lanes.length]);
  useLayoutEffect(() => {
    updateCount();
  }, [updateCount, expandedBrowsers, showPath, ascending]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const selected = body.querySelector<HTMLElement>("[data-selected]");
    if (selected) selected.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "instant" : "smooth" });
  }, [appId, ascending, missingApp]);

  useEffect(() => { setSelection(null); }, [appId, setSelection]);
  useLayoutEffect(() => {
    if (!current) return;
    const target = bodyRef.current?.querySelector<HTMLButtonElement>(".swimlane-block[data-current]");
    if (document.activeElement?.matches(".swimlane-block")) target?.focus({ preventScroll: true });
    if (target) {
      const row = target.closest<HTMLElement>(".swimlane-row");
      const body = bodyRef.current;
      if (row && body) {
        const top = row.offsetTop;
        const bottom = top + row.offsetHeight;
        const viewTop = body.scrollTop;
        const viewBottom = viewTop + body.clientHeight;
        if (top < viewTop || bottom > viewBottom) {
          body.scrollTo({
            top: Math.max(0, top - (body.clientHeight - row.offsetHeight) / 2),
            behavior: reducedMotion() ? "instant" : "smooth",
          });
        }
      }
    }
  }, [current?.id, ascending]);

  useLayoutEffect(() => {
    if (focusHour === null) return;
    const target = timeToVirt(range.start_ms + focusHour * HOUR, segments);
    move(fitRange(target - HOUR, 2 * HOUR, total));
    actions.setFocusHour(null);
  }, [focusHour, range.start_ms, segments, total, move, actions]);

  // 从网站页跳来：缩放到那段时间，展开对应浏览器，标出网站和停留片段。
  useLayoutEffect(() => {
    if (!focusSpan) return;
    const { startMs, endMs, bundleId, domain } = focusSpan;
    const start = timeToVirt(startMs, segments);
    const end = timeToVirt(endMs, segments);
    const pad = Math.max((end - start) * .1, (45 * 60_000 - (end - start)) / 2);
    move(fitRange(start - pad, end - start + 2 * pad, total));
    setExpandedBrowsers(new Set(lanes.filter(({ app_bundle_id }) => {
      const lane = getWebsiteLane(app_bundle_id);
      return lane && (!bundleId || lane.appBundleId === bundleId) &&
        (!domain || lane.domains.some((site) => site.domain === domain));
    }).map((lane) => lane.app_bundle_id)));
    setLocated(focusSpan);
    actions.clearFocusSpan();
  }, [focusSpan, segments, total, move, lanes, getWebsiteLane, actions]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!located || !body) return;
    const row = body.querySelector<HTMLElement>(".swimlane-subrow[data-located]") ??
      body.querySelector<HTMLElement>(".swimlane-sublanes")?.previousElementSibling as HTMLElement | null;
    if (!row) return;
    const top = row.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    if (top < body.scrollTop || top + row.offsetHeight > body.scrollTop + body.clientHeight) {
      body.scrollTo({ top: top - (body.clientHeight - row.offsetHeight) / 2, behavior: "instant" });
    }
  }, [located]);

  const previous = useRef({ compressed, ascending });
  useLayoutEffect(() => {
    const sortChanged = previous.current.ascending !== ascending;
    const gapsChanged = previous.current.compressed !== compressed && gaps.length > 0;
    previous.current = { compressed, ascending };
    const body = bodyRef.current;
    if (!body || reducedMotion() || !(sortChanged || gapsChanged)) return;
    const targets = body.querySelectorAll<HTMLElement>(sortChanged ? ".swimlane-row, .swimlane-subrow" : ".swimlane-track");
    const top = body.scrollTop;
    const bottom = top + body.clientHeight;
    let order = 0;
    for (const item of targets) {
      const row = sortChanged ? item : item.parentElement!;
      if (row.offsetTop + row.offsetHeight <= top || row.offsetTop >= bottom) continue;
      const transform = sortChanged ? "translateY(6px)" : `translateX(${compressed ? 8 : -8}px)`;
      item.animate([{ transform, opacity: .25 }, { transform: "none" }], {
        duration: 260, delay: sortChanged ? order++ * 16 : 0, fill: "backwards",
        easing: "cubic-bezier(.22,1,.36,1)",
      });
    }
  }, [ascending, compressed, gaps]);

  const selectApp = useCallback((id: string, name: string) => {
    const clear = appId === id;
    actions.navigate({ appId: clear ? null : id });
    showToast({
      message: clear ? tr("已取消应用筛选") : tr("已筛选 {0}，全站生效", name),
      undoLabel: clear || appId ? tr("撤销") : tr("取消筛选"),
    });
    onHover(null);
  }, [actions, appId, showToast, onHover]);

  const selectVisit = useCallback((visit: AppVisit | null, expand: boolean) => {
    setSelection(visit && visitId(visit));
    if (!visit || !expand) return;
    const start = timeToVirt(visit.startMs, segments);
    const end = timeToVirt(visit.endMs, segments);
    const size = Math.max(MIN_SPAN, Math.min(span / 2, (end - start) * 3));
    move(fitRange((start + end - size) / 2, size, total), true);
  }, [setSelection, segments, span, total, move]);

  // 格宽已到原始桶精度或五秒桶清晰可辨时，直接展示真实时段。
  const cellWidth = pickCellWidthVirt(span, trackWidth);
  const renderBlocks = cellWidth === 5000 || 5000 * trackWidth / span >= 3;
  const ticks = useMemo(() => buildTicks(segments, view.start, view.end, trackWidth), [segments, view, trackWidth]);
  const timeLabel = (pct: number) => {
    const time = Math.round(scale.pctToTime(pct));
    return !isToday && time === range.end_ms ? "24:00" : formatTime(time);
  };
  const timeRange = `${timeLabel(0)} – ${timeLabel(100)}`;
  const gapBands = mapping.virtGaps.flatMap((gap) => {
    const start = Math.max(0, scale.toPct(gap.virt_start));
    const end = Math.min(100, scale.toPct(gap.virt_end));
    if (end <= start) return [];
    const ms = gap.time_end - gap.time_start;
    return [{
      key: gap.time_start, left: `${start}%`, width: `${end - start}%`,
      duration: formatDurationCompact(ms),
      label: tr("{0} – {1} · 无活动 {2}，点击展开", formatTime(gap.time_start), !isToday && gap.time_end === range.end_ms ? "24:00" : formatTime(gap.time_end), formatDuration(ms)),
    }];
  });

  function hideCursor() {
    if (cursorRef.current) cursorRef.current.hidden = true;
  }

  useLayoutEffect(() => {
    onHover(null);
    hideCursor();
  }, [view, onHover, trackWidth, current?.id]);

  // 游标只移动合成层，不因指针滑动而重绘整张图。
  function point(e: PointerEvent<HTMLDivElement>) {
    const cursor = cursorRef.current;
    const track = trackRef.current;
    if (!cursor || !track || drag.current?.moved || e.pointerType === "touch"
      || (e.target as Element).closest(".swimlane-spike-marker, .swimlane-label, .swimlane-gap-band, .swimlane-block[data-current]")) {
      hideCursor();
      return;
    }
    const rect = track.getBoundingClientRect();
    let x = e.clientX - rect.left;
    if (x < 0 || x > rect.width || !rect.width) return hideCursor();
    // 较粗的格子会越过实际使用区间，吸附到有记录的部分，使游标与气泡一致。
    const block = (e.target as HTMLElement).closest<HTMLElement>(".swimlane-block, .swimlane-site-block");
    if (block) {
      const start = scale.timeToPct(Number(block.dataset.start)) / 100 * rect.width;
      const end = scale.timeToPct(Number(block.dataset.end)) / 100 * rect.width;
      x = Math.max(0, Math.min(rect.width, Math.max(start, Math.min(end, x))));
    }
    const label = cursor.firstElementChild as HTMLElement;
    cursor.hidden = false;
    cursor.style.transform = `translateX(${x}px)`;
    const time = timeLabel(x / rect.width * 100);
    if (label.textContent !== time) label.textContent = time;
    label.style.transform = `translateX(${Math.min(rect.width - x - 50, Math.max(-25, -x))}px)`;
  }

  function startDrag(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest(".swimlane-label")) return;
    stop();
    drag.current = { x: e.clientX, y: e.clientY, start: view.start, scroll: e.currentTarget.scrollTop, moved: false };
  }
  function pan(e: PointerEvent<HTMLDivElement>) {
    const origin = drag.current;
    if (!origin || !e.isPrimary || !trackWidth) return;
    const dx = e.clientX - origin.x;
    const dy = e.clientY - origin.y;
    if (!origin.moved) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 4) return;
      origin.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.dragging = "true";
      onHover(null);
    }
    if (!full) move(fitRange(origin.start - dx / trackWidth * span, span, total));
    e.currentTarget.scrollTop = origin.scroll - dy;
  }
  function endDrag() {
    drag.current = null;
    if (bodyRef.current) delete bodyRef.current.dataset.dragging;
  }

  const header = (
    <div className="swimlane-heading">
      {title}
      <div className="swimlane-controls" role="group" aria-label={tr("时间轴缩放")}>
        <span className="swimlane-range">{timeRange}</span>
        {onShowTai && (
          <button type="button" className="swimlane-path-toggle" onClick={onShowTai}
            aria-label={tr("查看 Tai 汇总")}>
            <ScanLine size={16} />
            <span>{tr("查看 Tai 汇总")}</span>
          </button>
        )}
        <Tooltip content={path ? tr("显示活跃强度") : tr("按时间连接前台应用，点击区段查看切换")}>
          <button type="button" className="swimlane-path-toggle" aria-label={tr("切换路径")}
            aria-pressed={showPath} onClick={() => { onHover(null); hideCursor(); onTogglePath(); }}>
            <Route size={16} /><span>{tr("切换路径")}</span>
          </button>
        </Tooltip>
        <div className="swimlane-zoom">
          <button type="button" disabled={full} aria-label={tr("缩小时间轴")} onClick={() => zoom(2)}><Minus size={16} /></button>
          <input type="range" aria-label={tr("缩放比例")} aria-valuetext={timeRange} min="0" max={maxZoom}
            step="any" value={zoomLevel} disabled={!maxZoom}
            style={{ "--progress": `${maxZoom ? zoomLevel / maxZoom * 100 : 0}%` } as CSSProperties}
            onChange={(e) => setZoom(e.currentTarget.valueAsNumber)} />
          <button type="button" disabled={span <= MIN_SPAN + 1} aria-label={tr("放大时间轴")}
            onClick={() => zoom(.5)}><Plus size={16} /></button>
          <button type="button" className="swimlane-reset" aria-label={tr("重置视图，查看全天")}
            disabled={full} onClick={reset}><Scan size={15} />{tr("全天")}</button>
        </div>
      </div>
    </div>
  );

  return (
    <PageShell className="swimlane-page" fill header={header}>
      {error || (missingApp && (
        <div className="swimlane-error" role="status">
          {tr("所选应用在这天没有记录，以下显示全部应用")}
          <button type="button" onClick={() => actions.setApp(null)}>{tr("清除筛选")}</button>
        </div>
      ))}
      <div
        ref={chartRef}
        className="swimlane-chart"
        role="region"
        aria-label={tr("应用活动时间线")}
        onKeyDownCapture={(event) => {
          if (!path || event.ctrlKey || event.metaKey || event.altKey ||
            !(event.target as Element).closest(".swimlane-block")) return;
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          const next = path.visible[visitIndex + (event.key === "ArrowLeft" ? -1 : 1)];
          if (next) setSelection(next.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") { hideCursor(); setSelection(null); setLocated(null); }
          if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
          if (e.key === "+" || e.key === "=") zoom(.5);
          else if (e.key === "-") zoom(2);
          else if (e.key === "0") reset();
          else return;
          e.preventDefault();
        }}
      >
        <div className="swimlane-plot" onPointerMove={point} onPointerLeave={hideCursor}>
          <AggregateLane trackRef={trackRef} view={view} scale={scale} mapping={mapping} blocks={blocks} lanes={lanes}
            cellWidth={cellWidth} duration={duration} highlight={highlighted} trackWidth={trackWidth} onMove={move} onStop={stop} />
          <div className="swimlane-header">
            <div className="swimlane-axis-label">
              <h2>{tr("应用")} <span>{lanes.length}</span></h2>
              <button type="button" onClick={() => {
                  if (!appId) bodyRef.current?.scrollTo({ top: 0 });
                  setAscending(!ascending);
                }}
                aria-label={ascending ? tr("按全天时长从长到短排列") : tr("按全天时长从短到长排列")}
                data-ascending={ascending}>
                {tr("全天时长")}<ArrowDown size={13} />
              </button>
            </div>
            <div className="swimlane-axis" aria-hidden>
              {ticks.map((tick) => (
                <span key={tick.time_ms} className="swimlane-tick"
                  style={{ left: `${scale.toPct(tick.virt)}%` }}>{tick.label}</span>
              ))}
              <span className="swimlane-edge" data-now={isToday && view.end >= total - 1}>{timeLabel(100)}</span>
            </div>
          </div>
          <div
            className="swimlane-body"
            ref={bodyRef}
            tabIndex={0}
            role="region"
            aria-label={tr("应用时段，左右键平移，上下滚动查看应用")}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                move(fitRange(view.start + (e.key === "ArrowLeft" ? -1 : 1) * span / 4, span, total), true);
              }
            }}
            onScroll={() => { updateCount(); hideCursor(); }}
            onPointerDown={startDrag}
            onPointerMove={pan}
            onPointerUp={endDrag}
            onPointerLeave={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) endDrag(); }}
            onLostPointerCapture={endDrag}
            onPointerCancel={endDrag}
          >
            <div className="swimlane-content" data-path={showPath || undefined} data-follow={!!current || undefined}>
              <div className="swimlane-grid-layer" aria-hidden>
                {ticks.map((tick) => (
                  <i key={tick.time_ms} style={{ left: `${scale.toPct(tick.virt)}%` }} />
                ))}
              </div>
              {path && <SwitchConnections path={path} sorted={sorted} scale={scale} width={trackWidth} current={current} />}
              {gapBands.map((gap) => (
                <div className="swimlane-gap-overlay" key={gap.key}>
                  <Tooltip content={gap.label}>
                    <button type="button" className="swimlane-gap-band"
                      aria-label={gap.label} onClick={onExpand} style={{ left: gap.left, width: gap.width }}>
                      <span><RestingCat /><span>{gap.duration}</span></span>
                    </button>
                  </Tooltip>
                </div>
              ))}
              {sorted.map((lane, index) => {
                const websiteLane = getWebsiteLane(lane.app_bundle_id);
                const websitesExpanded = !showPath && !path && !!websiteLane && expandedBrowsers.has(lane.app_bundle_id);
                const isSelected = appId === lane.app_bundle_id;
                const isDimmed = !!selectedLane && lane !== selectedLane;
                return (
                  <Fragment key={lane.app_bundle_id}>
                    <SwimLane
                      lane={lane}
                      index={index}
                      scale={scale}
                      segments={segments}
                      totalVirt={total}
                      viewRange={view}
                      cellWidthVirt={cellWidth}
                      onHover={onHover}
                      selected={isSelected}
                      dimmed={isDimmed}
                      renderBlocks={renderBlocks}
                      path={path?.rows.get(lane)}
                      current={current?.lane === lane ? current : undefined}
                      onVisit={selectVisit}
                      onPreview={setPreview}
                      onSelect={selectApp}
                      websiteLane={websiteLane}
                      websitesExpanded={websitesExpanded}
                      onToggleWebsites={toggleBrowserWebsites}
                    />
                    {websitesExpanded && websiteLane && (
                      <WebsiteSubLanes
                        websiteLane={websiteLane}
                        browserName={lane.app_name || lane.app_bundle_id}
                        bundleId={lane.app_bundle_id}
                        scale={scale}
                        dimmed={isDimmed}
                        selected={isSelected}
                        located={located}
                        onHover={onHover}
                      />
                    )}
                  </Fragment>
                );
              })}
            </div>
          </div>
          <div className="swimlane-cursor-area" aria-hidden>
            <div ref={cursorRef} className="swimlane-cursor" hidden><span /></div>
          </div>
        </div>

        <div className="swimlane-footer" data-zoomed={!full}>
          <div className="swimlane-scroll">
            {(below > 0 || scrolled) ? (
              <button type="button" onClick={() => {
                const body = bodyRef.current!;
                body.scrollTo({ top: below ? body.scrollHeight : 0, behavior: reducedMotion() ? "instant" : "smooth" });
              }}>
                {below ? <>{tr("还有")} {tr("{0} 个应用", below)} <ChevronDown size={14} /></> : <>{tr("回到顶部")}<ChevronUp size={14} /></>}
              </button>
            ) : <span>{tr("共 {0} 个应用", lanes.length)}</span>}
          </div>
          {path ? (
            <SwitchSummary visits={path.visible} index={visitIndex} onClear={() => setSelection(null)}
              onZoom={current && span > MIN_SPAN + 1 ? () => selectVisit(current, true) : undefined} />
          ) : (
            <div className="swimlane-legend">
              <span>{tr("活跃强度")}</span>
              <StrengthLegend />
              <span className="swimlane-spike-key">{tr("活跃突增")}</span>
            </div>
          )}
          {full ? (
            <div className="swimlane-hint">
              {path?.grouped ? <span className="swimlane-path-key">
                <i />{tr("主要应用")}<i />{tr("其他停留")}<ZoomIn size={14} />{tr("点击放大")}
              </span> : <span><ScanLine size={14} />{tr("在柱图框选时段")}</span>}
              <span><ZoomIn size={14} />{navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl"} {tr("+ 滚轮缩放")}</span>
            </div>
          ) : (
            <div className="swimlane-pan">
              <span>{tr("平移")}</span>
              <div className="swimlane-mini">
                <svg viewBox="0 0 120 12" preserveAspectRatio="none" aria-hidden>{overview}</svg>
                <input type="range" aria-label={tr("平移时间轴")} aria-valuetext={timeRange}
                  min="0" max={total - span} step="any" value={view.start}
                  style={{ "--span": `${span / total * 100}%` } as CSSProperties}
                  onChange={(e) => move(fitRange(e.currentTarget.valueAsNumber, span, total))} />
              </div>
            </div>
          )}
        </div>
      </div>
      <TimelineHover hoverRef={hoverRef} bodyRef={bodyRef} />
    </PageShell>
  );
}
