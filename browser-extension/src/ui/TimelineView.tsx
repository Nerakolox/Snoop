import { memo, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowUpRight, ChartGantt, Minus, Plus } from "lucide-react";
import type { StatsRange, TimelineItem } from "../shared/types";
import { NoMatch, Segments, segmentTime, seriesOf, type ChartState, type Jump } from "./Dashboard";
import { dateKey, formatClock, formatDate, formatDuration, type Zone } from "./format";
import { SiteMark } from "./Icon";
import { ShowAll } from "./Pager";
import { windowLabel } from "./period";
import RhythmChart from "./RhythmChart";
import { focusRange, knownBars, rhythm, siteHref, tones, type Site, type Slice } from "./rhythm";
import { around, fitWindow, useTimeWindow, windowTicks } from "./timeWindow";

// 色块按整个范围定位，缩放和平移只改外层的 --zoom / --shift，不重新渲染每个色块。
const Track = memo(function Track({ items, base, zone, color, dates }: {
  items: TimelineItem[]; base: StatsRange; zone: Zone; color: string; dates: boolean;
}) {
  const width = base.to - base.from;
  return <div className="web-track"><div className="web-track-in">{items.map(item => (
    <i key={`${item.id}/${item.startedAt}`} data-follow="" data-tip={`${item.domain}\n${segmentTime(item, zone, dates, true)} · ${formatDuration(item.durationMs)}`}
      style={{ background: color, left: `${(item.startedAt - base.from) / width * 100}%`, width: `${item.durationMs / width * 100}%` }} />
  ))}</div></div>;
});

function Swimlanes({ items, sites, zone, base, color, dates, selected, active, pick, onHover, control }: {
  items: TimelineItem[]; sites: Site[]; zone: Zone; base: StatsRange; color: (domain: string) => string; dates: boolean;
  selected?: string; active?: string; pick: (domain?: string) => void; onHover: (domain?: string) => void;
  control: ReturnType<typeof useTimeWindow>;
}) {
  const { node, attach, win, whole, nearest, move, pan, zoom, reset, stop } = control;
  const [open, setOpen] = useState(false);
  const cursor = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ x: number; width: number; from: StatsRange; moved: boolean }>(undefined);
  const grouped = useMemo(() => {
    const map = new Map<string, TimelineItem[]>();
    for (const item of items) {
      const list = map.get(item.domain);
      if (list) list.push(item);
      else map.set(item.domain, [item]);
    }
    return map;
  }, [items]);
  const limit = 10;
  const rows = open ? sites : sites.slice(0, limit);
  // 选中的网站排在折叠部分时，也把它带出来。
  const extra = !open && selected ? sites.slice(limit).find(site => site.domain === selected) : undefined;
  const width = win.to - win.from;
  const axis = () => node!.querySelector(".web-axis > div")!.getBoundingClientRect();

  function onPointerMove(e: PointerEvent) {
    const start = drag.current, rect = axis(), line = cursor.current!;
    if (start && !start.moved && Math.abs(e.clientX - start.x) > 4 && !whole) {
      start.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.toggleAttribute("data-dragging", true);
    }
    if (start?.moved) {
      const span = start.from.to - start.from.from;
      move(fitWindow(base, start.from.from - (e.clientX - start.x) / start.width * span, span));
    }
    const share = (e.clientX - rect.left) / rect.width;
    line.hidden = !!start?.moved || share < 0 || share > 1 || e.pointerType === "touch";
    if (line.hidden) return;
    const ms = win.from + share * width;
    line.style.left = `${share * 100}%`;
    line.dataset.time = `${dates ? `${formatDate(ms, zone)} ` : ""}${formatClock(ms, zone)}`;
    line.toggleAttribute("data-flip", share > .85);
  }
  function endDrag(e: PointerEvent) {
    e.currentTarget.removeAttribute("data-dragging");
    drag.current = undefined;
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const act = { ArrowLeft: () => pan(-.2, true), ArrowRight: () => pan(.2, true), "+": () => zoom(.5), "=": () => zoom(.5), "-": () => zoom(2), "0": reset }[e.key];
    if (act) { e.preventDefault(); act(); }
  }
  const lane = ({ domain, durationMs }: Site) => <div key={domain} className="web-lane" data-domain={domain} data-dim={!!active && active !== domain} data-selected={selected === domain}>
    <div className="lane-label">
      <button type="button" className="web-site-link" aria-pressed={selected === domain} data-tip={domain} data-cut=""
        onPointerEnter={() => onHover(domain)} onPointerLeave={() => onHover()} onClick={() => pick(domain)}>
        <SiteMark domain={domain} /><span className="web-truncate">{domain}</span><b>{formatDuration(durationMs, true)}</b>
      </button>
      <a className="web-icon" href={siteHref(domain)} aria-label={`查看 ${domain} 详情`} data-tip="网站详情"><ArrowUpRight size={14} aria-hidden /></a>
    </div>
    <Track items={grouped.get(domain) ?? []} base={base} zone={zone} color={color(domain)} dates={dates} />
  </div>;
  return <section ref={attach} className="web-card web-swimlanes" aria-label="网站分布"
    style={{ "--zoom": (base.to - base.from) / width, "--shift": (win.from - base.from) / width } as CSSProperties}>
    <div className="web-card-title">
      <h2><ChartGantt />网站分布</h2>
      <span className="lane-hint">{whole ? "Ctrl + 滚轮缩放，点色块选中网站" : "拖动平移，Ctrl + 滚轮缩放"}</span>
      <div className="lane-zoom" role="group" aria-label="缩放时间线">
        <button type="button" className="web-icon" aria-label="缩小" data-tip="缩小" aria-disabled={whole} onClick={() => { if (!whole) zoom(2); }}><Minus size={15} aria-hidden /></button>
        <button type="button" className="web-icon" aria-label="放大" data-tip="放大" aria-disabled={nearest} onClick={() => { if (!nearest) zoom(.5); }}><Plus size={15} aria-hidden /></button>
        <button type="button" className="web-link" disabled={whole} onClick={reset}>{dates ? "全部" : "全天"}</button>
      </div>
    </div>
    <div className="lane-area" tabIndex={0} role="group" aria-label="时间线，左右方向键平移，加减号缩放，0 还原" data-pannable={!whole} onKeyDown={onKeyDown}
      onPointerDown={e => {
        if (e.button || !e.isPrimary || !(e.target as Element).closest(".web-track, .web-axis > div")) return;
        stop();
        drag.current = { x: e.clientX, width: axis().width, from: win, moved: false };
      }}
      onPointerMove={onPointerMove} onPointerLeave={() => { cursor.current!.hidden = true; if (!drag.current?.moved) drag.current = undefined; }}
      onPointerCancel={endDrag} onPointerUp={e => {
        const clicked = drag.current && !drag.current.moved;
        endDrag(e);
        if (!clicked) return;
        const target = e.target as Element;
        if (target.matches(".web-track i")) pick(target.closest<HTMLElement>("[data-domain]")!.dataset.domain);
        else if (selected && target.closest(".web-track")) pick();
      }}>
      <div className="web-lane web-axis">
        <span>{sites.length} 个网站</span>
        <div>{windowTicks(base, win, zone).map(({ at, label }, i) => <span key={label + at} data-minor={i % 2 === 1} style={{ left: `${at * 100}%` }}>{label}</span>)}
          <span ref={cursor} className="lane-cursor" hidden aria-hidden /></div>
      </div>
      {rows.map(lane)}{extra && lane(extra)}
    </div>
    {sites.length > limit && <ShowAll open={open} total={sites.length} toggle={() => setOpen(!open)} />}
  </section>;
}

export default function TimelineView({ items, range, zone, now, query, clearSearch, site, pick, jump, slice, saved, save, chart }: {
  items: TimelineItem[]; range: StatsRange; zone: Zone; now: number; query: string; clearSearch: () => void; chart: ChartState;
  site?: string; pick: (domain?: string) => void; jump: Jump; slice?: Slice; saved?: StatsRange; save: (win?: StatsRange) => void;
}) {
  const filter = query.trim().toLowerCase();
  const dates = dateKey(range.from, zone) !== dateKey(range.to - 1, zone);
  const [hover, setHover] = useState<string>();
  const data = useMemo(() => rhythm(items, range, zone, !dates, undefined, filter), [items, range, zone, dates, filter]);
  // 从概览带着选中时段过来时，直接放大到那一段。
  const brushed = slice?.hourly === !dates && slice.last < data.bars.length ? focusRange(range, zone, slice, data.bars) : undefined;
  const control = useTimeWindow(range, saved ?? brushed, save);
  const { win, whole, move, reset } = control;
  const selected = data.all.some(row => row.domain === site) ? site : undefined;
  const active = hover ?? selected;
  const listed = useMemo(() => data.visible.filter(item => item.endedAt > win.from && item.startedAt < win.to && (!selected || item.domain === selected)),
    [data.visible, win, selected]);
  const color = useMemo(() => {
    const colors = new Map(data.series.map(s => [s.name, s.color]));
    return (domain: string) => colors.get(domain) ?? tones.at(-1)!;
  }, [data.series]);
  if (!data.count) return <NoMatch clear={clearSearch} />;
  const { bars } = data;
  // 超过 31 天时一根柱代表多天，最后一根可能不满，按柱的总跨度换算位置。
  const step = dates ? 1 + (Date.parse(bars[0].lastDay) - Date.parse(bars[0].firstDay)) / 86_400_000 : 0;
  const span = dates ? bars.length * step * 86_400_000 : range.to - range.from;
  const label = windowLabel(win, zone, ms => formatClock(ms, zone));
  const locate = (item: TimelineItem) => {
    const { from, to } = around(item.startedAt, item.endedAt);
    move(fitWindow(range, from, to - from), true);
    if (selected !== item.domain) pick(item.domain);
    control.node?.scrollIntoView({ block: "nearest" });
  };
  return <>
    <section className="web-card web-hero" aria-label="时长趋势">
      <RhythmChart aligned columns={chart.columns} onColumns={chart.onColumns} bars={bars} hourly={!dates} series={data.series} singleDay={!dates}
        known={knownBars(bars, !dates, now, zone)} emphasis={seriesOf(data, active)} picked={selected} onHover={setHover} onPick={pick}
        view={whole ? undefined : { left: (win.from - range.from) / span, width: (win.to - win.from) / span, label }}
        open={dates ? chart.drill(bars, false) : { label: "放大该小时", run: i => move(fitWindow(range, focusRange(range, zone, { hourly: true, first: i, last: i }, bars).from, 3_600_000), true) }}
        onSelect={slice => {
          if (!slice) return reset();
          const { from, to } = focusRange(range, zone, slice, bars);
          move(fitWindow(range, from, to - from), true);
        }} />
    </section>
    <Swimlanes items={data.visible} sites={data.sites} zone={zone} base={range} color={color} dates={dates} selected={selected} active={active}
      pick={pick} onHover={setHover} control={control} />
    <Segments items={listed} zone={zone} withDate={dates} pick={pick} jump={jump} locate={locate} size={12} reset={`${selected}/${filter}/${label}`} chips={[
      ...(selected ? [{ label: selected, clear: () => pick() }] : []), ...(whole ? [] : [{ label, clear: reset }]),
    ]} />
  </>;
}
