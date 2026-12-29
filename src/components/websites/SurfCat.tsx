import { tr } from "../../i18n";
import { memo, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Waves } from "lucide-react";
import type { RangeKind } from "../../store/context";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import SiteIcon from "../shared/SiteIcon";
import { peakOf, sitesInSlot, type Prior, type Site, type Slot } from "./model";

const MINUTE = 60_000;

// 海面横向铺满卡片，冲浪的猫保持比例。
const Sea = memo(function Sea({ asleep }: { asleep: boolean }) {
  return (
    <div className="ws-sea" aria-hidden>
      <span className="ws-sun" />
      <svg className="ws-sea__water" viewBox="0 0 360 112" preserveAspectRatio="none">
        <g fill="var(--cloud)">
          <path d="M14 33Q18 27 29 27C35 13 56 15 61 27Q80 26 83 33Z" />
          <path d="M206 20Q210 15 220 15C225 5 241 6 245 15Q258 14 261 20Z" />
        </g>
        <path fill="var(--isle)" d="M0 62Q18 45 38 50T78 62ZM286 62Q306 40 327 47T360 44V62Z" />
        <path fill="var(--sea-far)" d="M0 60H360V112H0Z" />
        <path fill="var(--sea-mid)" d="M0 75Q32 66 66 73T138 71T214 70T286 66T360 69V112H0Z" />
        <path fill="var(--sea)" d="M0 88Q36 79 74 86T152 85T232 81T304 77T360 80V112H0Z" />
        <g fill="none" stroke="var(--foam)" strokeLinecap="round" strokeWidth="1.6" vectorEffect="non-scaling-stroke">
          <path opacity=".55" d="M22 67h20M96 65h12M252 65h17M318 72h20M58 80h15" />
        </g>
      </svg>
      <svg className="ws-surfer" viewBox="0 0 228 112" preserveAspectRatio="xMaxYMax meet">
        <g className="ws-surfer__ride">
          <g strokeLinecap="round" fill="none">
            <path d="M103 86C81 91 70 77 78 67C84 60 92 67 86 72" stroke="#50385f" strokeWidth="11" />
            <path d="M103 86C81 91 70 77 78 67C84 60 92 67 86 72" stroke="#fbeed7" strokeWidth="7" />
          </g>
          <g stroke="#50385f" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
            <path fill="#ffc778" d="M48 95C70 84 150 81 197 78C188 96 96 108 48 95Z" />
            <path stroke="#ee8d63" strokeWidth="3" fill="none" d="M66 95C96 89 146 88 181 84" />
            <path fill="#fbeed7" d="M100 91Q95 66 109 54H146Q161 66 159 88Q130 93 100 91Z" />
            <path fill="#fff4df" d="M107 92Q106 83 115 83T123 91ZM133 90Q133 82 141 81T150 88Z" />
            <path fill="#e7835b" d="M109 62Q93 55 79 61L86 66L77 72Q95 78 113 71" />
            <path fill="#ffab6e" d="M106 60Q129 71 154 58L156 67Q131 81 107 70Z" />
          </g>
          <g strokeLinecap="round" fill="none">
            <path d="M155 74Q170 71 175 57" stroke="#50385f" strokeWidth="14" />
            <path d="M155 74Q170 71 175 57" stroke="#fbeed7" strokeWidth="10" />
          </g>
          <g className="ws-surfer__head">
            <g transform="translate(129 41) rotate(6) scale(.42)">
              <SnoopCatFace expression={asleep ? "sleeping" : "awake"} gaze="right" outline="#50385f" outlineWidth={5.4} />
              <path fill="#f5a99d" d="M-75 31a12 6 0 1 0 24 0a12 6 0 1 0-24 0m126 0a12 6 0 1 0 24 0a12 6 0 1 0-24 0" />
              <path stroke="#50385f" strokeWidth="4" strokeLinecap="round" d="M-84 22l-21-6m21 18-19 5M84 22l21-6M84 34l19 5" />
            </g>
          </g>
        </g>
        <path fill="var(--sea-near)" d="M-400 102Q-360 94 -320 100T-240 100T-160 100T-80 100T0 100T60 98T116 99T172 95T228 91V112H-400Z" />
        <g fill="none" stroke="var(--foam)" strokeLinecap="round">
          <path strokeWidth="3" d="M30 96Q46 92 60 98T104 99.500" />
          <path strokeWidth="2" opacity=".7" d="M150 97Q166 95 182 92.500M20 106h16M124 107h22" />
        </g>
        <path fill="var(--foam)" d="M44 86a3 3 0 1 0 .1 0M34 80a2 2 0 1 0 .1 0M52 78a1.700 1.700 0 1 0 .1 0M26 89a1.600 1.600 0 1 0 .1 0" />
      </svg>
    </div>
  );
});

interface Note {
  id: string;
  title: string;
  icon?: string;
  copy: string;
  open: () => void;
}

interface Props {
  kind: RangeKind;
  slots: Slot[];
  sites: Site[];
  totalMs: number;
  selected: string | null;
  prior: Prior | null;
  icons: Record<string, string>;
  onSelect: (domain: string) => void;
  onOpen: (slot: number) => void;
}

const strong = (value: string) => `\0${value}\0`;

function buildNotes({ kind, slots, sites, totalMs, selected, prior, onSelect, onOpen }: Props): Note[] {
  const site = selected === null ? null : sites.find((item) => item.domain === selected);
  const notes: Note[] = [];
  if (!sites.length || (selected !== null && !site)) return notes;
  const top = site ?? sites[0];
  const spent = strong(formatDurationCompact(top.totalMs));
  notes.push({
    id: "home", title: top.domain, icon: top.domain,
    copy: site
      ? tr("共看了 {0}，在 {1} 个网站里排第 {2}。", spent, sites.length, sites.indexOf(site) + 1)
      : tr("它陪你最久，共 {0}，占网站时长的 {1}。", spent, strong(formatSharePct(top.totalMs / totalMs * 100))),
    open: () => (site ? onOpen(peakOf(site.values)) : onSelect(top.domain)),
  });

  const values = site?.values ?? slots.map((slot) => slot.attributedMs);
  if (values.filter((ms) => ms > 0).length > 1) {
    const peak = peakOf(values);
    const time = strong(formatDurationCompact(values[peak]));
    const lead = site ? null : sitesInSlot(sites, peak)[0]?.domain;
    notes.push({
      id: "peak", title: slots[peak].title,
      copy: kind === "day"
        ? lead ? tr("这一小时看得最多，共 {0}，其中 {1} 最久。", time, strong(lead)) : tr("这一小时看得最多，共 {0}。", time)
        : lead ? tr("这一天看得最多，共 {0}，其中 {1} 最久。", time, strong(lead)) : tr("这一天看得最多，共 {0}。", time),
      open: () => onOpen(peak),
    });
  }

  if (!prior?.totalMs) return notes;
  const before = site ? prior.sites.get(site.domain) ?? 0 : prior.totalMs;
  const diff = (site?.totalMs ?? totalMs) - before;
  if (before > 0 && Math.abs(diff) >= 5 * MINUTE) {
    const gap = formatDurationCompact(Math.abs(diff));
    const sign = Math.sign(diff);
    const now = new Map(sites.map((item) => [item.domain, item.totalMs]));
    let mover = "", moved = 0;
    for (const domain of new Set([...now.keys(), ...prior.sites.keys()])) {
      const change = ((now.get(domain) ?? 0) - (prior.sites.get(domain) ?? 0)) * sign;
      if (change > moved) { mover = domain; moved = change; }
    }
    const change = strong(formatDurationCompact(moved));
    notes.push({
      id: "versus",
      title: diff < 0 ? tr("比{0}少看了 {1}", prior.label, gap) : tr("比{0}多看了 {1}", prior.label, gap),
      copy: site ? tr("{0}一共看了 {1}。", prior.label, strong(formatDurationCompact(before)))
        : diff > 0 ? tr("多得最多的是 {0}，多了 {1}。", strong(mover), change)
        : tr("少得最多的是 {0}，少了 {1}。", strong(mover), change),
      open: () => (!site && now.has(mover) ? onSelect(mover) : onOpen(peakOf(values))),
    });
  }

  const fresh = site ? undefined
    : sites.slice(1).find((item) => item.totalMs >= 10 * MINUTE && !prior.sites.has(item.domain));
  if (fresh) notes.push({
    id: "fresh", title: fresh.domain, icon: fresh.domain,
    copy: tr("{0}没去过，这回看了 {1}。", prior.label, strong(formatDurationCompact(fresh.totalMs))),
    open: () => onSelect(fresh.domain),
  });
  return notes;
}

export default memo(function SurfCat(props: Props) {
  const { selected, icons } = props;
  const [current, setCurrent] = useState<string>();
  const notes = buildNotes(props);
  const index = Math.max(0, notes.findIndex((note) => note.id === current));
  const note = notes[index];
  const step = (dir: number) => setCurrent(notes[(index + dir + notes.length) % notes.length].id);

  return (
    <aside className="ov-panel ws-surf" aria-label={tr("猫咪冲浪记")}>
      <div className="ws-surf__head">
        <Waves size={18} aria-hidden /><h2>{tr("猫咪冲浪记")}</h2>
        {notes.length > 1 && (
          <div className="ws-pager">
            <button type="button" aria-label={tr("上一条观察")} onClick={() => step(-1)}><ChevronLeft size={15} aria-hidden /></button>
            <span>{index + 1} / {notes.length}</span>
            <button type="button" aria-label={tr("下一条观察")} onClick={() => step(1)}><ChevronRight size={15} aria-hidden /></button>
          </div>
        )}
      </div>
      <div className="ws-surf__note" aria-live="polite" aria-atomic="true">
        {note ? (
          <button type="button" onClick={note.open}
            aria-description={notes.length > 1 ? tr("左右键切换观察，回车查看详情") : tr("查看详情")}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              step(e.key === "ArrowLeft" ? -1 : 1);
            }}>
            <span key={`${note.id}|${note.title}`}>
              <strong>
                {note.icon && <SiteIcon domain={note.icon} size={22} src={icons[note.icon] ?? null} />}
                <span>{note.title}</span><ArrowUpRight size={16} aria-hidden />
              </strong>
              <span>{note.copy.split("\0").map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</span>
            </span>
          </button>
        ) : <p>{selected ? tr("这段时间没去过 {0}。清除筛选就能看到其他网站。", selected) : tr("这段时间还没留下足迹，先让我打个盹吧。")}</p>}
      </div>
      <Sea asleep={!note} />
    </aside>
  );
});
