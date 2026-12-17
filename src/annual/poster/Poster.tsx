// 年度全览。城市轮廓取自 24 个小时，日历与正文按相同的自然周排列。
import { tr, getLocale } from "../../i18n";
import { forwardRef, useMemo } from "react";
import { CalendarDays, Keyboard, Moon, MousePointer2, Sun, Timer, CalendarHeart } from "lucide-react";
import qrcode from "qrcode-generator";
import { displayLabelByCode } from "../../keyboardLayout";
import type { AnnualView, AnnualIcons, AnnualData } from "../types";
import { parseMarkup } from "../markup";
import snoopIcon from "../../assets/snoop-icon.png?inline";
import { appInitial, appTint } from "../icons";
import { formatDuration, formatLargeNumber, formatMs, formatSealDate } from "../format";
import { buildCalendar } from "../calendar";
import { Skyline } from "./Skyline";
import "./poster.css";

export type PosterTheme = "warm" | "dusk";
interface Props {
  view: AnnualView;
  icons: AnnualIcons;
  theme: PosterTheme;
  preview?: boolean;
  showApps: boolean;
  fontSize?: number;
}

function buildQrPath() {
  const qr = qrcode(0, "M");
  qr.addData("https://snoop.duskbit.dev/");
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
    }
  }
  return { path, viewBox: `-4 -4 ${n + 8} ${n + 8}` };
}

// 只取称号，不把包含应用标记的生成文案带到公开版。
function nickname(view: AnnualView) {
  const parts = parseMarkup(view.copy.a09?.title ?? "");
  const simple = { lead: tr("这一年的我"), name: tr("桌前常客") };
  if (!parts.length || parts.some(part => part.type === "app")) return simple;
  const full = parts.map(p => p.content).join("").trim();
  const last = parts[parts.length - 1];
  const lead = last.type === "em" ? full.slice(0, -last.content.length).trim() : "";
  if (lead.length > 0 && lead.length <= 9 && last.content.length <= 7) {
    return { lead, name: last.content };
  }
  return full.length > 0 && full.length <= 14 ? { lead: "", name: full } : simple;
}

function timeOfDay(hour: number) {
  if (hour === 0) return tr("午夜零点");
  if (hour === 12) return tr("中午 12 点");
  const period = hour < 6 ? tr("凌晨") : hour < 12 ? tr("上午") : hour < 18 ? tr("下午") : tr("晚上");
  return tr("{0} {1} 点", period, hour % 12);
}

function Moments({ data }: { data: AnnualData }) {
  const { peak_day: peak, night, keyboard, fragments, mouse } = data;
  const rows = [];
  if (night.late_nights) {
    rows.push([Moon, tr("过了零点还在用电脑"), tr("{0} 个夜晚", night.late_nights)] as const);
  }
  if (peak?.active_ms) {
    const [, month, day] = peak.date.split("-").map(Number);
    rows.push([CalendarDays, tr("最忙的一天"), tr("{0} 月 {1} 日 · {2}", month, day, formatDuration(peak.active_ms))] as const);
  }
  const [first, second] = keyboard.top_keys;
  if (first?.count && first.count !== second?.count) {
    const key = first.code === "Space" ? tr("空格") : displayLabelByCode(first.code);
    if (key.length <= 8) rows.push([Keyboard, tr("最常按的键"), tr("{0} · {1} 次", key, first.count.toLocaleString(getLocale()))] as const);
  }
  const ratio = night.weekend_ratio;
  if (ratio != null && ratio >= 0.1 && ratio < 100) {
    rows.push([Sun, tr("周末日均活跃时长"), tr("平日的 {0} 倍", ratio.toFixed(1))] as const);
  }
  if (fragments.longest_focus?.duration_ms) {
    rows.push([Timer, tr("最长一次专注"), formatDuration(fragments.longest_focus.duration_ms)] as const);
  }
  if (mouse.clicks_total) rows.push([MousePointer2, tr("鼠标点了"), tr("{0} 次", formatLargeNumber(mouse.clicks_total))] as const);
  if (data.active_days) rows.push([CalendarHeart, tr("有操作的日子"), tr("{0} 天", data.active_days)] as const);
  return (
    <div className="ap-moments">
      {rows.slice(0, 4).map(([Icon, label, value]) => (
        <div key={label}><Icon /><span>{label}</span><i /><strong>{value}</strong></div>
      ))}
    </div>
  );
}

function Footprints({ data }: { data: AnnualData }) {
  const days = useMemo(() => buildCalendar(data.daily), [data.daily]);
  const weeks = (days[days.length - 1]?.week ?? 0) + 1;
  return (
    <div className={weeks < 10 ? "ap-calendar ap-short" : "ap-calendar"}>
      <div>
        <strong>{tr("每日活跃")}</strong>
        {data.longest_streak && <span>{tr("最长连续记录")} {tr("{0} 天", data.longest_streak.days)}</span>}
      </div>
      <svg viewBox={`0 0 ${weeks * 10} 70`} preserveAspectRatio="none" role="img" aria-label={tr("每日活跃时长，颜色越深时长越长")}>
        {days.map(({ date, week, weekday, level }) =>
          <rect key={date} x={week * 10} y={weekday * 10} width="8.6" height="8.6" rx="1.25"
            fill={["#eee2cb", "#ffce88", "#f19c54", "#e46936", "#ab3927"][level] ?? "#ede5d6"} />)}
      </svg>
    </div>
  );
}

function FavoriteApps({ data, icons }: { data: AnnualData; icons: AnnualIcons }) {
  // 常用与常在各选两款。同一个应用只出现一次。
  const apps = [...data.hero_apps.slice(0, 2), ...data.base_apps.slice(0, 2)]
    .filter((app, i, list) => list.findIndex(a => a.bundle_id === app.bundle_id) === i);
  return (
    <div className="ap-apps">
      {apps.map(app => (
        <div key={app.bundle_id}>
          {icons[app.bundle_id] ? <img src={`data:image/png;base64,${icons[app.bundle_id]}`} alt="" />
            : <b style={{ background: appTint(app.bundle_id) }}>{appInitial(app.name)}</b>}
          <strong>{app.name}</strong>
          <span>{app.is_base ? tr("{0} 天", app.days) : formatDuration(app.active_ms)}</span>
        </div>
      ))}
    </div>
  );
}

export const Poster = forwardRef<HTMLDivElement, Props>(function Poster(
  { view, icons, theme, fontSize, preview, showApps }, ref
) {
  const data = view.data;
  const { lead, name } = nickname(view);
  const qr = useMemo(buildQrPath, []);
  const nameSize = name.length > 7
    ? Math.min(3.84, 20.5 / Math.ceil(name.length / 2))
    : Math.min(4.92, 20.5 / name.length);
  const active = data.totals.active_ms;
  const stats = [
    [data.recorded_days, tr("天"), tr("留下记录")],
    active < 60000 ? [Math.round(active / 1000), tr("秒"), tr("活跃时长")]
      : active < 3600000 ? [Math.round(active / 60000), tr("分钟"), tr("活跃时长")]
      : [formatMs(active), tr("小时"), tr("活跃时长")],
    [data.totals.distinct_apps.toLocaleString(getLocale()), tr("款"), tr("用过的应用")],
  ];
  const start = data.daily[0]?.date ?? data.window.start_date;
  const end = data.window.end_date;
  return (
    <div ref={ref} className={`annual-poster ap-${theme}`} style={{ fontSize }}>
      <div className="ap-cover">
        <Skyline night={data.night} theme={theme} />
        <div className="ap-kicker">{view.year} <i /> {tr("年度手账")}</div>
        <div className="ap-identity">
          {lead && <div>{lead}</div>}
          <h2 style={{ fontSize: `${nameSize}em` }}>
            {name}
          </h2>
        </div>
        <div className="ap-peak">{timeOfDay(data.night.peak_hour)}{tr("，是我的主场。")}</div>
      </div>
      <div className="ap-totals">
        {stats.map(([value, unit, label]) => (
          <div key={label} className={String(value).length > 4 ? "ap-compact" : undefined}>
            <strong>{value}</strong>{unit}<span>{label}</span>
          </div>
        ))}
      </div>
      <Moments data={data} />
      {showApps ? <FavoriteApps data={data} icons={icons} /> : <Footprints data={data} />}
      <div className="ap-footer">
        <img src={snoopIcon} alt="" />
        <div>
          <strong>Snoop</strong>
          <span>
            {start.replace(/-/g, ".")} — {end.slice(5).replace("-", ".")}
            {!preview && tr("  ·  {0} 封存", formatSealDate(view.sealed_at_ms).replace(/-/g, "."))}
          </span>
        </div>
        <svg viewBox={qr.viewBox} shapeRendering="crispEdges" role="img" aria-label={tr("Snoop 官网二维码")}>
          <path d={qr.path} fill="#30273a" />
        </svg>
      </div>
    </div>
  );
});
