import { useEffect, useMemo, useState } from "react";
import { getCategoryBreakdown, listClassifiedApps } from "../../ai/client";
import type { CategoryShare } from "../../ai/types";
import { aggregateByApp, intensityVar, type AppStat } from "../../analytics";
import { ID_OTHER } from "../../categories/constants";
import { fillOf, getCategories, labelOf, loadCategories, useCategories } from "../../categories/store";
import { toMs } from "../../data/ranges";
import type { RawBucket, TimeRange } from "../../data/types";
import { useRangeData } from "../../data/useRangeData";
import { normalizeAnchor, shiftAnchor, useContextActions, useToday, type RangeKind } from "../../store/context";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import AppIcon from "../AppIcon";
import DeltaBadge from "../DeltaBadge";
import CategoryPicker from "../shared/CategoryPicker";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";
import "./OverviewBreakdown.css";

interface Props {
  kind: RangeKind;
  anchor: string;
  apps: AppStat[];
  allBuckets: RawBucket[];
  appId: string | null;
  onPreview: (id: string | null) => void;
}

const PERIODS = {
  day: { title: "今日", prior: "昨天", previous: "前一天", threshold: 20 },
  week: { title: "本周", prior: "上周", previous: "前一周", threshold: 120 },
  month: { title: "本月", prior: "上月", previous: "前一个月", threshold: 600 },
};

function useBreakdown(kind: RangeKind, anchor: string, allBuckets: RawBucket[], apps: AppStat[]) {
  const categories = useCategories();
  const range = useMemo(() => toMs(kind, anchor), [kind, anchor]);
  const [result, setResult] = useState<{ range: TimeRange; shares: CategoryShare[] | null }>();
  const [attempt, setAttempt] = useState(0);
  const [byApp, setByApp] = useState(new Map<string, string>());

  // 排行和占比始终覆盖所有应用。切换周期时不显示上一个周期的查询结果。
  useEffect(() => {
    if (!allBuckets.length) return;
    let cancelled = false;
    async function read() {
      try {
        if (!categories) {
          await loadCategories();
          if (getCategories()) return; // 快照发布会触发本 effect 重新读取。
          throw new Error("无法读取分类表");
        }
        const rows = await getCategoryBreakdown(range.start_ms, range.end_ms);
        if (cancelled) return;
        const shares = rows.filter((row) => row.duration_ms > 0)
          .sort((a, b) => b.duration_ms - a.duration_ms || a.category.localeCompare(b.category));
        setResult({ range, shares });
      } catch (error) {
        if (cancelled) return;
        console.error("读取分类占比失败", error);
        setResult({ range, shares: null });
      }
    }
    void read();
    return () => { cancelled = true; };
  }, [range, allBuckets, categories, attempt]);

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
        console.error("读取排行应用分类失败", error);
        setByApp(new Map());
      });
    return () => { cancelled = true; };
  }, [categories, ids]);

  return {
    byApp,
    shares: !allBuckets.length ? [] : result?.range === range ? result.shares : undefined,
    retry: () => {
      setResult(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

export default function OverviewBreakdown({ kind, anchor, apps, allBuckets, appId, onPreview }: Props) {
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();
  const current = normalizeAnchor(kind, today) === anchor;
  const period = PERIODS[kind];
  const previous = useRangeData(kind, shiftAnchor(kind, anchor, -1), null);
  const minutes = useMemo(() => new Map(
    aggregateByApp(previous.buckets).map((a) => [a.app_bundle_id, Math.round(a.duration_ms / 60_000)]),
  ), [previous.buckets]);
  const { shares, byApp, retry } = useBreakdown(kind, anchor, allBuckets, apps);
  const [highlight, setHighlight] = useState<string | null>(null);
  // 标签移除或换位时可能收不到 mouseleave，单纯刷新时长则保留当前悬停。
  const categoryOrder = shares?.map((row) => row.category).join("\n");
  useEffect(() => {
    setHighlight(null);
  }, [kind, anchor, categoryOrder]);
  const max = apps[0]?.duration_ms || 1;
  const total = shares?.reduce((sum, row) => sum + row.duration_ms, 0) ?? 0;
  const comparison = current ? period.prior : period.previous;

  return (
    <>
      <section className="ov-panel ov-apps">
        <div className="ov-breakdown-head">
          <h2>App 排行</h2>
          <span>按前台时长{appId ? " · 全部应用" : byApp.size > 0 && apps.length > 0 && " · 点击色点改分类"}</span>
          {apps.length > 0 && (previous.error ? (
            <button type="button" className="ov-breakdown-retry" onClick={previous.refetch}>重新加载环比</button>
          ) : <span className="ov-breakdown-meta">较{comparison}</span>)}
        </div>
        {!apps.length && <p className="ov-breakdown-empty">这段时间还没有应用记录</p>}
        <div className="ov-apps__list">
          {apps.slice(0, 6).map((app) => {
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
                  aria-description={`${category ? `${labelOf(category)}，` : ""}活跃强度 ${app.intensity}，查看时间线`}
                  onClick={() => {
                    actions.navigate({ page: "timeline", appId: id, focusHour: null });
                    toast.show({ message: `已筛选 ${name}`, undoLabel: "返回" });
                  }}
                >
                  <Tooltip content={`${name}${category ? ` · ${labelOf(category)}` : ""} · 查看时间线`}>
                    <span className="ov-apps__identity">
                      <span aria-hidden><AppIcon bundleId={id} appName={name} size={20} /></span>
                      <span className="ov-apps__name">{name}</span>
                    </span>
                  </Tooltip>
                  <Tooltip content={`前台 ${duration} · 活跃强度 ${app.intensity}`}>
                    <span className="ov-apps__track">
                      <span style={{ width: `${app.duration_ms / max * 100}%`, background: intensityVar(app.intensity) }} />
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
          <h2>{current ? period.title : ""}分类占比</h2>
          <span>按活跃时长{appId && " · 全部应用"}</span>
          {total > 0 && <span className="ov-breakdown-meta">合计 {formatDurationCompact(total)}</span>}
        </div>
        {shares === undefined ? (
          <p className="ov-breakdown-empty" role="status">加载中…</p>
        ) : shares === null ? (
          <p className="ov-breakdown-empty" role="status">
            分类占比加载失败
            <button type="button" className="ov-breakdown-retry" onClick={retry}>重试</button>
          </p>
        ) : shares.length ? (
          <CategoryChart shares={shares} total={total} highlight={highlight} onHighlight={setHighlight} />
        ) : <p className="ov-breakdown-empty">这段时间还没有活跃输入</p>}
      </section>
    </>
  );
}

function CategoryChart({ shares, total, highlight, onHighlight }: {
  shares: CategoryShare[];
  total: number;
  highlight: string | null;
  onHighlight: (category: string | null) => void;
}) {
  const actions = useContextActions();
  const items = shares.map(({ category, duration_ms }) => {
    const name = labelOf(category);
    const duration = formatDurationCompact(duration_ms);
    const pct = formatSharePct(duration_ms / total * 100);
    return {
      id: category, name, duration, pct, ms: duration_ms, color: fillOf(category),
      title: `${name} · ${duration} · ${pct}`,
    };
  });
  const [first, ...rest] = items;

  function categoryButton(item: typeof first) {
    return {
      onClick: () => actions.navigate({ page: "settings", settingsSub: "categories", focusCategory: item.id }),
      onMouseEnter: () => onHighlight(item.id),
      onMouseLeave: () => onHighlight(null),
      onFocus: () => onHighlight(item.id),
      onBlur: () => onHighlight(null),
      "aria-label": `管理分类 ${item.title}`,
    };
  }

  return (
    <>
      <div className="ov-cats__bar" aria-hidden>
        {items.map((item) => (
          <Tooltip key={item.id} content={item.title}>
            <span
              className={highlight && highlight !== item.id ? "is-dim" : ""}
              style={{ flexGrow: item.ms, background: item.color }}
              onMouseEnter={() => onHighlight(item.id)}
              onMouseLeave={() => onHighlight(null)}
            />
          </Tooltip>
        ))}
      </div>
      <Tooltip content={`${first.title} · 管理分类`}>
        <button type="button" className="ov-cats__lead" {...categoryButton(first)}>
          <strong>{first.pct}</strong>
          <span className="ov-cats__dot" style={{ background: first.color }} />
          <b>{first.name}</b>
          <span>{first.duration}</span>
        </button>
      </Tooltip>
      {rest.length > 0 ? (
        <>
          <p className="ov-cats__rest">其余 {rest.length} 类合计 {formatDurationCompact(total - first.ms)}</p>
          <div className="ov-cats__chips">
            {rest.map((item) => (
              <Tooltip key={item.id} content={`${item.title} · 管理分类`}>
                <button type="button" className="ov-cats__chip" {...categoryButton(item)}>
                  <span className="ov-cats__dot" style={{ background: item.color }} />
                  <span className="ov-cats__name">{item.name}</span>
                  <b>{item.pct}</b>
                </button>
              </Tooltip>
            ))}
          </div>
        </>
      ) : first.id === ID_OTHER && <p className="ov-cats__rest">未分类和已归档的应用都计入「其他」。</p>}
    </>
  );
}
