import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, EyeOff, Globe, Settings, Undo2 } from "lucide-react";
import type { DomainStats, ExtensionStatus } from "../shared/types";
import { api, getExtensionInfo, openDashboard } from "./extensionAdapter";
import { phaseLabel } from "../sync/api";
import { domainMatchesIgnored } from "../core/domain";
import { Swap } from "./Motion";
import { calendarRange, dateKey, formatDuration, formatPercent } from "./format";
import { tones } from "./rhythm";
import { SnoopCatFace } from "./SnoopCatFace";
import { Brand, SiteMark } from "./Icon";
import { PauseControl, ReadError } from "./PageShell";
import TipLayer from "./Tip";
import "../ui-styles/base.css";
import "../ui-styles/popup.css";

interface Snapshot {
  status: ExtensionStatus;
  stats: DomainStats[];
  day: string;
}

function siteHref(domain: string) {
  return `dashboard.html#site/${encodeURIComponent(domain)}`;
}

function Elapsed({ ms }: { ms: number }) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const digits = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
  return <time className="pulse-clock" aria-label={formatDuration(ms)} dateTime={`PT${seconds}S`}>
    {digits.split('').map((digit, i) => <span aria-hidden key={i} data-colon={digit === ':'}><i key={digit}>{digit}</i></span>)}
  </time>;
}

function Lookout({ awake }: { awake: boolean }) {
  return <svg aria-hidden viewBox="0 0 126 85" className="pulse-cat">
    <g fill="#fff3bf" className="pulse-stars">
      <path d="M15 25q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8M102 6q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7" />
      <circle cx="32" cy="12" r="1.7"/><circle cx="117" cy="33" r="1.8"/>
    </g>
    <g transform="translate(66 55) scale(.4)">
      <g className="pulse-head"><SnoopCatFace expression={awake ? 'awake' : 'sleeping'} outlineWidth={5.5} />
        <path d="M-95 14l-16-6m16 18-17 3m204-15 18-6M94 26l17 3" stroke="#49323a" strokeWidth="5" strokeLinecap="round" />
      </g>
    </g>
    {[-1, 1].map(side => <g key={side} transform={`translate(${66 + side * 23} 77)`} stroke="#49323a" strokeLinecap="round">
      <path fill="#fbeed7" strokeWidth="2.2" d="M-10 1c0-12 20-12 20 0 0 7-20 7-20 0Z" />
      <path strokeWidth="1.6" d="M-3 1v3M3 1v3" />
    </g>)}
  </svg>;
}

function Today({ rows, total, utc }: { rows: DomainStats[]; total: number; utc: boolean }) {
  const [active, setActive] = useState<number>();
  const top = rows.slice(0, 5);
  const shares = top.map(row => row.durationMs / total);
  const others = rows.slice(5).reduce((sum, row) => sum + row.durationMs, 0);
  if (others) shares.push(others / total);
  return <section className="web-popup-stats" onMouseLeave={() => setActive(undefined)}>
    <h2>今日浏览{utc && ' · UTC'}<span>{rows.length} 个网站</span><strong>{formatDuration(total, true)}</strong></h2>
    {rows.length ? <>
      <div className="pulse-ribbon" aria-label="今日网站时长占比">
        {shares.map((share, i) => <a key={i} href={top[i] ? siteHref(top[i].domain) : 'dashboard.html#overview'}
          data-tip={`${top[i]?.domain ?? '其他'} · ${formatPercent(share)}`} aria-label={`${top[i]?.domain ?? '其他'} ${formatPercent(share)}`}
          style={{ flexGrow: share, background: tones[i] }} data-dim={active !== undefined && active !== i}
          onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(undefined)} onFocus={() => setActive(i)} onBlur={() => setActive(undefined)} />)}
      </div>
      {top.map((row, i) => <a key={row.domain} className="web-rank" href={siteHref(row.domain)} data-tip={row.domain} data-cut="" data-active={active === i}
        onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(undefined)} onFocus={() => setActive(i)} onBlur={() => setActive(undefined)}>
        <i className="data-dot" style={{ background: tones[i] }} />
        <SiteMark domain={row.domain} /><span className="web-truncate">{row.domain}</span>
        <b>{formatDuration(row.durationMs, true)}</b><span>{formatPercent(shares[i])}</span>
      </a>)}
    </> : <p className="web-empty">今天还没有网站记录</p>}
  </section>;
}

export default function Popup() {
  const { version, dev } = getExtensionInfo();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [readError, setReadError] = useState(false);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [refresh, setRefresh] = useState(0);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    async function load() {
      try {
        const status = await api.getStatus();
        if (disposed) return;
        const zone = status.settings.timeZone;
        const day = dateKey(status.now, zone);
        const stats = await api.getSiteStats(calendarRange(day, day, zone));
        if (disposed) return;
        setSnapshot({ status, day, stats });
        setNow(Date.now());
        setReadError(false);
      } catch {
        if (!disposed) setReadError(true);
      }
      if (!disposed) timer = window.setTimeout(load, 5000);
    }
    void load();
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { disposed = true; clearTimeout(timer); clearInterval(clock); };
  }, [refresh]);

  const status = snapshot?.status;
  const desktop = status?.desktop;
  const paused = status?.settings.paused || !!desktop?.paused;
  const session = paused ? null : status?.current.session;
  const context = status?.current.context;
  const domain = context?.domain ?? session?.domain;
  const host = context?.host ?? domain;
  const ignored = status?.settings.ignoredDomains.find(rule => rule === host || (rule.startsWith("*.") &&
    (host === rule.slice(2) || host?.endsWith(rule.slice(1)))));
  const remoteIgnored = !!host && !!desktop && domainMatchesIgnored(host, desktop.ignoredDomains);
  const choices = menu && !!host && !!domain && !ignored && !remoteIgnored;
  const panel = choices ? "choices" : ignored ? "ignored" : !domain ? "idle" : paused ? "paused" : "watch";
  const stats = snapshot?.stats ?? [];
  const zone = status?.settings.timeZone ?? "local";
  const today = dateKey(now, zone);
  const rollover = snapshot && today !== snapshot.day;
  useEffect(() => { setMenu(false); }, [host, ignored]);
  useEffect(() => {
    if (rollover && !readError) setRefresh(value => value + 1);
  }, [rollover, readError]);

  // 后台汇总已包含活动片段；只补显示快照之后的几秒，不在前端写入计时。
  const delta = session && status && !rollover ? Math.max(0, Math.min(now - status.now, 5000)) : 0;
  const rows = stats.map(row => row.domain === session?.domain ? { ...row, durationMs: row.durationMs + delta } : row);
  if (session && delta > 0 && !rows.some(row => row.domain === session.domain)) {
    rows.push({ domain: session.domain, durationMs: delta, segmentCount: 1, share: 0 });
  }
  rows.sort((a, b) => b.durationMs - a.durationMs);
  const total = rows.reduce((sum, row) => sum + row.durationMs, 0);
  const siteTime = rows.find(row => row.domain === domain)?.durationMs ?? 0;

  // 时长按注册域名累计；标题是子域名时要写明，免得误以为只算这个子域。
  const siteToday = <>
    {host === domain ? <dt>今日本站</dt>
      : <dt className="web-truncate" data-tip={`按主域名 ${domain} 统计，包含子域名`}>今日 {domain}</dt>}
    <dd>{formatDuration(siteTime, true)}</dd>
  </>;

  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    setActionError("");
    try {
      await operation();
      setRefresh(value => value + 1);
    } catch {
      setActionError("操作未完成，请重试");
    } finally {
      setBusy(false);
    }
  }

  return <main className="web-popup" onClick={e => {
    // 普通点击复用已打开的统计页；中键或 Ctrl / ⌘ + 点击仍开新标签页。
    const link = e.target instanceof Element ? e.target.closest("a") : null;
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void openDashboard(link.href);
  }} onKeyDown={e => {
    if (e.key === "Escape" && menu) {
      e.preventDefault();
      setMenu(false);
      menuButtonRef.current?.focus();
    }
  }}>
    <header className="web-popup-head">
      <Brand />
      {version && (
        <span className="web-version" data-tip={dev ? "开发版" : undefined}>
          v{version}{dev ? " dev" : ""}
        </span>
      )}
      <span className="web-status" data-paused={!session || readError}>
        {readError ? "读取失败" : !status ? "读取中" : paused ? "已暂停" : ignored || remoteIgnored ? "已忽略" : session ? "采集中" : "等待浏览"}
      </span>
      <a className="web-icon" aria-label="设置" data-tip="设置" href="dashboard.html#settings">
        <Settings size={17} aria-hidden />
      </a>
    </header>
    {readError ? <ReadError onRetry={() => setRefresh(n => n + 1)} /> : !status || rollover ? (
      <p className="web-empty" role="status">正在读取今日记录…</p>
    ) : <>
      <section className="web-now" aria-label="当前网站" data-active={!!session} data-menu={choices} data-ignored={!!ignored || remoteIgnored}>
        <span aria-hidden className="now-shade" />
        <Lookout awake={!!session} />
        <div className="web-now-site">
          {domain ? <a className="web-now-link" href={siteHref(domain)}
            data-tip={`查看 ${domain} 的统计`}>
            <SiteMark domain={domain} />
            <strong className="web-truncate">{host}</strong>
            <ChevronRight size={14} aria-hidden />
          </a> : <>
            <Globe size={21} aria-hidden />
            <strong>{paused ? "采集已暂停" : "当前页面不计时"}</strong>
          </>}
          {host && domain && !ignored && !remoteIgnored && <button ref={menuButtonRef} type="button" className="web-link" disabled={busy}
            aria-expanded={menu} onClick={() => setMenu(!menu)}><EyeOff size={14} aria-hidden />{menu ? "取消" : "忽略本站"}</button>}
        </div>
        <Swap className="now-panel" reverse={!choices} value={panel}>
          {choices ? <div className="web-ignore-choices">
            <button type="button" disabled={busy} onClick={() => void run(() => api.ignoreDomain(host))}>
              仅忽略 <b className="web-truncate" data-tip={host} data-cut="">{host}</b>
            </button>
            <button type="button" disabled={busy} onClick={() => void run(() => api.ignoreDomain(`*.${domain}`))}>
              忽略 <b className="web-truncate" data-tip={domain} data-cut="">{domain}</b> 及子域名
            </button>
          </div> : ignored ? <div>
            <div className="web-undo" role="status">
              <span className="web-truncate" data-tip={ignored} data-cut="">已忽略 {ignored}</span>
              <button type="button" className="web-link" disabled={busy} onClick={() => void run(() => api.removeIgnoredDomain(ignored))}><Undo2 size={14} aria-hidden />取消忽略</button>
            </div>
            <p>不再计时，已有记录保留。</p>
            {siteTime > 0 && <dl className="web-today">{siteToday}</dl>}
          </div> : remoteIgnored ? <div>
            <p>桌面端已忽略这个网站，不再计时，已有记录保留。</p>
            {siteTime > 0 && <dl className="web-today">{siteToday}</dl>}
          </div> : domain ? <dl className="web-stopwatch">
            <div><dt>本次停留</dt><dd>{session ? <Elapsed ms={now - session.startedAt} /> : paused ? "已暂停" : "等待计时"}</dd></div>
            <div>{siteToday}</div>
          </dl> : <p>{paused ? "已有记录仍可查看，恢复后继续计时。" : "切换到普通网页后，自动统计前台时长。"}</p>}
        </Swap>
      </section>
      <Today rows={rows} total={total} utc={zone === "UTC"} />
    </>}
    {actionError && <div className="web-error" role="alert">{actionError}</div>}
    {desktop && <a className="web-link web-desktop-status" href="dashboard.html#settings">
      Snoop 桌面端 · {phaseLabel[desktop.phase]}{desktop.paused && ' · 采集已暂停'}<ChevronRight size={13} aria-hidden />
    </a>}
    <footer className="web-popup-foot">
      <PauseControl paused={!!status?.settings.paused} desktopPaused={desktop?.paused} disabled={busy || !status || readError} onClick={() => void run(() => api.setPaused(!status?.settings.paused))} />
      <a className="web-link" href="dashboard.html#overview">查看完整统计<ArrowUpRight size={16} aria-hidden /></a>
    </footer>
    <TipLayer />
  </main>;
}
