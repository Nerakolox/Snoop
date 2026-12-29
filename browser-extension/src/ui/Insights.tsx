import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Clock3, Globe, Layers, PawPrint, PieChart,
  Timer, Trophy,
} from 'lucide-react';
import { formatClock, formatDate, formatDuration, formatPercent, type Zone } from './format';
import { NotebookScene, SiteMark } from './Icon';
import type { Jump } from './Dashboard';
import { ShowAll } from './Pager';
import { rest, siteHref, tones, type Rhythm } from './rhythm';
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

export function Journal({ data, zone, withDate, detail, filtered, pick, jump }: {
  data: Rhythm; zone: Zone; withDate: boolean; detail: boolean; filtered: boolean; pick: (domain: string) => void; jump: Jump;
}) {
  const { longest, sites, visible, route } = data;
  const frequent = sites.reduce((best, site) => best.segmentCount < site.segmentCount ? site : best, sites[0]);
  const stamp = (ms: number) => `${withDate ? `${formatDate(ms, zone)} ` : ''}${formatClock(ms, zone)}`;
  const site = (name: string) => detail ? null : <button type="button" className="web-truncate" data-tip={name} data-cut="" onClick={() => pick(name)}>{name}</button>;
  const entries = !longest ? [{ label: '等你回来', value: '打个小盹', note: <span>有了浏览记录，这里就会写下新的发现。</span> }] : [
    { label: '最长的一次停留', value: formatDuration(longest.durationMs, true),
      note: <>{site(longest.domain)}<a {...jump(longest)} data-tip="在时间线查看">{stamp(longest.startedAt)} – {formatDate(longest.startedAt, zone) !== formatDate(longest.endedAt, zone) ? `${formatDate(longest.endedAt, zone)} ` : ''}{formatClock(longest.endedAt, zone)}</a></> },
    ...(!detail ? [{ label: '片段最多的网站', value: `${frequent.segmentCount} 段`,
      note: <>{site(frequent.domain)}<span>平均 {formatDuration(frequent.durationMs / frequent.segmentCount, true)}</span></> }] : []),
    ...(route && !detail && !filtered ? [{ label: '最常走的路线', value: `${route.count} 次`,
      note: <>{site(route.from)}<span>→</span>{site(route.to)}<span>间隔 ≤ 5 分</span></> }] : []),
    { label: '最早的浏览记录', value: formatClock(visible[0].startedAt, zone),
      note: <>{site(visible[0].domain)}<a {...jump(visible[0])} data-tip="在时间线查看">{withDate && `${formatDate(visible[0].startedAt, zone)} `}停留了 {formatDuration(visible[0].durationMs, true)}</a></> },
  ];
  return <aside className="web-card web-note web-journal" aria-label="猫咪手记">
    <div className="web-card-title"><h2><PawPrint size={17} />猫咪手记</h2></div>
    <dl className="journal-list">{entries.map(({ label, value, note }) => <div key={label}>
      <dt>{label}</dt><dd className="journal-value">{value}</dd><dd className="journal-note">{note}</dd>
    </div>)}</dl>
    <NotebookScene asleep={!longest} />
  </aside>;
}

/** 点一档只看这一档的片段，再点一次取消。 */
export function Composition({ data, picked, pick }: { data: Rhythm; picked?: number; pick: (group?: number) => void }) {
  const [byCount, setByCount] = useState(false);
  const [preview, setHover] = useState<number>();
  const hover = preview ?? picked;
  const pin = (i: number) => pick(i === picked ? undefined : i);
  const groups = data.groups;
  const sum = byCount ? data.count : data.total;
  const share = (i: number) => sum ? (byCount ? groups[i].count : groups[i].duration) / sum : 0;
  let offset = 0;
  // 内圈只有约 90px，长时长在“小时”后换行。
  const total = formatDuration(data.total, true).split(/(?<=小时) /);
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
        <div key={`${hover}/${byCount}`}>
          {hover !== undefined ? <><strong>{formatPercent(share(hover))}</strong>{groups[hover].label}</>
            : byCount ? <><strong>{data.count}</strong>浏览片段</>
              : <><strong className="stay-total">{total.map(part => <span key={part}>{part}</span>)}</strong>总时长</>}
        </div>
      </div>
      <div className="stay-list">{groups.map((g, i) => <button type="button" key={g.label} aria-pressed={picked === i} data-active={hover === i}
        aria-label={`${g.label}，${g.range}，${g.count} 段，${formatDuration(g.duration)}，占${byCount ? '片段' : '时长'}的${formatPercent(share(i))}`}
        onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(undefined)} onFocus={() => setHover(i)} onBlur={() => setHover(undefined)}
        onClick={() => pin(i)}>
        <i className="data-dot" style={{ background: g.color }} />{g.label}<span>{g.range}</span>
        <b>{hover === i ? (byCount ? `${g.count} 段` : formatDuration(g.duration, true)) : formatPercent(share(i))}</b>
      </button>)}</div>
    </div>
  </section>;
}

const sortKeys = { durationMs: '时长', segmentCount: '片段', longest: '单次最长' };
export function Ranking({ data, selected, hover, onHover, pick }: {
  data: Rhythm; selected?: string; hover?: string; onHover: (domain?: string) => void; pick: (domain: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const limit = open ? data.sites.length : 7;
  const [sort, setSort] = useState<keyof typeof sortKeys>('durationMs');
  const rows = useMemo(() => [...data.sites].sort((a, b) => b[sort] - a[sort]), [data.sites, sort]);
  const panel = useRef<HTMLElement>(null);
  const previous = useRef(new Map<HTMLElement, { top: number; motion?: Animation }>());
  useLayoutEffect(() => {
    const nodes = panel.current?.querySelectorAll<HTMLElement>('.rank-row');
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
        const active = hover ?? selected;
        const lit = !active || active === domain || (active === rest && !data.series.some(s => s.name === domain));
        return <div key={domain} className="rank-row" data-dim={!lit} onPointerEnter={() => onHover(domain)} onPointerLeave={() => onHover()}><button type="button" className="web-rank" aria-pressed={selected === domain}
          onFocus={e => { if (e.currentTarget.matches(':focus-visible')) onHover(domain); }} onBlur={() => onHover()} onClick={() => pick(domain)}>
          <span className="web-position">{String(i + 1).padStart(2, '0')}</span>
          <span className="rank-name"><SiteMark domain={domain} /><span className="web-truncate" data-tip={domain} data-cut="">{domain}</span></span>
          <span className="rank-sparks" aria-hidden>{data.bars.map((_, j) => {
            const value = values?.[j] ?? 0;
            const muted = data.selection && (j < data.selection.first || j > data.selection.last);
            return <i key={j} style={{ height: `${value * 100 / max}%`, background: value ? color : undefined, opacity: muted ? .18 : 1 }} />;
          })}</span>
          <span>{segmentCount}</span><b>{formatDuration(sort === 'longest' ? longest : durationMs, true)}</b>
          <span>{formatPercent(share)}</span>
        </button>
          <a className="web-icon rank-open" href={siteHref(domain)} aria-label={`查看 ${domain} 详情`} data-tip="网站详情"><ArrowUpRight size={15} aria-hidden /></a>
        </div>;
      })}
      {rows.length > 7 && <ShowAll open={open} total={rows.length} toggle={() => setOpen(!open)} />}
    </>}
  </section>;
}
