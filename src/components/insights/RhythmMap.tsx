import { memo, useCallback, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Activity, ArrowUpRight, Clock3, RefreshCw } from "lucide-react";
import { formatIntensity } from "../../analytics";
import { formatDurationCompact } from "../../utils/format";
import Tooltip from "../shared/Tooltip";
import { dateText, hourText, isNight, weekdays, type HourCell, type Rhythm } from "./patternData";

interface Props {
  rhythm: Rhythm | null | undefined;
  retry: () => void;
  filtered: boolean;
  monthly: boolean;
  duration: boolean;
  onMode: (duration: boolean) => void;
  futureFrom: number;
  weekday: number | null;
  onWeekday: (day: number | null) => void;
  onOpen: (ms: number) => void;
}

function describe(cell: HourCell, monthly: boolean, futureFrom: number) {
  const time = `${weekdays[cell.day]} ${hourText(cell.hour)} – ${hourText(cell.hour + 1)}`;
  if (futureFrom >= 0 && cell.day >= futureFrom) return `${time} · 未到来`;
  if (!cell.latest) return `${time} · ${cell.state === "idle" ? "挂机" : "未采集"}`;
  const source = monthly ? ` · ${cell.count} 天有记录 · 查看${dateText(cell.latest)}` : "";
  return `${time} · 前台 ${formatDurationCompact(cell.ms)} · ${formatIntensity(cell.intensity)}${source}`;
}

const hours = [0, 4, 8, 12, 16, 20, 24];

function move(event: KeyboardEvent<HTMLDivElement>, index: number) {
  const col = index % 24;
  const targets: Record<string, number> = {
    ArrowLeft: col ? index - 1 : index,
    ArrowRight: col < 23 ? index + 1 : index,
    ArrowUp: Math.max(col, index - 24),
    ArrowDown: Math.min(144 + col, index + 24),
    Home: index - col, End: index - col + 23,
  };
  const next = targets[event.key];
  if (next == null) return;
  event.preventDefault();
  (event.currentTarget.children[next] as HTMLButtonElement)?.focus({ preventScroll: true });
}

// 网格只随数据、指标和键盘停靠点更新。指针扫过时复用全部按钮和读屏文案。
const HeatCells = memo(function HeatCells({ rhythm, labels, duration, futureFrom, onOpen, onInspect }: {
  rhythm: Rhythm;
  labels: string[];
  duration: boolean;
  futureFrom: number;
  onOpen: Props["onOpen"];
  onInspect: (index: number | null) => void;
}) {
  const [focus, setFocus] = useState<number | null>(null);
  const peak = duration ? rhythm.longest : rhythm.peak;
  const tab = focus ?? peak?.index ?? 0;
  const max = rhythm.longest?.ms || 1;
  return (
    <div className="ins-cells" role="toolbar" aria-label="每周作息，用方向键查看各时段"
      onPointerOver={(e) => {
        if (e.target instanceof HTMLButtonElement) onInspect(Number(e.target.value));
      }}
      onPointerLeave={() => onInspect(null)}
      onPointerCancel={() => onInspect(null)}
      onFocus={(e) => {
        if (!(e.target instanceof HTMLButtonElement)) return;
        const index = Number(e.target.value);
        setFocus(index);
        onInspect(index);
      }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) onInspect(null); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onInspect(null);
        else move(e, tab);
      }}>
      {rhythm.cells.map(({ index, hour, day, state, latest, intensity, ms }) => (
        <button key={index} type="button" className="ins-cell" value={index}
          aria-label={labels[index]} aria-disabled={!latest}
          aria-description={latest ? "打开时间线" : undefined}
          tabIndex={index === tab ? 0 : -1}
          data-state={futureFrom >= 0 && day >= futureFrom ? "future" : state}
          data-level={duration ? Math.max(0, Math.ceil(ms / max * 5) - 1) : intensity}
          data-peak={index === peak?.index}
          data-strongest={index === rhythm.peak?.index || undefined}
          data-night={isNight(hour) || undefined}
          onClick={() => { if (latest) onOpen(latest); }}
        />
      ))}
    </div>
  );
});

function RhythmMap({ rhythm, retry, filtered, monthly, duration, onMode, futureFrom, weekday, onWeekday, onOpen }: Props) {
  const [cursor, setCursor] = useState<number | null>(null);
  const peak = duration ? rhythm?.longest : rhythm?.peak;
  const active = cursor == null ? null : rhythm?.cells[cursor];
  const row = active?.day ?? weekday;
  const labels = useMemo(() => rhythm?.cells.map((cell) => describe(cell, monthly, futureFrom)) ?? [],
    [rhythm, monthly, futureFrom]);
  const inspect = useCallback((index: number | null) => {
    setCursor(index);
    onWeekday(index == null ? null : Math.floor(index / 24));
  }, [onWeekday]);
  return (
    <section className="ins-panel ins-heat" data-duration={duration} aria-label="作息热图">
      <div className="ins-title">
        <h2>作息热图</h2>
        {filtered && <span>全部应用</span>}
        {monthly && <span>按星期合并</span>}
        <div className="ins-modes" role="group" aria-label="热图指标">
          <i aria-hidden />
          <button type="button" aria-pressed={!duration} onClick={() => onMode(false)}>
            <Activity size={14} />强度
          </button>
          <button type="button" aria-pressed={duration} onClick={() => onMode(true)}>
            <Clock3 size={13} />时长
          </button>
        </div>
      </div>
      {rhythm === null ? (
        <div className="ins-message" role="alert">作息记录加载失败
          <button type="button" onClick={retry}><RefreshCw size={13} />重试</button>
        </div>
      ) : !rhythm ? (
        <div className="ins-ghost" role="status" aria-label="正在读取作息记录" />
      ) : (
        <>
          <div className="ins-matrix">
            <div className="ins-weekdays" aria-hidden>
              {weekdays.map((name, i) => <span key={name} data-current={row === i}>{name}</span>)}
            </div>
            <div className="ins-plot">
              <HeatCells rhythm={rhythm} labels={labels} futureFrom={futureFrom}
                duration={duration} onOpen={onOpen} onInspect={inspect} />
              {row != null && (
                <div className="ins-guide" aria-hidden
                  style={{ "--row": row, "--col": active?.hour ?? 24 } as CSSProperties}>
                  {active && <i />}
                </div>
              )}
            </div>
            <div className="ins-hours" aria-hidden>
              {hours.map((hour) => {
                const distance = active ? Math.abs(active.hour + .5 - hour) : Infinity;
                return <span key={hour} data-near={distance < 2} data-close={distance < 3}>{hourText(hour)}</span>;
              })}
              {active && (
                <b className="ins-hour-cursor" style={{ "--center": active.hour + .5 } as CSSProperties}>
                  {hourText(active.hour)}
                </b>
              )}
            </div>
          </div>
          <div className="ins-heat-foot" data-inspecting={!!active}>
            <Tooltip content={duration ? "按累计前台时长分为五档，最深一档为最长时段的 80% 以上" : "按每分钟键鼠操作强度分为五档"}>
              <span className="ins-legend">
                {duration ? "短" : "低"}
                {[0, 1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)}
                {duration ? "长" : "高"}
              </span>
            </Tooltip>
            <span><i data-state="idle" />挂机</span>
            <span><i data-state="no_data" />未采集</span>
            {!peak && <span className="ins-none">暂无前台记录</span>}
            {peak && (
              <button type="button" className="ins-peak"
                onClick={() => onOpen(peak.latest)}
                aria-label={`打开${dateText(peak.latest)} ${hourText(peak.hour)} 的时间线`}>
                <span>{duration ? "最长" : "峰值"}</span>
                {weekdays[peak.day]} {hourText(peak.hour)} <ArrowUpRight size={13} />
              </button>
            )}
            {active && (
              <span className="ins-readout" data-open={!!active.latest} aria-hidden>
                {labels[active.index]}<ArrowUpRight size={14} />
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export default memo(RhythmMap);
