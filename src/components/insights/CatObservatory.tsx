import { tr, weekdayLabel } from "../../i18n";
import { memo, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Orbit } from "lucide-react";
import { formatIntensity, ratioVerdict, type AppStat } from "../../analytics";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import { hourText, type HourCell } from "./patternData";

// 远景横向延展，望远镜和猫咪固定比例，镜筒绕三脚架顶端转动。
const Observatory = memo(function Observatory({ asleep, turn }: { asleep: boolean; turn: number }) {
  return (
    <div className="ins-sky" aria-hidden>
      <span className="ins-moon" />
      <svg className="ins-horizon" viewBox="0 0 360 130" preserveAspectRatio="none">
        <g fill="var(--mist)">
          <path d="M0 52Q9 48 17 49C23 38 38 39 42 49Q60 47 67 53H0Z" />
          <path d="M89 36Q94 31 103 32C109 24 120 25 125 32Q137 31 143 36Z" />
        </g>
        <path fill="var(--far)" d="M0 81L53 59L84 73L131 50L194 76L270 46L360 67V130H0Z" />
        <path fill="var(--mid)" d="M0 59Q31 61 83 85Q124 51 173 70T276 67L360 42V130H0Z" />
        <g fill="var(--town)">
          <path d="M0 80H24V73H34V82H39V67L47 59L55 67V83H64V78H80V86H94V71H101V77H109V82H128V76H133V87H360V130H0Z" />
          <path d="M64 79V66A8 8 0 0 1 80 66V79ZM71 58V53H73V58Z" />
          <path d="M0 82Q120 106 212 85T360 68V130H0Z" />
        </g>
        <path d="M46 69h3v4h-3zm22 1h3v5h-3zm6 0h3v5h-3zm23 5h2v3h-2zm-69 3h3v3h-3zm63 9h3v3h-3zm19-1h2v3h-2Z" fill="#ffdda4" />
        <g fill="var(--near)">
          {[[0, 51, 1.15], [18, 71, .72], [30, 85, .53], [124, 69, .82], [141, 58, 1], [339, 62, .97], [358, 44, 1.4]].map(([x, y, s]) =>
            <path key={x} transform={`translate(${x} ${y}) scale(${s})`} d="M0 0L-9 24L-5 22L-14 40L-8 38L-19 56H19L8 38L14 40L5 22L9 24Z" />)}
          <path d="M0 91Q75 112 145 94T360 90V130H0Z" />
        </g>
        <path fill="var(--ground)" d="M0 115Q72 89 155 104T360 101V130H0Z" />
        <path d="M0 117Q70 94 139 111T360 109" fill="none" stroke="#e2c0ff" strokeWidth="2" opacity=".26" />
        <g className="ins-stars" fill="#fffdee">
          <path d="M23 16Q23 23 30 24Q23 24 23 32Q22 24 15 24Q22 23 23 16M145 4Q145 12 152 12Q145 13 145 20Q144 13 138 12Q144 12 145 4M335 21l2 6 5 1-5 2-2 6-2-6-5-2 5-1Z" />
          <circle cx="95" cy="11" r="2" /><circle cx="307" cy="11" r="1.6" /><circle cx="119" cy="46" r="1.4" />
        </g>
      </svg>
      <svg className="ins-astronomer" viewBox="0 0 218 132">
        <ellipse cx="117" cy="121" rx="86" ry="5" fill="#241840" opacity=".32" />
        <g stroke="#50385f" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
          <path d="M151 111C190 127 201 103 194 95C187 87 180 97 186 103Q176 111 155 99" fill="#fdebd1" />
          <path d="M100 116Q96 94 114 71L147 67Q172 85 171 114Q166 122 154 119H104Z" fill="#fbeed7" />
          <path d="M117 84L116 112M140 89L142 114M120 119C111 121 107 117 112 112Q118 108 124 114M150 119Q142 109 134 115L133 119" fill="#fff4df" />
          <path d="M114 75Q102 89 91 84L97 91L92 96Q110 99 121 81" fill="#e7835b" />
          <path d="M105 73Q128 81 155 69L158 80Q133 90 105 82Z" fill="#ffab6e" />
        </g>
        <g className="ins-cat-head" key={turn}>
          <g transform="translate(132 48) rotate(-8) scale(.43)">
            <SnoopCatFace expression={asleep ? "sleeping" : "awake"} outline="#50385f" outlineWidth={5.6} />
            <path d="M-82 26l-21-4m21 15-18 6M82 26l21-4M82 37l18 6" stroke="#50385f" strokeWidth="4" strokeLinecap="round" />
            <ellipse cx="59" cy="34" rx="13" ry="6" fill="#f6b09e" />
          </g>
        </g>
        <g stroke="#3e3164" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
          <path d="M63 49V70L38 120H44L67 77V115H72V77L93 120H100L74 69V49Z" fill="#b7afe8" />
          <path d="M40 119H44M94 119H99M68 114H72" strokeWidth="5" />
          <g className="ins-scope" key={turn}>
            <path d="M58 39H112V55H58Z" fill="#9585d9" />
            <path d="M28 35H87V59H28Z" fill="#7565c1" />
            <path d="M32 39H82" stroke="#bbaeff" strokeWidth="3.4" />
            <path d="M16 30H64V64H16Z" fill="#9989ee" />
            <path d="M24 37H58" stroke="#e2dcff" strokeWidth="4" />
            <path d="M11 27H24V67H11ZM58 30H66V64H58ZM84 35H90V59H84ZM108 37H113V57H108Z" fill="#ffc778" />
            <ellipse cx="11" cy="47" rx="7" ry="20" fill="#655bb0" />
            <path d="M9 46Q9 38 11 34" stroke="#b6ebff" strokeWidth="2.5" />
          </g>
          <circle cx="68" cy="62" r="7" fill="#ffcb87" />
          <path d="M66 62H70" />
        </g>
      </svg>
    </div>
  );
});

interface Props {
  top?: AppStat;
  totalMs: number;
  days: number;
  night: { ms: number; latest: number };
  peak?: HourCell;
  ratio: number | null;
  filtered: boolean;
  onHour: (ms: number) => void;
  onApp: (app: AppStat) => void;
  onInput: () => void;
}

function CatObservatory({ top, totalMs, days, night, peak, ratio, filtered, onHour, onApp, onInput }: Props) {
  const [selected, setSelected] = useState<string>();
  const notes: { id: string; title: string; copy: ReactNode; open: () => void }[] = [];
  if (days >= 3 && peak && peak.intensity > 0) notes.push({
    id: "peak",
    title: `${weekdayLabel(peak.day + 1)} ${hourText(peak.hour)} – ${hourText(peak.hour + 1)}`,
    copy: <>{filtered ? tr("全部应用的键鼠") : tr("键鼠")}{tr("强度达到")} <b>{formatIntensity(peak.intensity)}</b>{tr("，")}{peak.intensity >= 3 ? tr("猫都看花了眼。") : tr("这段时间最活跃。")}</>,
    open: () => onHour(peak.latest),
  });
  if (top && totalMs) notes.push({
    id: "home",
    title: top.app_name || top.app_bundle_id,
    copy: <>{tr("它陪你最久，占总前台时长的")} <b>{formatSharePct(top.duration_ms / totalMs * 100)}</b>{tr("。")}</>,
    open: () => onApp(top),
  });
  if (ratio !== null) notes.push({
    id: "ratio",
    title: ratioVerdict(ratio),
    copy: <>{tr("每按 100 次键，平均点击鼠标 {0} 次。", Number((ratio * 100).toFixed(1)))}</>,
    open: onInput,
  });
  if (days >= 3 && totalMs && night.ms) notes.push({
    id: "night",
    title: tr("夜间占比 {0}", formatSharePct(night.ms / totalMs * 100)),
    copy: <>{tr("晚上 10 点到凌晨 2 点，累计用了")} <b>{formatDurationCompact(night.ms)}</b>{tr("。")}</>,
    open: () => onHour(night.latest),
  });
  const index = Math.max(0, notes.findIndex((n) => n.id === selected));
  const note = notes[index];
  const step = (dir: number) => setSelected(notes[(index + dir + notes.length) % notes.length].id);
  return (
    <aside className="ins-panel ins-observatory" aria-label={tr("猫咪观察")}>
      <Observatory asleep={!note} turn={index} />
      <div className="ins-title">
        <Orbit size={18} /><h2>{tr("猫咪观察")}</h2>
        {notes.length > 1 && (
          <div className="ins-pager">
            <button type="button" aria-label={tr("上一条观察")} onClick={() => step(-1)}><ChevronLeft size={15} /></button>
            <span>{index + 1} / {notes.length}</span>
            <button type="button" aria-label={tr("下一条观察")} onClick={() => step(1)}><ChevronRight size={15} /></button>
          </div>
        )}
      </div>
      <div className="ins-note" aria-live="polite" aria-atomic="true">
        {note ? (
          <button type="button" data-subject={note.id} onClick={note.open}
            aria-description={notes.length > 1 ? tr("左右键切换观察，回车查看详情") : tr("查看详情")}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              step(e.key === "ArrowLeft" ? -1 : 1);
            }}>
            <span key={note.id}>
              <strong><span>{note.title}</span><ArrowUpRight size={16} /></strong>
              <span>{note.copy}</span>
            </span>
          </button>
        ) : <p>{tr("这段时间没有记录，等你回来再观察。")}</p>}
      </div>
    </aside>
  );
}

export default memo(CatObservatory);
