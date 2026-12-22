import { tr } from "../../i18n";
import { memo, useEffect, useMemo, useState } from "react";
import { getCategoryBreakdown, listClassifiedApps } from "../../ai/client";
import type { CategoryShare } from "../../ai/types";
import { formatIntensity, intensityVar, type AppStat } from "../../analytics";
import { ID_OTHER } from "../../categories/constants";
import { fillOf, getCategories, labelOf, loadCategories, useCategories } from "../../categories/store";
import { toMs } from "../../data/ranges";
import type { TimeRange } from "../../data/types";
import { useRangeSummary } from "../../data/useRangeSummary";
import { normalizeAnchor, shiftAnchor, useContextActions, useToday, type RangeKind } from "../../store/context";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import AppIcon from "../AppIcon";
import DeltaBadge from "../DeltaBadge";
import CategoryPicker from "../shared/CategoryPicker";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";
import { Duration } from "./OverviewMetrics";
import "./OverviewBreakdown.css";

interface Props {
  kind: RangeKind;
  anchor: string;
  apps: AppStat[];
  hasBuckets: boolean;
  dataToken: object;
  appId: string | null;
  preview: string | null;
  onPreview: (id: string | null) => void;
}

const PERIODS = {
  day: { get prior() { return tr("昨天"); }, get previous() { return tr("前一天"); }, threshold: 20 },
  week: { get prior() { return tr("上周"); }, get previous() { return tr("前一周"); }, threshold: 120 },
  month: { get prior() { return tr("上月"); }, get previous() { return tr("前一个月"); }, threshold: 600 },
};

function useBreakdown(kind: RangeKind, anchor: string, hasBuckets: boolean, dataToken: object, apps: AppStat[]) {
  const categories = useCategories();
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  const [result, setResult] = useState<{ range: TimeRange; shares: CategoryShare[] | null }>();
  const [attempt, setAttempt] = useState(0);
  const [byApp, setByApp] = useState(new Map<string, string>());

  // 排行和占比始终覆盖所有应用。切换周期时不显示上一个周期的查询结果。
  useEffect(() => {
    if (!hasBuckets) return;
    let cancelled = false;
    async function read() {
      try {
        if (!categories) {
          await loadCategories();
          if (getCategories()) return; // 快照发布会触发本 effect 重新读取。
          throw new Error(tr("无法读取分类表"));
        }
        const rows = await getCategoryBreakdown(range.start_ms, range.end_ms);
        if (cancelled) return;
        const shares = rows.filter((row) => row.duration_ms > 0)
          .sort((a, b) => b.duration_ms - a.duration_ms || a.category.localeCompare(b.category));
        setResult({ range, shares });
      } catch (error) {
        if (cancelled) return;
        console.error(tr("读取分类占比失败"), error);
        setResult({ range, shares: null });
      }
    }
    void read();
    return () => { cancelled = true; };
  }, [range, hasBuckets, dataToken, categories, attempt]);

  // 归属只用于色点和联动。整表查询不跟随每次数据轮询，仅榜单成员或分类快照变动时刷新。
  const ids = apps.slice(0, 6).map((a) => a.app_bundle_id).sort().join("\n");
  useEffect(() => {
    if (!ids || !categories) return;
    let cancelled = false;
    const live = new Set(categories.filter((c) => !c.is_archived).map((c) => c.id));
    listClassifiedApps()
      .then((rows) => {
        if (cancelled) return;
        // 与后端统计保持一致，已归档和未归类应用计入「其他」。
        const next = new Map<string, string>();
        for (const { app_id, category } of rows) {
          next.set(app_id, category && live.has(category) ? category : ID_OTHER);
        }
        setByApp(next);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error(tr("读取排行应用分类失败"), error);
        setByApp(new Map());
      });
    return () => { cancelled = true; };
  }, [categories, ids]);

  return {
    byApp,
    shares: !hasBuckets ? [] : result?.range === range ? result.shares : undefined,
    retry: () => {
      setResult(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

function OverviewBreakdown({ kind, anchor, apps, hasBuckets, dataToken, appId, preview, onPreview }: Props) {
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();
  const current = normalizeAnchor(kind, today) === anchor;
  const period = PERIODS[kind];
  const previous = useRangeSummary(kind, shiftAnchor(kind, anchor, -1));
  const minutes = useMemo(() => new Map(
    previous.summary.apps.map((a) => [a.app_bundle_id, Math.round(a.foreground_ms / 60_000)]),
  ), [previous.summary]);
  const { shares, byApp, retry } = useBreakdown(kind, anchor, hasBuckets, dataToken, apps);
  const [highlight, setHighlight] = useState<string | null>(null);
  // 标签移除或换位时可能收不到 mouseleave，单纯刷新时长则保留当前悬停。
  const categoryOrder = shares?.map((row) => row.category).join("\n");
  useEffect(() => {
    setHighlight(null);
  }, [kind, anchor, categoryOrder]);
  const max = apps[0]?.duration_ms || 1;
  const total = shares?.reduce((sum, row) => sum + row.duration_ms, 0) ?? 0;
  const linkedCategory = highlight ?? (preview ? byApp.get(preview) ?? null : null);
  const comparison = current ? period.prior : period.previous;

  return (
    <>
      <section className="ov-panel ov-apps">
        <div className="ov-breakdown-head">
          <h2>{tr("应用排行")}</h2>
          <span>{tr("按前台时长")}{appId && tr(" · 全部应用")}</span>
          {apps.length > 0 && (previous.error ? (
            <button type="button" className="ov-breakdown-retry" onClick={previous.refetch}>{tr("重新加载环比")}</button>
          ) : <span className="ov-breakdown-meta">{tr("较{0}", comparison)}</span>)}
        </div>
        {!apps.length && <p className="ov-breakdown-empty">{tr("这段时间还没有应用记录")}</p>}
        <div className="ov-apps__list">
          {apps.slice(0, 6).map((app, index) => {
            const id = app.app_bundle_id;
            const name = app.app_name || id;
            const category = byApp.get(id);
            const dim = highlight && category ? category !== highlight : appId !== null && appId !== id;
            const duration = formatDurationCompact(app.duration_ms);
            return (
              <div
                key={id}
                className={`ov-apps__row${dim ? " is-dim" : ""}${appId === id ? " is-selected" : ""}`}
                onMouseEnter={() => onPreview(id)}
                onMouseLeave={() => onPreview(null)}
                onFocus={() => onPreview(id)}
                onBlur={() => onPreview(null)}
              >
                <button
                  type="button"
                  className="ov-apps__main drillable"
                  aria-description={tr("{0}活跃强度 {1}，查看时间线", category ? tr("{0}，", labelOf(category)) : "", formatIntensity(app.intensity))}
                  onClick={() => {
                    actions.navigate({ page: "timeline", appId: id, focusHour: null });
                    toast.show({ message: tr("已筛选 {0}", name), undoLabel: tr("返回") });
                  }}
                >
                  <Tooltip content={tr("{0}{1} · 查看时间线", name, category ? ` · ${labelOf(category)}` : "")}>
                    <span className="ov-apps__identity">
                      <span aria-hidden><AppIcon bundleId={id} appName={name} size={21} /></span>
                      <span className="ov-apps__name">{name}</span>
                    </span>
                  </Tooltip>
                  <Tooltip content={tr("前台 {0} · 活跃强度 {1}", duration, formatIntensity(app.intensity))}>
                    <span className="ov-apps__track">
                      <span style={{ transform: `scaleX(${app.duration_ms / max})`, background: app.intensity ? intensityVar(app.intensity) : "var(--neutral-4)", animationDelay: `${index * 45}ms` }} />
                    </span>
                  </Tooltip>
                  <span className="ov-apps__time">{duration}</span>
                  {previous.loading || previous.error ? (
                    <span className="ov-apps__pending">{previous.loading ? "…" : "—"}</span>
                  ) : (
                    <DeltaBadge
                      current={Math.round(app.duration_ms / 60_000)}
                      previous={minutes.get(id) ?? 0}
                      baseThreshold={period.threshold}
                      vsLabel=""
                    />
                  )}
                </button>
                <div className="ov-apps__picker">
                  {category && <span aria-hidden style={{ background: fillOf(category) }} />}
                  <CategoryPicker appId={id} appName={name} />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="ov-panel ov-cats">
        <div className="ov-breakdown-head">
          <h2>{tr("分类占比")}</h2>
          <span>{tr("按活跃时长")}{appId && tr(" · 全部应用")}</span>
          {shares && shares.length > 0 && <span className="ov-breakdown-meta">{tr("{0} 个分类", shares.length)}</span>}
        </div>
        {shares === undefined ? (
          <p className="ov-breakdown-empty" role="status">{tr("加载中…")}</p>
        ) : shares === null ? (
          <p className="ov-breakdown-empty" role="status">
            {tr("分类占比加载失败")}
            <button type="button" className="ov-breakdown-retry" onClick={retry}>{tr("重试")}</button>
          </p>
        ) : shares.length ? (
          <CategoryChart shares={shares} total={total} highlight={linkedCategory} onHighlight={setHighlight} />
        ) : <p className="ov-breakdown-empty">{tr("这段时间还没有活跃输入")}</p>}
      </section>
    </>
  );
}

// 移动分时图游标时，排行和环图不需要跟随重绘。
export default memo(OverviewBreakdown);

function CategoryChart({ shares, total, highlight, onHighlight }: {
  shares: CategoryShare[];
  total: number;
  highlight: string | null;
  onHighlight: (category: string | null) => void;
}) {
  const actions = useContextActions();
  let offset = 0;
  const items = shares.map(({ category, duration_ms }) => {
    const name = labelOf(category);
    const duration = formatDurationCompact(duration_ms);
    const fraction = duration_ms / total * 100;
    const pct = formatSharePct(fraction);
    // 小扇区按比例缩小间隙，避免吞掉不足 1% 的分类。
    const gap = shares.length === 1 ? 0 : Math.min(.72, fraction * .22);
    const start = offset + gap / 2;
    offset += fraction;
    return {
      id: category, name, duration, ms: duration_ms, pct, start, length: fraction - gap,
      color: fillOf(category), title: `${name} · ${duration} · ${pct}`,
    };
  });
  const active = items.find((item) => item.id === highlight);
  function manage(id: string) {
    actions.navigate({ page: "settings", settingsSub: "categories", focusCategory: id });
  }

  return (
    <div className="ov-cats__chart">
      <div className="ov-cats__ring" aria-hidden>
        <svg viewBox="0 0 120 120" onMouseLeave={() => onHighlight(null)}>
          <g transform="rotate(-90 60 60)" fill="none" strokeWidth="14">
            {items.map((item) => (
              <circle
                key={item.id}
                cx="60" cy="60" r="49" pathLength="100"
                stroke={item.color}
                strokeDasharray={`${item.length} 100`}
                strokeDashoffset={-item.start}
                data-highlight={active && active === item}
                onMouseEnter={() => onHighlight(item.id)}
                onMouseLeave={() => onHighlight(null)}
                onClick={() => manage(item.id)}
              />
            ))}
          </g>
        </svg>
        <div className="ov-cats__center" key={active?.id ?? ""}>
          <span>{active?.name ?? tr("活跃时长")}</span>
          <strong><Duration ms={active?.ms ?? total} /></strong>
          {active && <span>{active.pct}</span>}
        </div>
      </div>
      <div className="ov-cats__legend scroll-area">
        {items.map((item) => (
          <Tooltip key={item.id} content={tr("{0} · 管理分类", item.title)}>
            <button
              type="button"
              className="ov-cats__item"
              data-highlight={active && active === item}
              aria-label={tr("管理分类 {0}", item.title)}
              onClick={() => manage(item.id)}
              onMouseEnter={() => onHighlight(item.id)}
              onMouseLeave={() => onHighlight(null)}
              onFocus={() => onHighlight(item.id)}
              onBlur={() => onHighlight(null)}
            >
              <span className="ov-cats__dot" style={{ background: item.color }} />
              <span className="ov-cats__name">{item.name}</span>
              <span className="ov-cats__duration">{item.duration}</span>
              <b>{item.pct}</b>
            </button>
          </Tooltip>
        ))}
        {items.length === 1 && items[0].id === ID_OTHER && (
          <p className="ov-cats__hint">{tr("未分类和已归档的应用都计入「其他」。")}</p>
        )}
      </div>
    </div>
  );
}
