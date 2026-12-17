import { tr } from "../../i18n";
import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { formatIntensity } from "../../analytics";
import { formatDurationCompact as duration } from "../../utils/format";
import DeltaBadge from "../DeltaBadge";
import { Duration } from "../overview/OverviewMetrics";
import { HOUR, type Slot, type Summary } from "../overview/overviewData";
import Tooltip from "../shared/Tooltip";
import { weekdayOf } from "./patternData";

interface Props {
  stats: Summary;
  previous?: number[];
  priorMs: number;
  compare: string;
  threshold: number;
  weekday: number | null;
  cursor: number | null;
  preview?: number[];
  onCursor: (index: number | null) => void;
  onOpen: (slot: Slot) => void;
  children: ReactNode;
}

function move(event: KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const i = items.indexOf(event.target as HTMLButtonElement);
  const next: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: items.length - 1 };
  if (next[event.key] == null) return;
  event.preventDefault();
  items[next[event.key]]?.focus();
}

function detail(day: Slot) {
  if (!day.foregroundMs) return tr("无记录");
  return `${duration(day.foregroundMs)} · ${day.activeMs ? formatIntensity(day.intensity) : tr("无输入")}`;
}

export default function DailyTrend({ stats, previous, priorMs, compare, threshold, weekday, cursor, preview, onCursor, onOpen, children }: Props) {
  const { slots, foregroundMs, days, dailyMs } = stats;
  const [focus, setFocus] = useState<number | null>(null);
  const week = slots.length === 7;
  const current = cursor == null ? null : slots[cursor];
  const tab = focus ?? slots.find((d) => d.current)?.index ?? slots.find((d) => d.foregroundMs)?.index ?? 0;
  const max = Math.max(...slots.map((d) => d.foregroundMs), ...(previous ?? []));
  const step = max > HOUR ? HOUR : 10 * 60_000;
  const scale = Math.max(step * 2, Math.ceil(max / (2 * step)) * 2 * step);
  const unit = step === HOUR ? "h" : tr("分");
  const tick = scale / (step === HOUR ? HOUR : 60_000);
  // 扫过热图时只切换日期高亮，复用柱体、刻度和文案。
  const columns = useMemo(() => {
    const bar = (ms: number) => ({ transform: `translateY(${(ms ? 1 - Math.max(.025, ms / scale) : 1) * 100}%)` });
    return slots.map((day, i) => {
      const prior = previous?.[i] ? duration(previous[i]) : tr("无记录");
      const value = day.future ? tr("未到来") : detail(day);
      const tickLabel = week ? day.weekday :
        (i === 0 || (i + 1) % 5 === 0 && i < slots.length - 3 || i === slots.length - 1) ? i + 1 : "";
      return {
        day, value, prior, dow: weekdayOf(day.key),
        label: tr("{0} {1}，{2}{3}", day.label, day.weekday, value, previous ? tr("，{0} {1}", compare, prior) : ""),
        content: (
          <>
            <span className="ins-bars" style={{ animationDelay: `${i * (week ? 42 : 10)}ms` }}>
              <span className="ins-now">
                {day.foregroundMs > 0 ? (
                  <i className="ins-bar" data-idle={!day.activeMs} style={bar(day.foregroundMs)} />
                ) : <i className="ins-empty-day" />}
                {preview && <i className="ins-bar ins-share" style={bar(preview[i])} />}
              </span>
              {!!previous?.[i] && <i className="ins-bar ins-prior" style={bar(previous[i])} />}
            </span>
            <span className="ins-tick">{tickLabel}</span>
          </>
        ),
      };
    });
  }, [slots, week, previous, compare, preview, scale]);
  return (
    <section className="ins-panel ins-trend" aria-label={tr("每日前台时长")}>
      <div className="ins-totals">
        <div>
          <div className="ins-metric-label"><i />{tr("前台时长")}
            {previous && (
              <DeltaBadge current={Math.round(foregroundMs / 60000)} previous={Math.round(priorMs / 60000)}
                baseThreshold={threshold} vsLabel="" />
            )}
          </div>
          <strong className="ins-number"><Duration ms={foregroundMs} /></strong>
        </div>
        <Tooltip content={days ? tr("按有记录的 {0} 天计算，未采集的日期不计入日均", days) : tr("没有可供计算日均的记录")}>
          <div>
            <div className="ins-metric-label">{tr("日均时长")}</div>
            <strong className="ins-number">{days ? <Duration ms={dailyMs} /> : "—"}</strong>
          </div>
        </Tooltip>
        {previous && (
          <div className="ins-baseline">
            <div className="ins-metric-label"><i />{compare}</div>
            <span>{duration(priorMs)}</span>
          </div>
        )}
      </div>
      <div className="ins-chart" data-week={week} data-compare={!!previous}
        style={{ "--days": slots.length } as CSSProperties}>
        <div className="ins-axis" aria-hidden>
          <span>{tick}{unit}</span><span>{tick / 2}{unit}</span><span>0</span>
        </div>
        <div className="ins-columns" role="toolbar" aria-label={tr("每日时长，左右键选择，回车查看当天概览")}
          data-preview={!!preview}
          onPointerLeave={() => onCursor(null)} onPointerCancel={() => onCursor(null)}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) onCursor(null); }}
          onKeyDown={(e) => { if (e.key === "Escape") onCursor(null); else move(e); }}>
          {columns.map(({ day, dow, label, content }, i) => (
            <button type="button" key={day.key} className="ins-column" disabled={day.future}
              aria-label={label} aria-description={tr("查看当天概览")} tabIndex={tab === i ? 0 : -1}
              data-current={day.current} data-linked={dow === weekday || i === cursor}
              onPointerEnter={() => onCursor(day.future ? null : i)}
              onFocus={() => { setFocus(i); onCursor(i); }} onClick={() => onOpen(day)}>
              {content}
            </button>
          ))}
          {current && (
            <div className="ins-tip" aria-hidden data-right={current.index < slots.length / 2}>
              <b>{current.label} {current.weekday}</b>
              <span>{columns[current.index].value}</span>
              {previous && <span>{compare} · {columns[current.index].prior}</span>}
            </div>
          )}
        </div>
      </div>
      {children}
    </section>
  );
}
