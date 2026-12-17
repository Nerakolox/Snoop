import { tr, weekdayLabel } from "../../i18n";
import { useState } from "react";
import { ChartNoAxesColumn, Play, RefreshCw } from "lucide-react";
import {
  aggregateByApp, aggregateByDay, aggregateByHour, aggregateShortSessions, aggregateWeekHourGrid,
  classifyKeys, computeIntensity, debugEpm, mergeSessions,
} from "../../analytics";
import {
  fetchAppRankingInRange, fetchBucketsInRange, fetchHourlyActivity, fetchKeyDetailsInRange,
  thisWeekRange, todayRange,
} from "../../data";
import DevSwitch from "./DevSwitch";

const SCOPES = [{ value: "today", get label() { return tr("今日"); } }, { value: "week", get label() { return tr("本周"); } }] as const;
type Scope = typeof SCOPES[number]["value"];

async function analyze(scope: Scope, now: Date) {
  const week = thisWeekRange(now);
  const range = scope === "today" ? todayRange(now) : week;
  const [buckets, keys, hourly, appRank] = await Promise.all([
    fetchBucketsInRange(range), fetchKeyDetailsInRange(range),
    fetchHourlyActivity(range), fetchAppRankingInRange(range),
  ]);

  const sessions = mergeSessions(buckets);
  const aggregated = aggregateShortSessions(sessions);
  const apps = aggregateByApp(buckets);
  const regions = classifyKeys(keys).filter(r => r.count > 0).sort((a, b) => b.count - a.count);
  const hours = aggregateByHour(hourly);
  const days = aggregateByDay(buckets);
  const grid = aggregateWeekHourGrid(hourly, new Map(), week.start_ms);
  const intensity = computeIntensity(buckets);
  const epm = debugEpm(buckets);
  const distribution = [0, 0, 0, 0, 0];
  for (const app of apps) distribution[app.intensity]++;

  console.groupCollapsed(`analytics · ${scope}`);
  console.log({ range, buckets, sessions, aggregated, apps, regions, hours, days, grid, appRank, intensity, epm });
  console.groupEnd();

  return {
    metrics: [
      [tr("活动桶"), buckets.length], [tr("会话 → 合并后"), `${sessions.length} → ${aggregated.length}`],
      [tr("整体强度"), intensity], [tr("每分钟操作 (EPM)"), epm.epm.toFixed(1)],
      [tr("按键明细行"), keys.length], [tr("小时记录行"), hourly.length],
    ],
    breakdown: epm.breakdown, distribution, apps: apps.slice(0, 5), regions: regions.slice(0, 5),
    hours, days, grid,
  };
}
type Summary = Awaited<ReturnType<typeof analyze>>;

function Results({ data: s, scope }: { data: Summary; scope: Scope }) {
  const parts = s.breakdown;
  return (
    <div className="dev-results dev-reveal">
      <dl>
        {s.metrics.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      <p>{tr("折算操作数　按键")} {parts.keys} {tr("· 点击")} {parts.clicks} {tr("· 移动")} {parts.moveEvents.toFixed(1)}
        {" · "}{tr("滚动")} {parts.scrollEvents.toFixed(1)} {tr("· 长按")} {parts.holdEvents.toFixed(1)}</p>
      <p>{tr("应用强度分布（原值 0–4）")}　<code>[{s.distribution.join(", ")}]</code></p>

      <h3>{tr("时段强度")} <small>{tr("原值 0–4，空白表示无记录")}</small></h3>
      <div className="dev-grid">
        <span />{s.hours.map(h => <span key={h.hour}>{h.hour}</span>)}<span>{tr("前台 (h)")}</span>
      </div>
      <div className="dev-grid">
        <span>{tr("汇总")}</span>{s.hours.map(h => (
          <b key={h.hour} data-level={h.day_count ? h.intensity : undefined}>{h.day_count ? h.intensity : ""}</b>
        ))}
        <span>{(s.days.reduce((total, d) => total + d.foreground_ms, 0) / 3600000).toFixed(2)}</span>
      </div>
      {s.grid.map((row, i) => {
        const day = s.days.find(d => d.day_of_week === i);
        if (scope === "today" && !day) return null;
        return (
          <div key={i} className="dev-grid">
            <span>{weekdayLabel(i + 1)}</span>
            {row.map((cell, hour) => (
              <b key={hour} data-level={cell.state === "active" ? cell.intensity : undefined}>
                {cell.state === "active" ? cell.intensity : ""}
              </b>
            ))}
            <span>{day ? (day.foreground_ms / 3600000).toFixed(2) : "—"}</span>
          </div>
        );
      })}

      <div className="dev-lists">
        <section>
          <h3>{tr("前台时长前五")}</h3>
          {!s.apps.length && <p>{tr("暂无记录")}</p>}
          {s.apps.map(app => (
            <div key={app.app_bundle_id}>
              <span>{app.app_name || app.app_bundle_id}</span>
              <span>{(app.duration_ms / 3600000).toFixed(2)} {tr("h · 强度")} {app.intensity}</span>
            </div>
          ))}
        </section>
        <section>
          <h3>{tr("按键区域前五")}</h3>
          {!s.regions.length && <p>{tr("暂无记录")}</p>}
          {s.regions.map(r => <div key={r.region}><code>{r.region}</code>{r.count}</div>)}
        </section>
      </div>
    </div>
  );
}

export default function AnalyticsCheck({ hidden }: { hidden: boolean }) {
  const [result, setResult] = useState<Record<Scope, Summary> | null>(null);
  const [scope, setScope] = useState<Scope>("today");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setBusy(true);
    setError("");
    try {
      const now = new Date();
      const today = await analyze("today", now);
      const week = await analyze("week", now);
      setResult({ today, week });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (hidden) return null;
  const button = (
    <button className="dev-btn dev-primary" disabled={busy} onClick={run}>
      {busy ? <RefreshCw size={14} className="dev-spin" /> : <Play size={14} />}
      {busy ? tr("正在分析…") : result ? tr("重新验证") : tr("运行验证")}
    </button>
  );
  return (
    <div className="dev-scroll dev-check scroll-area">
      {error && <div className="dev-error" role="alert">{tr("分析失败，")}{error}</div>}
      {result ? <>
        <div className="dev-toolbar">
          <DevSwitch label={tr("验证范围")} options={SCOPES} value={scope} onChange={setScope} />
          <span className="dev-muted">{tr("详细结果已输出到控制台")}</span>
          {button}
        </div>
        <Results key={scope} data={result[scope]} scope={scope} />
      </> : (
        <div className="dev-empty dev-reveal">
          <ChartNoAxesColumn size={30} />
          <h2>{tr("验证今日与本周的分析结果")}</h2>
          <p>{tr("检查会话合并、应用排行、按键区域和活跃强度，完整数据会输出到控制台。")}</p>
          {button}
        </div>
      )}
    </div>
  );
}
