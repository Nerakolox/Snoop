import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ChartArea, ChartColumn, MousePointer2, TrendingUp, X } from 'lucide-react';
import { formatDuration, type Bar } from './format';
import { sliceLabel, type Series, type Slice } from './rhythm';
import { Swap, useIndicator } from './Motion';
import '../ui-styles/rhythm.css';

// A common coordinate system and command count let the browser interpolate 7 days,
// 24 hours and 30 days directly. Repeated points add zero-length curves, not samples.
const plotWidth = 3100;
function contour(values: number[], reverse = false) {
  const last = values.length - 1;
  const segments = Math.max(30, last);
  const at = (i: number) => Math.round((reverse ? segments - i : i) * last / segments);
  const x = (i: number) => (i + .5) * plotWidth / values.length;
  let path = `${reverse ? 'L' : 'M'}${reverse ? plotWidth : 0},${values[at(0)]} H${x(at(0))}`;
  for (let i = 1; i <= segments; i++) {
    const a = at(i - 1), b = at(i);
    const bend = (x(b) - x(a)) * .42;
    path += ` C${x(a) + bend},${values[a]} ${x(b) - bend},${values[b]} ${x(b)},${values[b]}`;
  }
  return path + `H${reverse ? 0 : plotWidth}`;
}

const Layers = memo(function Layers({ series, scale, columns, emphasis, compare }: {
  series: Series[]; scale: number; columns: boolean; emphasis?: string; compare: boolean;
}) {
  const id = useId();
  const count = series[0]?.values.length ?? 0;
  if (!count) return null;
  let edge = Array<number>(count).fill(160);
  return <svg viewBox={`0 0 ${columns ? count * 100 : plotWidth} 160`} preserveAspectRatio="none" className="flow-ink" aria-hidden>
    {series.map(({ name, values, color }, i) => {
      const base = compare ? Array<number>(count).fill(160) : edge;
      edge = base.map((value, j) => value - values[j] / scale * 160);
      const gradient = `${id}-${i}`;
      return <g key={i} opacity={!emphasis || emphasis === name ? 1 : .19}>
        <defs><linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor={color} stopOpacity={compare && !columns ? .34 : 1} /><stop offset="1" stopColor={color} stopOpacity={compare && !columns ? .02 : .68} />
        </linearGradient></defs>
        {columns ? values.map((value, j) => value > 0 && <rect key={j} x={j * 100 + (compare ? 13 + i * 39 : 14)} width={compare ? 35 : 72} rx={5}
          y={edge[j]} height={base[j] - edge[j]} fill={`url(#${gradient})`} />) : <>
          <path d={`${contour(edge)}${contour(base, true)}Z`} fill={`url(#${gradient})`} />
          {(compare || series.length === 1) && <path d={contour(edge)} stroke={color} strokeWidth="2.4" fill="none" vectorEffect="non-scaling-stroke" />}
        </>}
      </g>;
    })}
  </svg>;
});

function chartScale(peak: number) {
  const unit = peak <= 60_000 ? 1000 : peak <= 3_600_000 ? 60_000 : 3_600_000;
  const step = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 60, 120, 240].find(n => n * unit * 3 >= peak) ?? Math.ceil(peak / unit / 3);
  return step * unit * 3;
}

interface Props {
  bars: Bar[]; hourly: boolean; series: Series[]; singleDay: boolean; selection?: Slice; compare?: boolean;
  onSelect: (slice?: Slice, replace?: boolean) => void; onDimension: (hourly: boolean) => void;
}

export default function RhythmChart({ bars, hourly, series, singleDay, selection, onSelect, onDimension, compare = false }: Props) {
  const [columns, setColumns] = useState(false);
  const [emphasis, setEmphasis] = useState<string>();
  const [hover, setHover] = useState<string>();
  const [cursor, setCursor] = useState<number>();
  const [anchor, setAnchor] = useState<number>();
  const shifted = useRef<number | undefined>(undefined);
  const plotRef = useRef<HTMLDivElement>(null);
  const count = bars.length;
  const dimensionRef = useIndicator<HTMLDivElement>(singleDay ? 'single' : hourly);
  const chartRef = useIndicator<HTMLDivElement>(columns);
  // A pointer capture or keyboard range belongs to its original time scale.
  useLayoutEffect(() => {
    setAnchor(undefined); setCursor(undefined); shifted.current = undefined;
  }, [hourly, count, bars[0].firstDay, bars[count - 1].lastDay]);
  const peak = bars.reduce((best, bar, i) => bar.duration > bars[best].duration ? i : best, 0);
  const max = bars[peak].duration;
  const scale = chartScale(max);
  const active = Math.min(count - 1, cursor ?? peak);
  const point = bars[active];
  const tickEvery = Math.ceil(count / (hourly ? 8 : 7));
  const between = (a: number, b: number) => ({ hourly, first: Math.min(a, b), last: Math.max(a, b) });
  const brush = anchor !== undefined && anchor < count ? between(anchor, active) : selection;
  const x = (active + .5) * 100 / count;
  const selected = hover ?? emphasis;
  const marker = compare ? series.find(s => s.values[active] === point.duration)?.color : undefined;
  useEffect(() => {
    if (!selection && anchor === undefined && !emphasis) return;
    function clear(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      shifted.current = undefined;
      if (anchor !== undefined) {
        setAnchor(undefined);
        return;
      }
      const focusedSlot = plotRef.current && document.activeElement instanceof HTMLButtonElement
        ? Array.from(plotRef.current.querySelectorAll<HTMLButtonElement>('.flow-slot')).indexOf(document.activeElement)
        : -1;
      setCursor(focusedSlot >= 0 ? focusedSlot : undefined);
      setEmphasis(undefined);
      if (selection) onSelect();
    }
    window.addEventListener('keydown', clear);
    return () => window.removeEventListener('keydown', clear);
  }, [anchor, emphasis, selection, onSelect]);
  function positionTip(plot: HTMLElement) {
    plot.toggleAttribute('data-compact-tip', plot.getBoundingClientRect().top < 245);
  }
  function indexAt(e: PointerEvent<HTMLElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(count - 1, Math.floor(count * (e.clientX - rect.left) / rect.width)));
  }
  function commit(first: number, last: number) {
    const next = between(first, last);
    onSelect(next.first === selection?.first && next.last === selection.last ? undefined : next);
  }
  return <div className="flow">
    <div className="flow-head">
      {singleDay ? <h2>{compare ? '时长对比' : '浏览节奏'}</h2> : <div ref={dimensionRef} className="web-segmented" role="group" aria-label="图表维度">
        <button type="button" aria-pressed={!hourly} onClick={() => onDimension(false)}>时长趋势</button>
        <button type="button" aria-pressed={hourly} onClick={() => onDimension(true)}>小时分布</button>
      </div>}
      {brush ? <button type="button" className="flow-reset" onClick={() => onSelect()} aria-label="清除时段筛选">
        <span className="web-truncate">{hourly && !singleDay && '每天 '}{sliceLabel(bars, brush)}</span><X size={13} />
      </button> : !!max && <span className="flow-hint"><MousePointer2 size={13} aria-hidden />点击或拖选时段</span>}
      <div ref={chartRef} className="web-segmented flow-switch" role="group" aria-label="图表样式">
        <button type="button" title="面积图" aria-label="面积图" aria-pressed={!columns} onClick={() => setColumns(false)}><ChartArea size={15} /></button>
        <button type="button" title="柱状图" aria-label="柱状图" aria-pressed={columns} onClick={() => setColumns(true)}><ChartColumn size={15} /></button>
      </div>
    </div>
    <div ref={plotRef} className="flow-plot" data-brushing={!!brush} role="group" aria-label={hourly ? '小时分布' : '时长趋势'}
      onPointerEnter={e => positionTip(e.currentTarget)}
      onPointerDown={e => {
        if (!max || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const index = indexAt(e);
        setCursor(index); setAnchor(index);
      }}
      onPointerMove={e => { if (anchor !== undefined && e.isPrimary) setCursor(indexAt(e)); }}
      onPointerLeave={() => { if (anchor === undefined) setCursor(undefined); }}
      onPointerCancel={() => { setAnchor(undefined); setCursor(undefined); shifted.current = undefined; }}
      onPointerUp={e => {
        if (anchor === undefined || !e.isPrimary) return;
        commit(anchor, indexAt(e)); setAnchor(undefined); setCursor(undefined);
      }}>
      {[0, 1, 2, 3].map(i => <div key={i} className="flow-line" style={{ bottom: `${i * 100 / 3}%` }} aria-hidden>
        <span>{i ? formatDuration(scale * i / 3, true) : '0'}</span>
      </div>)}
      <Swap value={columns ? `columns-${count}` : 'area'} className="flow-layers">
        <Layers series={series} columns={columns} scale={scale} compare={compare}
          emphasis={series.some(s => s.name === selected) ? selected : undefined} />
      </Swap>
      {brush && <span className="flow-brush" aria-hidden style={{ left: `${100 * brush.first / count}%`, width: `${100 * (brush.last - brush.first + 1) / count}%` }} />}
      {bars.map(({ label, tick, duration }, i) => <button className="flow-slot" key={i} type="button" disabled={!max}
        aria-label={`${label}，${compare ? series.map(s => `${s.name} ${formatDuration(s.values[i])}`).join('，') : formatDuration(duration)}。方向键移动，按住 Shift 扩选，回车筛选`} tabIndex={i === (cursor ?? selection?.first ?? peak) ? 0 : -1}
        data-inside={!!brush && i >= brush.first && i <= brush.last}
        aria-pressed={!!selection && i >= selection.first && i <= selection.last}
        onPointerEnter={e => { if (max && e.isPrimary && anchor === undefined) setCursor(i); }}
        onFocus={e => { positionTip(e.currentTarget.parentElement!); setCursor(i); }}
        onBlur={e => {
          const stayed = e.relatedTarget instanceof HTMLElement
            && e.relatedTarget.classList.contains('flow-slot')
            && e.currentTarget.parentElement === e.relatedTarget.parentElement;
          if (!stayed) {
            setCursor(undefined);
            shifted.current = undefined;
          }
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            shifted.current = undefined;
            return;
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const next = Math.max(0, Math.min(count - 1, i + (e.key === 'ArrowLeft' ? -1 : 1)));
            const extending = shifted.current !== undefined;
            shifted.current = e.shiftKey ? shifted.current ?? i : undefined;
            e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.flow-slot')[next]?.focus();
            if (e.shiftKey) onSelect(between(shifted.current!, next), extending);
          }
        }}
        onKeyUp={e => { if (!e.shiftKey) shifted.current = undefined; }}
        onClick={e => { if (e.detail === 0) commit(i, i); }}>
        {i % tickEvery === 0 && <span aria-hidden data-minor={(i / tickEvery) % 2 === 1}>{tick}{hourly && ':00'}</span>}
      </button>)}
      {!max ? <div className="flow-empty">这段时间还没有浏览记录</div> : cursor !== undefined || !brush ? <>
        <div className="flow-guide" data-idle={cursor === undefined} style={{ left: `${x}%`, height: `${point.duration * 100 / scale}%`, color: marker }} />
        {cursor === undefined ? <div className="flow-peak" style={{ left: `clamp(67px, ${x}%, 100% - 67px)`, bottom: `${max * 100 / scale}%` }}>
          <TrendingUp size={13} />{hourly ? `${point.tick}:00` : point.tick} · {formatDuration(max, true)}
        </div> : <div className="flow-tip" aria-hidden style={{ left: `${x}%`, transform: `translateX(-${x}%)` }} data-flip={x > 50}>
          <strong>{point.label}</strong>
          {!compare && <div>合计<b>{formatDuration(point.duration)}</b></div>}
          {series.filter(s => compare || s.values[active]).map(s => <div key={s.name}>
            <i className="data-dot" style={{ background: s.color }} /><span className="web-truncate">{s.name}</span><b>{formatDuration(s.values[active], true)}</b>
          </div>)}
        </div>}
      </> : null}
    </div>
    <div className="flow-key" role="group" aria-label="高亮网站">
      {series.map(s => <button key={s.name} type="button" aria-pressed={s.name === emphasis} title={`高亮 ${s.name}`}
        onMouseEnter={() => setHover(s.name)} onMouseLeave={() => setHover(undefined)}
        onClick={() => setEmphasis(s.name === emphasis ? undefined : s.name)}>
        <i className="data-dot" style={{ background: s.color }} /><span className="web-truncate">{s.name}</span>
      </button>)}
    </div>
  </div>;
}
