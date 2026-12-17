import { tr } from "../../i18n";
import { memo, useMemo, useState } from "react";
import type { AnnualView, AnnualIcons, DailyEntry } from "../types";
import { renderMarkup, splitLines, type MarkupContext } from "../markup";
import { buildCalendar } from "../calendar";
import { formatDuration } from "../format";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

// 动画按周合成，指针横扫日期时也只更新选中状态发生变化的列。
const CalendarWeek = memo(function CalendarWeek({ days, indices, selected, onSelect }: {
  days: ReturnType<typeof buildCalendar>;
  indices: number[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  return (
    <div className="cal-week">
      {indices.map((i) => (
        <div
          key={days[i].date}
          className={`cal-cell l${days[i].level}${i === selected ? " selected" : ""}`}
          style={{ gridRow: days[i].weekday + 1 }}
          onPointerEnter={() => onSelect(i)}
          onClick={() => onSelect(i)}
        />
      ))}
    </div>
  );
});

function Calendar({ daily }: { daily: DailyEntry[] }) {
  const days = useMemo(() => buildCalendar(daily), [daily]);
  const weeks = useMemo(() => {
    const columns: number[][] = [];
    days.forEach(({ week }, i) => (columns[week] ??= []).push(i));
    return columns;
  }, [days]);
  const [selected, setSelected] = useState(days.length - 1);
  const day = days[selected];
  if (!day) return null;
  const detail = day.entry
    ? tr("活跃 {0} · 亮屏 {1}", formatDuration(day.entry.active_ms), formatDuration(day.entry.foreground_ms))
    : tr("当天没有记录");
  return (
    <div className="calendar">
      <div className="cal-meta">
        <span>{tr("每日活跃时长")}</span>
        <span className="cal-key">{tr("少")}{[0, 1, 2, 3, 4].map((level) => <i key={level} className={`l${level}`} />)}{tr("多")}</span>
      </div>
      <div
        className="cal-grid"
        style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`, maxWidth: weeks.length * 36 }}
        role="slider" tabIndex={0} aria-label={tr("逐日查看，左右键切换周，上下键切换天")}
        aria-valuemin={1} aria-valuemax={days.length} aria-valuenow={selected + 1}
        aria-valuetext={tr("{0}，{1}", day.date, detail)}
        onKeyDown={(event) => {
          const index = { ArrowRight: selected + 7, ArrowLeft: selected - 7, ArrowUp: selected - 1,
            ArrowDown: selected + 1, Home: 0, End: days.length - 1 }[event.key];
          if (index == null) return;
          event.preventDefault();
          setSelected(Math.min(days.length - 1, Math.max(0, index)));
        }}
      >
        {weeks.map((indices, week) => (
          <CalendarWeek key={week} days={days} indices={indices} onSelect={setSelected}
            selected={week === day.week ? selected : -1} />
        ))}
      </div>
      <div className="cal-reading"><time>{day.date}</time><span>{detail}</span></div>
    </div>
  );
}

export function Scene01({ view, icons }: Props) {
  const copy = view.copy.a01;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  return (
    <section className="scene" id="scene-1" data-rail={tr("初见")}>
      <div className="scene-wide">
        <div className="whisper-time">
          {data.first ? `${data.first.date} · ${data.first.time}` : tr("初见")}
        </div>
        <h1 className="poetic-h1">{copy?.title ? renderMarkup(copy.title, ctx) : null}</h1>
        <div className="first-meeting">
          <div className="poetic-lead" id="a1Lead">
            {splitLines(copy?.lead ?? "").map((line, i) => (
              <span key={i} className="scrub-phrase">{renderMarkup(line, ctx)}</span>
            ))}
          </div>
          <Calendar daily={data.daily} />
        </div>
        {copy?.aside && (
          <CatNote id="a1Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
