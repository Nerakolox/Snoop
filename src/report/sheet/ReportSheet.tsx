import { memo } from "react";
import { tr, useLocale } from "../../i18n";
import { categoryName } from "../../categories/localize";
import { SNOOP_BUNDLE_ID } from "../../data/appIcons";
import snoopIcon from "../../assets/snoop-icon-64.png?inline";
import { formatDurationCompact as duration, formatSharePct as pct } from "../../utils/format";
import type { ResolvedIconMap } from "../icons";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import { renderNarrativeLine as line } from "../markup";
import type { ReportView } from "../types";
import { comparison, periodLabel, reportCopy } from "./copy";
import Balloon from "./Balloon";
import { Skyline } from "./charts";
import "./sheet.css";

type ReportProps = { detail: ReportView; icons: ResolvedIconMap | null; note: string; interactive?: boolean };

function Metrics({ detail }: { detail: ReportView }) {
  const app = detail.snapshot.apps[0] ?? detail.data.top_apps[0];
  const rows = detail.report_type === "day" ? [
    [tr("活跃时长"), duration(detail.data.active_ms)],
    [tr("前台时长"), duration(detail.data.foreground_ms)],
    app ? [tr("用得最多的应用"), app.name || app.bundle_id] : [tr("应用切换"), tr("{0} 次", detail.data.switch_count)],
  ] : [
    [tr("活跃时长"), duration(detail.data.active_ms)],
    [tr("日均活跃"), duration(detail.data.avg_daily_active_ms)],
    [tr("活跃天数"), `${detail.data.days_with_data} / ${detail.data.days.length}`],
  ];
  return <dl className="rs-metrics">{rows.map(([label, value]) => (
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
  ))}</dl>;
}

/** 先比较同口径的日均时长，再给出能解释这一期的另一组原始数值。 */
function ContextLine({ detail }: { detail: ReportView }) {
  if (!detail.data.active_ms) return null;
  let label: string, first: string, second: string;
  if (detail.report_type === "day") {
    const { vs_7d, switch_count } = detail.data;
    if (!vs_7d.avg_switch_count) return null;
    label = tr("应用切换");
    first = `${tr("前七天日均")} ${tr("{0} 次", Number(vs_7d.avg_switch_count.toFixed(1)))}`;
    second = `${tr("当天")} ${tr("{0} 次", switch_count)}`;
  } else if (detail.report_type === "week") {
    const w = detail.data.weekday_weekend;
    if (!w.weekday_days || !w.weekend_days) return null;
    label = tr("日均活跃");
    first = `${tr("工作日")} ${duration(w.weekday_avg_active_ms)}`;
    second = `${tr("周末")} ${duration(w.weekend_avg_active_ms)}`;
  } else {
    const { categories } = detail.snapshot;
    const shift = detail.data.half_shift.find(x => Math.abs(x.delta_pp) >= 1 && categories.some(c => c.id === x.category));
    const cat = categories.find(c => c.id === shift?.category);
    if (!shift || !cat) return null;
    label = `${categoryName(cat)} · ${tr("占比")}`;
    first = `${tr("上半月")} ${pct(shift.first_half_share_pct)}`;
    second = `${tr("下半月")} ${pct(shift.second_half_share_pct)}`;
  }
  return <p className="rs-extra"><strong>{label}</strong>{first}　→　{second}</p>;
}

function Applications({ detail, icons }: Pick<ReportProps, "detail" | "icons">) {
  const { categories, apps } = detail.snapshot;
  // 旧报告可能只有 data_json。按归档排行呈现所有应用，名称不依赖图标是否可用。
  const ranked = detail.data.top_apps.length ? detail.data.top_apps : apps;
  const active = categories.filter(c => c.active_ms > 0);
  const max = Math.max(1, ...ranked.map(a => a.active_ms));
  return <>
    {active.length > 0 && <div className="rs-categories">
      <div className="rs-split" aria-hidden="true">{active.map(c => (
        <i key={c.id} style={{ flexGrow: c.active_ms, backgroundColor: c.color }} />
      ))}</div>
      <ul>{active.map(c => <li key={c.id}>
        <i style={{ backgroundColor: c.color }}/>{categoryName(c)} <span>{pct(c.share_pct)}</span>
      </li>)}</ul>
    </div>}
    {ranked.length > 0 ? <table className="rs-apps">
      <thead><tr><th>{tr("应用排行")}</th><th>{tr("所属分类")}</th><th>{tr("活跃时长")}</th><th>{tr("占比")}</th></tr></thead>
      <tbody>{ranked.map((app, i) => {
        const snap = apps.find(a => a.bundle_id === app.bundle_id);
        const icon = icons?.get(app.bundle_id);
        const src = app.bundle_id === SNOOP_BUNDLE_ID ? snoopIcon : icon && `data:image/png;base64,${icon}`;
        const name = snap?.name || app.name || app.bundle_id;
        return <tr key={app.bundle_id}>
          <th scope="row"><div><small>{i + 1}</small>
            {src ? <img src={src} alt=""/> : <b>{Array.from(name)[0]?.toUpperCase()}</b>}
            <span>{name}</span>
          </div></th>
          <td>{snap && categoryName({ id: snap.category_id, name: snap.category_name })}</td>
          <td><div><i style={{ width: `${app.active_ms / max * 100}%` }}/></div>{duration(app.active_ms)}</td>
          <td>{pct(app.share_pct)}</td>
        </tr>;
      })}</tbody>
    </table> : <p>{tr("暂无应用记录")}</p>}
    {!!detail.data.new_apps.length && <p className="rs-extra"><strong>{tr("新出现的应用")}</strong>
      {detail.data.new_apps.map(a => a.name || a.bundle_id).join(" · ")}</p>}
    {detail.report_type === "week" && !!detail.data.gone_apps.length && <p className="rs-extra"><strong>{tr("本周未活跃的常用应用")}</strong>
      {detail.data.gone_apps.map(a => a.name || a.bundle_id).join(" · ")}</p>}
  </>;
}

/** 阅读、全屏、复制与保存使用同一份完整报告，正文随归档内容自然增长。 */
function ReportSheet({ detail, icons, note, interactive = false }: ReportProps) {
  useLocale();
  const copy = reportCopy(detail);
  const compare = comparison(detail);
  return <article className="rsheet" data-kind={detail.report_type}>
    <header data-chapter="overview">
      <div className="rs-byline">
        <svg viewBox="-110 -105 220 195" aria-hidden="true"><SnoopCatFace gaze="right" outlineWidth={6}/></svg>
        <strong>Snoop</strong><span>{periodLabel(detail)}</span>{copy.ai && <small>{tr("AI 解读")}</small>}
      </div>
      <div className="rs-lead"><h2>{line(copy.headline)}</h2><p>{line(copy.lead)}</p></div>
      <Balloon />
      <Metrics detail={detail}/>
      <Skyline detail={detail} interactive={interactive}/>
    </header>
    <div className="rs-body">
      <p className="rs-caption">{line(copy.rhythm)}</p>
      <section data-chapter="apps">
        <h3>{tr("时间花在哪儿")}</h3>
        <p>{line(copy.allocation)}</p>
        <Applications detail={detail} icons={icons}/>
      </section>
      <section data-chapter="compare">
        <h3>{tr("和平时相比")}</h3>
        {compare ? <>
          <p>{copy.comparison ? line(copy.comparison) : compare.insight}</p>
          <dl className="rs-compare">{([ [compare.label, compare.value], [compare.baselineLabel, compare.baseline] ] as const).map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd><span><i style={{ width: `${value / Math.max(compare.value, compare.baseline) * 100}%` }}/></span>{duration(value)}</dd></div>
          ))}</dl>
          <ContextLine detail={detail}/>
          <p className="rs-method">{detail.report_type === "day" ? tr("前七天只计算有记录的日子。") : tr("日均时长只计算有输入活动的日子。")}</p>
        </> : <p>{tr("还没有足够的记录做对比")}</p>}
      </section>
      <footer><svg viewBox="-110 -105 220 195" aria-hidden="true"><SnoopCatFace outlineWidth={6}/></svg>
        <span>{note.trim() || line(copy.closing)}</span><strong>snoop.duskbit.dev</strong>
      </footer>
    </div>
  </article>;
}

export default memo(ReportSheet);
