import { tr } from "../i18n";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, X } from "lucide-react";
import { useTodayNotice } from "../ai/notice";
import { aggregateByApp, type AppStat } from "../analytics";
import { AnnualEntry } from "../annual/AnnualEntry";
import PageShell from "../components/PageShell";
import OverviewBreakdown from "../components/overview/OverviewBreakdown";
import WebsiteBreakdown, {
  useBrowserFusionAvailability,
} from "../components/overview/WebsiteBreakdown";
import { Foreground, InputMetrics } from "../components/overview/OverviewMetrics";
import CatNote from "../components/overview/CatNote";
import {
  activityIndexFromSummary, appsFromSummary, slotKey, summarize, summarizeFromSummary, type Slot,
} from "../components/overview/overviewData";
import OverviewRhythm from "../components/overview/OverviewRhythm";
import { useToast } from "../components/shared/Toast";
import {
  fetchWebsiteRangeSummary,
  subscribeBrowserDataChanged,
  type WebsiteRangeSummary,
} from "../data/browserFusion";
import { formatAnchor, toMs } from "../data/ranges";
import type { RawBucket } from "../data/types";
import { useRangeData } from "../data/useRangeData";
import { useRangeSummary } from "../data/useRangeSummary";
import { adaptKind, useContextActions, useContextState, useToday } from "../store/context";
import { periodText, formatDurationCompact } from "../utils/format";

function CollectionStatus() {
  const [paused, setPaused] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    invoke<{ collection_paused: boolean }>("get_settings")
      .then((settings) => { if (!cancelled) setPaused(settings.collection_paused); })
      .catch((error) => console.error(tr("读取采集状态失败"), error));
    return () => { cancelled = true; };
  }, []);
  if (paused == null) return null;
  return (
    <span className="ov-status" data-paused={paused}>
      <span aria-hidden />{paused ? tr("已暂停采集") : tr("采集中")}
    </span>
  );
}

// 仅按数据快照建立前六名的活动索引（日视图）。
function activityIndex(apps: AppStat[], buckets: RawBucket[]) {
  const index = new Map(apps.slice(0, 6).map((app) => [app.app_bundle_id, new Set<number>()]));
  for (const b of buckets) {
    const slots = index.get(b.app_bundle_id);
    if (!slots || !b.duration_ms) continue;
    slots.add(slotKey("day", b.bucket_start));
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
  const isDay = kind === "day";
  const raw = useRangeData(kind, anchor, null, { enabled: isDay });
  const ranged = useRangeSummary(kind, anchor, { enabled: !isDay });
  const loading = isDay ? raw.loading : ranged.loading;
  const error = isDay ? raw.error : ranged.error;
  const refetch = isDay ? raw.refetch : ranged.refetch;
  const hasBuckets = isDay ? raw.buckets.length > 0 : ranged.summary.bucket_count > 0;
  const dataToken: object = isDay ? raw.buckets : ranged.summary;
  const apps = useMemo(
    () => isDay ? aggregateByApp(raw.buckets) : appsFromSummary(ranged.summary),
    [isDay, raw.buckets, ranged.summary],
  );
  const hour = isDay && today === anchor ? new Date().getHours() : -1;
  const stats = useMemo(() => {
    if (isDay) {
      const buckets = appId ? raw.buckets.filter((b) => b.app_bundle_id === appId) : raw.buckets;
      return summarize("day", anchor, buckets, today, hour);
    }
    return summarizeFromSummary(kind, anchor, ranged.summary, appId, today);
  }, [isDay, kind, anchor, raw.buckets, ranged.summary, appId, today, hour]);
  const activity = useMemo(
    () => isDay ? activityIndex(apps, raw.buckets) : activityIndexFromSummary(apps, ranged.summary),
    [isDay, apps, raw.buckets, ranged.summary],
  );
  const [preview, setPreview] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    setPreview(null);
    setCursor(null);
  }, [kind, anchor, appId]);
  const highlight = preview && (!appId || appId === preview) ? activity.get(preview) ?? null : null;
  const appName = appId ? apps.find((app) => app.app_bundle_id === appId)?.app_name || appId : undefined;
  const notice = useTodayNotice(isDay && anchor === today);
  const showData = hasBuckets || (!error && !loading);

  const fusionAvailable = useBrowserFusionAvailability();
  const [browserRefreshTick, setBrowserRefreshTick] = useState(0);
  const [websiteState, setWebsiteState] = useState<{
    key: string;
    summary: WebsiteRangeSummary;
  } | null>(null);
  const websiteQueryKey = `${kind}|${anchor}|${appId ?? ""}`;

  useEffect(() => {
    if (!fusionAvailable) return;
    return subscribeBrowserDataChanged(() => {
      setBrowserRefreshTick((n) => n + 1);
    });
  }, [fusionAvailable]);

  useEffect(() => {
    if (!fusionAvailable) {
      setWebsiteState(null);
      return;
    }
    let cancelled = false;
    const range = toMs(kind, anchor, { liveEnd: true });
    void fetchWebsiteRangeSummary({
      startMs: range.start_ms,
      endMs: range.end_ms,
      kind,
      browserBundleId: appId,
    })
      .then((summary) => {
        if (!cancelled) {
          setWebsiteState({ key: websiteQueryKey, summary });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWebsiteState((prev) => (prev?.key === websiteQueryKey ? prev : null));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fusionAvailable, kind, anchor, appId, websiteQueryKey, dataToken, browserRefreshTick]);

  const websiteSummary =
    websiteState?.key === websiteQueryKey && websiteState.summary.attributedMs > 0
      ? websiteState.summary
      : null;

  function drillInto({ key, label }: Slot) {
    if (kind === "day") {
      actions.navigate({ page: "timeline", focusHour: key });
      toast.show({ message: tr("已跳转到 {0} 的时间线", label), undoLabel: tr("返回") });
    } else {
      actions.navigate({ kind: "day", anchor: formatAnchor(new Date(key)) });
      toast.show({ message: tr("已切换到 {0}", label), undoLabel: tr("返回") });
    }
  }

  return (
    <PageShell
      className="overview"
      header={
        <div className="ov-header" data-tour="overview-summary">
          <h1>{kind === "day" && anchor === today ? tr("今日概览") : tr("活动概览")}</h1>
          <span className="ov-date">
            {periodText(kind, anchor, today)}
            {showData && kind !== "day" && tr(" · {0} 天有记录", stats.days)}
            {showData && kind !== "day" && stats.days > 0 && tr(" · 日均 {0}", formatDurationCompact(stats.dailyMs))}
          </span>
          {note && <span>{note}</span>}
          {appName && (
            <button
              type="button"
              className="ov-filter"
              title={appName}
              aria-label={tr("清除 {0} 筛选", appName)}
              onClick={() => actions.setApp(null)}
            >
              <span>{appName}</span><X size={12} aria-hidden />
            </button>
          )}
          <div className="ov-meta">
            {showData && <span>{tr("{0} 个应用", apps.length)}</span>}
            <CollectionStatus />
          </div>
        </div>
      }
    >
      <AnnualEntry variant="invitation" />
      {notice && <p className="ov-notice"><strong>{tr("留意")}</strong>{notice}</p>}
      {loading && !showData && (
        <div className="ov-grid ov-loading" role="status" aria-label={tr("正在读取活动记录")}>
          <div /><div /><div className="ov-inputs" /><div /><div />
        </div>
      )}
      {error && (
        <div className="ov-error" role="alert">
          {showData ? tr("刷新失败，正在显示上次的记录") : tr("暂时无法读取活动记录")}
          <button type="button" onClick={refetch}><RefreshCw size={14} />{tr("重试")}</button>
        </div>
      )}
      {showData && (
        <div className="ov-grid">
          <section className="ov-panel ov-hero" aria-label={tr("前台时长与活动节奏")}>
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
            today={isDay && anchor === today && !appId ? today : undefined}
            source={dataToken}
            kind={kind}
            stats={stats}
            appName={appName}
            topApp={apps[0]}
            onOpen={drillInto}
            onCursor={setCursor}
          />
          <InputMetrics source={dataToken} kind={kind} anchor={anchor} appId={appId} stats={stats} cursor={cursor} />
          <OverviewBreakdown
            kind={kind}
            anchor={anchor}
            apps={apps}
            hasBuckets={hasBuckets}
            dataToken={dataToken}
            appId={appId}
            preview={preview}
            onPreview={setPreview}
          />
          {websiteSummary && (
            <WebsiteBreakdown summary={websiteSummary} appName={appName} />
          )}
        </div>
      )}
    </PageShell>
  );
}
