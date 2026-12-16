import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, X } from "lucide-react";
import { useTodayNotice } from "../ai/notice";
import { aggregateByApp, type AppStat } from "../analytics";
import { AnnualEntry } from "../annual/AnnualEntry";
import PageShell from "../components/PageShell";
import OverviewBreakdown from "../components/overview/OverviewBreakdown";
import { Foreground, InputMetrics } from "../components/overview/OverviewMetrics";
import CatNote from "../components/overview/CatNote";
import { slotKey, summarize, type Slot } from "../components/overview/overviewData";
import OverviewRhythm from "../components/overview/OverviewRhythm";
import { useToast } from "../components/shared/Toast";
import { formatAnchor, parseAnchor } from "../data/ranges";
import type { RawBucket } from "../data/types";
import { useRangeData } from "../data/useRangeData";
import { adaptKind, useContextActions, useContextState, useToday, type RangeKind } from "../store/context";
import { anchorLabel, formatDurationCompact } from "../utils/format";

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
  const date = label === "今天" || label === "昨天" ? `${d.getMonth() + 1}月${d.getDate()}日` : label;
  return `${date} 周${"日一二三四五六"[d.getDay()]}`;
}

// 仅按数据快照建立前六名的活动索引，划过长达一个月的排行时无需逐次扫描所有桶。
function activityIndex(kind: RangeKind, apps: AppStat[], buckets: RawBucket[]) {
  const index = new Map(apps.slice(0, 6).map((app) => [app.app_bundle_id, new Set<number>()]));
  for (const b of buckets) {
    const slots = index.get(b.app_bundle_id);
    if (!slots || !b.duration_ms) continue;
    slots.add(slotKey(kind, b.bucket_start));
  }
  return index;
}

export default function Overview() {
  const state = useContextState();
  const { appId } = state;
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();
  const { kind, anchor, note } = adaptKind("overview", state, today);
  const { buckets: allBuckets, loading, error, refetch } = useRangeData(kind, anchor, null);
  const apps = useMemo(() => aggregateByApp(allBuckets), [allBuckets]);
  const buckets = useMemo(
    () => appId ? allBuckets.filter((b) => b.app_bundle_id === appId) : allBuckets,
    [allBuckets, appId],
  );
  const hour = kind === "day" && today === anchor ? new Date().getHours() : -1;
  const stats = useMemo(
    () => summarize(kind, anchor, buckets, today, hour),
    [kind, anchor, buckets, today, hour],
  );
  const activity = useMemo(() => activityIndex(kind, apps, allBuckets), [kind, apps, allBuckets]);
  const [preview, setPreview] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    setPreview(null);
    setCursor(null);
  }, [kind, anchor, appId]);
  const highlight = preview && (!appId || appId === preview) ? activity.get(preview) ?? null : null;
  const appName = appId ? apps.find((app) => app.app_bundle_id === appId)?.app_name || appId : undefined;
  const notice = useTodayNotice(kind === "day" && anchor === today);
  const showData = allBuckets.length > 0 || (!error && !loading);

  function drillInto({ key, label }: Slot) {
    if (kind === "day") {
      actions.navigate({ page: "timeline", focusHour: key });
      toast.show({ message: `已跳转到 ${label} 的时间线`, undoLabel: "返回" });
    } else {
      actions.navigate({ kind: "day", anchor: formatAnchor(new Date(key)) });
      toast.show({ message: `已切换到 ${label}`, undoLabel: "返回" });
    }
  }

  return (
    <PageShell
      className="overview"
      header={
        <div className="ov-header">
          <h1>{kind === "day" && anchor === today ? "今日概览" : "活动概览"}</h1>
          <span className="ov-date">
            {periodText(kind, anchor, today)}
            {showData && kind !== "day" && ` · ${stats.days} 天有记录`}
            {showData && kind !== "day" && stats.days > 0 && ` · 日均 ${formatDurationCompact(stats.dailyMs)}`}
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
            {showData && <span>{apps.length} 个应用</span>}
            <CollectionStatus />
          </div>
        </div>
      }
    >
      <AnnualEntry variant="invitation" />
      {notice && <p className="ov-notice"><strong>留意</strong>{notice}</p>}
      {loading && !showData && (
        <div className="ov-grid ov-loading" role="status" aria-label="正在读取活动记录">
          <div /><div /><div className="ov-inputs" /><div /><div />
        </div>
      )}
      {error && (
        <div className="ov-error" role="alert">
          {showData ? "刷新失败，正在显示上次的记录" : "暂时无法读取活动记录"}
          <button type="button" onClick={refetch}><RefreshCw size={14} />重试</button>
        </div>
      )}
      {showData && (
        <div className="ov-grid">
          <section className="ov-panel ov-hero" aria-label="前台时长与活动节奏">
            <Foreground stats={stats} />
            <OverviewRhythm
              kind={kind}
              anchor={anchor}
              slots={stats.slots}
              highlight={highlight}
              cursor={cursor}
              onCursor={setCursor}
              onOpen={drillInto}
            />
          </section>
          <CatNote
            key={`${anchor}|${kind}|${appId}`}
            kind={kind}
            stats={stats}
            appName={appName}
            topApp={apps[0]}
            onOpen={drillInto}
            onCursor={setCursor}
          />
          <InputMetrics kind={kind} anchor={anchor} appId={appId} stats={stats} cursor={cursor} />
          <OverviewBreakdown
            kind={kind}
            anchor={anchor}
            apps={apps}
            allBuckets={allBuckets}
            appId={appId}
            preview={preview}
            onPreview={setPreview}
          />
        </div>
      )}
    </PageShell>
  );
}
