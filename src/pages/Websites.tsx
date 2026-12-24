import { tr, weekdayLabel } from "../i18n";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  ArrowUpRight,
  ChartArea,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  Info,
  RefreshCw,
  Search,
  Settings,
  TrendingUp,
  X,
} from "lucide-react";
import AppIcon from "../components/AppIcon";
import PageShell from "../components/PageShell";
import SiteIcon from "../components/shared/SiteIcon";
import { SnoopCatFace } from "../components/shared/SnoopCatFace";
import { useToast } from "../components/shared/Toast";
import Tooltip from "../components/shared/Tooltip";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import {
  clipWebsiteSegments,
  fetchBrowserFusionAvailability,
  fetchWebsiteRangeSummary,
  subscribeBrowserDataChanged,
  useSiteIcons,
  type BrowserFusionAvailability,
  type WebsiteBrowserSummary,
  type WebsiteDomainSummary,
  type WebsiteDwellSummary,
  type WebsiteFusedSegment,
  type WebsiteRangeSummary,
  type WebsiteSourceOption,
  type WebsiteTrendDomainSlice,
} from "../data/browserFusion";
import { formatAnchor, parseAnchor, toMs } from "../data/ranges";
import {
  adaptKind,
  normalizeAnchor,
  useContextActions,
  useContextState,
  useToday,
  type RangeKind,
} from "../store/context";
import {
  formatDurationCompact,
  formatSharePct,
  formatTime,
  periodText,
} from "../utils/format";
import "../styles/websites.css";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const TOP_SERIES_COUNT = 5;
const INITIAL_RANK_LIMIT = 12;
const VISIT_PAGE_SIZE = 5;
const PLOT_W = 1200;
const PLOT_H = 176;

const SERIES_VARS = [
  "var(--ws-s0)",
  "var(--ws-s1)",
  "var(--ws-s2)",
  "var(--ws-s3)",
  "var(--ws-s4)",
] as const;

const OTHER_KEY = "__other__";
const UNATTR_KEY = "__unattributed__";

type ChartMode = "area" | "bar";
type DwellMetric = "duration" | "count";

interface BrushSlice {
  first: number;
  last: number;
}

interface TrendSlot {
  key: string;
  label: string;
  title: string;
  weekday?: string;
  hour?: number;
  startMs: number;
  endMs: number;
  browserForegroundMs: number;
  attributedMs: number;
  unattributedMs: number;
  byDomain: WebsiteTrendDomainSlice[];
  current: boolean;
  future: boolean;
}

interface ChartSeries {
  key: string;
  label: string;
  color: string;
  kind: "domain" | "other" | "unattributed";
  values: number[];
  total: number;
}

/** 一次已完成的读取。图表与明细始终按它自己的周期和筛选渲染，避免新日期配旧数据。 */
interface LoadedView {
  key: string;
  kind: RangeKind;
  anchor: string;
  browserBundleId: string | null;
  sourceId: string | null;
  summary: WebsiteRangeSummary;
}

interface BrushQuery {
  /** 同一视图、同一选区保持不变，静默刷新期间可以沿用上一次结果 */
  scopeKey: string;
  startMs: number;
  endMs: number;
  kind: RangeKind;
  browserBundleId: string | null;
  sourceId: string | null;
}

type LoadStatus = "ready" | "loading" | "failed";

/** 后端只返回最近 500 条明细。明细被截断时，选区需要单独读取，不能在截断后的列表里过滤。 */
function useBrushDetail(query: BrushQuery | null) {
  const [detail, setDetail] = useState<{
    scopeKey: string;
    summary: WebsiteRangeSummary | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!query) return;
    let active = true;
    fetchWebsiteRangeSummary(query).then(
      (summary) => {
        if (active) setDetail({ scopeKey: query.scopeKey, summary });
      },
      () => {
        if (active) setDetail({ scopeKey: query.scopeKey, summary: null });
      }
    );
    return () => {
      active = false;
    };
  }, [query, attempt]);

  const retry = useCallback(() => {
    setDetail(null);
    setAttempt((n) => n + 1);
  }, []);

  const current = query && detail?.scopeKey === query.scopeKey ? detail : null;
  const status: LoadStatus =
    !query || current?.summary ? "ready" : current ? "failed" : "loading";
  return { summary: current?.summary ?? null, status, retry };
}

function DurationMetric({ ms }: { ms: number }) {
  if (ms <= 0) {
    return (
      <>
        0<small>{tr("分")}</small>
      </>
    );
  }
  if (ms < MINUTE_MS) {
    const secs = Math.round(ms / 1000);
    return (
      <>
        {secs < 1 ? "<1" : secs}
        <small>{tr("秒")}</small>
      </>
    );
  }
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = Math.floor(ms / MINUTE_MS) % 60;
  return (
    <>
      {hours > 0 && (
        <>
          {hours}
          <small>{tr("小时")}</small>
        </>
      )}
      {(minutes > 0 || hours === 0) && (
        <>
          {minutes}
          <small>{tr("分")}</small>
        </>
      )}
    </>
  );
}

function SleepingCatIllustration() {
  return (
    <div className="ws-empty__art" aria-hidden>
      <svg viewBox="-138 -108 276 212" className="ws-empty__cat">
        <ellipse cx="0" cy="84" rx="76" ry="8.5" className="ws-empty__shadow" />
        <g transform="translate(0 2) scale(0.92)">
          <SnoopCatFace
            expression="sleeping"
            outline="var(--ws-cat-outline)"
            outlineWidth={4.5}
          />
          <path
            fill="#f5a99d"
            opacity="0.65"
            d="M-75 31a12 6 0 1 0 24 0a12 6 0 1 0-24 0m126 0a12 6 0 1 0 24 0a12 6 0 1 0-24 0"
          />
          <path
            stroke="var(--ws-cat-outline)"
            strokeWidth="4"
            strokeLinecap="round"
            d="M-84 22l-20-6m20 18-18 5M84 22l20-6M84 34l18 5"
          />
        </g>
        <g fill="var(--ws-ink)" className="ws-empty__zzz">
          <text x="86" y="-42" fontSize="18" fontWeight="650" opacity="0.68">
            z
          </text>
          <text x="104" y="-60" fontSize="14" fontWeight="650" opacity="0.46">
            z
          </text>
          <text x="118" y="-75" fontSize="11" fontWeight="650" opacity="0.28">
            z
          </text>
        </g>
      </svg>
    </div>
  );
}

function formatSourceLabel(
  source: WebsiteSourceOption,
  browserNames: Map<string, string>
): string {
  const shortId = source.sourceId.slice(0, 8);
  const base = source.label?.trim() || tr("浏览器来源 {0}", shortId);
  const browserName =
    (source.browserBundleId && browserNames.get(source.browserBundleId)) ||
    (source.family === "chrome"
      ? "Chrome"
      : source.family === "edge"
        ? "Edge"
        : null);
  if (browserName && !base.toLowerCase().includes(browserName.toLowerCase())) {
    return `${base} (${browserName})`;
  }
  return base;
}

function formatSegmentSpan(seg: WebsiteFusedSegment): string {
  const start = new Date(seg.startedAt);
  const end = new Date(seg.endedAt);
  const startText = formatTime(seg.startedAt);
  if (formatAnchor(start) !== formatAnchor(end)) {
    return `${startText} – ${tr(
      "次日 {0}:{1}",
      String(end.getHours()).padStart(2, "0"),
      String(end.getMinutes()).padStart(2, "0")
    )}`;
  }
  return `${startText} – ${formatTime(seg.endedAt)}`;
}

function formatAxisTick(ms: number): string {
  if (ms <= 0) return "0";
  if (ms < MINUTE_MS) return `${Math.round(ms / 1000)}s`;
  if (ms < HOUR_MS) return `${Math.round(ms / MINUTE_MS)}m`;
  const h = ms / HOUR_MS;
  return Number.isInteger(h) ? `${h}h` : `${h.toFixed(1)}h`;
}

function computeChartScale(kind: RangeKind, maxMs: number): number {
  if (maxMs <= 0) return kind === "day" ? HOUR_MS : 3 * HOUR_MS;
  if (maxMs <= 60_000) {
    const stepSec = [10, 15, 20].find((s) => s * 3000 >= maxMs) ?? 20;
    return stepSec * 3000;
  }
  const minuteSteps = [1, 2, 3, 5, 10, 15, 20, 30, 40, 60, 80, 100, 120, 180, 240, 300, 360, 480];
  const stepMin = minuteSteps.find((m) => m * 3 * MINUTE_MS >= maxMs);
  if (stepMin !== undefined) return stepMin * 3 * MINUTE_MS;
  return Math.ceil(maxMs / (3 * HOUR_MS)) * 3 * HOUR_MS;
}

function formatBrushLabel(kind: RangeKind, slots: TrendSlot[], slice: BrushSlice): string {
  const first = slots[slice.first];
  const last = slots[slice.last];
  if (!first || !last) return "";
  if (kind === "day") {
    const endHour = String((last.hour ?? slice.last) + 1).padStart(2, "0");
    return `${first.label} – ${endHour}:00`;
  }
  if (slice.first === slice.last) return first.title;
  return `${first.label} – ${last.label}`;
}

function buildTrendDisplaySlots(
  kind: RangeKind,
  anchor: string,
  today: string,
  summary: WebsiteRangeSummary
): TrendSlot[] {
  const byKey = new Map(summary.trend.map((b) => [b.key, b]));

  if (kind === "day") {
    const startDate = parseAnchor(anchor);
    const isToday = anchor === today;
    const isFutureDay = anchor > today;
    const nowHour = new Date().getHours();

    return Array.from({ length: 24 }, (_, h) => {
      const key = String(h).padStart(2, "0");
      const label = `${key}:00`;
      const bucket = byKey.get(key);
      const startMs =
        bucket?.startMs ??
        new Date(
          startDate.getFullYear(),
          startDate.getMonth(),
          startDate.getDate(),
          h
        ).getTime();
      const endMs = bucket?.endMs ?? startMs + HOUR_MS;
      const future = isFutureDay || (isToday && h > nowHour);
      const current = isToday && h === nowHour;
      return {
        key,
        label,
        title: `${label} – ${String(h + 1).padStart(2, "0")}:00`,
        hour: h,
        startMs,
        endMs,
        browserForegroundMs: bucket?.browserForegroundMs ?? 0,
        attributedMs: bucket?.attributedMs ?? 0,
        unattributedMs: bucket?.unattributedMs ?? 0,
        byDomain: bucket?.byDomain ?? [],
        current,
        future,
      };
    });
  }

  const startDate = parseAnchor(anchor);
  const count =
    kind === "week"
      ? 7
      : new Date(startDate.getFullYear(), startDate.getMonth() + 1, 0).getDate();

  return Array.from({ length: count }, (_, idx) => {
    const d = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate() + idx
    );
    const key = formatAnchor(d);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const bucket = byKey.get(key);
    const label = tr("{0}月{1}日", d.getMonth() + 1, d.getDate());
    const weekday = weekdayLabel(d.getDay());
    return {
      key,
      label,
      title: `${label} ${weekday}`,
      weekday,
      startMs: bucket?.startMs ?? d.getTime(),
      endMs: bucket?.endMs ?? next.getTime(),
      browserForegroundMs: bucket?.browserForegroundMs ?? 0,
      attributedMs: bucket?.attributedMs ?? 0,
      unattributedMs: bucket?.unattributedMs ?? 0,
      byDomain: bucket?.byDomain ?? [],
      current: key === today,
      future: key > today,
    };
  });
}

interface SourcePickerProps {
  sources: WebsiteSourceOption[];
  value: string | null;
  browserNames: Map<string, string>;
  onChange: (next: string | null) => void;
}

const SourcePicker = memo(function SourcePicker({
  sources,
  value,
  browserNames,
  onChange,
}: SourcePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const selected = useMemo(
    () => (value ? sources.find((s) => s.sourceId === value) ?? null : null),
    [sources, value]
  );

  const selectedLabel = selected
    ? formatSourceLabel(selected, browserNames)
    : tr("全部来源");

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: globalThis.PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside);
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?.focus();
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [open]);

  const dismiss = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const selectValue = (next: string | null) => {
    onChange(next);
    dismiss();
  };

  return (
    <div
      className="ws-picker"
      ref={rootRef}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          dismiss();
          return;
        }
        if (
          e.key !== "ArrowDown" &&
          e.key !== "ArrowUp" &&
          e.key !== "Home" &&
          e.key !== "End"
        ) {
          return;
        }
        e.preventDefault();
        if (!open) {
          setOpen(true);
          return;
        }
        const options = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []
        );
        if (!options.length) return;
        const idx = options.indexOf(e.target as HTMLButtonElement);
        const nextIdx =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? options.length - 1
              : (idx + (e.key === "ArrowDown" ? 1 : -1) + options.length) %
                options.length;
        options[nextIdx]?.focus();
      }}
    >
      <button
        type="button"
        ref={triggerRef}
        className="ws-picker__toggle"
        data-filtered={value !== null || undefined}
        aria-label={tr("按来源筛选")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        {selected?.browserBundleId ? (
          <AppIcon
            bundleId={selected.browserBundleId}
            appName={
              browserNames.get(selected.browserBundleId) ?? selectedLabel
            }
            size={14}
          />
        ) : (
          <Globe size={14} className="ws-picker__globe" aria-hidden />
        )}
        <span className="ws-truncate">{selectedLabel}</span>
        <ChevronDown size={13} className="ws-picker__chevron" aria-hidden />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={tr("按来源筛选")}
          className="ws-picker__menu scroll-area"
          ref={menuRef}
        >
          <button
            type="button"
            role="menuitemradio"
            tabIndex={-1}
            aria-checked={value === null}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => selectValue(null)}
          >
            <Globe size={14} className="ws-picker__globe" aria-hidden />
            <span className="ws-truncate">{tr("全部来源")}</span>
            {value === null && (
              <Check size={14} className="ws-picker__check" aria-hidden />
            )}
          </button>

          {sources.map((src) => {
            const label = formatSourceLabel(src, browserNames);
            const checked = value === src.sourceId;
            return (
              <button
                key={src.sourceId}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={checked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectValue(src.sourceId)}
              >
                {src.browserBundleId ? (
                  <AppIcon
                    bundleId={src.browserBundleId}
                    appName={browserNames.get(src.browserBundleId) ?? label}
                    size={14}
                  />
                ) : (
                  <Globe size={14} className="ws-picker__globe" aria-hidden />
                )}
                <span className="ws-truncate">{label}</span>
                {checked && (
                  <Check size={14} className="ws-picker__check" aria-hidden />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});

/** 固定 30 段三次贝塞尔路径：日(24)/周(7)/月(28-31) 共享命令结构，切换范围或筛选时波浪可直接平滑形变。 */
function buildSmoothContour(ys: number[], width: number, reverse = false): string {
  const n = ys.length;
  if (n === 0) return "";
  const last = n - 1;
  const segments = Math.max(30, last);
  const at = (i: number) =>
    Math.round(((reverse ? segments - i : i) * last) / segments);
  const x = (i: number) => ((i + 0.5) * width) / n;
  const startEdge = reverse ? width : 0;
  const endEdge = reverse ? 0 : width;
  const first = at(0);
  let path = `${reverse ? "L" : "M"}${startEdge},${ys[first].toFixed(2)} H${x(first).toFixed(2)}`;
  for (let i = 1; i <= segments; i += 1) {
    const a = at(i - 1);
    const b = at(i);
    const x0 = x(a);
    const x1 = x(b);
    const bend = (x1 - x0) * 0.42;
    path += ` C${(x0 + bend).toFixed(2)},${ys[a].toFixed(2)} ${(x1 - bend).toFixed(2)},${ys[b].toFixed(2)} ${x1.toFixed(2)},${ys[b].toFixed(2)}`;
  }
  return `${path} H${endEdge}`;
}

interface RhythmChartProps {
  kind: RangeKind;
  slots: TrendSlot[];
  series: ChartSeries[];
  domainColorMap: Map<string, string>;
  siteIcons: Record<string, string>;
  chartMode: ChartMode;
  onChartMode: (mode: ChartMode) => void;
  activeSeriesKey: string | null;
  pinnedLegendKey: string | null;
  onHoverLegend: (key: string | null) => void;
  onToggleLegend: (key: string) => void;
  selectedDomain: string | null;
  onClearSelectedDomain: () => void;
  brushSlice: BrushSlice | null;
  onBrushSlice: (slice: BrushSlice | null) => void;
  onOpenSlot: (slot: TrendSlot) => void;
}

const MultiSiteRhythmChart = memo(function MultiSiteRhythmChart({
  kind,
  slots,
  series,
  domainColorMap,
  siteIcons,
  chartMode,
  onChartMode,
  activeSeriesKey,
  pinnedLegendKey,
  onHoverLegend,
  onToggleLegend,
  selectedDomain,
  onClearSelectedDomain,
  brushSlice,
  onBrushSlice,
  onOpenSlot,
}: RhythmChartProps) {
  const uid = useId().replace(/:/g, "");
  const plotRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [dragAnchor, setDragAnchor] = useState<number | null>(null);
  const [dragEnd, setDragEnd] = useState<number | null>(null);
  const didDragRef = useRef(false);
  const shiftOriginRef = useRef<number | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const chartModeRef = useSlidingIndicator<HTMLDivElement>(chartMode);

  const count = slots.length;
  const maxInteractiveIndex = useMemo(() => {
    let last = -1;
    for (let i = 0; i < slots.length; i += 1) {
      if (!slots[i].future) last = i;
    }
    return last;
  }, [slots]);

  const slotTotals = useMemo(
    () =>
      slots.map((slot, idx) => {
        const stacked = series.reduce((acc, s) => acc + (s.values[idx] ?? 0), 0);
        return Math.max(slot.browserForegroundMs, stacked);
      }),
    [slots, series]
  );

  const peakIdx = useMemo(() => {
    let best = 0;
    for (let i = 1; i < slotTotals.length; i += 1) {
      if (slotTotals[i] > slotTotals[best]) best = i;
    }
    return best;
  }, [slotTotals]);

  const maxTotal = slotTotals[peakIdx] ?? 0;
  const scale = useMemo(() => computeChartScale(kind, maxTotal), [kind, maxTotal]);

  const liveBrush: BrushSlice | null =
    dragAnchor !== null && dragEnd !== null && didDragRef.current
      ? { first: Math.min(dragAnchor, dragEnd), last: Math.max(dragAnchor, dragEnd) }
      : brushSlice;

  // Reset transient pointer state whenever slot axis changes
  useEffect(() => {
    setCursor(null);
    setDragAnchor(null);
    setDragEnd(null);
    didDragRef.current = false;
    shiftOriginRef.current = null;
  }, [kind, count, slots[0]?.key]);

  // Escape clears brush or pinned legend
  useEffect(() => {
    if (!brushSlice && !pinnedLegendKey && dragAnchor === null) return;
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (
        e.key !== "Escape" ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (dragAnchor !== null) {
        setDragAnchor(null);
        setDragEnd(null);
        didDragRef.current = false;
        return;
      }
      if (brushSlice) {
        onBrushSlice(null);
        return;
      }
      if (pinnedLegendKey) {
        onToggleLegend(pinnedLegendKey);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [brushSlice, pinnedLegendKey, dragAnchor, onBrushSlice, onToggleLegend]);

  // Compute stacked coordinates for SVG rendering
  const stackedGeometry = useMemo(() => {
    if (!count || !series.length) return [];
    let prevTop = new Array<number>(count).fill(PLOT_H);
    return series.map((s) => {
      const base = prevTop;
      const top = base.map((y, i) => {
        const val = s.values[i] ?? 0;
        return Math.max(0, y - (val / scale) * PLOT_H);
      });
      prevTop = top;
      return { series: s, base, top };
    });
  }, [count, series, scale]);

  // Overall top outline for crisp silhouette
  const topLinePath = useMemo(() => {
    if (!stackedGeometry.length) return "";
    const activeLayer = activeSeriesKey
      ? stackedGeometry.find((g) => g.series.key === activeSeriesKey)
      : null;
    if (activeLayer) return buildSmoothContour(activeLayer.top, PLOT_W);
    return buildSmoothContour(stackedGeometry[stackedGeometry.length - 1].top, PLOT_W);
  }, [stackedGeometry, activeSeriesKey]);

  const topLineColor = useMemo(() => {
    if (activeSeriesKey) {
      const found = series.find((s) => s.key === activeSeriesKey);
      if (found) return found.color;
    }
    return "var(--ws-s0)";
  }, [activeSeriesKey, series]);

  const indexAtPointer = (e: PointerEvent<HTMLElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const raw = Math.floor(((e.clientX - rect.left) / rect.width) * count);
    return Math.max(0, Math.min(count - 1, raw));
  };

  const handlePlotPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || count === 0) return;
    const idx = indexAtPointer(e);
    if (idx > maxInteractiveIndex) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    didDragRef.current = false;
    setDragAnchor(idx);
    setDragEnd(idx);
    setCursor(idx);
  };

  const handlePlotPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || count === 0) return;
    const idx = indexAtPointer(e);
    if (dragAnchor !== null) {
      // 拖进尚未到来的时段时，停在最后一个可选时段
      const end = Math.min(idx, maxInteractiveIndex);
      if (end !== dragAnchor) didDragRef.current = true;
      setDragEnd(end);
      setCursor(end);
    } else {
      setCursor(idx > maxInteractiveIndex ? null : idx);
    }
  };

  const handlePlotPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragAnchor === null || !e.isPrimary) return;
    const endIdx = Math.min(indexAtPointer(e), maxInteractiveIndex);
    // 拖出后回到起点表示只选这一格，不能当成点击跳转
    const dragged = didDragRef.current || endIdx !== dragAnchor;
    const anchorIdx = dragAnchor;
    setDragAnchor(null);
    setDragEnd(null);
    didDragRef.current = false;

    if (dragged) {
      onBrushSlice({
        first: Math.min(anchorIdx, endIdx),
        last: Math.max(anchorIdx, endIdx),
      });
    } else {
      const slot = slots[anchorIdx];
      if (slot && !slot.future) {
        onOpenSlot(slot);
      }
    }
  };

  const handlePlotPointerCancel = () => {
    setDragAnchor(null);
    setDragEnd(null);
    didDragRef.current = false;
    shiftOriginRef.current = null;
  };

  const handleSlotKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === "Escape") {
      shiftOriginRef.current = null;
      setCursor(null);
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const maxIdx = Math.max(0, maxInteractiveIndex);
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? maxIdx
            : Math.max(0, Math.min(maxIdx, idx + (e.key === "ArrowLeft" ? -1 : 1)));
      const buttons = plotRef.current?.querySelectorAll<HTMLButtonElement>(".ws-rhythm__slot");
      buttons?.[next]?.focus();
      if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        const origin = shiftOriginRef.current ?? idx;
        shiftOriginRef.current = origin;
        onBrushSlice({ first: Math.min(origin, next), last: Math.max(origin, next) });
      } else {
        shiftOriginRef.current = null;
      }
    }
  };

  const tabStopKey = useMemo(() => {
    const found =
      slots.find((s) => s.key === focusKey && !s.future) ??
      slots.find((s) => s.current) ??
      slots.find((s) => s.browserForegroundMs > 0 && !s.future) ??
      slots.find((s) => !s.future) ??
      slots[0];
    return found?.key ?? "";
  }, [slots, focusKey]);

  const activeSlot = cursor !== null ? slots[cursor] ?? null : null;
  const activeTotal = cursor !== null ? slotTotals[cursor] ?? 0 : 0;
  const activeX = cursor !== null && count > 0 ? ((cursor + 0.5) / count) * 100 : 0;
  const peakX = count > 0 ? ((peakIdx + 0.5) / count) * 100 : 0;
  const peakSlot = slots[peakIdx];
  const dayTicks = [0, 6, 12, 18, 23];
  const monthTicks = [1, 5, 10, 15, 20, 25, count];

  const brushChipText = useMemo(() => {
    if (!brushSlice) return "";
    return formatBrushLabel(kind, slots, brushSlice);
  }, [kind, slots, brushSlice]);

  // Bar geometry helpers
  const slotWidth = count > 0 ? PLOT_W / count : PLOT_W;
  const barWidth = Math.max(8, Math.min(slotWidth * 0.64, 52));
  const barOffset = (slotWidth - barWidth) / 2;

  return (
    <div className="ws-rhythm">
      <div className="ws-rhythm__head">
        <div className="ws-rhythm__head-left">
          <h2>{kind === "day" ? tr("分时浏览分布") : tr("每日浏览分布")}</h2>

          {brushSlice && (
            <button
              type="button"
              className="ws-chip"
              onClick={() => onBrushSlice(null)}
              aria-label={tr("清除选区")}
            >
              <span>{brushChipText}</span>
              <span className="ws-chip__clear">{tr("清除选区")}</span>
              <X size={12} aria-hidden />
            </button>
          )}

          {selectedDomain && (
            <button
              type="button"
              className="ws-chip"
              onClick={onClearSelectedDomain}
              aria-label={tr("清除 {0} 筛选", selectedDomain)}
            >
              <SiteIcon
                domain={selectedDomain}
                size={13}
                src={siteIcons[selectedDomain] ?? null}
              />
              <span className="ws-truncate">{selectedDomain}</span>
              <X size={12} aria-hidden />
            </button>
          )}

          {!brushSlice && !selectedDomain && (
            <span className="ws-rhythm__hint">
              {kind === "day" ? tr("点击时段前往时间线") : tr("点击日期查看当日详情")}
            </span>
          )}
        </div>

        <div
          ref={chartModeRef}
          className="ws-seg ws-seg--sm"
          role="group"
          aria-label={tr("浏览趋势")}
        >
          <button
            type="button"
            aria-pressed={chartMode === "area"}
            onClick={() => onChartMode("area")}
          >
            <ChartArea size={14} aria-hidden />
            <span>{tr("面积图")}</span>
          </button>
          <button
            type="button"
            aria-pressed={chartMode === "bar"}
            onClick={() => onChartMode("bar")}
          >
            <ChartColumn size={14} aria-hidden />
            <span>{tr("柱状图")}</span>
          </button>
        </div>
      </div>

      <div
        ref={plotRef}
        className="ws-rhythm__plot"
        data-kind={kind}
        data-brushing={Boolean(liveBrush)}
        role="group"
        aria-label={
          kind === "day"
            ? tr("每小时网站时长与浏览器前台时长")
            : tr("每日网站时长与浏览器前台时长")
        }
        onPointerDown={handlePlotPointerDown}
        onPointerMove={handlePlotPointerMove}
        onPointerUp={handlePlotPointerUp}
        onPointerCancel={handlePlotPointerCancel}
        onPointerLeave={() => {
          if (dragAnchor === null) setCursor(null);
        }}
      >
        {/* Horizontal dashed grid lines + right/left axis labels */}
        {[0, 1, 2, 3].map((step) => (
          <div
            key={step}
            className="ws-rhythm__gridline"
            style={{ bottom: `${(step * 100) / 3}%` }}
            aria-hidden
          >
            <span>{formatAxisTick((scale * step) / 3)}</span>
          </div>
        ))}

        {/* Stacked SVG Canvas */}
        <svg
          key={chartMode}
          className="ws-rhythm__svg"
          data-mode={chartMode}
          viewBox={`0 0 ${PLOT_W} ${PLOT_H}`}
          preserveAspectRatio="none"
          aria-hidden
        >
          <defs>
            <pattern
              id={`${uid}-hatch`}
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-45)"
            >
              <rect width="8" height="8" fill="var(--ws-unattr)" fillOpacity="0.46" />
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="8"
                stroke="var(--ws-unattr-line)"
                strokeWidth="3"
              />
            </pattern>
            {series.map((s, idx) => (
              <linearGradient key={s.key} id={`${uid}-g-${idx}`} x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={s.color}
                  stopOpacity={chartMode === "area" ? 0.88 : 0.96}
                />
                <stop
                  offset="100%"
                  stopColor={s.color}
                  stopOpacity={chartMode === "area" ? 0.56 : 0.78}
                />
              </linearGradient>
            ))}
            {chartMode === "bar" &&
              slots.map((slot, j) => {
                const total = slotTotals[j] ?? 0;
                if (total <= 0) return null;
                const rawH = (total / scale) * PLOT_H;
                const barH = Math.max(3, Math.min(PLOT_H, rawH));
                const barY = PLOT_H - barH;
                const x = j * slotWidth + barOffset;
                const rx = Math.min(6, barWidth / 2.6, barH / 2);
                return (
                  <clipPath key={slot.key} id={`${uid}-clip-${j}`}>
                    <path
                      d={`M${x},${barY + rx} Q${x},${barY} ${x + rx},${barY} H${x + barWidth - rx} Q${x + barWidth},${barY} ${x + barWidth},${barY + rx} V${PLOT_H} H${x} Z`}
                    />
                  </clipPath>
                );
              })}
          </defs>

          {chartMode === "area" ? (
            <>
              {stackedGeometry.map(({ series: s, base, top }, idx) => {
                const dimmed = activeSeriesKey !== null && activeSeriesKey !== s.key;
                const fill =
                  s.kind === "unattributed" ? `url(#${uid}-hatch)` : `url(#${uid}-g-${idx})`;
                const areaPath = `${buildSmoothContour(top, PLOT_W)}${buildSmoothContour(base, PLOT_W, true)}Z`;
                return (
                  <g key={s.key} className="ws-rhythm__layer" data-dim={dimmed || undefined}>
                    <path d={areaPath} fill={fill} />
                  </g>
                );
              })}
              {topLinePath && maxTotal > 0 && (
                <path
                  className="ws-rhythm__topline"
                  d={topLinePath}
                  fill="none"
                  stroke={topLineColor}
                  strokeWidth="1.75"
                  strokeOpacity={activeSeriesKey ? 0.96 : 0.56}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </>
          ) : (
            slots.map((slot, j) => {
              const total = slotTotals[j] ?? 0;
              if (total <= 0) return null;
              const x = j * slotWidth + barOffset;
              const rawTotalH = (total / scale) * PLOT_H;
              const scaleAdjust = rawTotalH > 0 && rawTotalH < 3 ? 3 / rawTotalH : 1;
              let cursorY = PLOT_H;
              return (
                <g key={slot.key} clipPath={`url(#${uid}-clip-${j})`}>
                  {series.map((s, idx) => {
                    const val = s.values[j] ?? 0;
                    if (val <= 0) return null;
                    const segH = Math.max(0.5, (val / scale) * PLOT_H * scaleAdjust);
                    const y = Math.max(0, cursorY - segH);
                    const h = cursorY - y;
                    cursorY = y;
                    const dimmed = activeSeriesKey !== null && activeSeriesKey !== s.key;
                    const fill =
                      s.kind === "unattributed"
                        ? `url(#${uid}-hatch)`
                        : `url(#${uid}-g-${idx})`;
                    return (
                      <rect
                        key={s.key}
                        x={x}
                        y={y}
                        width={barWidth}
                        height={h}
                        fill={fill}
                        className="ws-rhythm__bar-seg"
                        data-dim={dimmed || undefined}
                      />
                    );
                  })}
                </g>
              );
            })
          )}
        </svg>

        {/* Active brush highlight band */}
        {liveBrush && count > 0 && (
          <div
            className="ws-rhythm__brush"
            aria-hidden
            style={{
              left: `${(liveBrush.first / count) * 100}%`,
              width: `${((liveBrush.last - liveBrush.first + 1) / count) * 100}%`,
            }}
          />
        )}

        {/* Interactive slot buttons */}
        <div className="ws-rhythm__slots">
          {slots.map((slot, idx) => {
            const insideBrush =
              liveBrush !== null && idx >= liveBrush.first && idx <= liveBrush.last;
            const ariaDetail = slot.future
              ? tr("未到来")
              : slot.browserForegroundMs <= 0
                ? tr("无记录")
                : tr(
                    "浏览器前台 {0}，有网站记录 {1}，无网站记录 {2}",
                    formatDurationCompact(slot.browserForegroundMs),
                    formatDurationCompact(slot.attributedMs),
                    formatDurationCompact(slot.unattributedMs)
                  );
            return (
              <button
                key={slot.key}
                type="button"
                className="ws-rhythm__slot"
                disabled={slot.future}
                data-future={slot.future || undefined}
                data-pointed={cursor === idx || undefined}
                data-outside={liveBrush !== null && !insideBrush ? "true" : undefined}
                aria-label={tr("{0}，{1}", slot.title, ariaDetail)}
                aria-description={
                  slot.future
                    ? undefined
                    : kind === "day"
                      ? tr("在时间线中查看")
                      : tr("查看当日网站统计")
                }
                aria-current={slot.current ? (kind === "day" ? "time" : "date") : undefined}
                aria-pressed={insideBrush || undefined}
                tabIndex={tabStopKey === slot.key ? 0 : -1}
                onFocus={() => {
                  setFocusKey(slot.key);
                  if (!slot.future) setCursor(idx);
                }}
                onBlur={(e) => {
                  const next = e.relatedTarget;
                  const stayed =
                    next instanceof HTMLElement &&
                    next.classList.contains("ws-rhythm__slot") &&
                    plotRef.current?.contains(next);
                  if (!stayed) {
                    setCursor(null);
                    shiftOriginRef.current = null;
                  }
                }}
                onKeyDown={(e) => handleSlotKeyDown(e, idx)}
                onKeyUp={(e) => {
                  if (!e.shiftKey) shiftOriginRef.current = null;
                }}
                onClick={(e) => {
                  // Pointer clicks are already handled in handlePlotPointerUp; keep keyboard activation working.
                  if (e.detail === 0 && !slot.future) {
                    onOpenSlot(slot);
                  }
                }}
              />
            );
          })}
        </div>

        {/* Hover vertical guide + glowing dot */}
        {activeSlot && !activeSlot.future && (
          <div
            className="ws-rhythm__guide"
            aria-hidden
            style={{
              left: `${activeX}%`,
              height: `${Math.min(100, (activeTotal / scale) * 100)}%`,
            }}
          />
        )}

        {/* Quiet idle peak callout */}
        {cursor === null && !liveBrush && maxTotal > 0 && peakSlot && (
          <div
            className="ws-rhythm__peak"
            aria-hidden
            style={{
              left: `clamp(72px, ${peakX}%, calc(100% - 72px))`,
              bottom: `${Math.min(94, (maxTotal / scale) * 100)}%`,
            }}
          >
            <TrendingUp size={12} aria-hidden />
            <span>{peakSlot.label}</span>
            <b>{formatDurationCompact(maxTotal)}</b>
          </div>
        )}

        {/* Floating hover readout popover */}
        {activeSlot && !activeSlot.future && dragAnchor === null && (
          <div
            className="ws-rhythm__tip"
            data-side={activeX < 52 ? "right" : "left"}
            style={{ left: `${activeX}%` }}
            aria-hidden
          >
            <div className="ws-rhythm__tip-head">
              <strong>{activeSlot.title}</strong>
              {activeSlot.browserForegroundMs > 0 && (
                <span>{formatDurationCompact(activeSlot.browserForegroundMs)}</span>
              )}
            </div>

            {activeSlot.browserForegroundMs <= 0 ? (
              <div className="ws-rhythm__tip-empty">{tr("无记录")}</div>
            ) : (
              <>
                <div className="ws-rhythm__tip-summary">
                  <span>
                    {tr("有网站记录")} <b>{formatDurationCompact(activeSlot.attributedMs)}</b>
                  </span>
                  {activeSlot.unattributedMs > 0 && (
                    <span>
                      {tr("无网站记录")} <b>{formatDurationCompact(activeSlot.unattributedMs)}</b>
                    </span>
                  )}
                </div>

                {activeSlot.byDomain.length > 0 && (
                  <div className="ws-rhythm__tip-sites">
                    {activeSlot.byDomain.slice(0, 5).map((slice) => {
                      const seriesColor = domainColorMap.get(slice.domain);
                      const isActive = activeSeriesKey === slice.domain;
                      return (
                        <div
                          key={slice.domain}
                          className={`ws-rhythm__tip-site${isActive ? " is-highlighted" : ""}`}
                        >
                          <SiteIcon
                            domain={slice.domain}
                            size={14}
                            src={siteIcons[slice.domain] ?? null}
                          />
                          {seriesColor && (
                            <i
                              className="ws-rhythm__tip-dot"
                              style={{ background: seriesColor }}
                            />
                          )}
                          <span className="ws-truncate">{slice.domain}</span>
                          <b>{formatDurationCompact(slice.durationMs)}</b>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* X-Axis Ticks */}
        <div
          className="ws-rhythm__ticks"
          data-kind={kind}
          style={{ "--slots": count } as CSSProperties}
          aria-hidden
        >
          {kind === "week"
            ? slots.map((slot) => (
                <span key={slot.key} data-current={slot.current || undefined}>
                  {slot.weekday}
                </span>
              ))
            : kind === "day"
              ? dayTicks.map((hour) => {
                  const slot = slots[hour];
                  return (
                    <span
                      key={hour}
                      style={{ gridColumn: Math.min(hour + 1, count) }}
                      data-current={slot?.current || undefined}
                    >
                      {hour === 23 ? "24:00" : `${String(hour).padStart(2, "0")}:00`}
                    </span>
                  );
                })
              : monthTicks.map((dayNum) => {
                  const idx = Math.min(dayNum - 1, count - 1);
                  const slot = slots[idx];
                  return (
                    <span
                      key={dayNum}
                      style={{ gridColumn: Math.min(dayNum, count) }}
                      data-current={slot?.current || undefined}
                    >
                      {dayNum}
                    </span>
                  );
                })}
        </div>
      </div>

      {/* Interactive Series Legend */}
      {series.length > 0 && (
        <div className="ws-rhythm__legend" role="group" aria-label={tr("网站排行")}>
          {series.map((s) => {
            const isPinned = pinnedLegendKey === s.key;
            const isActive = activeSeriesKey === s.key;
            const isDim = activeSeriesKey !== null && !isActive;
            return (
              <button
                key={s.key}
                type="button"
                className="ws-legend-btn"
                aria-pressed={isPinned}
                data-active={isActive || undefined}
                data-dim={isDim || undefined}
                onMouseEnter={() => onHoverLegend(s.key)}
                onMouseLeave={() => onHoverLegend(null)}
                onFocus={() => onHoverLegend(s.key)}
                onBlur={() => onHoverLegend(null)}
                onClick={() => onToggleLegend(s.key)}
              >
                <i
                  className={`ws-legend-dot${s.kind === "unattributed" ? " is-hatched" : ""}`}
                  style={s.kind === "unattributed" ? undefined : { background: s.color }}
                  aria-hidden
                />
                <span className="ws-truncate">{s.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});

interface DwellCardProps {
  dwell: WebsiteDwellSummary;
}

const DwellCard = memo(function DwellCard({ dwell }: DwellCardProps) {
  const [metric, setMetric] = useState<DwellMetric>("duration");
  const [hoveredTier, setHoveredTier] = useState<string | null>(null);
  const metricRef = useSlidingIndicator<HTMLDivElement>(metric);

  const totalMs = dwell.glanceMs + dwell.sitMs + dwell.deepMs;
  const totalCount = dwell.glanceCount + dwell.sitCount + dwell.deepCount;
  const denominator = metric === "duration" ? totalMs : totalCount;

  const tiers = [
    {
      id: "glance",
      label: tr("一瞥"),
      caption: `<5 ${tr("分")}`,
      ms: dwell.glanceMs,
      count: dwell.glanceCount,
      color: "var(--ws-dwell-glance)",
    },
    {
      id: "sit",
      label: tr("小坐"),
      caption: `5–20 ${tr("分")}`,
      ms: dwell.sitMs,
      count: dwell.sitCount,
      color: "var(--ws-dwell-sit)",
    },
    {
      id: "deep",
      label: tr("长留"),
      caption: `≥20 ${tr("分")}`,
      ms: dwell.deepMs,
      count: dwell.deepCount,
      color: "var(--ws-dwell-deep)",
    },
  ];

  return (
    <section className="ws-card ws-dwell-card" aria-label={tr("停留构成")}>
      <div className="ws-card__head">
        <h2>{tr("停留构成")}</h2>
        <div
          ref={metricRef}
          className="ws-seg ws-seg--xs"
          role="group"
          aria-label={tr("停留构成")}
        >
          <button
            type="button"
            aria-pressed={metric === "duration"}
            onClick={() => setMetric("duration")}
          >
            {tr("按时长")}
          </button>
          <button
            type="button"
            aria-pressed={metric === "count"}
            onClick={() => setMetric("count")}
          >
            {tr("按次数")}
          </button>
        </div>
      </div>

      <div
        className="ws-dwell-ribbon"
        role="img"
        aria-label={tr("停留构成")}
        onMouseLeave={() => setHoveredTier(null)}
      >
        {denominator > 0 ? (
          tiers.map((tier) => {
            const val = metric === "duration" ? tier.ms : tier.count;
            if (val <= 0) return null;
            const pct = (val / denominator) * 100;
            const isActive = hoveredTier === tier.id;
            const dimmed = hoveredTier !== null && !isActive;
            return (
              <span
                key={tier.id}
                className="ws-dwell-seg"
                data-active={isActive || undefined}
                data-dim={dimmed || undefined}
                style={{
                  flexGrow: val,
                  background: tier.color,
                  minWidth: pct > 0 ? "6px" : undefined,
                }}
                onMouseEnter={() => setHoveredTier(tier.id)}
              />
            );
          })
        ) : (
          <span className="ws-dwell-empty-track" />
        )}
      </div>

      <div className="ws-dwell-rows" onMouseLeave={() => setHoveredTier(null)}>
        {tiers.map((tier) => {
          const val = metric === "duration" ? tier.ms : tier.count;
          const pct = denominator > 0 ? (val / denominator) * 100 : 0;
          const isActive = hoveredTier === tier.id;
          const isDim = hoveredTier !== null && !isActive;
          return (
            <div
              key={tier.id}
              className="ws-dwell-row"
              data-active={isActive || undefined}
              data-dim={isDim || undefined}
              onMouseEnter={() => setHoveredTier(tier.id)}
            >
              <i className="ws-dwell-dot" style={{ background: tier.color }} aria-hidden />
              <span className="ws-dwell-name">{tier.label}</span>
              <span className="ws-dwell-cap">{tier.caption}</span>
              <span className="ws-dwell-val">
                {metric === "duration"
                  ? formatDurationCompact(tier.ms)
                  : tr("{0} 次停留", tier.count)}
              </span>
              <span className="ws-dwell-pct">
                {denominator > 0 ? formatSharePct(pct) : "—"}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
});

interface VisitsCardProps {
  kind: RangeKind;
  /** 视图标识：换周期或筛选时收起列表，静默刷新不收起 */
  viewKey: string;
  segments: WebsiteFusedSegment[];
  /** 当前条件下的停留总数，明细被截断时大于 segments.length */
  total: number;
  truncated: boolean;
  status: LoadStatus;
  selectedDomain: string | null;
  brushLabel: string | null;
  multiBrowser: boolean;
  siteIcons: Record<string, string>;
  onRetry: () => void;
  onClearDomain: () => void;
  onSelectDomain: (domain: string) => void;
  onOpenSegmentTimeline: (seg: WebsiteFusedSegment) => void;
  onOpenDomainTimeline: () => void;
}

const VisitsCard = memo(function VisitsCard({
  kind,
  viewKey,
  segments,
  total,
  truncated,
  status,
  selectedDomain,
  brushLabel,
  multiBrowser,
  siteIcons,
  onRetry,
  onClearDomain,
  onSelectDomain,
  onOpenSegmentTimeline,
  onOpenDomainTimeline,
}: VisitsCardProps) {
  const [page, setPage] = useState(0);
  const [dir, setDir] = useState<"next" | "prev" | "swap">("swap");

  useEffect(() => {
    setPage(0);
    setDir("swap");
  }, [viewKey, selectedDomain, brushLabel]);

  const totalPages = Math.max(1, Math.ceil(segments.length / VISIT_PAGE_SIZE));
  const currentPage = Math.max(0, Math.min(page, totalPages - 1));
  const start = currentPage * VISIT_PAGE_SIZE;
  const visible = segments.slice(start, start + VISIT_PAGE_SIZE);

  const goPage = (next: number) => {
    const clamped = Math.max(0, Math.min(next, totalPages - 1));
    if (clamped === currentPage) return;
    setDir(clamped > currentPage ? "next" : "prev");
    setPage(clamped);
  };

  const headMeta = [
    brushLabel,
    status === "ready" ? tr("{0} 次停留", total) : null,
  ].filter(Boolean);

  const isFocused = Boolean(selectedDomain || brushLabel);

  const pager = status === "ready" && totalPages > 1 && (
    <div className="ws-pager">
      <button
        type="button"
        aria-label={tr("上一页")}
        disabled={currentPage <= 0}
        onClick={() => goPage(currentPage - 1)}
      >
        <ChevronLeft size={15} aria-hidden />
      </button>
      <span aria-live="polite">
        {currentPage + 1} / {totalPages}
      </span>
      <button
        type="button"
        aria-label={tr("下一页")}
        disabled={currentPage + 1 >= totalPages}
        onClick={() => goPage(currentPage + 1)}
      >
        <ChevronRight size={15} aria-hidden />
      </button>
    </div>
  );

  return (
    <section
      className="ws-card ws-visits-card"
      data-focused={isFocused || undefined}
      aria-label={tr("最近停留记录")}
    >
      <div className="ws-card__head ws-visits__head">
        {selectedDomain ? (
          <>
            <div className="ws-visits__domain-title">
              <SiteIcon
                domain={selectedDomain}
                size={18}
                src={siteIcons[selectedDomain] ?? null}
              />
              <h2 className="ws-truncate" title={selectedDomain}>
                {selectedDomain}
              </h2>
            </div>
            <div className="ws-visits__actions">
              {pager}
              <button
                type="button"
                className="ws-text-btn"
                onClick={onClearDomain}
              >
                {tr("查看全部")}
              </button>
              <Tooltip content={tr("在时间线查看")}>
                <button
                  type="button"
                  className="ws-icon-btn ws-icon-btn--accent"
                  aria-label={tr("在时间线查看")}
                  onClick={onOpenDomainTimeline}
                >
                  <ArrowUpRight size={14} aria-hidden />
                </button>
              </Tooltip>
            </div>
          </>
        ) : (
          <>
            <div className="ws-visits__title-group">
              <h2>{tr("最近停留记录")}</h2>
              {headMeta.length > 0 && (
                <span className="ws-card__meta">{headMeta.join(" · ")}</span>
              )}
              {truncated && status === "ready" && (
                <Tooltip
                  content={tr(
                    "仅展示最近 500 条停留中的匹配片段，缩短时间范围可查看更早记录"
                  )}
                >
                  <button
                    type="button"
                    className="ws-visits__cap-btn"
                    aria-label={tr(
                      "仅展示最近 500 条停留中的匹配片段，缩短时间范围可查看更早记录"
                    )}
                  >
                    <Info size={12.5} aria-hidden />
                  </button>
                </Tooltip>
              )}
            </div>
            {pager}
          </>
        )}
      </div>

      {status === "loading" ? (
        <div
          className="ws-visits__loading"
          role="status"
          aria-label={tr("正在读取记录…")}
        >
          {Array.from({ length: VISIT_PAGE_SIZE }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      ) : status === "failed" ? (
        <div className="ws-visits__state" role="alert">
          <p className="ws-inline-empty__title">{tr("读取失败")}</p>
          <button
            type="button"
            className="ws-text-btn ws-text-btn--accent"
            onClick={onRetry}
          >
            <RefreshCw size={13} aria-hidden />
            {tr("重试")}
          </button>
        </div>
      ) : segments.length === 0 ? (
        <div className="ws-visits__state">
          <p className="ws-visits__empty">
            {!truncated
              ? tr("暂无记录")
              : selectedDomain
                ? tr("该网站的停留记录不在最近 500 条明细内，可缩短时间范围后查看")
                : tr("匹配的停留记录不在最近 500 条明细内，可缩短时间范围后查看")}
          </p>
        </div>
      ) : (
        <div
          key={`${viewKey}|${selectedDomain ?? ""}|${brushLabel ?? ""}|${currentPage}`}
          className="ws-visit-list"
          data-dir={dir}
        >
          {visible.map((seg, idx) => {
            const startDate = new Date(seg.startedAt);
            return (
              <div
                key={`${seg.startedAt}-${seg.sourceId}-${seg.domain}-${idx}`}
                className="ws-visit-row"
                data-selected-domain={Boolean(selectedDomain) || undefined}
              >
                {!selectedDomain && (
                  <button
                    type="button"
                    className="ws-visit-site"
                    title={seg.domain}
                    onClick={() => onSelectDomain(seg.domain)}
                  >
                    <SiteIcon
                      domain={seg.domain}
                      size={18}
                      src={siteIcons[seg.domain] ?? null}
                    />
                    <span className="ws-truncate">{seg.domain}</span>
                  </button>
                )}

                <span className="ws-visit-time">
                  {kind !== "day" && (
                    <span className="ws-visit-date">
                      {tr(
                        "{0}月{1}日",
                        startDate.getMonth() + 1,
                        startDate.getDate()
                      )}
                    </span>
                  )}
                  <span>{formatSegmentSpan(seg)}</span>
                </span>

                {multiBrowser && (
                  <span className="ws-visit-browser" title={seg.appName}>
                    <AppIcon
                      bundleId={seg.appBundleId}
                      appName={seg.appName}
                      size={13}
                    />
                    <span className="ws-truncate">{seg.appName}</span>
                  </span>
                )}

                <span className="ws-visit-dur">
                  {formatDurationCompact(seg.durationMs)}
                </span>

                <Tooltip content={tr("在时间线中查看 {0}", seg.domain)}>
                  <button
                    type="button"
                    className="ws-visit-jump"
                    onClick={() => onOpenSegmentTimeline(seg)}
                    aria-label={tr("在时间线中查看 {0}", seg.domain)}
                  >
                    <ArrowUpRight size={13} aria-hidden />
                  </button>
                </Tooltip>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});

interface RankingCardProps {
  viewKey: string;
  domains: WebsiteDomainSummary[];
  filtered: WebsiteDomainSummary[];
  totalUnique: number;
  searchQuery: string;
  domainColorMap: Map<string, string>;
  siteIcons: Record<string, string>;
  hoveredDomain: string | null;
  selectedDomain: string | null;
  emphasizedLegendKey: string | null;
  onHoverDomain: (domain: string | null) => void;
  onSelectDomain: (domain: string) => void;
  onClearSearch: () => void;
}

const RankingCard = memo(function RankingCard({
  viewKey,
  domains,
  filtered,
  totalUnique,
  searchQuery,
  domainColorMap,
  siteIcons,
  hoveredDomain,
  selectedDomain,
  emphasizedLegendKey,
  onHoverDomain,
  onSelectDomain,
  onClearSearch,
}: RankingCardProps) {
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setShowAll(false);
  }, [viewKey, searchQuery]);

  const maxMs = domains[0]?.durationMs || 1;
  const visibleRows = showAll ? filtered : filtered.slice(0, INITIAL_RANK_LIMIT);

  return (
    <section className="ws-card ws-rank-card" aria-label={tr("网站排行")}>
      <div className="ws-card__head">
        <h2>{tr("网站排行")}</h2>
        <span className="ws-card__meta">
          {searchQuery
            ? tr("匹配 {0} / {1} 个网站", filtered.length, domains.length)
            : tr("{0} 个网站", totalUnique)}
        </span>
      </div>

      {domains.length === 0 ? (
        <div className="ws-inline-empty">
          <p className="ws-inline-empty__title">{tr("该时段暂无网站记录")}</p>
          <p className="ws-inline-empty__desc">
            {tr(
              "浏览器处于前台时未匹配到网站记录，可能是当时未连接插件、停留在新标签页或设置页，或域名位于忽略名单中。"
            )}
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="ws-inline-empty">
          <p className="ws-inline-empty__title">
            {tr("没有匹配「{0}」的网站", searchQuery)}
          </p>
          <button type="button" className="ws-text-btn ws-text-btn--accent" onClick={onClearSearch}>
            {tr("清除搜索")}
          </button>
        </div>
      ) : (
        <>
          <ul
            className="ws-rank-list"
            onMouseLeave={() => onHoverDomain(null)}
          >
            {visibleRows.map((d, rowIdx) => {
              const seriesColor = domainColorMap.get(d.domain);
              const isSelected = selectedDomain === d.domain;
              const isHovered = hoveredDomain === d.domain;
              const matchesLegend =
                emphasizedLegendKey === null
                  ? true
                  : emphasizedLegendKey === OTHER_KEY
                    ? !seriesColor
                    : emphasizedLegendKey === UNATTR_KEY
                      ? false
                      : emphasizedLegendKey === d.domain;
              const isDim =
                (emphasizedLegendKey !== null && !matchesLegend && !isHovered) ||
                (selectedDomain !== null && !isSelected && !isHovered);
              const barPct = Math.max(3, (d.durationMs / maxMs) * 100);

              return (
                <li
                  key={d.domain}
                  style={{ "--row-i": Math.min(rowIdx, 11) } as CSSProperties}
                >
                  <button
                    type="button"
                    className={`ws-rank-row${isSelected ? " is-selected" : ""}${isDim ? " is-dim" : ""}`}
                    aria-pressed={isSelected}
                    title={`${d.domain} · ${formatDurationCompact(d.durationMs)} · ${tr("{0} 次停留", d.segmentCount)}`}
                    onMouseEnter={() => onHoverDomain(d.domain)}
                    onFocus={() => onHoverDomain(d.domain)}
                    onBlur={(e) => {
                      if (!e.currentTarget.closest(".ws-rank-list")?.contains(e.relatedTarget as Node)) {
                        onHoverDomain(null);
                      }
                    }}
                    onClick={() => onSelectDomain(d.domain)}
                  >
                    <span
                      className="ws-rank-row__fill"
                      aria-hidden
                      style={{
                        width: `${barPct}%`,
                        background: seriesColor ?? "var(--color-accent)",
                      }}
                    />
                    <i
                      className={`ws-rank-row__bar${seriesColor ? "" : " is-neutral"}`}
                      style={seriesColor ? { background: seriesColor } : undefined}
                      aria-hidden
                    />
                    <SiteIcon
                      domain={d.domain}
                      size={20}
                      src={siteIcons[d.domain] ?? null}
                    />
                    <span className="ws-rank-row__domain ws-truncate">{d.domain}</span>
                    <span className="ws-rank-row__dur">
                      {formatDurationCompact(d.durationMs)}
                    </span>
                    <span className="ws-rank-row__pct">
                      {formatSharePct(d.shareOfAttributed * 100)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {filtered.length > INITIAL_RANK_LIMIT && (
            <button
              type="button"
              className="ws-more-btn"
              onClick={() => setShowAll((prev) => !prev)}
            >
              <span>{showAll ? tr("收起") : tr("展开全部")}</span>
              <ChevronDown
                size={14}
                className={showAll ? "is-rotated" : undefined}
                aria-hidden
              />
            </button>
          )}
        </>
      )}
    </section>
  );
});

interface BrowsersCardProps {
  browsers: WebsiteBrowserSummary[];
  activeBundleId: string | null;
  onToggleBrowser: (bundleId: string) => void;
  onOpenBrowserTimeline: (bundleId: string, appName: string) => void;
}

const BrowsersCard = memo(function BrowsersCard({
  browsers,
  activeBundleId,
  onToggleBrowser,
  onOpenBrowserTimeline,
}: BrowsersCardProps) {
  return (
    <section className="ws-card ws-browsers-card" aria-label={tr("各浏览器时长")}>
      <div className="ws-card__head">
        <h2>{tr("各浏览器时长")}</h2>
        <span className="ws-card__meta">{tr("{0} 个浏览器", browsers.length)}</span>
      </div>

      <div className="ws-browser-list">
        {browsers.map((b) => {
          const pct = b.foregroundMs > 0 ? (b.attributedMs / b.foregroundMs) * 100 : 0;
          const isActive = activeBundleId === b.bundleId;
          return (
            <div
              key={b.bundleId}
              className={`ws-browser-item${isActive ? " is-active" : ""}`}
            >
              <button
                type="button"
                className="ws-browser-item__main"
                aria-pressed={isActive}
                onClick={() => onToggleBrowser(b.bundleId)}
              >
                <div className="ws-browser-item__top">
                  <AppIcon bundleId={b.bundleId} appName={b.appName} size={20} />
                  <span className="ws-browser-item__name ws-truncate">{b.appName}</span>
                  {isActive && (
                    <span className="ws-browser-item__tag">{tr("已筛选")}</span>
                  )}
                  <span className="ws-browser-item__ratio">
                    <b>{formatDurationCompact(b.attributedMs)}</b>
                    <span>/ {formatDurationCompact(b.foregroundMs)}</span>
                  </span>
                </div>

                <div className="ws-browser-item__bar-row">
                  <div className="ws-attr-bar" aria-hidden>
                    <span
                      className={`ws-attr-bar__fill${pct >= 99.5 ? " is-full" : ""}`}
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                  <span className="ws-browser-item__pct">{formatSharePct(pct)}</span>
                </div>
              </button>

              <Tooltip content={tr("在时间线中查看 {0}", b.appName)}>
                <button
                  type="button"
                  className="ws-browser-item__jump"
                  aria-label={tr("在时间线中查看 {0}", b.appName)}
                  onClick={() => onOpenBrowserTimeline(b.bundleId, b.appName)}
                >
                  <ArrowUpRight size={14} aria-hidden />
                </button>
              </Tooltip>
            </div>
          );
        })}
      </div>
    </section>
  );
});

export default function Websites() {
  const state = useContextState();
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();
  const { kind, anchor, note } = adaptKind("websites", state, today);

  const [availability, setAvailability] = useState<BrowserFusionAvailability | null>(null);
  const [browserBundleId, setBrowserBundleId] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [chartMode, setChartMode] = useState<ChartMode>("area");
  const [hoveredDomain, setHoveredDomain] = useState<string | null>(null);
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const [hoveredLegendKey, setHoveredLegendKey] = useState<string | null>(null);
  const [pinnedLegendKey, setPinnedLegendKey] = useState<string | null>(null);
  const [brush, setBrush] = useState<{ viewKey: string; slice: BrushSlice } | null>(null);

  const [view, setView] = useState<LoadedView | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const rememberedBrowsersRef = useRef<Map<string, string>>(new Map());
  const isCurrentPeriod = normalizeAnchor(kind, today) === anchor;

  const requestKey = JSON.stringify([kind, anchor, browserBundleId, sourceId]);
  const summary = view?.summary ?? null;
  const failed = failedKey === requestKey;
  // 新周期读取中先保留旧内容（按旧周期绘制并标记忙碌），读取失败后不再冒充新周期的数据
  const stale = view !== null && view.key !== requestKey;
  const showContent = view !== null && !(stale && failed);

  const loadData = useCallback(
    async (quiet: boolean) => {
      const seq = ++requestSeqRef.current;
      if (!quiet) {
        setLoading(true);
      }
      try {
        const range = toMs(kind, anchor, { liveEnd: true });
        const [avail, nextSummary] = await Promise.all([
          fetchBrowserFusionAvailability(),
          fetchWebsiteRangeSummary({
            startMs: range.start_ms,
            endMs: range.end_ms,
            kind,
            browserBundleId,
            sourceId,
          }),
        ]);
        if (seq !== requestSeqRef.current) return;
        for (const b of nextSummary.browsers) {
          rememberedBrowsersRef.current.set(b.bundleId, b.appName);
        }
        setAvailability(avail);
        if (sourceId !== null && !nextSummary.sources.some((s) => s.sourceId === sourceId)) {
          setSourceId(null);
          return;
        }
        setView({
          key: requestKey,
          kind,
          anchor,
          browserBundleId,
          sourceId,
          summary: nextSummary,
        });
        setFailedKey(null);
        setLoading(false);
      } catch {
        if (seq !== requestSeqRef.current) return;
        setFailedKey(requestKey);
        setLoading(false);
      }
    },
    [requestKey, kind, anchor, browserBundleId, sourceId]
  );

  useEffect(() => {
    setSelectedDomain(null);
    setHoveredDomain(null);
    setHoveredLegendKey(null);
    setPinnedLegendKey(null);
    setBrush(null);
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    const offBrowserData = subscribeBrowserDataChanged(() => {
      void loadData(true);
    });
    const handleResume = () => {
      if (document.hidden) return;
      if (isCurrentPeriod) {
        void loadData(true);
      } else {
        void fetchBrowserFusionAvailability().then(setAvailability);
      }
    };
    window.addEventListener("focus", handleResume);
    document.addEventListener("visibilitychange", handleResume);
    return () => {
      offBrowserData();
      window.removeEventListener("focus", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
    };
  }, [isCurrentPeriod, loadData]);

  const browserNames = useMemo(() => {
    const map = new Map(rememberedBrowsersRef.current);
    if (summary) {
      for (const b of summary.browsers) map.set(b.bundleId, b.appName);
      for (const seg of summary.segments) {
        if (!map.has(seg.appBundleId)) map.set(seg.appBundleId, seg.appName);
      }
    }
    return map;
  }, [summary]);

  // Batch-load all domain favicons from local browser.db cache in one pass
  const allDomains = useMemo(() => {
    if (!summary) return [];
    const set = new Set<string>();
    for (const d of summary.domains) set.add(d.domain);
    for (const seg of summary.segments) set.add(seg.domain);
    for (const bucket of summary.trend) {
      for (const slice of bucket.byDomain) set.add(slice.domain);
    }
    return [...set];
  }, [summary]);
  const siteIcons = useSiteIcons(allDomains);

  const trendSlots = useMemo(
    () => (view ? buildTrendDisplaySlots(view.kind, view.anchor, today, view.summary) : []),
    [view, today]
  );

  const viewKey = view?.key ?? "";
  const brushSlice = brush?.viewKey === viewKey ? brush.slice : null;
  const handleBrushSlice = useCallback(
    (slice: BrushSlice | null) => setBrush(slice && { viewKey, slice }),
    [viewKey]
  );

  // Curated Top 5 domains + Other Websites + Unattributed series
  const { chartSeries, domainColorMap } = useMemo(() => {
    const colorMap = new Map<string, string>();
    if (!summary || trendSlots.length === 0) {
      return { chartSeries: [] as ChartSeries[], domainColorMap: colorMap };
    }

    const topDomains = summary.domains.slice(0, TOP_SERIES_COUNT).map((d) => d.domain);

    const slotMaps = trendSlots.map((slot) => {
      const m = new Map<string, number>();
      for (const s of slot.byDomain) m.set(s.domain, s.durationMs);
      return m;
    });

    const list: ChartSeries[] = topDomains
      .map((domain, i) => {
        const values = slotMaps.map((m) => m.get(domain) ?? 0);
        const total = values.reduce((a, b) => a + b, 0);
        return {
          key: domain,
          label: domain,
          color: SERIES_VARS[i],
          kind: "domain" as const,
          values,
          total,
        };
      })
      .filter((s) => s.total > 0);
    for (const s of list) colorMap.set(s.key, s.color);

    const otherValues = trendSlots.map((slot, idx) => {
      const topSum = list.reduce((acc, s) => acc + s.values[idx], 0);
      return Math.max(0, slot.attributedMs - topSum);
    });
    const otherTotal = otherValues.reduce((a, b) => a + b, 0);
    if (otherTotal > 0) {
      list.push({
        key: OTHER_KEY,
        label: tr("其他网站"),
        color: "var(--ws-other)",
        kind: "other",
        values: otherValues,
        total: otherTotal,
      });
    }

    const unattrValues = trendSlots.map((slot) => Math.max(0, slot.unattributedMs));
    const unattrTotal = unattrValues.reduce((a, b) => a + b, 0);
    if (unattrTotal > 0) {
      list.push({
        key: UNATTR_KEY,
        label: tr("无网站记录"),
        color: "var(--ws-unattr)",
        kind: "unattributed",
        values: unattrValues,
        total: unattrTotal,
      });
    }

    return { chartSeries: list, domainColorMap: colorMap };
  }, [summary, trendSlots]);

  const seriesKeyForDomain = useCallback(
    (domain: string | null): string | null => {
      if (!domain) return null;
      if (domainColorMap.has(domain)) return domain;
      return chartSeries.some((s) => s.key === OTHER_KEY) ? OTHER_KEY : null;
    },
    [domainColorMap, chartSeries]
  );

  // 刷新后系列可能消失，失效的图例键不能继续压暗整张图
  const legendKey =
    [hoveredLegendKey, pinnedLegendKey].find((key) =>
      chartSeries.some((s) => s.key === key)
    ) ?? null;
  const activeSeriesKey =
    hoveredDomain && !hoveredLegendKey
      ? seriesKeyForDomain(hoveredDomain)
      : legendKey ?? seriesKeyForDomain(selectedDomain);

  const normalizedQuery = search.trim().toLowerCase();
  const filteredDomains = useMemo(() => {
    if (!summary) return [];
    if (!normalizedQuery) return summary.domains;
    return summary.domains.filter((d) => d.domain.toLowerCase().includes(normalizedQuery));
  }, [summary, normalizedQuery]);

  const selectedDomainSummary = useMemo(
    () =>
      selectedDomain && summary
        ? summary.domains.find((d) => d.domain === selectedDomain) ?? null
        : null,
    [selectedDomain, summary]
  );

  const brushLabel = useMemo(
    () => (view && brushSlice ? formatBrushLabel(view.kind, trendSlots, brushSlice) : null),
    [view, trendSlots, brushSlice]
  );

  const brushRange = useMemo(() => {
    const first = brushSlice && trendSlots[brushSlice.first];
    const last = brushSlice && trendSlots[brushSlice.last];
    return first && last
      ? { key: `${first.key}/${last.key}`, startMs: first.startMs, endMs: last.endMs }
      : null;
  }, [brushSlice, trendSlots]);

  const brushQuery = useMemo<BrushQuery | null>(() => {
    if (!view || !brushRange) return null;
    if (view.summary.segmentCount <= view.summary.segments.length) return null;
    return {
      scopeKey: `${view.key}/${brushRange.key}`,
      startMs: brushRange.startMs,
      endMs: Math.min(brushRange.endMs, view.summary.endMs),
      kind: view.kind,
      browserBundleId: view.browserBundleId,
      sourceId: view.sourceId,
    };
  }, [view, brushRange]);
  const {
    summary: brushSummary,
    status: visitsStatus,
    retry: retryBrushDetail,
  } = useBrushDetail(brushQuery);

  const visits = useMemo(() => {
    const matches = (domain: string) =>
      selectedDomain
        ? domain === selectedDomain
        : domain.toLowerCase().includes(normalizedQuery);
    const source = brushQuery ? brushSummary : summary;
    if (!source) return { segments: [], total: 0, truncated: false };

    const segments = source.segments.filter((seg) => matches(seg.domain));
    if (brushRange && !brushQuery) {
      // 明细完整，直接在本地裁出选区
      const clipped = clipWebsiteSegments(segments, brushRange.startMs, brushRange.endMs);
      return { segments: clipped, total: clipped.length, truncated: false };
    }

    const counted =
      selectedDomain || normalizedQuery
        ? source.domains.reduce((n, d) => (matches(d.domain) ? n + d.segmentCount : n), 0)
        : source.segmentCount;
    const total = Math.max(counted, segments.length);
    // 域名列表也有上限，未列出的域名无法得知停留次数，此时不能断言没有记录
    const domainsCut = source.uniqueDomains > source.domains.length;
    const segmentsCut = source.segmentCount > source.segments.length;
    return {
      segments,
      total,
      truncated: segmentsCut && (total > segments.length || domainsCut),
    };
  }, [summary, brushSummary, brushQuery, brushRange, selectedDomain, normalizedQuery]);

  const hasFilters = browserBundleId !== null || sourceId !== null;
  const noSourcesConnected =
    summary !== null &&
    availability !== null &&
    !availability.hasSources &&
    !availability.hasRecords &&
    summary.sources.length === 0 &&
    summary.domains.length === 0;

  const showCompletelyEmptyPeriod =
    !noSourcesConnected &&
    summary !== null &&
    summary.browserForegroundMs === 0 &&
    summary.attributedMs === 0;

  const attributedRatio =
    summary && summary.browserForegroundMs > 0
      ? (summary.attributedMs / summary.browserForegroundMs) * 100
      : 0;
  const unattributedRatio =
    summary && summary.browserForegroundMs > 0
      ? (summary.unattributedMs / summary.browserForegroundMs) * 100
      : 0;

  const handleTrendClick = useCallback(
    (slot: TrendSlot) => {
      if (slot.future || !view) return;
      if (view.kind === "day") {
        actions.navigate({
          page: "timeline",
          kind: "day",
          anchor: view.anchor,
          appId: view.browserBundleId,
          focusHour: slot.hour ?? 0,
        });
        toast.show({
          message: tr("已跳转到 {0} 的时间线", slot.label),
          undoLabel: tr("返回"),
        });
      } else {
        actions.navigate({ kind: "day", anchor: slot.key });
        toast.show({
          message: tr("已切换到 {0}", slot.label),
          undoLabel: tr("返回"),
        });
      }
    },
    [view, actions, toast]
  );

  const handleOpenBrowserTimeline = useCallback(
    (bundleId: string, appName: string) => {
      actions.navigate({
        page: "timeline",
        appId: bundleId,
        focusHour: null,
      });
      toast.show({
        message: tr("已筛选 {0}", appName),
        undoLabel: tr("返回"),
      });
    },
    [actions, toast]
  );

  const handleOpenSegmentTimeline = useCallback(
    (seg: WebsiteFusedSegment) => {
      const segDate = new Date(seg.startedAt);
      actions.navigate({
        page: "timeline",
        kind: "day",
        anchor: formatAnchor(segDate),
        appId: seg.appBundleId,
        focusHour: segDate.getHours(),
      });
      toast.show({
        message: tr("已跳转到 {0} 的时间线", formatTime(seg.startedAt)),
        undoLabel: tr("返回"),
      });
    },
    [actions, toast]
  );

  const handleOpenSelectedDomainTimeline = useCallback(() => {
    const latest = visits.segments[0];
    if (latest) {
      handleOpenSegmentTimeline(latest);
      return;
    }
    const targetBundle =
      browserBundleId ?? selectedDomainSummary?.browsers[0] ?? null;
    actions.navigate({
      page: "timeline",
      appId: targetBundle,
      focusHour: null,
    });
    toast.show({
      message: tr("已跳转到时间线"),
      undoLabel: tr("返回"),
    });
  }, [
    visits,
    handleOpenSegmentTimeline,
    browserBundleId,
    selectedDomainSummary,
    actions,
    toast,
  ]);

  const handleToggleBrowser = useCallback((bundleId: string) => {
    setBrowserBundleId((prev) => (prev === bundleId ? null : bundleId));
  }, []);

  const handleToggleDomain = useCallback((domain: string) => {
    setSelectedDomain((prev) => (prev === domain ? null : domain));
  }, []);

  const clearSelectedDomain = useCallback(() => setSelectedDomain(null), []);
  const clearSearch = useCallback(() => setSearch(""), []);

  const handleToggleLegend = useCallback((key: string) => {
    setPinnedLegendKey((prev) => (prev === key ? null : key));
  }, []);

  const clearFilters = () => {
    setBrowserBundleId(null);
    setSourceId(null);
  };

  const missingBrowserPill =
    browserBundleId &&
    summary &&
    !summary.browsers.some((b) => b.bundleId === browserBundleId)
      ? {
          bundleId: browserBundleId,
          appName: browserNames.get(browserBundleId) ?? browserBundleId,
        }
      : null;

  const showHeaderControls = !noSourcesConnected && summary !== null;
  const showBrowserTabs =
    showHeaderControls && (summary.browsers.length > 1 || missingBrowserPill !== null);
  const singleBrowser =
    showHeaderControls && !showBrowserTabs && summary.browsers.length === 1
      ? summary.browsers[0]
      : null;

  const browserSegKey = `${showBrowserTabs ? "on" : "off"}|${browserBundleId ?? "__all__"}|${summary?.browsers.map((b) => b.bundleId).join(",") ?? ""}`;
  const browserSegRef = useSlidingIndicator<HTMLDivElement>(browserSegKey);

  const header = (
    <div className="ws-header">
      <div className="ws-header__title">
        <h1>{tr("网站")}</h1>
        <span className="ws-header__period">{periodText(kind, anchor, today)}</span>
        {note && <span className="ws-header__note">{note}</span>}
        <Tooltip
          content={tr("网站时长 = 网站记录 ∩ 浏览器前台时长，不重复计入电脑总时长")}
        >
          <button
            type="button"
            className="ws-info-btn"
            aria-label={tr("网站时长 = 网站记录 ∩ 浏览器前台时长，不重复计入电脑总时长")}
          >
            <Info size={14} strokeWidth={1.8} aria-hidden />
          </button>
        </Tooltip>
      </div>

      {showHeaderControls && (
        <div className="ws-header__controls">
          {showBrowserTabs ? (
            <div
              ref={browserSegRef}
              className="ws-seg ws-seg--header"
              role="group"
              aria-label={tr("按浏览器筛选")}
            >
              <button
                type="button"
                aria-pressed={browserBundleId === null}
                onClick={() => setBrowserBundleId(null)}
              >
                {tr("全部")}
              </button>
              {summary.browsers.map((b) => (
                <button
                  key={b.bundleId}
                  type="button"
                  aria-pressed={browserBundleId === b.bundleId}
                  onClick={() => handleToggleBrowser(b.bundleId)}
                >
                  <AppIcon bundleId={b.bundleId} appName={b.appName} size={14} />
                  <span>{b.appName}</span>
                </button>
              ))}
              {missingBrowserPill && (
                <button
                  type="button"
                  aria-pressed="true"
                  onClick={() => setBrowserBundleId(null)}
                >
                  <AppIcon
                    bundleId={missingBrowserPill.bundleId}
                    appName={missingBrowserPill.appName}
                    size={14}
                  />
                  <span>{missingBrowserPill.appName}</span>
                  <X size={12} aria-hidden />
                </button>
              )}
            </div>
          ) : singleBrowser ? (
            <span className="ws-quiet-browser">
              <AppIcon
                bundleId={singleBrowser.bundleId}
                appName={singleBrowser.appName}
                size={14}
              />
              <span>{singleBrowser.appName}</span>
            </span>
          ) : null}

          {(summary.sources.length > 1 || sourceId !== null) && (
            <SourcePicker
              sources={summary.sources}
              value={sourceId}
              browserNames={browserNames}
              onChange={setSourceId}
            />
          )}

          <div className="ws-search">
            <Search size={14} className="ws-search__icon" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("搜索域名…")}
              aria-label={tr("搜索域名…")}
            />
            {search && (
              <button
                type="button"
                className="ws-search__clear"
                aria-label={tr("清除搜索")}
                onClick={clearSearch}
              >
                <X size={13} aria-hidden />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <PageShell className="websites-page" header={header}>
      {failed && (
        <div className="ws-error" role="alert">
          <span>
            {showContent ? tr("刷新失败，正在显示上次的记录") : tr("暂时无法读取网站统计")}
          </span>
          <button type="button" disabled={loading} onClick={() => void loadData(false)}>
            <RefreshCw size={14} aria-hidden />
            {tr("重试")}
          </button>
        </div>
      )}

      {!view && !failed && (
        <div
          className="ws-grid ws-loading"
          role="status"
          aria-label={tr("正在读取网站统计")}
        >
          <div className="ws-col-main">
            <div className="ws-skeleton ws-skeleton--hero" />
            <div className="ws-subgrid">
              <div className="ws-skeleton ws-skeleton--sub" />
              <div className="ws-skeleton ws-skeleton--sub" />
            </div>
          </div>
          <div className="ws-col-side">
            <div className="ws-skeleton ws-skeleton--rank" />
            <div className="ws-skeleton ws-skeleton--browsers" />
          </div>
        </div>
      )}

      {showContent && noSourcesConnected && (
        <section className="ws-card ws-empty" aria-label={tr("尚未连接浏览器插件")}>
          <SleepingCatIllustration />
          <h3>{tr("尚未连接浏览器插件")}</h3>
          <p>
            {tr(
              "连接浏览器扩展后，Snoop 会将网站记录与本机浏览器前台时长做交集计算。网站记录独立加密保存，不影响应用总时长。"
            )}
          </p>
          <button
            type="button"
            className="ws-empty__btn"
            onClick={() => actions.navigate({ page: "settings", settingsSub: "browser" })}
          >
            <Settings size={15} aria-hidden />
            {tr("前往设置连接")}
          </button>
        </section>
      )}

      {showContent && showCompletelyEmptyPeriod && (
        <section className="ws-card ws-empty">
          <SleepingCatIllustration />
          {hasFilters ? (
            <>
              <h3>{tr("当前筛选条件下暂无网站记录")}</h3>
              <p>{tr("尝试切换其他浏览器、来源或清除筛选后再查看。")}</p>
              <button
                type="button"
                className="ws-empty__btn ws-empty__btn--subtle"
                onClick={clearFilters}
              >
                {tr("清除筛选")}
              </button>
            </>
          ) : (
            <>
              <h3>{tr("这段时间没有网站浏览记录")}</h3>
              <p>
                {tr("该时段内没有浏览器前台活动，或桌面采集与浏览器插件记录未发生重叠。")}
              </p>
              {!isCurrentPeriod && (
                <button
                  type="button"
                  className="ws-empty__btn ws-empty__btn--subtle"
                  onClick={() => actions.goToday()}
                >
                  {tr("回到今天")}
                </button>
              )}
            </>
          )}
        </section>
      )}

      {showContent && !noSourcesConnected && !showCompletelyEmptyPeriod && (
        <div className="ws-grid" aria-busy={stale}>
          {/* Left Editorial Main Column */}
          <div className="ws-col-main">
            {/* Unified Hero + Multi-Site Rhythm Card */}
            <section className="ws-card ws-hero-card" aria-label={tr("网站统计概览")}>
              <div className="ws-hero-strip">
                <div className="ws-hero-primary">
                  <span className="ws-hero-label">
                    <i className="ws-hero-dot ws-hero-dot--attr" aria-hidden />
                    <span>{tr("网站时长")}</span>
                    {view.summary.browserForegroundMs > 0 && (
                      <b className="ws-hero-rate">
                        {Math.round(attributedRatio)}%
                      </b>
                    )}
                  </span>
                  <strong className="ws-hero-number" key={viewKey}>
                    <DurationMetric ms={view.summary.attributedMs} />
                  </strong>
                </div>

                <dl className="ws-hero-stats">
                  <div className="ws-hero-stat">
                    <dt>{tr("浏览器前台时长")}</dt>
                    <dd>{formatDurationCompact(view.summary.browserForegroundMs)}</dd>
                    <span className="ws-hero-stat__sub">
                      {view.browserBundleId
                        ? browserNames.get(view.browserBundleId) ?? view.browserBundleId
                        : tr("{0} 个浏览器", view.summary.browsers.length)}
                    </span>
                  </div>

                  <Tooltip
                    content={tr(
                      "浏览器在前台但未匹配到网站记录的时长（如新标签页、设置页、忽略域名或插件未连接）"
                    )}
                  >
                    <div className="ws-hero-stat ws-hero-stat--tip" tabIndex={0}>
                      <dt>
                        <i className="ws-hero-dot ws-hero-dot--unattr" aria-hidden />
                        <span>{tr("无网站记录")}</span>
                      </dt>
                      <dd>{formatDurationCompact(view.summary.unattributedMs)}</dd>
                      <span className="ws-hero-stat__sub">
                        {view.summary.browserForegroundMs > 0
                          ? formatSharePct(unattributedRatio)
                          : "—"}
                      </span>
                    </div>
                  </Tooltip>

                  <div className="ws-hero-stat">
                    <dt>{tr("访问网站数")}</dt>
                    <dd>{tr("{0} 个网站", view.summary.uniqueDomains)}</dd>
                    <span className="ws-hero-stat__sub">
                      {tr("{0} 次停留", view.summary.segmentCount)}
                    </span>
                  </div>
                </dl>
              </div>

              <MultiSiteRhythmChart
                kind={view.kind}
                slots={trendSlots}
                series={chartSeries}
                domainColorMap={domainColorMap}
                siteIcons={siteIcons}
                chartMode={chartMode}
                onChartMode={setChartMode}
                activeSeriesKey={activeSeriesKey}
                pinnedLegendKey={pinnedLegendKey}
                onHoverLegend={setHoveredLegendKey}
                onToggleLegend={handleToggleLegend}
                selectedDomain={selectedDomain}
                onClearSelectedDomain={clearSelectedDomain}
                brushSlice={brushSlice}
                onBrushSlice={handleBrushSlice}
                onOpenSlot={handleTrendClick}
              />
            </section>

            {/* Bottom 2-Column Editorial Companion Strip */}
            <div className="ws-subgrid">
              <DwellCard dwell={view.summary.dwell} />
              <VisitsCard
                kind={view.kind}
                viewKey={viewKey}
                segments={visits.segments}
                total={visits.total}
                truncated={visits.truncated}
                status={visitsStatus}
                selectedDomain={selectedDomain}
                brushLabel={brushLabel}
                multiBrowser={view.summary.browsers.length > 1}
                siteIcons={siteIcons}
                onRetry={retryBrushDetail}
                onClearDomain={clearSelectedDomain}
                onSelectDomain={handleToggleDomain}
                onOpenSegmentTimeline={handleOpenSegmentTimeline}
                onOpenDomainTimeline={handleOpenSelectedDomainTimeline}
              />
            </div>
          </div>

          {/* Right Editorial Companion Column */}
          <div className="ws-col-side">
            <RankingCard
              viewKey={viewKey}
              domains={view.summary.domains}
              filtered={filteredDomains}
              totalUnique={view.summary.uniqueDomains}
              searchQuery={search.trim()}
              domainColorMap={domainColorMap}
              siteIcons={siteIcons}
              hoveredDomain={hoveredDomain}
              selectedDomain={selectedDomain}
              emphasizedLegendKey={legendKey}
              onHoverDomain={setHoveredDomain}
              onSelectDomain={handleToggleDomain}
              onClearSearch={clearSearch}
            />

            {view.summary.browsers.length > 0 && (
              <BrowsersCard
                browsers={view.summary.browsers}
                activeBundleId={browserBundleId}
                onToggleBrowser={handleToggleBrowser}
                onOpenBrowserTimeline={handleOpenBrowserTimeline}
              />
            )}
          </div>
        </div>
      )}
    </PageShell>
  );
}
