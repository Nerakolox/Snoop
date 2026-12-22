import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { reduceMotion, useIndicator } from "./Motion";
import {
  ArrowLeft, ArrowUpRight, CalendarDays, ChartColumn, ChartGantt, ChevronDown, History, Rows3,
  Eye, EyeOff, LayoutDashboard, PawPrint, RefreshCw, Search, Settings as SettingsIcon, Trash2, X,
} from "lucide-react";
import type { DomainStats, ExtensionStatus, StatsRange, TimelineItem } from "../shared/types";
import { requireDomain } from "../data-management/normalization";
import { api } from "./extensionAdapter";
import {
  calendarRange, dateKey, formatClock, formatDate, formatDuration,
  rangeTitle, shiftDate, type Zone,
} from "./format";
import { Composition, Journal, Metrics, Ranking } from "./Insights";
import RhythmChart from "./RhythmChart";
import { readSlice, rhythm, siteHref, tones, type Slice } from "./rhythm";
import { Brand, NotebookScene, SiteMark } from "./Icon";
import PageShell, { PauseControl, ReadError } from "./PageShell";
import { deletionNotice } from "../sync/api";
import Compare from "./Compare";
import Settings from "./Settings";
import "../ui-styles/base.css";
import "../ui-styles/dashboard.css";

const presets = { today: "今天", yesterday: "昨天", week: "近 7 天", month: "近 30 天" };
type Period = keyof typeof presets | { first: string; last: string };
interface Snapshot {
  status: ExtensionStatus;
  range: StatsRange;
  stats: DomainStats[];
  items: TimelineItem[];
  period: Period;
  domain?: string;
}

function getRange(period: Period, today: string, zone: Zone) {
  if (typeof period === "object") return calendarRange(period.first, period.last, zone);
  const end = period === "yesterday" ? shiftDate(today, -1) : today;
  const days = period === "week" ? 7 : period === "month" ? 30 : 1;
  return calendarRange(shiftDate(end, 1 - days), end, zone);
}

function readPage(hash: string) {
  if (hash === "settings" || hash === "timeline" || hash === "compare") return { page: hash };
  if (hash.startsWith("site/")) {
    try {
      return { page: "site", domain: requireDomain(decodeURIComponent(hash.slice(5))) };
    } catch { /* 非法链接回到概览 */ }
  }
  return { page: "overview" };
}

function readPeriod(params: URLSearchParams): Period {
  const preset = params.get("period");
  if (preset && Object.hasOwn(presets, preset)) return preset as keyof typeof presets;
  const first = params.get("from"), last = params.get("to");
  if (!first || !last || first < "1970-01-01" || first > last) return "today";
  // 首次读取网址时尚未取得时区设置，本地和 UTC 的今天都可能有效。
  const now = Date.now();
  if (last > dateKey(now, "local") && last > dateKey(now, "UTC")) return "today";
  const valid = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && shiftDate(day, 0) === day;
  return valid(first) && valid(last) ? { first, last } : "today";
}

function readRoute() {
  const params = new URLSearchParams(location.search);
  const pair: [string, string] = [params.get("a") ?? "", params.get("b") ?? ""];
  return { ...readPage(location.hash.slice(1)), period: readPeriod(params), query: params.get("q") ?? "", slice: readSlice(params.get("slice")), pair };
}

type Route = ReturnType<typeof readRoute>;

function samePeriod(a: Period, b: Period) {
  return a === b || (typeof a === "object" && typeof b === "object" && a.first === b.first && a.last === b.last);
}

function sameSlice(a?: Slice, b?: Slice) {
  return a === b || (!!a && !!b && a.hourly === b.hourly && a.first === b.first && a.last === b.last);
}

function sameRoute(a: Route, b: Route) {
  return a.page === b.page && a.domain === b.domain && samePeriod(a.period, b.period) &&
    a.query === b.query && sameSlice(a.slice, b.slice) && a.pair[0] === b.pair[0] && a.pair[1] === b.pair[1];
}

function clampPeriod(period: Period, today: string): Period {
  if (typeof period !== "object" || period.last <= today) return period;
  const last = today;
  const first = period.first > last ? last : period.first;
  return { first, last };
}
interface Report {
  request: { domain?: string; settings: boolean; periodKey: string };
  snapshot?: Snapshot;
  initialSettings?: ExtensionStatus["settings"];
  error?: boolean;
}

// Navigation follows the URL immediately; content and its labels always come from one
// completed read. Only capture a page transition once the destination is ready.
function usePresentedPage(route: Route, result?: Report) {
  const [view, setView] = useState<{ route: Route; result?: Report }>({ route });
  const from = view.route.page;
  const changing = route.page !== from || route.domain !== view.route.domain;
  useLayoutEffect(() => {
    if (!result || !changing) return;
    const next = { route, result };
    if (reduceMotion() || !document.startViewTransition || document.hidden) {
      delete document.documentElement.dataset.direction;
      setView(next);
      return;
    }
    const order = ["overview", "timeline", "compare", "settings", "site"];
    const root = document.documentElement;
    root.dataset.direction = order.indexOf(route.page) < order.indexOf(from) ? "back" : "forward";
    // Capture only the outgoing page. Capturing both would remove the new chart
    // from hit testing until the transition finished and swallow quick drags.
    root.setAttribute("data-capturing", "");
    let cancelled = false;
    const transition = document.startViewTransition(() => {
      if (cancelled) return;
      root.removeAttribute("data-capturing");
      flushSync(() => setView(next));
    });
    void transition.ready.catch(() => {}); // A newer navigation can supersede this capture.
    return () => {
      cancelled = true;
      if (root.hasAttribute("data-capturing")) {
        root.removeAttribute("data-capturing");
        delete root.dataset.direction;
        transition.skipTransition();
      }
    };
  }, [route, result, changing, from]);
  // In-place changes (filters, brush, refresh) need no screenshot or extra paint.
  if (result && !changing && (view.result !== result || view.route !== route)) {
    setView({ route, result });
  }
  return view;
}

function DateControls({ period, today, change }: {
  period: Period; today: string; change: (period: Period) => void;
}) {
  const custom = typeof period === "object";
  const indicator = useIndicator<HTMLDivElement>(custom ? "custom" : period);
  return <div className="web-dates">
    <div ref={indicator} className="web-segmented" role="group" aria-label="统计周期">
      {(Object.keys(presets) as (keyof typeof presets)[]).map(key => (
        <button type="button" key={key} aria-pressed={period === key} onClick={() => change(key)}>{presets[key]}</button>
      ))}
      <button type="button" aria-pressed={custom} onClick={() => {
        if (!custom) change({ first: shiftDate(today, -6), last: today });
      }}>自定义</button>
    </div>
    {custom && <div className="web-custom">
      <input aria-label="开始日期" type="date" value={period.first} min="1970-01-01" max={period.last}
        onChange={({ target }) => { if (target.value && target.validity.valid) change({ ...period, first: target.value }); }} />
      至
      <input aria-label="结束日期" type="date" value={period.last} min={period.first} max={today}
        onChange={({ target }) => { if (target.value && target.validity.valid) change({ ...period, last: target.value }); }} />
    </div>}
  </div>;
}

function Navigation({ page }: { page: string }) {
  return <nav ref={useIndicator<HTMLElement>(page)} className="web-navigation" aria-label="主导航">
    <a href="#overview" aria-label="Snoop 概览"><Brand /></a>
    <a href="#overview" className="web-nav" aria-current={page === "overview" || page === "site" ? "page" : undefined}>
      <LayoutDashboard size={18} aria-hidden />概览
    </a>
    <a href="#timeline" className="web-nav" aria-current={page === "timeline" ? "page" : undefined}>
      <ChartGantt size={18} aria-hidden />时间线
    </a>
    <a href="#compare" className="web-nav" aria-current={page === "compare" ? "page" : undefined}>
      <ChartColumn size={18} aria-hidden />对比
    </a>
    <a href="#settings" className="web-nav" aria-current={page === "settings" ? "page" : undefined}>
      <SettingsIcon size={18} aria-hidden />设置
    </a>
  </nav>;
}

function segmentTime(item: TimelineItem, zone: Zone, withDate: boolean, seconds = false) {
  const { startedAt, endedAt } = item;
  const nextDay = dateKey(startedAt, zone) !== dateKey(endedAt, zone);
  const prefix = withDate ? `${formatDate(startedAt, zone)} ` : "";
  return `${prefix}${formatClock(startedAt, zone, seconds)} – ${nextDay ? `${formatDate(endedAt, zone)} ` : ""}${formatClock(endedAt, zone, seconds)}`;
}

function Segments({ items, zone, preview = false, detail = false, withDate }: {
  items: TimelineItem[]; zone: Zone; preview?: boolean; detail?: boolean; withDate: boolean;
}) {
  const [limit, setLimit] = useState(50);
  return <section className="web-card web-segments" data-preview={preview} data-dates={withDate}>
    <div className="web-card-title">
      <h2>{preview ? <><History />最近浏览</> : <><Rows3 />浏览片段</>}</h2>
      {preview ? <a className="web-link" href="#timeline">时间线<ArrowUpRight size={14} aria-hidden /></a> : <span>共 {items.length} 段</span>}
    </div>
    {!items.length && <p className="web-empty">暂无浏览片段</p>}
    {items.slice(-(preview ? 4 : limit)).reverse().map(item => {
      const time = segmentTime(item, zone, withDate, !preview);
      return <div key={`${item.id}/${item.startedAt}`} className="web-segment" data-detail={detail}>
        {!detail && <a className="web-site-link" href={siteHref(item.domain)} title={item.domain}>
          <SiteMark domain={item.domain} /><span className="web-truncate">{item.domain}</span>
        </a>}
        <span className="web-interval" title={segmentTime(item, zone, true, true)}>{preview ? `${withDate ? formatDate(item.startedAt, zone) + " " : ""}${formatClock(item.startedAt, zone)}` : time}</span>
        <b>{formatDuration(item.durationMs, preview)}</b>
      </div>;
    })}
    {!preview && items.length > limit && <button type="button" className="web-more" onClick={() => setLimit(limit + 50)}>更多片段<ChevronDown size={14} aria-hidden /></button>}
  </section>;
}

function Swimlanes({ items, stats, zone, range, series }: {
  series: {name: string; color: string}[];
  items: TimelineItem[]; stats: DomainStats[]; zone: Zone; range: StatsRange;
}) {
  const [limit, setLimit] = useState(8);
  const lanes = useMemo(() => {
    const grouped = new Map<string, TimelineItem[]>();
    for (const item of items) {
      const list = grouped.get(item.domain) ?? [];
      list.push(item);
      grouped.set(item.domain, list);
    }
    return grouped;
  }, [items]);
  const width = range.to - range.from;
  const singleDay = dateKey(range.from, zone) === dateKey(range.to - 1, zone);
  const ticks = singleDay ? 4 : Math.max(1, Math.min(4, Math.round(width / 86_400_000)));
  return <section className="web-card web-swimlanes">
    <div className="web-lane web-axis">
      <h2>网站分布</h2>
      <div>{Array.from({ length: ticks + 1 }, (_, index) => {
        const ms = range.from + width * index / ticks;
        const label = singleDay
          ? index === ticks && formatClock(ms, zone) === "00:00" ? "24:00" : formatClock(ms, zone)
          : dateKey(Math.min(ms, range.to - 1), zone).slice(5).replace("-", "/");
        return <span key={index}>{label}</span>;
      })}</div>
    </div>
    {stats.slice(0, limit).map(row => <div key={row.domain} className="web-lane">
      <a href={siteHref(row.domain)} title={row.domain} className="web-site-link">
        <SiteMark domain={row.domain} /><span className="web-truncate">{row.domain}</span><b>{formatDuration(row.durationMs, true)}</b>
      </a>
      <div className="web-track">{lanes.get(row.domain)?.map(item => (
        <i key={`${item.id}/${item.startedAt}`} title={`${segmentTime(item, zone, !singleDay, true)} · ${formatDuration(item.durationMs)}`}
          style={{ background: series.find(s => s.name === row.domain)?.color ?? tones.at(-1), left: `${(item.startedAt - range.from) / width * 100}%`, width: `${item.durationMs / width * 100}%` }} />
      ))}</div>
    </div>)}
    {stats.length > limit && <button type="button" className="web-more" onClick={() => setLimit(limit + 16)}>更多网站<ChevronDown size={14} aria-hidden /></button>}
  </section>;
}

function DashboardContent({ snapshot, timeline, query, busy, run, slice, select }: {
  slice?: Slice; select: (slice?: Slice, replace?: boolean) => void;
  snapshot: Snapshot; timeline: boolean; query: string; busy: boolean;
  run: (operation: () => Promise<unknown>, notice?: string) => void;
}) {
  const { status, domain, range } = snapshot;
  const { timeZone: zone, ignoredDomains } = status.settings;
  const filter = domain ? "" : query.trim().toLowerCase();
  const items = useMemo(() => filter ? snapshot.items.filter(item => item.domain.includes(filter)) : snapshot.items,
    [snapshot.items, filter]);
  const withDate = dateKey(range.from, zone) !== dateKey(range.to - 1, zone);
  const [byHour, setByHour] = useState(false);
  const hourly = !withDate || (slice?.hourly ?? byHour);
  const data = useMemo(() => rhythm(items, range, zone, hourly, slice), [items, range, zone, hourly, slice]);
  if (!items.length && filter) return <p className="web-card web-empty" role="status">找不到匹配的网站，请换个关键词。</p>;
  if (!items.length) {
    const paused = status.settings.paused;
    return <section className="web-card web-note web-quiet" role="status">
      <div className="web-card-title"><h2><PawPrint />猫咪手记</h2></div>
      <strong>{domain ? "这个网站还没有记录" : "这段时间，猫咪打了个盹"}</strong>
      <p>{status.desktop?.paused ? "桌面端已暂停采集。可在 Snoop 中恢复或在设置中断开连接。" : paused ? "采集已暂停。恢复后，打开普通网页就会开始计时。" :
        snapshot.period === "today" ? "在普通网页停留一会儿再回来，看看今天的第一段浏览轨迹。" : "所选日期没有浏览记录。试试其他日期，或在设置中导入备份。"}</p>
      {paused && !status.desktop?.paused ? <button type="button" className="web-link" disabled={busy} onClick={() => run(() => api.setPaused(false))}>开启计时<ArrowUpRight size={15} /></button> :
        <a className="web-link" href="#settings">查看计时设置<ArrowUpRight size={15} /></a>}
      <NotebookScene asleep />
    </section>;
  }
  const rule = domain && `*.${domain}`;
  const ignored = rule && ignoredDomains.includes(rule);
  const hero = <section className="web-card web-hero" aria-label="前台时长与趋势">
    {!timeline && <Metrics data={data} share={domain ? snapshot.stats.find(row => row.domain === domain)?.share ?? 0 : undefined} />}
    <RhythmChart bars={data.bars} hourly={hourly} series={data.series}
      selection={data.selection} singleDay={!withDate} onSelect={(next, replace) => { if (withDate) setByHour(hourly); select(next, replace); }}
      onDimension={next => { if (next !== hourly) { setByHour(next); select(); } }} />
  </section>;
  if (timeline) return <>
    {hero}
    {!!data.count && <Swimlanes series={data.series} items={data.visible} stats={data.sites} zone={zone} range={data.laneRange} />}
    <Segments items={data.visible} zone={zone} withDate={withDate} />
  </>;
  return <>
    <div className="web-grid">
      {hero}
      <Journal data={data} zone={zone} withDate={withDate} detail={!!domain} filtered={!!filter} />
      {domain ? <Segments items={data.visible} zone={zone} withDate={withDate} detail /> : <Ranking data={data} />}
      <div className="web-side">
        <Composition data={data} />
        {!domain && <Segments items={data.visible} zone={zone} preview withDate={withDate} />}
      </div>
    </div>
    {domain && rule && <div className="web-detail-actions">
        <button type="button" className="web-link" disabled={busy} onClick={() => run(
          () => ignored ? api.removeIgnoredDomain(rule) : api.ignoreDomain(rule),
          ignored ? "已移除忽略规则" : "已加入忽略名单，已有记录会保留",
        )}>
          {ignored ? <Eye size={15} aria-hidden /> : <EyeOff size={15} aria-hidden />}
          {ignored ? "取消忽略" : "忽略此网站及子域名"}
        </button>
        {data.selection ? <button type="button" className="web-link" onClick={() => select()}>清除时段筛选以管理整日记录</button> :
        <button type="button" className="web-link web-danger" disabled={busy} onClick={() => {
          if (window.confirm(`删除 ${domain} 在 ${rangeTitle(range, zone)}（${zone === "UTC" ? "UTC" : "本地时间"}）的浏览记录？此操作无法撤销。\n${deletionNotice}`)) {
            run(() => api.deleteData({ domain, range }), "已删除所选日期内的记录");
          }
        }}><Trash2 size={15} aria-hidden />删除所选日期的记录</button>}
      </div>}
  </>;
}

export default function Dashboard() {
  const [route, setRoute] = useState(readRoute);
  const routeRef = useRef(route);
  routeRef.current = route;
  const lastHref = useRef(location.href);
  const { domain: requestedDomain, period, query } = route;
  const editingSearch = useRef(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const wantsSettings = route.page === "settings";
  const periodKey = typeof period === "string" ? period : `${period.first}/${period.last}`;
  const request = useMemo(() => ({ domain: requestedDomain, settings: wantsSettings, periodKey }),
    [requestedDomain, wantsSettings, periodKey]);
  const [result, setResult] = useState<Report>();
  const current = result?.request === request ? result : undefined;
  const view = usePresentedPage(route, current);
  const { page, domain } = view.route;
  const settings = page === "settings";
  const timeline = page === "timeline";
  const compare = page === "compare";
  const snapshot = view.result?.snapshot;
  const error = !!view.result?.error;
  const switching = page !== route.page || domain !== requestedDomain;
  const waiting = !current || switching;
  const zone = snapshot?.status.settings.timeZone ?? "local";
  const today = dateKey(snapshot?.status.now ?? Date.now(), zone);
  const paused = snapshot?.status.settings.paused ?? false;
  const reload = () => setRefresh(n => n + 1);

  function selectSlice(slice?: Slice, replace = false) {
    if (waiting) return;
    const url = new URL(location.href);
    if (slice) url.searchParams.set("slice", `${slice.hourly ? "hour" : "day"}.${slice.first}.${slice.last}`);
    else url.searchParams.delete("slice");
    if (url.href === location.href) return;
    history[replace ? "replaceState" : "pushState"](history.state, "", url);
    lastHref.current = url.href;
    setRoute(prev => {
      const next = { ...prev, slice };
      routeRef.current = next;
      return sameRoute(prev, next) ? prev : next;
    });
  }

  function changePair(pair: [string, string]) {
    const url = new URL(location.href);
    url.searchParams.set("a", pair[0]);
    url.searchParams.set("b", pair[1]);
    history.pushState(history.state, "", url);
    lastHref.current = url.href;
    setRoute(prev => {
      const next = { ...prev, pair };
      routeRef.current = next;
      return sameRoute(prev, next) ? prev : next;
    });
  }

  function changeFilters(next: Period, q: string, replace = false) {
    const url = new URL(location.href);
    const params = url.searchParams;
    for (const key of ["period", "from", "to", "q"]) params.delete(key);
    if (!samePeriod(period, next)) params.delete("slice");
    if (typeof next === "object") {
      params.set("from", next.first);
      params.set("to", next.last);
    } else if (next !== "today") params.set("period", next);
    if (q) params.set("q", q);
    if (url.href === location.href) return;
    history[replace ? "replaceState" : "pushState"](history.state, "", url);
    lastHref.current = url.href;
    setRoute(prev => {
      const updated = { ...prev, period: next, query: q, slice: readSlice(params.get("slice")) };
      routeRef.current = updated;
      return sameRoute(prev, updated) ? prev : updated;
    });
    setNotice("");
  }

  useEffect(() => {
    const initialState = history.state && typeof history.state === "object" ? history.state : {};
    if (!initialState.visited) {
      history.replaceState({ ...initialState, visited: true }, "");
    }
    function syncRoute(event: HashChangeEvent | PopStateEvent) {
      const next = readRoute();
      const state = history.state && typeof history.state === "object" ? history.state : {};
      // 保留原生锚点跳转；仅在首次进入新条目时记录 returnTo，后退/前进不覆写。
      if (!state.visited) {
        const fromUrl = event instanceof HashChangeEvent ? event.oldURL : lastHref.current;
        let returnTo = state.returnTo;
        if (next.page === "site" && !returnTo) {
          const from = new URL(fromUrl);
          if (readPage(from.hash.slice(1)).page !== "site") {
            if (!from.hash || from.hash.startsWith("#site/")) from.hash = "overview";
            returnTo = from.href;
            window.scrollTo(0, 0);
          }
        }
        history.replaceState(returnTo ? { ...state, visited: true, returnTo } : { ...state, visited: true }, "");
      }
      lastHref.current = location.href;
      if (sameRoute(routeRef.current, next)) return;
      editingSearch.current = false;
      routeRef.current = next;
      setRoute(next);
      setNotice("");
    }
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  useEffect(() => {
    const { domain, settings } = request;
    let cancelled = false;
    let pending = false;
    async function load() {
      if (pending || (!settings && document.hidden)) return;
      pending = true;
      try {
        const status = await api.getStatus();
        if (cancelled) return;
        if (settings) {
          setResult({ request, initialSettings: status.settings });
          return;
        }
        const zone = status.settings.timeZone;
        const currentToday = dateKey(status.now, zone);
        const effectivePeriod = clampPeriod(period, currentToday);
        if (!samePeriod(effectivePeriod, period)) {
          const url = new URL(location.href);
          if (typeof effectivePeriod === "object") {
            url.searchParams.set("from", effectivePeriod.first);
            url.searchParams.set("to", effectivePeriod.last);
          }
          url.searchParams.delete("slice");
          if (url.href !== location.href) {
            history.replaceState(history.state, "", url);
            lastHref.current = url.href;
          }
          setRoute(prev => {
            const next = { ...prev, period: effectivePeriod, slice: undefined };
            routeRef.current = next;
            return sameRoute(prev, next) ? prev : next;
          });
          return;
        }
        const range = getRange(effectivePeriod, currentToday, zone);
        const [stats, items] = await Promise.all([domain ? api.getSiteStats(range) : [], api.getTimeline(range, domain)]);
        if (!cancelled) {
          setResult({ request, snapshot: { status, range, stats, items, period: effectivePeriod, domain } });
        }
      } catch {
        if (!cancelled) setResult({ request, error: true });
      } finally {
        pending = false;
      }
    }
    void load();
    if (settings) return () => { cancelled = true; };
    const timer = window.setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("focus", load);
    };
  }, [request, refresh]);

  async function run(operation: () => Promise<unknown>, success = "") {
    setBusy(true);
    setNotice("");
    try {
      await operation();
      setNotice(success);
      reload();
    } catch {
      setNotice("操作未完成，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  const title = compare ? "网站对比" : timeline ? "时间线" : view.route.period === "today" ? "今日概览" : "浏览概览";
  const tabTitle = settings ? "设置" : domain ?? title;
  useEffect(() => { document.title = `${tabTitle} · Snoop`; }, [tabTitle]);
  const returnTo: string = history.state?.returnTo ?? "#overview";
  const backLabel = returnTo.endsWith("#timeline") ? "返回时间线" : returnTo.endsWith("#compare") ? "返回对比" : "返回概览";
  const displayPeriod = clampPeriod(period, today);
  const header = <div className="web-heading">
    <div className="web-title">
      {domain ? <>
        <a className="web-icon" href={returnTo} aria-label={backLabel}><ArrowLeft size={18} aria-hidden /></a>
        <SiteMark domain={domain} /><h1 className="web-truncate" title={domain}>{domain}</h1>
      </> : <h1>{title}</h1>}
      <span className="web-date"><CalendarDays size={14} aria-hidden />{rangeTitle(snapshot?.range ?? getRange(displayPeriod, today, zone), zone)}{zone === "UTC" && " · UTC"}</span>
    </div>
    <DateControls period={displayPeriod} today={today} change={next => changeFilters(next, query)} />
    {!domain && !compare && <label className="web-search">
      <Search size={15} aria-hidden />
      <input type="search" placeholder="搜索网站" aria-label="按域名搜索网站" value={query}
        onChange={e => {
          // 一次连续输入只占一条历史记录。
          changeFilters(period, e.target.value, editingSearch.current);
          editingSearch.current = true;
        }}
        onBlur={() => { editingSearch.current = false; }}
        onKeyDown={e => { if (e.key === "Enter") editingSearch.current = false; }} />
    </label>}
  </div>;
  return <div className="web-dashboard">
    <header className="web-masthead">
      <div className="web-toolbar">
        <Navigation page={route.page} />
        {!settings && <div className="web-tools">
          {snapshot && !error && <span className="web-status" data-paused={paused || !!snapshot.status.desktop?.paused}>{snapshot.status.desktop?.paused ? "桌面端已暂停" : paused ? "已暂停" : "采集已开启"}</span>}
          <PauseControl paused={paused} desktopPaused={snapshot?.status.desktop?.paused} disabled={!snapshot || busy || error || waiting} onClick={() => void run(() => api.setPaused(!paused))} />
          <button type="button" className="web-icon" title="刷新" aria-label="刷新" onClick={reload}><RefreshCw size={15} aria-hidden /></button>
        </div>}
      </div>
    </header>
    <main className="web-main" aria-busy={waiting} inert={switching} onAnimationEnd={e => {
      if (e.target === e.currentTarget && e.animationName === "report-in" && !document.documentElement.hasAttribute("data-capturing")) {
        delete document.documentElement.dataset.direction;
      }
    }}>
      {settings ? view.result && <Settings initial={view.result.initialSettings} /> :
      <PageShell className="web-page" header={header} busy={waiting}>
        {notice && <div className="web-notice" role="status">{notice}<button type="button" className="web-icon" aria-label="关闭提示" onClick={() => setNotice("")}><X size={14} aria-hidden /></button></div>}
        {error ? <ReadError onRetry={reload} /> : !snapshot ? <p className="web-empty" role="status">正在读取网站记录…</p> :
          compare ? <Compare slice={view.route.slice} select={selectSlice} data={snapshot} zone={zone} selected={view.route.pair} setSelected={changePair} /> :
          <DashboardContent snapshot={snapshot} slice={view.route.slice} select={selectSlice} timeline={timeline} query={view.route.query} run={run} busy={busy || waiting} />}
      </PageShell>}
    </main>
  </div>;
}
