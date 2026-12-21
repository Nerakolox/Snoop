import { useMemo, useState } from "react";
import { ArrowRightLeft, ArrowUpRight, ChartColumn, ChevronDown, Scale } from "lucide-react";
import type { DomainStats, StatsRange, TimelineItem } from "../shared/types";
import RhythmChart from "./RhythmChart";
import { rhythm, tones, type Slice, type Site } from "./rhythm";
import { dateKey, formatDuration, type Zone } from "./format";
import { SiteMark } from "./Icon";
import { Metric } from "./Insights";
import "../ui-styles/compare.css";

interface CompareData {
  items: TimelineItem[];
  range: StatsRange;
}

type Pair = [Site, Site];

function percentage(value: number) {
  return value > 0 && value < .001 ? "<0.1" : String(Math.round(value * 1000) / 10);
}

function SiteSummary({ row, other, stats, side, onSelect, turns }: {
  row: DomainStats; other: DomainStats; stats: DomainStats[]; turns: number; side: "A" | "B"; onSelect: (domain: string) => void;
}) {
  return <div className="cmp-site" data-side={side}>
    <div className="cmp-picker" key={turns}>
      <label>
        <SiteMark domain={row.domain} />
        <select value={row.domain} aria-label={`选择网站 ${side}`} title={row.domain} onChange={event => onSelect(event.target.value)}>
          {stats.map(site => <option key={site.domain} disabled={site.domain === other.domain} value={site.domain}>{site.domain}</option>)}
        </select>
        <ChevronDown size={15} aria-hidden />
      </label>
      <a className="web-icon" href={`#site/${encodeURIComponent(row.domain)}`} aria-label={`查看 ${row.domain} 详情`} title="查看网站详情">
        <ArrowUpRight size={17} aria-hidden />
      </a>
    </div>
    <dl className="cmp-metrics">
      <div><dt><i className="cmp-dot" />前台时长</dt><Metric ms={row.durationMs} /></div>
      <div><dt>占全部时长</dt><Metric value={percentage(row.share)} unit="%" /></div>
      <div><dt>浏览片段</dt><Metric value={row.segmentCount} unit="段" /></div>
    </dl>
  </div>;
}

function Difference({ pair: [a, b] }: { pair: Pair }) {
  const [longer, shorter] = a.durationMs >= b.durationMs ? [a, b] : [b, a];
  const delta = longer.durationMs - shorter.durationMs;
  return <div className="cmp-difference" role="status">
    <Scale size={16} aria-hidden />
    {!delta ? <span>两个网站的前台时长和占比相同。</span> : <span>
      <strong>{longer.domain}</strong> 比 <strong>{shorter.domain}</strong> 多 <b>{formatDuration(delta)}</b>，占比高 <b>{percentage(longer.share - shorter.share)} 个百分点</b>。
    </span>}
  </div>;
}

function Balance({ pair: [a, b] }: { pair: Pair }) {
  const rows = [
    { label: "前台时长", left: a.durationMs, right: b.durationMs },
    { label: "平均停留", left: a.durationMs / (a.segmentCount || 1), right: b.durationMs / (b.segmentCount || 1) },
    { label: "单次最长", left: a.longest, right: b.longest },
  ];
  return <div className="cmp-balance">{rows.map(({ label, left, right }) => {
    const max = Math.max(1, left, right);
    return <div key={label}>
      <b>{formatDuration(left, true)}</b><span><i style={{ width: `${100 * left / max}%` }} /></span>
      {label}
      <span><i style={{ width: `${100 * right / max}%` }} /></span><b>{formatDuration(right, true)}</b>
    </div>;
  })}</div>;
}

export default function Compare({ data, zone, selected, setSelected, slice, select }: {
  slice?: Slice; select: (next?: Slice) => void;
  data: CompareData; zone: Zone; selected: [string, string]; setSelected: (pair: [string, string]) => void;
}) {
  const [byHour, setByHour] = useState(false);
  const [turns, setTurns] = useState(0);
  const singleDay = dateKey(data.range.from, zone) === dateKey(data.range.to - 1, zone);
  const hourly = singleDay || (slice?.hourly ?? byHour);
  const chart = useMemo(() => rhythm(data.items, data.range, zone, hourly, slice), [data, zone, hourly, slice]);
  const stats = chart.all;
  if (stats.length < 2) return <section className="web-card cmp-empty" role="status">
    <ChartColumn size={30} aria-hidden />
    <h2>{stats.length ? "所选日期只有一个网站" : "所选日期还没有网站记录"}</h2>
    <p>至少需要两个网站才能对比。试试扩大日期范围。</p>
  </section>;

  // 切换日期时尽量保留两侧的选择，仅替换没有记录的一侧。
  const left = stats.find(row => row.domain === selected[0]);
  const right = stats.find(row => row !== left && row.domain === selected[1]);
  const first = left ?? (stats[0] === right ? stats[1] : stats[0]);
  const second = right ?? (stats[0] === first ? stats[1] : stats[0]);
  // Keep both selectors usable when one side has no activity in the selected interval.
  const row = (site: Site) => chart.sites.find(s => s.domain === site.domain) ??
    { ...site, durationMs: 0, segmentCount: 0, longest: 0, share: 0 };
  const pair: Pair = [row(first), row(second)];
  const [a, b] = pair;
  const series = pair.map(({ domain }, i) => ({ name: domain, color: tones[i],
    values: chart.bars.map((_, j) => chart.bySite.get(domain)?.[j] ?? 0) }));
  const bars = chart.bars.map((bar, i) => ({ ...bar, duration: Math.max(series[0].values[i], series[1].values[i]) }));
  return <div className="web-compare">
    <section className="web-card cmp-summary" aria-label="网站时长对比">
      <div className="cmp-pair">
        <SiteSummary turns={turns} side="A" row={a} other={b} stats={stats} onSelect={domain => setSelected([domain, b.domain])} />
        <button className="web-icon cmp-swap" type="button" title="交换网站" aria-label="交换网站" onClick={() => { setTurns(n => n + 1); setSelected([b.domain, a.domain]); }}>
          <ArrowRightLeft size={16} aria-hidden style={{ rotate: `${turns * 180}deg` }} />
        </button>
        <SiteSummary turns={turns} side="B" row={b} other={a} stats={stats} onSelect={domain => setSelected([a.domain, domain])} />
      </div>
      <Balance pair={pair} />
      <Difference pair={pair} />
    </section>
    <section className="web-card web-hero" aria-label="网站时长分布">
      <RhythmChart compare bars={bars} series={series} hourly={hourly} singleDay={singleDay}
        selection={chart.selection} onSelect={next => { if (!singleDay) setByHour(hourly); select(next); }}
        onDimension={next => { if (next !== hourly) { setByHour(next); select(); } }} />
    </section>
  </div>;
}
