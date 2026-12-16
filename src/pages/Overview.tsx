import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Layers3, RefreshCw, X } from "lucide-react";
import { useTodayNotice } from "../ai/notice";
import { aggregateByApp, type AppStat } from "../analytics";
import { AnnualEntry } from "../annual/AnnualEntry";
import PageShell from "../components/PageShell";
import OverviewBreakdown from "../components/overview/OverviewBreakdown";
import { CatNote, Foreground, InputMetrics, summarize } from "../components/overview/OverviewMetrics";
import OverviewRhythm from "../components/overview/OverviewRhythm";
import { parseAnchor } from "../data/ranges";
import type { RawBucket } from "../data/types";
import { useRangeData } from "../data/useRangeData";
import { adaptKind, useContextActions, useContextState, useToday, type RangeKind } from "../store/context";
import { anchorLabel } from "../utils/format";

function CollectionStatus() {
  const [paused, setPaused] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    invoke<{ collection_paused: boolean }>("get_settings")
      .then((settings) => { if (!cancelled) setPaused(settings.collection_paused); })
      .catch((error) => console.error("读取采集状态失败", error));
    return () => { cancelled = true; };
  }, []);
  if (paused == null) return null;
  return (
    <span className="ov-status" data-paused={paused}>
      <span aria-hidden />{paused ? "已暂停采集" : "采集中"}
    </span>
  );
}

function periodText(kind: RangeKind, anchor: string, today: string) {
  const label = anchorLabel(kind, anchor, today);
  if (kind !== "day") return label;
  const d = parseAnchor(anchor);
  const prefix = label === "今天" || label === "昨天" ? `${label} · ${d.getMonth() + 1}月${d.getDate()}日` : label;
  return `${prefix} 周${"日一二三四五六"[d.getDay()]}`;
}

// 仅按数据快照建立前六名的活动索引，划过长达一个月的排行时无需逐次扫描所有桶。
function activityIndex(kind: RangeKind, apps: AppStat[], buckets: RawBucket[]) {
  const index = new Map(apps.slice(0, 6).map((app) => [app.app_bundle_id, new Set<number>()]));
  for (const b of buckets) {
    const slots = index.get(b.app_bundle_id);
    if (!slots || !b.duration_ms) continue;
    const date = new Date(b.bucket_start);
    slots.add(kind === "day" ? date.getHours() : date.setHours(0, 0, 0, 0));
  }
  return index;
}

export default function Overview() {
  const state = useContextState();
  const { appId } = state;
  const actions = useContextActions();
  const today = useToday();
  const { kind, anchor, note } = adaptKind("overview", state, today);
  const { buckets: allBuckets, loading, error, refetch } = useRangeData(kind, anchor, null);
  const apps = useMemo(() => aggregateByApp(allBuckets), [allBuckets]);
  const buckets = useMemo(
    () => appId ? allBuckets.filter((b) => b.app_bundle_id === appId) : allBuckets,
    [allBuckets, appId],
  );
  const stats = useMemo(() => summarize(kind, buckets), [kind, buckets]);
  const activity = useMemo(() => activityIndex(kind, apps, allBuckets), [kind, apps, allBuckets]);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => { setPreview(null); }, [kind, anchor, appId]);
  const appName = appId ? apps.find((app) => app.app_bundle_id === appId)?.app_name || appId : undefined;
  const period = anchorLabel(kind, anchor, today);
  const notice = useTodayNotice(kind === "day" && anchor === today);
  const showData = allBuckets.length > 0 || (!error && !loading);

  return (
    <PageShell
      className="overview"
      header={
        <div className="ov-header">
          <h1>概览</h1>
          <span className="ov-date">
            {periodText(kind, anchor, today)}
            {showData && ` · ${stats.days} 天有记录`}
          </span>
          {note && <span>{note}</span>}
          {appName && (
            <button
              type="button"
              className="ov-filter"
              title={appName}
              aria-label={`清除 ${appName} 筛选`}
              onClick={() => actions.setApp(null)}
            >
              <span>{appName}</span><X size={12} aria-hidden />
            </button>
          )}
          <div className="ov-meta">
            <CollectionStatus />
            {showData && <span><Layers3 size={14} aria-hidden />共 {apps.length} 个应用</span>}
          </div>
        </div>
      }
    >
      <AnnualEntry variant="invitation" />
      {notice && <p className="ov-notice"><strong>留意</strong>{notice}</p>}
      {loading && !showData && <div className="ov-loading" role="status">正在读取活动记录…</div>}
      {error && (
        <div className="ov-error" role="alert">
          {showData ? "刷新失败，正在显示上次的记录" : "暂时无法读取活动记录"}
          <button type="button" onClick={refetch}><RefreshCw size={14} />重试</button>
        </div>
      )}
      {showData && (
        <div className="ov-grid">
          <section className="ov-panel ov-hero" aria-label="前台时长与活动节奏">
            <Foreground stats={stats} kind={kind} />
            <OverviewRhythm
              kind={kind}
              anchor={anchor}
              buckets={buckets}
              highlight={preview && (!appId || appId === preview) ? activity.get(preview) ?? null : null}
            />
          </section>
          <CatNote kind={kind} period={period} stats={stats} appName={appName} topApp={apps[0]} />
          <InputMetrics kind={kind} anchor={anchor} appId={appId} stats={stats} />
          <OverviewBreakdown
            kind={kind}
            anchor={anchor}
            apps={apps}
            allBuckets={allBuckets}
            appId={appId}
            onPreview={setPreview}
          />
        </div>
      )}
    </PageShell>
  );
}
