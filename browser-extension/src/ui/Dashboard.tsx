import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { reduceMotion, useIndicator } from "./Motion";
import {
  ArrowLeft, ArrowUpRight, ChartColumn, ChartGantt, ChevronRight, History, LocateFixed, Rows3,
  Eye, EyeOff, LayoutDashboard, PawPrint, RefreshCw, Search, Settings as SettingsIcon, Trash2, X,
} from "lucide-react";
import type { DomainStats, ExtensionStatus, StatsRange, TimelineItem } from "../shared/types";
import { requireDomain } from "../data-management/normalization";
import { api } from "./extensionAdapter";
import { dateKey, formatClock, formatDate, formatDuration, rangeTitle, type Bar, type Zone } from "./format";
import { Composition, Journal, Metrics, Ranking } from "./Insights";
import RhythmChart from "./RhythmChart";
import { dwellOf, knownBars, readSlice, rest, rhythm, siteHref, splitByDay, type Rhythm, type Slice } from "./rhythm";
import { dayLabel, fitPeriod, periodDays, periodRange, readPeriod, readWindow, samePeriod, writePeriod, type Period } from "./period";
import { around } from "./timeWindow";
import { DateControls } from "./DatePicker";
import { Pager, usePages } from "./Pager";
import TimelineView from "./TimelineView";
import TipLayer from "./Tip";
import Toast, { type Notice } from "./Toast";
import ConfirmDialog, { type Confirmation } from "./ConfirmDialog";
import { Brand, NotebookScene, SiteMark } from "./Icon";
import PageShell, { PauseControl, ReadError } from "./PageShell";
import Settings from "./Settings";
import Compare from "./Compare";
import { deletionNotice } from "../sync/api";
import "../ui-styles/base.css";
import "../ui-styles/dashboard.css";
import "../ui-styles/controls.css";

interface Snapshot {
  status: ExtensionStatus;
  range: StatsRange;
  stats: DomainStats[];
  items: TimelineItem[];
  period: Period;
  domain?: string;
}

function readPage(hash: string): { page: string; domain?: string } {
  if (hash === "settings" || hash === "timeline" || hash === "compare") return { page: hash };
  if (hash.startsWith("site/")) {
    try {
      return { page: "site", domain: requireDomain(decodeURIComponent(hash.slice(5))) };
    } catch { /* 非法链接回到概览 */ }
  }
  return { page: "overview" };
}

function readRoute() {
  const params = new URLSearchParams(location.search);
  const pair: [string, string] = [params.get("a") ?? "", params.get("b") ?? ""];
  return { ...readPage(location.hash.slice(1)), period: readPeriod(params), query: params.get("q") ?? "", pair,
    slice: readSlice(params.get("slice")), site: params.get("site") ?? undefined, win: readWindow(params.get("win")) };
}
type Route = ReturnType<typeof readRoute>;
const sameRoute = (a: Route, b: Route) => JSON.stringify(a) === JSON.stringify(b);

interface Report {
  request: { domain?: string; settings: boolean; periodKey: string };
  snapshot?: Snapshot;
  initialSettings?: ExtensionStatus["settings"];
  error?: boolean;
}

// 导航和筛选立即响应；内容和它的标题始终来自同一次读取，读完才一起换。
function usePresentedPage(route: Route, result?: Report) {
  const [view, setView] = useState<{ route: Route; result?: Report }>({ route });
  if (result && (view.result !== result || view.route !== route)) setView({ route, result });
  return view;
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

export type Moment = Pick<TimelineItem, "domain" | "startedAt" | "endedAt">;
/** 普通点击在页内跳转；中键或 Ctrl / ⌘ + 点击照常打开新标签页。 */
export type Jump = (item: Moment) => { href: string; onClick: (e: MouseEvent) => void };
export interface Chip { label: string; clear: () => void }

export function segmentTime(item: TimelineItem, zone: Zone, withDate: boolean, seconds = false) {
  const { startedAt, endedAt } = item;
  const nextDay = dateKey(startedAt, zone) !== dateKey(endedAt, zone);
  const prefix = withDate ? `${formatDate(startedAt, zone)} ` : "";
  return `${prefix}${formatClock(startedAt, zone, seconds)} – ${nextDay ? `${formatDate(endedAt, zone)} ` : ""}${formatClock(endedAt, zone, seconds)}`;
}

function Days({ items, zone, jump }: { items: TimelineItem[]; zone: Zone; jump: Jump }) {
  // 只记录用户手动改过的日期，后台刷新时保持原样。
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const days = useMemo(() => splitByDay(items, zone), [items, zone]);
  const pages = usePages(days, 10, "");
  return <>
    {pages.rows.map(({ day, total, items }, index) => {
      const open = toggled[day] ?? (!index && !pages.page);
      return <details key={day} className="web-day" open={open}>
        <summary onClick={e => { e.preventDefault(); setToggled({ ...toggled, [day]: !open }); }}>
          <ChevronRight size={15} aria-hidden />
          <strong>{formatDate(items[0].startedAt, zone)}</strong>
          <span>{items.length} 段</span><b>{formatDuration(total, true)}</b>
        </summary>
        {open && items.map(item => <div key={`${item.id}/${item.startedAt}`} className="web-segment" data-detail>
          <span className="web-interval">{formatClock(item.startedAt, zone, true)} – {dateKey(item.endedAt, zone) === day ? formatClock(item.endedAt, zone, true) : "24:00:00"}</span>
          <b>{formatDuration(item.durationMs)}</b>
          <a className="web-icon" {...jump(item)} aria-label="在时间线查看" data-tip="在时间线查看"><ArrowUpRight size={14} aria-hidden /></a>
        </div>)}
      </details>;
    })}
    <Pager {...pages} />
  </>;
}

/** 浏览片段。点网站名就地筛选，点 ↗ 去时间线上的那一刻。 */
export function Segments({ items, zone, withDate, preview = false, detail = false, chips = [], pick, jump, locate, more, reset, size }: {
  items: TimelineItem[]; zone: Zone; withDate: boolean; preview?: boolean; detail?: boolean;
  chips?: Chip[]; pick?: (domain: string) => void; jump: Jump; locate?: (item: TimelineItem) => void; more?: ReactNode; reset: string; size: number;
}) {
  const grouped = detail && withDate;
  const latest = useMemo(() => [...items].reverse(), [items]);
  const pages = usePages(latest, size, reset);
  const blank = pages.pages > 1 ? size - pages.rows.length : 0;
  return <section className="web-card web-segments" data-preview={preview} data-dates={withDate} aria-label={preview ? "最近浏览" : "浏览片段"}>
    <div className="web-card-title">
      <h2>{preview ? <><History />最近浏览</> : <><Rows3 />浏览片段</>}</h2>
      <span className="web-count">{items.length} 段</span>
      {!grouped && <Pager {...pages} />}
    </div>
    {(!!chips.length || more) && <div className="web-chips">
      {chips.map(({ label, clear }) => <button key={label} type="button" className="web-chip" aria-label={`取消筛选 ${label}`} onClick={clear}>
        <span className="web-truncate">{label}</span><X size={13} aria-hidden />
      </button>)}
      {more}
    </div>}
    {!items.length && <p className="web-empty">{chips.length ? "没有符合筛选的片段" : "暂无浏览片段"}</p>}
    {grouped ? <Days items={items} zone={zone} jump={jump} /> : pages.rows.map(item =>
      <div key={`${item.id}/${item.startedAt}`} className="web-segment" data-detail={detail}>
        {!detail && <button type="button" className="web-site-link" data-tip={item.domain} data-cut="" onClick={() => pick?.(item.domain)}>
          <SiteMark domain={item.domain} /><span className="web-truncate">{item.domain}</span>
        </button>}
        <span className="web-interval" data-tip={preview ? segmentTime(item, zone, true, true) : undefined}>
          {preview ? `${withDate ? formatDate(item.startedAt, zone) + " " : ""}${formatClock(item.startedAt, zone)}` : segmentTime(item, zone, withDate, true)}
        </span>
        <b>{formatDuration(item.durationMs, preview)}</b>
        {locate ? <button type="button" className="web-icon" aria-label="在上方定位" data-tip="在上方定位" onClick={() => locate(item)}><LocateFixed size={14} aria-hidden /></button>
          : <a className="web-icon" {...jump(item)} aria-label="在时间线查看" data-tip="在时间线查看"><ArrowUpRight size={14} aria-hidden /></a>}
      </div>)}
    {Array.from({ length: blank }, (_, i) => <div key={i} className="web-segment web-blank" aria-hidden />)}
  </section>;
}

export interface ChartState {
  columns: boolean; onColumns: (columns: boolean) => void;
  /** 单击柱进入那一天或那个小时。跨天的小时分布没有对应的一天，返回 undefined。 */
  drill: (bars: Bar[], hourly: boolean) => { label: string; run: (index: number) => void } | undefined;
}

function DashboardContent({ snapshot, query, busy, run, slice, select, chart, actionsHost, ask, site, pick, jump, clearSearch }: {
  snapshot: Snapshot; query: string; busy: boolean; chart: ChartState; jump: Jump; clearSearch: () => void;
  actionsHost: HTMLElement | null; ask: (prompt: Confirmation, confirm: () => void) => void;
  slice?: Slice; select: (slice?: Slice) => void; site?: string; pick: (domain?: string) => void;
  run: (operation: () => Promise<unknown>, notice?: Notice | string) => void;
}) {
  const { status, domain, range } = snapshot;
  const { timeZone: zone, ignoredDomains } = status.settings;
  const filter = domain ? "" : query.trim().toLowerCase();
  const withDate = dateKey(range.from, zone) !== dateKey(range.to - 1, zone);
  const [byHour, setByHour] = useState(false);
  const [hover, setHover] = useState<string>();
  const [dwell, setDwell] = useState<number>();
  const hourly = !withDate || (slice?.hourly ?? byHour);
  const data = useMemo(() => rhythm(snapshot.items, range, zone, hourly, slice, filter), [snapshot.items, range, zone, hourly, slice, filter]);
  const selected = !domain && data.all.some(row => row.domain === site) ? site : undefined;
  const listed = useMemo(() => data.visible.filter(item => (!selected || item.domain === selected) && (dwell === undefined || dwellOf(item.durationMs) === dwell)),
    [data.visible, selected, dwell]);
  const rule = domain && `*.${domain}`;
  const ignored = !!rule && ignoredDomains.includes(rule);
  const toggleIgnore = (ignore: boolean): Promise<unknown> => ignore ? api.ignoreDomain(rule!) : api.removeIgnoredDomain(rule!);
  const actions = rule && actionsHost && createPortal(<div className="web-detail-actions">
    <button type="button" className="web-link" disabled={busy} onClick={() => run(() => toggleIgnore(!ignored), {
      text: ignored ? "已恢复计时" : "已加入忽略名单，已有记录会保留",
      action: { label: "撤销", run: () => run(() => toggleIgnore(ignored)) },
    })}>
      {ignored ? <Eye size={15} aria-hidden /> : <EyeOff size={15} aria-hidden />}
      {ignored ? "取消忽略" : "忽略此网站及子域名"}
    </button>
    {!!snapshot.items.length && (data.selection ? <button type="button" className="web-link" onClick={() => select()}>清除时段筛选以管理整日记录</button> :
      <button type="button" className="web-link web-danger" disabled={busy} onClick={() => ask({
        title: "删除浏览记录？", action: "删除记录",
        description: `删除 ${domain} 在 ${rangeTitle(range, zone)}（${zone === "UTC" ? "UTC" : "本地时间"}）的浏览记录。${deletionNotice}`,
      }, () => run(() => api.deleteData({ domain, range }), "已删除所选日期内的记录"))}>
        <Trash2 size={15} aria-hidden />删除所选日期的记录
      </button>)}
  </div>, actionsHost);
  if (!snapshot.items.length) return <>{actions}<Quiet snapshot={snapshot} busy={busy} resume={() => run(() => api.setPaused(false))} /></>;
  if (!data.all.length) return <NoMatch clear={clearSearch} />;
  const active = hover ?? selected;
  const chips: Chip[] = [
    ...(selected ? [{ label: selected, clear: () => pick() }] : []),
    ...(dwell === undefined ? [] : [{ label: `${data.groups[dwell].label} ${data.groups[dwell].range}`, clear: () => setDwell(undefined) }]),
  ];
  const reset = `${rangeTitle(range, zone)}/${JSON.stringify(slice)}/${filter}/${selected}/${dwell}`;
  return <>
    {actions}
    <div className="web-grid">
      <div className="web-col">
        <section className="web-card web-hero" aria-label="前台时长与趋势">
          <Metrics data={data} share={domain ? snapshot.stats.find(row => row.domain === domain)?.share ?? 0 : undefined} />
          <RhythmChart columns={chart.columns} onColumns={chart.onColumns} bars={data.bars} hourly={hourly} series={data.series}
            known={knownBars(data.bars, hourly, status.now, zone)} open={chart.drill(data.bars, hourly)}
            emphasis={seriesOf(data, active)} picked={selected} onHover={setHover} onPick={name => { if (!domain) pick(name); }}
            selection={data.selection} singleDay={!withDate} onSelect={next => { if (withDate) setByHour(hourly); select(next); }}
            onDimension={next => { if (next !== hourly) { setByHour(next); select(); } }} />
        </section>
        {domain ? <Segments key={`${domain}/${rangeTitle(range, zone)}`} items={listed} zone={zone} withDate={withDate} detail jump={jump} chips={chips} reset={reset} size={12} />
          : <Ranking data={data} selected={selected} hover={hover} onHover={setHover} pick={pick} />}
      </div>
      <div className="web-col">
        <Journal data={data} zone={zone} withDate={withDate} detail={!!domain} filtered={!!filter} pick={pick} jump={jump} />
        <Composition data={data} picked={dwell} pick={setDwell} />
        {!domain && <Segments items={listed} zone={zone} preview withDate={withDate} chips={chips} pick={pick} jump={jump} reset={reset} size={8}
          more={selected && <a className="web-link" href={siteHref(selected)}>网站详情<ArrowUpRight size={14} aria-hidden /></a>} />}
      </div>
    </div>
  </>;
}

/** 小网站在图上归入“其他”。 */
export const seriesOf = (data: Rhythm, domain?: string) => !domain || data.series.some(s => s.name === domain) ? domain : rest;

export function NoMatch({ clear }: { clear: () => void }) {
  return <div className="web-card web-empty web-nomatch" role="status">找不到匹配的网站
    <button type="button" className="web-link" onClick={clear}>清除搜索</button></div>;
}

function Quiet({ snapshot: { status, period, domain }, busy, resume }: { snapshot: Snapshot; busy: boolean; resume: () => void }) {
  const paused = status.settings.paused;
  const today = period.kind === "day" && !period.day;
  return <section className="web-card web-note web-quiet" role="status">
    <div className="web-card-title"><h2><PawPrint />猫咪手记</h2></div>
    <strong>{domain ? "这个网站没有记录" : "这段时间，猫咪打了个盹"}</strong>
    <p>{status.desktop?.paused ? "桌面端已暂停采集。可在 Snoop 中恢复或在设置中断开连接。" : paused ? "采集已暂停。恢复后，打开普通网页就会开始计时。" :
      today ? "在普通网页停留一会儿再回来，看看今天的第一段浏览轨迹。" : "所选日期没有浏览记录。试试其他日期，或在设置中导入备份。"}</p>
    {paused && !status.desktop?.paused ? <button type="button" className="web-link" disabled={busy} onClick={resume}>开启计时<ArrowUpRight size={15} /></button> :
      <a className="web-link" href="#settings">查看计时设置<ArrowUpRight size={15} /></a>}
    <NotebookScene asleep />
  </section>;
}

export default function Dashboard() {
  const [route, setRoute] = useState(readRoute);
  const routeRef = useRef(route);
  const lastHref = useRef(location.href);
  const { domain: requestedDomain, period, query } = route;
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const wantsSettings = route.page === "settings";
  const periodKey = JSON.stringify(period);
  const request = useMemo(() => ({ domain: requestedDomain, settings: wantsSettings, periodKey }),
    [requestedDomain, wantsSettings, periodKey]);
  const [result, setResult] = useState<Report>();
  const [columns, setColumns] = useState(false);
  const [sync, setSync] = useState<{ busy?: boolean; text: string }>({ text: "" });
  const clicked = useRef<number>(undefined);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const [actionsHost, setActionsHost] = useState<HTMLSpanElement | null>(null);
  const [confirmation, setConfirmation] = useState<{ prompt: Confirmation; confirm: () => void }>();
  const masthead = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const current = result?.request === request ? result : undefined;
  const view = usePresentedPage(route, current);
  const { page, domain } = view.route;
  const settings = page === "settings";
  const timeline = page === "timeline";
  const compare = page === "compare";
  const snapshot = view.result?.snapshot;
  const failed = !!view.result?.error;
  const error = failed && !snapshot;
  const switching = page !== route.page || domain !== requestedDomain;
  const waiting = !current || switching;
  const zone = snapshot?.status.settings.timeZone ?? "local";
  const today = dateKey(snapshot?.status.now ?? Date.now(), zone);
  const paused = snapshot?.status.settings.paused ?? false;
  const reload = () => setRefresh(n => n + 1);
  const closeNotice = useCallback(() => setNotice(undefined), []);

  function refreshNow() {
    if (sync.busy) return;
    clicked.current = performance.now();
    setSync({ busy: true, text: "正在刷新…" });
    reload();
  }

  useEffect(() => {
    if (sync.busy || !sync.text) return;
    const timer = window.setTimeout(() => setSync({ text: "" }), 4000);
    return () => clearTimeout(timer);
  }, [sync]);

  // 切页只做一次很短的淡入；连续切换时直接到位。
  const entered = useRef({ key: `${page}/${domain}`, at: 0 });
  useLayoutEffect(() => {
    const key = `${page}/${domain}`, now = performance.now();
    if (entered.current.key === key) return;
    const quick = now - entered.current.at < 300;
    entered.current = { key, at: now };
    if (!quick && !reduceMotion()) main.current?.animate(
      [{ opacity: .55, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 150, easing: "ease-out" });
  }, [page, domain]);

  // 吸顶区域的实际高度随换行变化，页头位置和键盘聚焦的滚动留白都以它为准。
  useLayoutEffect(() => {
    const root = document.documentElement;
    const top = masthead.current!;
    const heading = document.querySelector<HTMLElement>(".page-shell__header--sticky");
    const measure = () => {
      // 换行后太高就只吸顶栏（或都不吸），不让固定区域挡住内容。
      const pinTop = top.offsetHeight <= window.innerHeight / 4;
      const height = pinTop ? top.offsetHeight : 0;
      const pinHeading = !!heading && pinTop && window.innerWidth >= 820 &&
        height + heading.offsetHeight <= Math.min(150, window.innerHeight / 4);
      top.toggleAttribute("data-unpinned", !pinTop);
      heading?.toggleAttribute("data-unpinned", !pinHeading);
      root.style.setProperty("--masthead-height", `${height}px`);
      root.style.setProperty("--sticky-height", `${height + (pinHeading ? heading!.offsetHeight : 0)}px`);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(top);
    if (heading) resize.observe(heading);
    window.addEventListener("resize", measure);
    return () => { resize.disconnect(); window.removeEventListener("resize", measure); };
  }, [settings]);

  // 筛选只改当前这条历史；下钻和跳转才新增一条，浏览器后退就能回到跳转前的完整状态。
  const apply = useCallback((url: URL, push = false) => {
    if (url.href === location.href) return;
    const state = history.state ?? {};
    const before = routeRef.current;
    if (push) {
      const keep = url.hash === location.hash && state.returnTo ? { returnTo: state.returnTo } : {};
      history.pushState({ visited: true, ...keep }, "", url);
    } else history.replaceState(state, "", url);
    lastHref.current = url.href;
    const next = readRoute();
    if (sameRoute(before, next)) return;
    routeRef.current = next;
    setRoute(next);
    if (push && (next.page !== before.page || next.domain !== before.domain)) window.scrollTo(0, 0);
  }, []);
  const change = useCallback((params: Record<string, string | undefined>) => {
    const url = new URL(location.href);
    for (const [key, value] of Object.entries(params)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    apply(url);
  }, [apply]);
  function periodUrl(next: Period) {
    const url = new URL(location.href);
    writePeriod(url.searchParams, next);
    url.searchParams.delete("slice");
    url.searchParams.delete("win");
    return url;
  }
  const selectSlice = useCallback((slice?: Slice) =>
    change({ slice: slice && `${slice.hourly ? "hour" : "day"}.${slice.first}.${slice.last}`, win: undefined }), [change]);
  const saveWindow = useCallback((win?: StatsRange) => change({ win: win && `${win.from}-${win.to}`, slice: undefined }), [change]);
  // 再点一次同一个网站就取消选中。
  const pick = useCallback((site?: string) => change({ site: site === routeRef.current.site ? undefined : site }), [change]);
  const jumped = (text: string) => setNotice({ text, action: { label: "返回", run: () => history.back() } });

  function momentUrl(from: number, to: number, site?: string) {
    const url = periodUrl(fitPeriod({ kind: "day", day: dateKey(from, zone) }, today));
    url.searchParams.set("win", `${from}-${to}`);
    if (site) url.searchParams.set("site", site);
    url.hash = "timeline";
    return url;
  }
  const jump: Jump = ({ domain, startedAt, endedAt }) => {
    const win = around(startedAt, endedAt);
    const url = momentUrl(Math.round(win.from), Math.round(win.to), domain);
    // 窗口可能提前到前一天，日期仍以片段开始那天为准。
    writePeriod(url.searchParams, fitPeriod({ kind: "day", day: dateKey(startedAt, zone) }, today));
    return { href: url.href, onClick: e => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      apply(url, true);
      jumped(`已跳转到 ${formatDate(startedAt, zone)} ${formatClock(startedAt, zone)} 的时间线`);
    } };
  };
  const drill: ChartState["drill"] = (bars, hourly) => {
    if (!hourly) return { label: "看当天", run: i => {
      const { firstDay, lastDay } = bars[i];
      apply(periodUrl(firstDay === lastDay ? fitPeriod({ kind: "day", day: firstDay }, today) : { kind: "range", first: firstDay, last: lastDay }), true);
      jumped(`已切换到 ${dayLabel(firstDay, today)}${firstDay === lastDay ? "" : ` – ${dayLabel(lastDay, today)}`}`);
    } };
    if (bars[0].firstDay !== bars[0].lastDay) return;
    return { label: "看时间线", run: i => {
      const start = Date.parse(`${bars[0].firstDay}T${bars[i].tick}:00:00${zone === "UTC" ? "Z" : ""}`);
      apply(momentUrl(start, start + 3_600_000, domain), true);
      jumped(`已跳转到 ${bars[i].tick}:00 的时间线`);
    } };
  };

  // Esc 由近及远：先清时段，再取消选中的网站。弹层、对话框和输入框各自处理自己的 Esc。
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const { slice, site, win, page } = routeRef.current;
      if (page === "settings") return;
      if (slice || (page === "timeline" && win)) change({ slice: undefined, win: undefined });
      else if (site) change({ site: undefined });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [change]);

  useEffect(() => {
    const initialState = history.state && typeof history.state === "object" ? history.state : {};
    if (!initialState.visited) {
      history.replaceState({ ...initialState, visited: true }, "");
    }
    function syncRoute(event: HashChangeEvent | PopStateEvent) {
      const next = readRoute();
      const state = history.state && typeof history.state === "object" ? history.state : {};
      // 导航吸顶后可以在页面中段切页；新进入的页面从顶部看起，后退/前进仍由浏览器恢复位置。
      if (!state.visited && (next.page !== routeRef.current.page || next.domain !== routeRef.current.domain)) window.scrollTo(0, 0);
      // 保留原生锚点跳转；仅在首次进入新条目时记录 returnTo，后退/前进不覆写。
      if (!state.visited) {
        const fromUrl = event instanceof HashChangeEvent ? event.oldURL : lastHref.current;
        let returnTo = state.returnTo;
        if (next.page === "site" && !returnTo) {
          const from = new URL(fromUrl);
          if (readPage(from.hash.slice(1)).page !== "site") {
            if (!from.hash || from.hash.startsWith("#site/")) from.hash = "overview";
            returnTo = from.href;
          }
        }
        history.replaceState(returnTo ? { ...state, visited: true, returnTo, direct: true } : { ...state, visited: true }, "");
      }
      lastHref.current = location.href;
      if (sameRoute(routeRef.current, next)) return;
      routeRef.current = next;
      setRoute(next);
      setNotice(undefined);
      setConfirmation(undefined);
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
    const period: Period = JSON.parse(request.periodKey);
    let cancelled = false;
    let pending = false;
    const manual = clicked.current;
    clicked.current = undefined;
    let settled = false;
    let feedback: number | undefined;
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
        const effective = fitPeriod(period, currentToday);
        if (!samePeriod(effective, period)) {
          const url = new URL(location.href);
          writePeriod(url.searchParams, effective);
          // 只是换个写法（如今天的日期）时，保留链接里的时段和窗口。
          if (periodDays(effective, currentToday).join() !== periodDays(period, currentToday).join()) {
            url.searchParams.delete("slice");
            url.searchParams.delete("win");
          }
          apply(url);
          return;
        }
        const range = periodRange(effective, currentToday, zone);
        const [stats, items] = await Promise.all([domain ? api.getSiteStats(range) : [], api.getTimeline(range, domain)]);
        if (!cancelled) {
          setResult({ request, snapshot: { status, range, stats, items, period: effective, domain } });
        }
        return `已更新 ${formatClock(status.now, zone)}`;
      } catch {
        if (!cancelled) setResult(prev => prev?.request === request && prev.snapshot
          ? { ...prev, error: true } : { request, error: true });
        return "刷新失败";
      } finally {
        pending = false;
      }
    }
    const first = load();
    // 只有手动刷新给出提示；太快时也保留一小段时间，让人看得出刷过了。
    if (manual !== undefined) void first.then(text => {
      if (cancelled) return;
      feedback = window.setTimeout(() => {
        settled = true;
        setSync({ text: text ?? "" });
      }, Math.max(0, 600 - (performance.now() - manual)));
    });
    if (settings) return () => { cancelled = true; };
    const timer = window.setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      clearTimeout(feedback);
      if (manual !== undefined && !settled) setSync({ text: "" });
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("focus", load);
    };
  }, [request, refresh, apply]);

  async function run(operation: () => Promise<unknown>, success?: Notice | string) {
    setBusy(true);
    setNotice(undefined);
    try {
      await operation();
      if (success) setNotice(typeof success === "string" ? { text: success } : success);
      reload();
    } catch {
      setNotice({ text: "操作未完成，请稍后重试", error: true });
    } finally {
      setBusy(false);
    }
  }

  const shown = view.route.period;
  const title = compare ? "网站对比" : timeline ? "时间线" : shown.kind === "day" && !shown.day ? "今日概览" : "浏览概览";
  const tabTitle = settings ? "设置" : domain ?? title;
  useEffect(() => { document.title = `${tabTitle} · Snoop`; }, [tabTitle]);
  const returnTo: string = history.state?.returnTo ?? "#overview";
  const backLabel = returnTo.endsWith("#timeline") ? "返回时间线" : returnTo.endsWith("#compare") ? "返回对比" : "返回概览";
  const chart: ChartState = { columns, onColumns: setColumns, drill };
  const clearSearch = () => change({ q: undefined });
  const header = <div className="web-heading">
    <div className="web-title">
      {domain ? <>
        <a className="web-icon" href={returnTo} aria-label={backLabel} data-tip={backLabel} onClick={e => {
          // 上一条历史就是来处时直接后退，滚动位置和筛选都还在。
          if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          if (history.state?.direct) history.back();
          else apply(new URL(returnTo, location.href), true);
        }}><ArrowLeft size={18} aria-hidden /></a>
        <SiteMark domain={domain} /><h1 className="web-truncate" data-tip={domain} data-cut="">{domain}</h1>
      </> : <h1>{title}</h1>}
      {domain && <span ref={setActionsHost} className="web-actions-host" />}
    </div>
    <DateControls period={fitPeriod(period, today)} today={today} utc={zone === "UTC"} change={next => apply(periodUrl(next))} />
    {!domain && !compare && <label className="web-search">
      <Search size={15} aria-hidden />
      <input type="search" placeholder="搜索网站" aria-label="按域名搜索网站" value={query}
        onChange={e => change({ q: e.target.value })}
        onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); clearSearch(); } }} />
    </label>}
  </div>;
  return <div className="web-dashboard">
    <header ref={masthead} className="web-masthead">
      <div className="web-toolbar">
        <Navigation page={route.page} />
        <div ref={setTools} className="web-tools">
          {!settings && <>
            <span className="web-refreshed" role="status">{sync.text}</span>
            <button type="button" className="web-icon web-refresh" data-tip="刷新" aria-label="刷新" aria-busy={sync.busy} onClick={refreshNow}><RefreshCw size={15} aria-hidden /></button>
            {snapshot && !failed && <span className="web-status" data-paused={paused || !!snapshot.status.desktop?.paused}>{snapshot.status.desktop?.paused ? "桌面端已暂停" : paused ? "已暂停" : "采集已开启"}</span>}
            <PauseControl paused={paused} desktopPaused={snapshot?.status.desktop?.paused} disabled={!snapshot || busy || failed || waiting} onClick={() => void run(() => api.setPaused(!paused))} />
          </>}
        </div>
      </div>
    </header>
    <main ref={main} className="web-main" aria-busy={waiting} inert={switching}>
      {settings ? view.result && <Settings initial={view.result.initialSettings} tools={tools} /> :
      <PageShell className="web-page" header={header} busy={waiting} stickyHeader>
        {failed && snapshot && <div className="web-error web-stale" role="alert">
          刷新失败，当前显示的是 {formatClock(snapshot.status.now, zone)} 的数据
          <button type="button" onClick={refreshNow}><RefreshCw size={14} aria-hidden />重试</button>
        </div>}
        {error ? <ReadError onRetry={refreshNow} /> : !snapshot ? <p className="web-empty" role="status">正在读取网站记录…</p> :
          compare ? <Compare chart={chart} now={snapshot.status.now} slice={view.route.slice} select={selectSlice} data={snapshot} zone={zone} selected={view.route.pair}
            setSelected={([a, b]) => change({ a, b })} /> :
          timeline && snapshot.items.length ? <TimelineView key={rangeTitle(snapshot.range, zone)} chart={chart} items={snapshot.items} range={snapshot.range} now={snapshot.status.now} zone={zone}
            query={view.route.query} clearSearch={clearSearch} site={view.route.site} pick={pick} jump={jump} slice={view.route.slice} saved={view.route.win} save={saveWindow} /> :
          <DashboardContent chart={chart} actionsHost={actionsHost} site={view.route.site} pick={pick} jump={jump} clearSearch={clearSearch}
            ask={(prompt, confirm) => setConfirmation({ prompt, confirm })} snapshot={snapshot} slice={view.route.slice} select={selectSlice} query={view.route.query} run={run} busy={busy || waiting} />}
      </PageShell>}
    </main>
    {notice && <Toast key={notice.text} notice={notice} close={closeNotice} />}
    <TipLayer />
    {confirmation && <ConfirmDialog prompt={confirmation.prompt} close={() => setConfirmation(undefined)} confirm={confirmation.confirm} />}
  </div>;
}
