import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronLeft, ChevronRight, Clock3, Globe, Layers, PawPrint, PieChart,
  Timer, Trophy,
} from 'lucide-react';
import { formatClock, formatDate, formatDuration, formatPercent, type Zone } from './format';
import { NotebookScene, SiteMark } from './Icon';
import { siteHref, tones, type Rhythm } from './rhythm';
import { reduceMotion, Swap, useIndicator } from './Motion';
import '../ui-styles/insights.css';

function Duration({ ms }: { ms: number }) {
  const hours = Math.floor(ms / 3_600_000), minutes = Math.floor(ms / 60_000) % 60;
  if (ms < 60_000) return <>{ms > 0 && ms < 1000 ? '<1' : Math.floor(ms / 1000)}<small>秒</small></>;
  return <>{hours > 0 && <>{hours}<small>小时</small></>}{minutes > 0 && <>{minutes}<small>分</small></>}</>;
}

export function Metric(props: { ms: number } | { value: number | string; unit?: string }) {
  const label = 'ms' in props ? formatDuration(props.ms, true) : String(props.value);
  return <dd><Swap className="metric-roll" value={label}>
    {'ms' in props ? <Duration ms={props.ms} /> : <>{label}{props.unit && <small>{props.unit}</small>}</>}
  </Swap></dd>;
}

export function Metrics({ data, share }: { data: Rhythm; share?: number }) {
  return <dl className="flow-metrics">
    <div><dt><Clock3 />{data.selection ? '选中时长' : '前台时长'}</dt><Metric ms={data.total} /></div>
    {share === undefined ? <div><dt><Globe />访问网站</dt><Metric value={data.sites.length} unit="个" /></div>
      : <div><dt><PieChart />整期占比</dt><Metric value={formatPercent(share)} /></div>}
    <div><dt><Layers />浏览片段</dt><Metric value={data.count} unit="段" /></div>
    <div><dt><Timer />平均停留</dt><Metric ms={data.average} /></div>
  </dl>;
}

export function Journal({ data, zone, withDate, detail, filtered }: {
  data: Rhythm; zone: Zone; withDate: boolean; detail: boolean; filtered: boolean;
}) {
  const [page, setPage] = useState(0);
  const [reverse, setReverse] = useState(false);
  const { longest, sites, visible, total } = data;
  const top = sites[0];
  const frequent = sites.reduce((best, site) => best.segmentCount < site.segmentCount ? site : best, top);
  const stamp = (ms: number) => `${withDate ? `${formatDate(ms, zone)} ` : ''}${formatClock(ms, zone)}`;
  const site = (name: string) => detail ? null : <a className="web-truncate" href={siteHref(name)} title={name}>{name}</a>;
  const longTime = data.groups[0].duration;
  const route = data.route;
  const pages = !longest ? [{ label: '等你回来', value: '打个小盹', note: '有了浏览记录，这里就会写下新的发现。' }] : [
    { label: '最长的一次停留', value: <Duration ms={longest.durationMs} />,
      note: <>{site(longest.domain)}{!detail && ' · '}{stamp(longest.startedAt)} – {formatDate(longest.startedAt, zone) !== formatDate(longest.endedAt, zone) ? `${formatDate(longest.endedAt, zone)} ` : ''}{formatClock(longest.endedAt, zone)}</> },
    ...(!detail ? [
      { label: '停留最久的网站', value: formatPercent(top.share), note: <>{site(top.domain)} · 共 {formatDuration(top.durationMs, true)}</> },
      { label: '片段最多的网站', value: <>{frequent.segmentCount}<small>段</small></>,
        note: <>{site(frequent.domain)} · 平均 {formatDuration(frequent.durationMs / frequent.segmentCount, true)}</> },
    ] : []),
    ...(route && !detail && !filtered ? [{ label: '最常走的路线 · 间隔不超过 5 分钟', value: <>{route.count}<small>次</small></>,
      note: <span className="story-route">{site(route.from)} → {site(route.to)}</span> }] : []),
    { label: '长停留时间占比', value: formatPercent(longTime / total), note: <>至少 20 分钟的片段，共 {formatDuration(longTime, true)}。</> },
    { label: '最早的浏览记录', value: formatClock(visible[0].startedAt, zone),
      note: <>{withDate && formatDate(visible[0].startedAt, zone)}{!detail && withDate && ' · '}{site(visible[0].domain)}{detail && ` 停留了 ${formatDuration(visible[0].durationMs)}`}</> },
  ];
  const index = page % pages.length;
  const story = pages[index];
  function turn(by: number) {
    setReverse(by < 0);
    setPage((index + by + pages.length) % pages.length);
  }
  const storyKey = `${story.label}/${data.selection?.first}/${data.selection?.last}`;
  return <aside className="web-card web-note" aria-label="猫咪手记">
    <div className="web-card-title">
      <h2><PawPrint size={17} />猫咪手记</h2>
      {pages.length > 1 && <div className="story-nav">
        <button type="button" aria-label="上一条手记" onClick={() => turn(-1)}><ChevronLeft size={15} /></button>
        <span>{index + 1} / {pages.length}</span>
        <button type="button" aria-label="下一条手记" onClick={() => turn(1)}><ChevronRight size={15} /></button>
      </div>}
    </div>
    <div aria-live="polite">
      <Swap className="story-turn" value={storyKey} reverse={reverse}>
        <div className="story-copy"><span>{story.label}</span><strong>{story.value}</strong><p>{story.note}</p></div>
      </Swap>
    </div>
    <NotebookScene asleep={!longest} />
  </aside>;
}

export function Composition({ data }: { data: Rhythm }) {
  const [byCount, setByCount] = useState(false);
  const [preview, setHover] = useState<number>();
  const [pinned, setPinned] = useState<number>();
  const hover = preview ?? pinned;
  const pin = (i: number) => setPinned(i === pinned ? undefined : i);
  const groups = data.groups;
  const sum = byCount ? data.count : data.total;
  const share = (i: number) => sum ? (byCount ? groups[i].count : groups[i].duration) / sum : 0;
  let offset = 0;
  return <section className="web-card stay">
    <div className="web-card-title"><h2><PieChart />停留构成</h2>
      <div ref={useIndicator<HTMLDivElement>(byCount)} className="web-segmented" role="group" aria-label="停留构成指标">
        <button type="button" onClick={() => setByCount(false)} aria-pressed={!byCount}>时长</button>
        <button type="button" onClick={() => setByCount(true)} aria-pressed={byCount}>片段</button>
      </div>
    </div>
    <div className="stay-content" onMouseLeave={() => setHover(undefined)}>
      <div className="stay-ring" aria-hidden>
        <svg viewBox="0 0 120 120">
          <circle cx="60" cy="60" r="49" fill="none" stroke="var(--web-rule)" strokeWidth="13" />
          {groups.map((group, i) => {
            const length = share(i) * 100, start = offset;
            offset += length;
            const gap = length === 100 ? 0 : Math.min(.9, length * .3);
            return <circle key={i} cx="60" cy="60" r="49" fill="none" stroke={group.color} pathLength="100"
              strokeWidth={hover === i ? 19 : 15} strokeDasharray={`${length - gap} ${100 - length + gap}`}
              strokeDashoffset={-start - gap / 2} opacity={!length ? 0 : hover === undefined || hover === i ? 1 : .32}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(undefined)} onClick={() => pin(i)} />;
          })}
        </svg>
        <div key={hover}><strong>{hover === undefined ? data.count : formatPercent(share(hover))}</strong>
          {hover === undefined ? '浏览片段' : groups[hover].label}</div>
      </div>
      <div className="stay-list">{groups.map((g, i) => <button type="button" key={g.label} aria-pressed={pinned === i} data-active={hover === i}
        aria-label={`${g.label}，${g.range}，${g.count} 段，${formatDuration(g.duration)}，占${byCount ? '片段' : '时长'}的${formatPercent(share(i))}`}
        title={`${g.range} · ${g.count} 段 · ${formatDuration(g.duration)} · ${formatPercent(share(i))}`}
        onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(undefined)} onFocus={() => setHover(i)} onBlur={() => setHover(undefined)}
        onClick={() => pin(i)}>
        <i className="data-dot" style={{ background: g.color }} />{g.label}<span>{g.range}</span>
        <b>{hover === i ? (byCount ? `${g.count} 段` : formatDuration(g.duration, true)) : formatPercent(share(i))}</b>
      </button>)}</div>
    </div>
  </section>;
}

const sortKeys = { durationMs: '时长', segmentCount: '片段', longest: '单次最长' };
export function Ranking({ data }: { data: Rhythm }) {
  const [limit, setLimit] = useState(7);
  const [sort, setSort] = useState<keyof typeof sortKeys>('durationMs');
  const rows = useMemo(() => [...data.sites].sort((a, b) => b[sort] - a[sort]), [data.sites, sort]);
  const panel = useRef<HTMLElement>(null);
  const previous = useRef(new Map<HTMLAnchorElement, { top: number; motion?: Animation }>());
  useLayoutEffect(() => {
    const nodes = panel.current?.querySelectorAll<HTMLAnchorElement>('.web-rank');
    const reduced = reduceMotion();
    // Batch reads before writes and continue an interrupted reorder from its visible position.
    const positions = Array.from(nodes ?? [], node => {
      const before = previous.current.get(node);
      const top = node.offsetTop;
      const transform = before?.motion?.playState === 'running' ? getComputedStyle(node).transform : 'none';
      const offset = transform === 'none' ? 0 : new DOMMatrix(transform).m42;
      return { node, top, delta: before ? before.top + offset - top : 0 };
    });
    previous.current.forEach(({ motion }) => motion?.cancel());
    previous.current.clear();
    for (const { node, top, delta } of positions) {
      const motion = !reduced && Math.abs(delta) > .5 ? node.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
        { duration: 360, easing: 'cubic-bezier(.22,1,.36,1)' },
      ) : undefined;
      previous.current.set(node, { top, motion });
    }
  }, [rows, limit]);
  const max = data.sitePeak || 1;
  return <section className="web-card web-ranking" ref={panel}>
    <div className="web-card-title"><h2><Trophy />网站排行</h2>
      <div ref={useIndicator<HTMLDivElement>(sort)} className="web-segmented" role="group" aria-label="排行排序">
        {(Object.keys(sortKeys) as (keyof typeof sortKeys)[]).map(key => <button key={key} type="button" aria-pressed={sort === key}
          onClick={() => setSort(key)}>{sortKeys[key]}</button>)}
      </div>
    </div>
    {!rows.length ? <p className="web-empty">暂无网站记录</p> : <>
      <div className="rank-head"><span>#</span><span>网站</span><span>活跃分布</span><span>片段</span><span>{sort === 'longest' ? '单次最长' : '前台时长'}</span><span>时长占比</span></div>
      {rows.slice(0, limit).map(({ domain, share, durationMs, segmentCount, longest }, i) => {
        const color = data.series.find(s => s.name === domain)?.color ?? tones.at(-1);
        const values = data.bySite.get(domain);
        return <a href={siteHref(domain)} className="web-rank" key={domain} title={`${domain} · 平均 ${formatDuration(durationMs / segmentCount)} · 最长 ${formatDuration(longest)}`}>
          <span className="web-position">{String(i + 1).padStart(2, '0')}</span>
          <span className="rank-name"><SiteMark domain={domain} /><span className="web-truncate">{domain}</span></span>
          <span className="rank-sparks" aria-hidden>{data.bars.map((_, j) => {
            const value = values?.[j] ?? 0;
            const muted = data.selection && (j < data.selection.first || j > data.selection.last);
            return <i key={j} style={{ height: `${value * 100 / max}%`, background: value ? color : undefined, opacity: muted ? .18 : 1 }} />;
          })}</span>
          <span>{segmentCount}</span><b>{formatDuration(sort === 'longest' ? longest : durationMs, true)}</b>
          <span>{formatPercent(share)}</span><ChevronRight size={15} aria-hidden />
        </a>;
      })}
      {rows.length > limit && <button type="button" className="web-more" onClick={() => setLimit(limit + 20)}>更多网站<ChevronDown size={14} /></button>}
    </>}
  </section>;
}
