import { useEffect, useState, type ReactNode } from "react";
import { AppWindow } from "lucide-react";
import snoopIcon from "../assets/snoop-icon-64.png";
import { categoryName } from "../categories/localize";
import Modal, { ModalClose } from "../components/shared/Modal";
import { SNOOP_BUNDLE_ID } from "../data/appIcons";
import { fetchReportWebsites, subscribeBrowserDataChanged, type WebsiteReportSnapshot } from "../data/browserFusion";
import { formatAnchor } from "../data/ranges";
import { getLocale, tr } from "../i18n";
import { formatDurationCompact, formatSharePct as share, formatTime } from "../utils/format";
import { BASELINE_MIN_DAILY_MS, dateLabel, DELTA_CAP_PCT, formatSleepMin, monthLabel } from "./format";
import type { ResolvedIconMap } from "./icons";
import ReportWebsites, { isPeriodicReportType, reportDateOf } from "./ReportWebsites";
import type { AppRef, DailyReport, MonthlyReport, ReportView, WeeklyReport } from "./types";
import { periodLabel } from "./sheet/copy";
import "./facts.css";

type FactsProps = {
  detail: ReportView;
  icons: ResolvedIconMap | null;
  websites?: WebsiteReportSnapshot | null;
  onClose: () => void;
};

function Table({ head, rows }: { head?: string[]; rows: ReactNode[][] }) {
  return <table>
    {head && <thead><tr>{head.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>}
    <tbody>{rows.map(([label, ...values], i) => <tr key={i}>
      <th scope="row" colSpan={head ? head.length - values.length : 1}>{label}</th>
      {values.map((value, j) => <td key={j}>{value ?? "—"}</td>)}
    </tr>)}</tbody>
  </table>;
}

function duration(ms: number) {
  return formatDurationCompact(ms < 1000 ? ms : Math.floor(ms / 1000) * 1000);
}

function signed(n: number) {
  if (n !== 0 && Math.abs(n) < 0.05) return "≈0";
  return n.toLocaleString(getLocale(), { signDisplay: "exceptZero", maximumFractionDigits: 1 });
}

function change(pct: number) {
  return pct > DELTA_CAP_PCT ? tr("远超平时") : `${signed(pct)}%`;
}

function range(from: string, to: string) {
  return from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`;
}

function span(date: string, start: number, end: number, ms: number) {
  if (ms <= 0) return null;
  // 存档只保留时间戳。切换时区后起点已不在报告当天时，只给跨度。
  if (start <= 0 || formatAnchor(new Date(start)) !== date) return duration(ms);
  const next = formatAnchor(new Date(end)) !== date ? `${tr("次日")} ` : "";
  const clock = (t: number) => ms >= 60_000 ? formatTime(t)
    : `${formatTime(t)}:${String(new Date(t).getSeconds()).padStart(2, "0")}`;
  return `${clock(start)} – ${next}${clock(end)} · ${duration(ms)}`;
}

function DayTime({ day: d }: { day: DailyReport }) {
  const { vs_7d: avg, longest_focus: longest } = d;
  const peak = d.hourly.find(h => h.hour === d.peak_hour && h.active_ms > 0);
  // 两项都为零时，存档无法区分未记录和真实零均值。切换还有独立的分母。
  const recorded = avg.avg_active_ms > 0 || avg.avg_switch_count > 0;
  const compare = d.foreground_ms > 0 && avg.avg_active_ms >= BASELINE_MIN_DAILY_MS;
  return <>
    <Table head={[tr("统计项"), tr("本期"), tr("前七天日均"), tr("变化")]} rows={[
      [tr("活跃时长"), duration(d.active_ms), recorded ? duration(avg.avg_active_ms) : null,
        compare ? change(avg.active_delta_pct) : null],
      [tr("应用切换"), tr("{0} 次", d.switch_count.toLocaleString(getLocale())),
        recorded ? tr("{0} 次", avg.avg_switch_count.toLocaleString(getLocale(), { maximumFractionDigits: 1 })) : null,
        compare && avg.avg_switch_count > 0 ? change(avg.switch_delta_pct) : null],
    ]} />
    <p>{tr("相邻前台记录的应用不同就算一次切换。前七天只按有记录的天数算日均，日均活跃不足 30 分钟不比较。")}</p>
    <Table rows={[
      [tr("前台时长"), duration(d.foreground_ms)],
      [tr("首末前台记录"), span(d.date, d.span_start_ms, d.span_end_ms, d.span_end_ms - d.span_start_ms)],
      [tr("峰值小时"), peak && `${formatSleepMin(peak.hour * 60)} – ${formatSleepMin((peak.hour + 1) * 60)} · ${duration(peak.active_ms)}`],
      [tr("最长连续活动"), span(d.date, longest.start_ms, longest.end_ms, longest.duration_ms)],
    ]} />
    {longest.duration_ms > 0 && <p>{tr("相邻输入间隙不超过 5 分钟，跨应用也会合并。它描述连续活动的跨度，不把这段时间直接判定为「深度专注」。")}</p>}
  </>;
}

function average(ms: number) {
  return ms > 0 ? duration(ms) : null;
}

function PeriodTime({ data: d }: { data: WeeklyReport | MonthlyReport }) {
  const rows: ReactNode[][] = [[tr("活跃时长"), duration(d.active_ms)], [tr("前台时长"), duration(d.foreground_ms)]];
  // 周报只存极值日期，月报直接存 DayCell；两者都从有活跃的自然日里选。
  const day = (value: typeof d.max_day) => typeof value === "string" ? d.days.find(x => x.date === value) : value;
  const max = day(d.max_day), min = day(d.min_day);
  if (max) rows.push([tr("最活跃的一天"), `${dateLabel(max.date)} · ${duration(max.active_ms)}`]);
  if (min && max && min.active_ms < max.active_ms) rows.push([tr("活跃最短的一天"), `${dateLabel(min.date)} · ${duration(min.active_ms)}`]);
  return <>
    <Table rows={rows} />
    <h3>{tr("日均活跃")}</h3>
    <p>{tr("日均时长只计算有输入活动的日子。")}</p>
    {"baseline" in d ? <WeekTime week={d} /> : <MonthTime month={d} />}
  </>;
}

function WeekTime({ week: d }: { week: WeeklyReport }) {
  const { baseline: b, weekday_weekend: w, rhythm_summary: r } = d;
  const rhythmTime = (min: number | null) => min == null ? null : formatSleepMin(min);
  const diff = (min: number | null) => min == null ? null : tr("{0} 分钟", signed(min));
  // 作息均值有独立门槛：两段各至少 3 个合格作息日，不用自然日基线的天数。
  const current = r.days_counted >= 3, prior = r.baseline_days_counted >= 3;
  return <>
    <Table head={[tr("时段"), tr("活跃天数"), tr("日均活跃")]} rows={[
      [tr("本周"), d.days_with_data, average(d.avg_daily_active_ms)],
      [tr("工作日"), w.weekday_days, average(w.weekday_avg_active_ms)],
      [tr("周末"), w.weekend_days, average(w.weekend_avg_active_ms)],
      [`${tr("前四周")} · ${range(b.from_date, b.to_date)}`, b.days_with_data, average(b.avg_daily_active_ms)],
      [tr("日均较前四周"), d.days_with_data > 0 && b.baseline_sufficient ? change(b.daily_delta_pct) : tr("暂无对比")],
    ]} />
    {b.weeks_counted > 0 && <p>{tr("前四周中有 {0} 周活跃，周均活跃 {1}。", b.weeks_counted, duration(b.avg_weekly_active_ms))}</p>}
    {!b.baseline_sufficient && <p>{tr("前四周至少活跃 8 天、日均活跃至少 30 分钟才比较。")}</p>}
    <h3>{tr("作息")}</h3>
    <Table head={[tr("时段"), tr("计入天数"), tr("平均开始"), tr("平均结束")]} rows={[
      [tr("本周"), r.days_counted, current ? rhythmTime(r.avg_start_min) : null, current ? rhythmTime(r.avg_end_min) : null],
      [tr("前四周"), r.baseline_days_counted, prior ? rhythmTime(r.baseline_avg_start_min) : null, prior ? rhythmTime(r.baseline_avg_end_min) : null],
      ...(current && prior ? [[tr("变化"), diff(r.start_delta_min), diff(r.end_delta_min)]] : []),
    ]} />
    <p>{tr("作息日从 04:00 开始，取首末活跃时间。活跃满 30 分钟且未跨日界才计入，满 3 天才算平均。")}</p>
    {r.overnight_days > 0 && <p>{tr("有 {0} 个作息日跨过日界，即 04:00 前后各半小时内都有输入。", r.overnight_days)}</p>}
    {d.rhythm.some(x => x.active_ms > 0) && <details>
      <summary tabIndex={0}>{tr("逐日作息")}</summary>
      <Table head={[tr("日期"), tr("首次活动"), tr("末次活动"), tr("活跃时长")]} rows={d.rhythm.map(x => [
        <>{dateLabel(x.date)}{x.overnight && <small>{tr("跨日界")}</small>}</>,
        rhythmTime(x.start_min), rhythmTime(x.end_min), duration(x.active_ms),
      ])} />
      {d.rhythm.map(x => x.overnight_end_min != null && <p key={x.date}>
        {tr("{0}：跨过 04:00 后，首段活动结束于 {1}。", dateLabel(x.date), formatSleepMin(x.overnight_end_min))}
      </p>)}
    </details>}
  </>;
}

function MonthTime({ month: d }: { month: MonthlyReport }) {
  const prev = d.prev_month;
  const head = [tr("时段"), tr("活跃天数"), tr("活跃时长"), tr("日均活跃")];
  return <>
    <Table head={head} rows={[
      ...[d, prev].map(m => [monthLabel(m.month_start), m.days_with_data, duration(m.active_ms), average(m.avg_daily_active_ms)]),
      [tr("日均较上月"), d.days_with_data > 0 && prev.avg_daily_active_ms > 0 ? change(prev.daily_delta_pct) : tr("暂无对比")],
    ]} />
    <h3>{tr("按周统计")}</h3>
    <Table head={head} rows={d.weeks.map(w => [range(w.clip_from, w.clip_to), `${w.days_with_data} / ${w.days_in_month}`,
      duration(w.active_ms), average(w.avg_daily_active_ms)])} />
    <p>{tr("首尾周仅计算本月内日期。")}</p>
  </>;
}

function Categories({ detail }: { detail: ReportView }) {
  const { categories } = detail.snapshot;
  // 只按 id 关联存档中的变化值。快照缺失时不能从实时分类表补名字或颜色。
  const week = detail.report_type === "week" && detail.data.baseline.baseline_sufficient ? detail.data.categories : null;
  const pp = (n: number) => tr("{0} 个百分点", signed(n));
  const halves = detail.report_type === "month" ? detail.data.half_shift.flatMap(x => {
    const c = categories.find(c => c.id === x.category);
    return c ? [[categoryName(c), share(x.first_half_share_pct), share(x.second_half_share_pct), pp(x.delta_pp)]] : [];
  }) : [];
  return <>
    <h3>{tr("分类占比")}</h3>
    {categories.length ? <Table head={[tr("分类"), tr("活跃时长"), tr("占比"), ...(week ? [tr("前四周占比"), tr("变化")] : [])]}
      rows={categories.map(c => {
        const delta = week?.find(x => x.category === c.id);
        const name = <span className="facts-name"><i style={{ backgroundColor: c.color }} />{categoryName(c)}</span>;
        return [name, duration(c.active_ms), share(c.share_pct), ...(week ? [delta && share(delta.baseline_share_pct), delta && pp(delta.share_delta_pp)] : [])];
      })} /> : <p>{tr("暂无分类")}</p>}
    {halves.length > 0 && <>
      <h3>{tr("上半月 → 下半月")}</h3>
      <Table head={[tr("分类"), tr("1–15 日"), tr("16 日至月末"), tr("变化")]} rows={halves} />
    </>}
  </>;
}

function Apps({ detail, icons }: Pick<FactsProps, "detail" | "icons">) {
  const { top_apps, new_apps } = detail.data;
  const gone = detail.report_type === "week" ? detail.data.gone_apps : [];
  function appName(app: AppRef, rank?: number) {
    const icon = icons?.get(app.bundle_id);
    const src = app.bundle_id === SNOOP_BUNDLE_ID ? snoopIcon : icon && `data:image/png;base64,${icon}`;
    return <span className="facts-name">
      {rank && <span className="facts-rank">{rank}</span>}
      {src ? <img width={17} height={17} src={src} alt="" /> : <AppWindow size={16} aria-hidden />}
      {app.name || app.bundle_id}
    </span>;
  }
  return <>
    <h3>{tr("应用排行")}</h3>
    {top_apps.length ? <Table head={[tr("应用"), tr("所属分类"), tr("活跃时长"), tr("占比")]}
      rows={top_apps.map((a, i) => {
        const snap = detail.snapshot.apps.find(x => x.bundle_id === a.bundle_id);
        const category = snap && categoryName({ id: snap.category_id, name: snap.category_name });
        return [appName(a, i + 1), category, duration(a.active_ms), share(a.share_pct)];
      })} /> : <p>{tr("暂无应用记录")}</p>}
    {new_apps.length > 0 && <>
      <h3>{tr("新出现的应用")}</h3>
      <p>{detail.report_type === "day" ? tr("当天出现在前台，此前 30 天没有前台记录。")
        : detail.report_type === "week" ? tr("本周有输入，此前四周没有前台记录。最多列出 5 个。")
        : tr("本月有输入，此前 90 天没有前台记录。最多列出 8 个。")}</p>
      <ul>{new_apps.map(app => <li key={app.bundle_id}>{appName(app)}</li>)}</ul>
    </>}
    {gone.length > 0 && <>
      <h3>{tr("本周未活跃的常用应用")}</h3>
      <p>{tr("前四周至少有两周活跃，累计活跃满 1 小时。最多列出 5 个。")}</p>
      <Table head={[tr("应用"), tr("活跃周数"), tr("活跃时长")]} rows={gone.map(a => [appName(a), a.baseline_weeks, duration(a.baseline_active_ms)])} />
    </>}
  </>;
}

export default function ReportFacts({ detail, icons, websites, onClose }: FactsProps) {
  const [fetchedWebsites, setFetchedWebsites] = useState<WebsiteReportSnapshot | null>(null);

  useEffect(() => {
    if (websites !== undefined) return;
    if (!isPeriodicReportType(detail.report_type)) {
      setFetchedWebsites(null);
      return;
    }
    const reportType = detail.report_type;
    const reportDate = reportDateOf(detail);
    setFetchedWebsites((prev) =>
      prev && prev.reportDate === reportDate && prev.reportType === reportType ? prev : null
    );
    let alive = true;
    let requestId = 0;

    const load = () => {
      const id = ++requestId;
      void fetchReportWebsites(reportDate, reportType).then((snap) => {
        if (!alive || id !== requestId) return;
        setFetchedWebsites(snap && snap.attributedMs > 0 ? snap : null);
      });
    };

    load();
    const unsubscribe = subscribeBrowserDataChanged(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [detail, websites]);

  const resolvedWebsites = websites !== undefined ? websites : fetchedWebsites;

  return <Modal className="report-facts" titleId="facts-title" descriptionId="facts-period" onDismiss={onClose}>
    {dismiss => <>
      <header className="modal-head">
        <h2 className="modal-title" id="facts-title">{tr("全部数据")}</h2>
        <span id="facts-period">{periodLabel(detail)}</span>
        <ModalClose onClick={dismiss} />
      </header>
      <div className="facts-body modal-scroll scroll-area" tabIndex={0} role="region" aria-labelledby="facts-title">
        <h3>{tr("时间统计")}</h3>
        <p>{tr("活跃时长只累计有按键、点击或滚动的采样时段。前台时长还包括没有输入的时段。")}</p>
        {detail.report_type === "day" ? <DayTime day={detail.data} /> : <PeriodTime data={detail.data} />}
        {detail.data.active_ms > 0 && <Categories detail={detail} />}
        <Apps detail={detail} icons={icons} />
        {resolvedWebsites && resolvedWebsites.attributedMs > 0 && (
          <ReportWebsites snapshot={resolvedWebsites} variant="facts" />
        )}
      </div>
    </>}
  </Modal>;
}
