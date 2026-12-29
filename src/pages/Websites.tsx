import { tr } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Info, RefreshCw, Settings, X } from "lucide-react";
import AppIcon from "../components/AppIcon";
import DeltaBadge from "../components/DeltaBadge";
import PageShell from "../components/PageShell";
import { Duration } from "../components/overview/OverviewMetrics";
import SiteIcon from "../components/shared/SiteIcon";
import { useToast } from "../components/shared/Toast";
import Tooltip from "../components/shared/Tooltip";
import DwellRing from "../components/websites/DwellRing";
import Moments from "../components/websites/Moments";
import SiteRanking from "../components/websites/SiteRanking";
import SiteRhythm from "../components/websites/SiteRhythm";
import SleepingCat from "../components/websites/SleepingCat";
import SourcePicker from "../components/websites/SourcePicker";
import SurfCat from "../components/websites/SurfCat";
import Trail from "../components/websites/Trail";
import { buildSites, buildSlots, type LoadedView, type Prior, type Site } from "../components/websites/model";
import { useVisits, type VisitQuery } from "../components/websites/useVisits";
import {
  fetchBrowserFusionAvailability, fetchWebsiteRangeSummary, subscribeBrowserDataChanged, useSiteIcons,
  type BrowserFusionAvailability, type DwellTier, type WebsiteFusedSegment,
} from "../data/browserFusion";
import { formatAnchor, toMs } from "../data/ranges";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator";
import {
  adaptKind, normalizeAnchor, shiftAnchor, useContextActions, useContextState, useToday,
} from "../store/context";
import { formatDurationCompact, formatSharePct, formatTime, periodText } from "../utils/format";
import { useSiteColors } from "../utils/siteColor";
import "../styles/websites.css";

// 与概览的环比基数一致，单位分钟
const THRESHOLD = { day: 20, week: 120, month: 600 };
// 单个网站的时长比应用短得多，沿用应用的基数几乎都比不了
const SITE_THRESHOLD = { day: 5, week: 30, month: 120 };

function priorLabel(kind: LoadedView["kind"], current: boolean) {
  if (kind === "day") return current ? tr("昨天同期") : tr("前一天");
  if (kind === "week") return current ? tr("上周同期") : tr("前一周");
  return current ? tr("上月同期") : tr("前一个月");
}

function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <section className="ws-empty">
      <SleepingCat />
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </section>
  );
}

export default function Websites() {
  const state = useContextState();
  const actions = useContextActions();
  const toast = useToast();
  const today = useToday();
  const { kind, anchor, note } = adaptKind("websites", state, today);
  const { browserId, sourceId, domain, tier } = state.sites;
  const isCurrent = normalizeAnchor(kind, today) === anchor;

  const [availability, setAvailability] = useState<BrowserFusionAvailability | null>(null);
  const [view, setView] = useState<LoadedView | null>(null);
  const [priorView, setPriorView] = useState<{ key: string; totalMs: number; sites: Map<string, number> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [previewed, setPreviewed] = useState<string | null>(null);
  const request = useRef(0);
  const browserNames = useRef(new Map<string, string>());
  const heroRef = useRef<HTMLElement>(null);
  const trailRef = useRef<HTMLElement>(null);

  const requestKey = JSON.stringify([kind, anchor, browserId, sourceId]);
  // 新周期读取中先保留旧内容并标记忙碌，读取失败后不再冒充新周期的数据
  const stale = view !== null && view.key !== requestKey;
  const failed = failedKey === requestKey;
  const shown = stale && failed ? null : view;

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const { start_ms: startMs, end_ms: endMs } = toMs(kind, anchor, { liveEnd: true });
      const [available, summary] = await Promise.all([
        fetchBrowserFusionAvailability(),
        fetchWebsiteRangeSummary({ startMs, endMs, kind, browserBundleId: browserId, sourceId }),
      ]);
      if (id !== request.current) return;
      setAvailability(available);
      for (const browser of summary.browsers) browserNames.current.set(browser.bundleId, browser.appName);
      if (sourceId && !summary.sources.some((source) => source.sourceId === sourceId)) {
        actions.setSites({ sourceId: null });
        return;
      }
      setView({ key: requestKey, kind, anchor, browserId, sourceId, summary });
      setFailedKey(null);
    } catch {
      if (id !== request.current) return;
      setFailedKey(requestKey);
    }
    setLoading(false);
  }, [requestKey, kind, anchor, browserId, sourceId, actions]);

  useEffect(() => {
    void load();
    return () => { request.current += 1; };
  }, [load]);

  useEffect(() => {
    const offData = subscribeBrowserDataChanged(() => void load());
    const resume = () => {
      if (document.hidden) return;
      if (isCurrent) void load();
      else void fetchBrowserFusionAvailability().then(setAvailability);
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      offData();
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [isCurrent, load]);

  const viewCurrent = !!view && normalizeAnchor(view.kind, today) === view.anchor;
  // 上一周期只用来作对比，读不到时页面照常讲。没过完的周期只和上一周期的同一段比，不拿半天比一整天
  useEffect(() => {
    if (!view) return;
    let cancelled = false;
    const { key, kind, anchor, browserId, sourceId, summary: shown } = view;
    const { start_ms: startMs, end_ms: fullEnd } = toMs(kind, shiftAnchor(kind, anchor, -1));
    const endMs = viewCurrent ? Math.min(fullEnd, startMs + shown.endMs - shown.startMs) : fullEnd;
    fetchWebsiteRangeSummary({ startMs, endMs, kind, browserBundleId: browserId, sourceId }).then(
      (summary) => {
        if (cancelled) return;
        setPriorView({
          key, totalMs: summary.attributedMs,
          sites: new Map(summary.domains.map((d) => [d.domain, d.durationMs])),
        });
      },
      () => { if (!cancelled) setPriorView((prev) => (prev?.key === key ? prev : { key, totalMs: 0, sites: new Map() })); },
    );
    return () => { cancelled = true; };
  }, [view, viewCurrent]);

  useEffect(() => { setCursor(null); setPreviewed(null); }, [view?.key, domain]);

  const slots = useMemo(() => (view ? buildSlots(view, today) : []), [view, today]);
  const sites = useMemo(() => (view ? buildSites(view.summary, slots) : []), [view, slots]);
  const selected = useMemo<Site | null>(() => (domain === null ? null
    : sites.find((site) => site.domain === domain)
      ?? { domain, values: slots.map(() => 0), totalMs: 0, lastVisitedAt: 0 }), [sites, slots, domain]);
  const preview = useMemo(
    () => (selected ? null : sites.find((site) => site.domain === previewed) ?? null), [sites, selected, previewed]);
  const prior = useMemo<Prior | null>(() => (view && priorView?.key === view.key && priorView.totalMs > 0
    ? { label: priorLabel(view.kind, viewCurrent), totalMs: priorView.totalMs, sites: priorView.sites } : null),
  [view, viewCurrent, priorView]);

  const domains = useMemo(
    () => [...new Set([...sites.map((site) => site.domain), ...(domain ? [domain] : [])])], [sites, domain]);
  const icons = useSiteIcons(domains);
  const colorOf = useSiteColors(icons);

  const { setSites } = actions;
  const selectSite = useCallback((next: string) => {
    const chosen = next === domain ? null : next;
    setSites({ domain: chosen, tier: null });
    // 换了主角就从头讲起
    if (chosen) heroRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [setSites, domain]);
  const showTrail = useCallback(() => trailRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), []);
  const selectTier = useCallback((next: DwellTier) => {
    setSites({ tier: next === tier ? null : next });
    if (next !== tier) showTrail();
  }, [setSites, tier, showTrail]);
  const clearTier = useCallback(() => setSites({ tier: null }), [setSites]);

  // Esc 逐层退出：先停留方式，再网站
  useEffect(() => {
    const clear = tier ? { tier: null } : domain ? { domain: null } : null;
    if (!clear) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, [role=dialog], [role=menu], .topbar")) return;
      setSites(clear);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tier, domain, setSites]);

  const openTimeline = useCallback((
    startMs: number, endMs: number, bundleId: string | null, site: string | null, label: string,
  ) => {
    actions.navigate({
      page: "timeline", kind: "day", anchor: formatAnchor(new Date(startMs)), focusHour: null,
      focusSpan: { startMs, endMs, bundleId, domain: site },
      // 时间线若正筛选着别的应用，会把要看的浏览器压暗
      appId: bundleId && state.appId === bundleId ? bundleId : null,
    });
    toast.show({ message: tr("已跳转到 {0} 的时间线", label), undoLabel: tr("返回") });
  }, [actions, toast, state.appId]);

  const openSlot = useCallback((index: number) => {
    if (!view) return;
    const slot = slots[index];
    if (view.kind === "day") {
      openTimeline(slot.startMs, Math.min(slot.endMs, view.summary.endMs), view.browserId, domain, slot.label);
      return;
    }
    actions.navigate({ kind: "day", anchor: slot.key });
    toast.show({ message: tr("已切换到 {0}", slot.label), undoLabel: tr("返回") });
  }, [view, slots, domain, openTimeline, actions, toast]);

  const openVisit = useCallback((visit: WebsiteFusedSegment) => {
    openTimeline(visit.startedAt, visit.endedAt, visit.appBundleId, visit.domain, formatTime(visit.startedAt));
  }, [openTimeline]);

  const query = useMemo<VisitQuery | null>(() => view && {
    startMs: view.summary.startMs, endMs: view.summary.endMs,
    filter: { browserBundleId: view.browserId, sourceId: view.sourceId, domain, tier },
  }, [view, domain, tier]);
  const story = JSON.stringify([view?.key, domain]);
  const scope = JSON.stringify([story, tier]);
  const visits = useVisits(query, story, scope, view?.summary);

  const summary = shown?.summary;
  const disconnected = !!summary && !!availability && !availability.hasSources && !availability.hasRecords &&
    !summary.sources.length && !summary.domains.length;
  const blank = !!summary && !disconnected && summary.browserForegroundMs === 0 && summary.attributedMs === 0;
  const ready = !!shown && !disconnected && !blank;

  // 当前周期没用过所筛选的浏览器时仍列出它，否则没有地方取消筛选
  const browsers = summary?.browsers.map(({ bundleId, appName, foregroundMs, attributedMs }) => ({
    bundleId, appName,
    tip: tr("网站时长 {0}，浏览器前台 {1}", formatDurationCompact(attributedMs), formatDurationCompact(foregroundMs)),
  })) ?? [];
  if (browserId && !browsers.some((browser) => browser.bundleId === browserId)) {
    browsers.push({ bundleId: browserId, appName: browserNames.current.get(browserId) ?? browserId, tip: tr("该时段暂无网站记录") });
  }
  const browserRef = useSlidingIndicator<HTMLDivElement>(
    `${browserId}|${browsers.map((browser) => browser.bundleId).join()}`);

  const header = (
    <div className="ov-header ws-header">
      <h1>{tr("网站足迹")}</h1>
      <span className="ov-date">
        {periodText(kind, anchor, today)}
        {ready && !stale && ` · ${tr("{0} 个网站", summary!.uniqueDomains)}`}
      </span>
      {note && <span>{note}</span>}
      {domain && (
        <button type="button" className="ov-filter" title={domain} aria-label={tr("清除 {0} 筛选", domain)}
          onClick={() => selectSite(domain)}>
          <span>{domain}</span><X size={12} aria-hidden />
        </button>
      )}
      {summary && !disconnected && (
        <div className="ov-meta ws-controls">
          {(browsers.length > 1 || browserId) && (
            <div ref={browserRef} className="ws-seg" role="group" aria-label={tr("按浏览器筛选")}>
              <button type="button" aria-pressed={!browserId} onClick={() => setSites({ browserId: null })}>
                {tr("全部")}
              </button>
              {browsers.map(({ bundleId, appName, tip }) => (
                <Tooltip key={bundleId} content={tip}>
                  <button type="button" aria-pressed={browserId === bundleId}
                    onClick={() => setSites({ browserId: browserId === bundleId ? null : bundleId })}>
                    <AppIcon bundleId={bundleId} appName={appName} size={14} />
                    <span>{appName}</span>
                  </button>
                </Tooltip>
              ))}
            </div>
          )}
          {(summary.sources.length > browsers.length || sourceId) && (
            <SourcePicker sources={summary.sources} value={sourceId} browserNames={browserNames.current}
              onChange={(next) => setSites({ sourceId: next })} />
          )}
        </div>
      )}
    </div>
  );

  return (
    <PageShell className="overview websites-page" header={header}>
      {failed && (
        <div className="ov-error" role="alert">
          {shown ? tr("刷新失败，正在显示上次的记录") : tr("暂时无法读取网站统计")}
          <button type="button" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden />{tr("重试")}
          </button>
        </div>
      )}

      {!shown && !failed && (
        <div className="ov-grid ov-loading" role="status" aria-label={tr("正在读取网站统计")}>
          <div /><div /><div className="ov-inputs" /><div /><div />
        </div>
      )}

      {disconnected && (
        <Empty title={tr("尚未连接浏览器插件")}
          text={tr("连接浏览器扩展后，Snoop 会将网站记录与本机浏览器前台时长做交集计算。网站记录独立加密保存，不影响应用总时长。")}>
          <button type="button" className="ws-empty__btn"
            onClick={() => actions.navigate({ page: "settings", settingsSub: "browser" })}>
            <Settings size={15} aria-hidden />{tr("前往设置连接")}
          </button>
        </Empty>
      )}

      {blank && (browserId || sourceId ? (
        <Empty title={tr("当前筛选条件下暂无网站记录")} text={tr("尝试切换其他浏览器、来源或清除筛选后再查看。")}>
          <button type="button" className="ws-empty__btn ws-empty__btn--subtle"
            onClick={() => setSites({ browserId: null, sourceId: null })}>{tr("清除筛选")}</button>
        </Empty>
      ) : (
        <Empty title={tr("这段时间没有网站浏览记录")}
          text={tr("该时段内没有浏览器前台活动，或桌面采集与浏览器插件记录未发生重叠。")}>
          {!isCurrent && (
            <button type="button" className="ws-empty__btn ws-empty__btn--subtle" onClick={actions.goToday}>
              {tr("回到今天")}
            </button>
          )}
        </Empty>
      ))}

      {ready && (
        <div className="ov-grid ws-story" aria-busy={stale}>
          <section ref={heroRef} className="ov-panel ov-hero" aria-label={tr("网站时长与浏览节奏")}>
            <div className="ws-totals">
              <div className={`ov-total${selected ? "" : " ov-total--active"}`}>
                <span className="ov-total__label" data-site={!!selected || undefined}>
                  {selected ? <>
                    <SiteIcon domain={selected.domain} size={18} src={icons[selected.domain] ?? null} />
                    <em>{selected.domain}</em>
                    {selected.totalMs > 0 && <b>{formatSharePct(selected.totalMs / shown.summary.attributedMs * 100)}</b>}
                  </> : <>
                    {tr("网站时长")}
                    {prior && (
                      <DeltaBadge vsLabel={prior.label} baseThreshold={THRESHOLD[shown.kind]}
                        current={Math.round(shown.summary.attributedMs / 60_000)} previous={Math.round(prior.totalMs / 60_000)} />
                    )}
                  </>}
                </span>
                <span className="ov-number"><Duration ms={selected ? selected.totalMs : shown.summary.attributedMs} /></span>
              </div>
              <div className="ov-total">
                <span className="ov-total__label">
                  {selected ? tr("全部网站") : tr("浏览器前台")}
                  {!selected && (
                    <Tooltip content={tr("网站时长 = 网站记录 ∩ 浏览器前台时长，不重复计入电脑总时长")}>
                      <button type="button" className="ws-info"
                        aria-label={tr("网站时长 = 网站记录 ∩ 浏览器前台时长，不重复计入电脑总时长")}>
                        <Info size={13} aria-hidden />
                      </button>
                    </Tooltip>
                  )}
                </span>
                <span className="ov-number">
                  <Duration ms={selected ? shown.summary.attributedMs : shown.summary.browserForegroundMs} />
                </span>
              </div>
              {shown.kind === "day" && (
                <button type="button" className="ov-drill ws-drill" onClick={() => {
                  actions.navigate({ page: "timeline", focusHour: null });
                  toast.show({ message: tr("已跳转到时间线"), undoLabel: tr("返回") });
                }}>{tr("时间线")} <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden /></button>
              )}
            </div>
            <SiteRhythm key={shown.kind} kind={shown.kind} slots={slots} sites={sites} selected={selected} preview={preview}
              icons={icons} colorOf={colorOf} cursor={cursor} onCursor={setCursor} onOpen={openSlot} />
          </section>
          <SurfCat key={`${shown.key}|${domain}`} kind={shown.kind} slots={slots} sites={sites}
            totalMs={shown.summary.attributedMs} selected={domain} prior={prior}
            icons={icons} onSelect={selectSite} onOpen={openSlot} />
          <Moments kind={shown.kind} visits={visits.sameStory ? visits.result : null} failed={visits.failed} selected={selected} icons={icons}
            onVisit={openVisit} onSelect={selectSite} onTrail={showTrail} />
          <SiteRanking sites={sites} totalMs={shown.summary.attributedMs} selected={domain} prior={prior}
            pending={priorView?.key !== shown.key} threshold={SITE_THRESHOLD[shown.kind]} icons={icons} colorOf={colorOf}
            onPreview={setPreviewed} onSelect={selectSite} />
          <DwellRing dwell={visits.sameStory || !visits.failed ? visits.result?.dwell : undefined} failed={visits.failed}
            stale={!visits.sameStory} tier={tier} onTier={selectTier} />
          <Trail ref={trailRef} kind={shown.kind} scope={scope} visits={visits} tier={tier} single={!!domain} icons={icons}
            showBrowser={!shown.browserId && shown.summary.browsers.length > 1}
            onClearTier={clearTier} onOpen={openVisit} />
        </div>
      )}
    </PageShell>
  );
}
