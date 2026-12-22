import { tr } from "../i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { type AppStat } from "../analytics";
import PageShell from "../components/PageShell";
import { useToast } from "../components/shared/Toast";
import Tooltip from "../components/shared/Tooltip";
import AppRanking from "../components/insights/AppRanking";
import CatObservatory from "../components/insights/CatObservatory";
import DailyTrend from "../components/insights/DailyTrend";
import RatioStrip from "../components/insights/RatioStrip";
import RhythmMap from "../components/insights/RhythmMap";
import { appDaysFromSummary, dateText, hourText, useRatioHistory, useRhythm, weekdayOf } from "../components/insights/patternData";
import { appsFromSummary, summarizeFromSummary, type Slot } from "../components/overview/overviewData";
import { formatAnchor, parseAnchor } from "../data/ranges";
import { useRangeSummary } from "../data/useRangeSummary";
import { adaptKind, normalizeAnchor, shiftAnchor, useContextActions, useContextState, useToday } from "../store/context";
import { anchorLabel } from "../utils/format";

export default function Insights() {
  const state = useContextState();
  const { appId } = state;
  const today = useToday();
  const actions = useContextActions();
  const toast = useToast();
  const { kind, anchor, note } = adaptKind("patterns", state, today);
  const monthly = kind === "month";
  const current = anchor === normalizeAnchor(kind, today);
  const prior = monthly ? (current ? tr("上月") : tr("前一个月")) : (current ? tr("上周") : tr("前一周"));
  const threshold = monthly ? 600 : 120;
  const [compare, setCompare] = useState(true);
  const [duration, setDuration] = useState(false);
  const [weekday, setWeekday] = useState<number | null>(null);
  const [day, setDay] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    setWeekday(null);
    setDay(null);
    setPreview(null);
  }, [kind, anchor, appId]);

  // 日视图进入本页时仅按周展示。下钻要带上眼前的周期，返回时仍由全局历史恢复。
  const rangeKind = monthly ? "month" : "week";
  const { summary, loading, error, refetch } = useRangeSummary(rangeKind, anchor);
  const { data: rhythm, retry } = useRhythm(rangeKind, anchor);
  const history = useRatioHistory(today);
  const previousAnchor = shiftAnchor(rangeKind, anchor, -1);
  const previous = useRangeSummary(rangeKind, previousAnchor, { enabled: compare });
  const comparison = compare && !previous.loading && !previous.error ? prior : "";

  // 热图和应用排行覆盖所有应用。主数字、逐日趋势与键鼠比跟随应用筛选。
  const apps = useMemo(() => appsFromSummary(summary), [summary]);
  const appName = appId && (apps.find((a) => a.app_bundle_id === appId)?.app_name || appId);
  const stats = useMemo(
    () => summarizeFromSummary(rangeKind, anchor, summary, appId, today),
    [rangeKind, anchor, summary, appId, today],
  );
  const ratio = stats.keys ? stats.clicks / stats.keys : null;
  const distribution = useMemo(() => appDaysFromSummary(summary, stats.slots), [summary, stats.slots]);
  const night = useMemo(() => ({ ms: summary.night_ms, latest: summary.night_latest_ms }), [summary]);
  const global = useMemo(() => ({ days: summary.days.length, totalMs: summary.foreground_ms }), [summary]);

  const previousApps = useMemo(
    () => new Map(previous.summary.apps.map((app) => [app.app_bundle_id, app.foreground_ms])),
    [previous.summary],
  );
  const baseline = useMemo(() => {
    const start = parseAnchor(previousAnchor);
    const days = new Map<number, number>();
    let total: number;
    if (appId === null) {
      for (const d of previous.summary.days) {
        days.set(parseAnchor(d.day).getTime(), d.foreground_ms);
      }
      total = previous.summary.foreground_ms;
    } else {
      for (const r of previous.summary.day_apps) {
        if (r.app_bundle_id === appId) {
          days.set(parseAnchor(r.day).getTime(), r.foreground_ms);
        }
      }
      total = previous.summary.apps.find((a) => a.app_bundle_id === appId)?.foreground_ms ?? 0;
    }
    // 周按星期、月按日号对齐；上月不存在的日号留空。
    const series = stats.slots.map((_, i) =>
      days.get(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i).getTime()) ?? 0);
    return { series, total };
  }, [appId, previous.summary, previousAnchor, stats.slots]);

  const openHour = useCallback((ms: number) => {
    const date = new Date(ms);
    actions.navigate({ page: "timeline", kind: "day", anchor: formatAnchor(date), focusHour: date.getHours(), appId: null });
    toast.show({ message: tr("已定位到 {0} {1}", dateText(ms), hourText(date.getHours())), undoLabel: tr("返回") });
  }, [actions, toast]);
  function openDay(slot: Slot) {
    actions.navigate({ page: "overview", kind: "day", anchor: formatAnchor(new Date(slot.key)) });
    toast.show({ message: tr("已切换到 {0}", slot.label), undoLabel: tr("返回") });
  }
  const openApp = useCallback((app: AppStat) => {
    actions.navigate({ page: "overview", kind, anchor, appId: app.app_bundle_id });
    toast.show({ message: tr("已筛选 {0}", app.app_name || app.app_bundle_id), undoLabel: tr("返回") });
  }, [actions, toast, kind, anchor]);
  const openInput = useCallback(() => {
    actions.navigate({ page: "input", kind, anchor, selectedKey: null });
    toast.show({ message: tr("已跳转到输入页"), undoLabel: tr("返回") });
  }, [actions, toast, kind, anchor]);

  const ready = summary.bucket_count > 0 || (!loading && !error);
  const periodKey = `${kind}|${anchor}`;
  return (
    <PageShell className="ins-page" header={
      <div className="ins-header">
        <h1>{tr("使用规律")}</h1>
        <Tooltip content={note}>
          <span>{anchorLabel(kind, anchor, today)}{ready && tr(" · {0} 天有记录", stats.days)}</span>
        </Tooltip>
        {appName && (
          <button type="button" className="ins-filter" aria-label={tr("清除 {0} 筛选", appName)} onClick={() => actions.setApp(null)}>
            <span>{appName}</span><X size={13} />
          </button>
        )}
        {compare && previous.error ? (
          <button type="button" className="ins-compare" onClick={previous.refetch}><RefreshCw size={13} />{tr("重试环比")}</button>
        ) : (
          <Tooltip content={tr("对比{0}完整周期的每日时长和应用用量", prior)}>
            <button type="button" role="switch" className="ins-compare" aria-checked={compare}
              onClick={() => setCompare(!compare)}>{tr("对比{0}", prior)}<i aria-hidden /></button>
          </Tooltip>
        )}
      </div>
    }>
      {error && (
        <div className="ins-panel ins-message" role="alert">
          {summary.bucket_count > 0 ? tr("刷新失败，正在显示上次的记录") : tr("暂时无法读取活动记录")}
          <button type="button" onClick={refetch}><RefreshCw size={14} />{tr("重试")}</button>
        </div>
      )}
      {loading && !ready && (
        <div className="ins-layout ins-loading" role="status" aria-label={tr("正在读取使用规律")}>
          <div /><div /><div /><div />
        </div>
      )}
      {ready && (
        <div className="ins-layout" key={periodKey}>
          <RhythmMap rhythm={rhythm} retry={retry} filtered={!!appId} monthly={monthly}
            duration={duration} onMode={setDuration}
            futureFrom={monthly ? -1 : stats.slots.findIndex((slot) => slot.future)}
            weekday={day != null && stats.slots[day] ? weekdayOf(stats.slots[day].key) : null}
            onWeekday={setWeekday} onOpen={openHour} />
          <CatObservatory key={appId} {...global} top={apps[0]} night={night}
            peak={rhythm?.peak} ratio={ratio} filtered={!!appId}
            onApp={openApp} onInput={openInput} onHour={openHour} />
          <DailyTrend stats={stats} compare={prior} threshold={threshold}
            previous={comparison ? baseline.series : undefined} priorMs={baseline.total}
            weekday={weekday} cursor={day} preview={preview && !appId ? distribution.get(preview) : undefined}
            onCursor={setDay} onOpen={openDay}>
            <RatioStrip history={history} appId={appId} ratio={ratio} onOpen={openInput} />
          </DailyTrend>
          <AppRanking apps={apps} appId={appId} compare={comparison}
            threshold={threshold} previous={previousApps} distribution={distribution}
            day={day} onPreview={setPreview} onOpen={openApp} />
        </div>
      )}
    </PageShell>
  );
}
