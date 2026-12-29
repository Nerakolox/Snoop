import { tr } from "../../i18n";
import { memo, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { RangeKind } from "../../store/context";
import { formatDurationCompact } from "../../utils/format";
import { HOUR } from "../overview/overviewData";
import SiteIcon from "../shared/SiteIcon";
import { sitesInSlot, type Site, type Slot } from "./model";
import "../overview/OverviewRhythm.css";

const TIP_SITES = 3;

interface Props {
  kind: RangeKind;
  slots: Slot[];
  sites: Site[];
  /** 整页正在讲的网站。没有时讲全部网站。 */
  selected: Site | null;
  /** 排行里正指着的网站，叠在柱子上预览 */
  preview: Site | null;
  icons: Record<string, string>;
  colorOf: (domain: string) => string;
  cursor: number | null;
  onCursor: (index: number | null) => void;
  onOpen: (index: number) => void;
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const at = items.indexOf(event.target as HTMLButtonElement);
  const next: Record<string, number> = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: items.length - 1 };
  if (next[event.key] === undefined) return;
  event.preventDefault();
  items[next[event.key]]?.focus();
}

/** 与概览的节奏图同一种画法：浅色是整体，深色是其中的一部分。 */
export default memo(function SiteRhythm({
  kind, slots, sites, selected, preview, icons, colorOf, cursor, onCursor, onOpen,
}: Props) {
  const [focus, setFocus] = useState<number | null>(null);
  const hourly = kind === "day";
  const whole = slots.map((slot) => (selected ? slot.attributedMs : slot.foregroundMs));
  const part = selected?.values ?? slots.map((slot) => slot.attributedMs);

  const ceiling = Math.max(hourly ? HOUR : 2 * HOUR, ...whole);
  const scale = hourly && ceiling <= HOUR ? HOUR : Math.ceil(ceiling / (2 * HOUR)) * 2 * HOUR;
  const labels = hourly && scale === HOUR ? [tr("60分"), tr("30分")] : [`${scale / HOUR}h`, `${scale / HOUR / 2}h`];
  const ticks = hourly ? [0, 6, 12, 18, 24] : [1, 5, 10, 15, 20, 25, slots.length];
  const position = (ms: number) => ({ transform: `translateY(${(1 - (ms ? Math.max(.025, ms / scale) : 0)) * 100}%)` });
  const tab = focus !== null && !slots[focus]?.future ? focus
    : Math.max(0, slots.findIndex((slot) => slot.current), part.findIndex((ms) => ms > 0));

  const active = cursor === null ? null : slots[cursor];
  const tipSites = cursor === null || selected ? [] : sitesInSlot(sites, cursor);
  const pointer = cursor === null ? 0 : (cursor + .5) / slots.length;

  return (
    <div className="ov-rhythm ws-rhythm" data-kind={kind} data-preview={!!preview || undefined}
      style={{ "--slots": slots.length } as CSSProperties}>
      <div className="ov-rhythm__axis" aria-hidden>
        <span>{labels[0]}</span><span>{labels[1]}</span><span>0</span>
      </div>
      <div className="ov-rhythm__cells" role="toolbar"
        aria-label={hourly ? tr("每小时网站时长") : tr("每天网站时长")}
        onPointerLeave={() => onCursor(null)}
        onBlur={() => onCursor(null)}
        onKeyDown={moveFocus}>
        {slots.map((slot, i) => (
          <button key={slot.key} type="button" className="ov-rhythm__cell"
            data-state={slot.future ? "future" : whole[i] ? "data" : "empty"}
            data-pointed={cursor === i || undefined}
            aria-label={tr("{0}，{1}", slot.title,
              slot.future ? tr("未到来") : part[i] ? formatDurationCompact(part[i]) : tr("无记录"))}
            aria-description={slot.future ? undefined : hourly ? tr("在时间线中查看") : tr("查看当天")}
            aria-current={slot.current ? (hourly ? "time" : "date") : undefined}
            disabled={slot.future} tabIndex={i === tab ? 0 : -1}
            onPointerEnter={() => onCursor(slot.future ? null : i)}
            onFocus={() => { setFocus(i); onCursor(i); }}
            onClick={() => onOpen(i)}>
            <span className="ov-rhythm__bars" style={{ animationDelay: `${i * 12}ms` }}>
              <span className="ov-rhythm__total" style={position(whole[i])} />
              <span className="ov-rhythm__active" style={{
                ...position(part[i]),
                ...(selected && { background: colorOf(selected.domain) }),
              }} />
              {preview && (
                <span className="ws-rhythm__preview"
                  style={{ ...position(preview.values[i]), background: colorOf(preview.domain) }} />
              )}
            </span>
          </button>
        ))}
        {active && cursor !== null && (
          <div className="ov-rhythm__tip ws-rhythm__tip" aria-hidden
            style={{ transform: `translateX(calc(${pointer * 100}cqi + ${pointer < .5 ? "14px" : "-100% - 14px"}))` }}>
            <strong>{active.title}</strong>
            {!whole[cursor] && <span>{tr("无记录")}</span>}
            {selected && whole[cursor] > 0 && <>
              <span><SiteIcon domain={selected.domain} size={14} src={icons[selected.domain] ?? null} />
                <em>{selected.domain}</em><b>{formatDurationCompact(part[cursor])}</b></span>
              <span>{tr("全部网站")}<b>{formatDurationCompact(whole[cursor])}</b></span>
            </>}
            {tipSites.slice(0, TIP_SITES).map((site) => (
              <span key={site.domain}><SiteIcon domain={site.domain} size={14} src={icons[site.domain] ?? null} />
                <em>{site.domain}</em><b>{formatDurationCompact(site.values[cursor])}</b></span>
            ))}
            {tipSites.length > TIP_SITES && <span>{tr("另外 {0} 个网站", tipSites.length - TIP_SITES)}</span>}
            {!selected && whole[cursor] > 0 && !tipSites.length && <span>{tr("无网站记录")}</span>}
          </div>
        )}
      </div>
      <div className="ov-rhythm__ticks" aria-hidden>
        {kind === "week" ? slots.map((slot, i) => {
          const top = selected ? null : sitesInSlot(sites, i)[0]?.domain;
          return (
            <span key={slot.key} data-current={slot.current}>
              {top && <SiteIcon domain={top} size={18} src={icons[top] ?? null} />}{slot.weekday}
            </span>
          );
        }) : ticks.map((tick) => (
          <span key={tick} style={{ gridColumn: hourly ? Math.min(tick + 1, slots.length) : tick }}>
            {hourly ? `${String(tick).padStart(2, "0")}:00` : tick}
          </span>
        ))}
      </div>
    </div>
  );
});
