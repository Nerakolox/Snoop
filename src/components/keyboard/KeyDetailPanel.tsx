import { tr, getLocale } from "../../i18n";
import { memo, useEffect, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { fetchKeyAppDistribution, fetchKeyHourlyDistribution, type RawKeyAppCount, type TimeRange } from "../../data";
import { inputKeyLabel } from "../../keyboardLayout";
import { useContextActions } from "../../store/context";
import AppIcon from "../AppIcon";
import TimeBars from "./TimeBars";

interface Props {
  code: string;
  totalCount: number;
  range: TimeRange;
  appId: string | null;
}

function HourChart({ hours }: { hours: number[] }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const max = Math.max(...hours);
  const peak = hours.indexOf(max);
  const index = cursor ?? peak;
  const describe = (i: number) => tr("{0}:00 · {1} 次", String(i).padStart(2, "0"), hours[i].toLocaleString(getLocale()));
  return (
    <div className="kb-hours">
      <span>{cursor == null && max ? tr("峰值 ") : ""}{max ? describe(index) : tr("暂无分时记录")}</span>
      <TimeBars className="kb-bars" label={tr("各小时累计按键次数")} values={hours}
        cursor={index} onCursor={setCursor} describe={describe} />
      <div className="kb-ticks" aria-hidden>{["00", "06", "12", "18", "24"].map((t) => <span key={t}>{t}</span>)}</div>
    </div>
  );
}

/** 外层以按键、时间和应用为 key 重置视图，避免上一键的分布短暂出现在新键下。 */
const KeyDetailPanel = memo(function KeyDetailPanel({ code, totalCount, range, appId }: Props) {
  const actions = useContextActions();
  const [detail, setDetail] = useState<{ hours: number[]; apps: RawKeyAppCount[] }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchKeyHourlyDistribution(code, range, appId ?? undefined),
      fetchKeyAppDistribution(code, range),
    ]).then(([hourly, apps]) => {
      if (cancelled) return;
      const hours = Array<number>(24).fill(0);
      for (const h of hourly) {
        const hour = new Date(h.hour_start).getHours();
        if (!Number.isFinite(hour) || !Number.isFinite(h.count)) throw new Error(tr("分时记录无效"));
        hours[hour] += h.count;
      }
      setFailed(false);
      setDetail({ hours, apps: apps.slice(0, 3) });
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [code, range, appId, attempt, totalCount]);

  return (
    <section className="kb-panel kb-detail" aria-label={tr("单键详情")}>
      <header className="kb-panel-title">
        <h2>{inputKeyLabel(code)}</h2>
        <b>{totalCount.toLocaleString(getLocale())} {tr("次")}</b>
        <button className="kb-close" type="button" aria-label={tr("关闭单键详情，显示鼠标操作")}
          onClick={() => actions.setSelectedKey(null)}><X size={15} /></button>
      </header>
      {failed ? (
        <div role="alert" className="kb-empty">{tr("单键详情读取失败")}
          <button type="button" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>
            <RefreshCw size={14} />{tr("重试")}
          </button>
        </div>
      ) : !detail ? (
        <div className="kb-placeholder" role="status" aria-label={tr("正在读取单键详情")} />
      ) : (
        <>
          <HourChart hours={detail.hours} />
          <div className="kb-apps">
            <span>{tr("全部应用")}{detail.apps.length > 0 ? tr(" · 前 3 名") : tr(" · 无记录")}</span>
            {detail.apps.map((app) => {
              const name = app.app_name || app.app_bundle_id;
              const active = appId === app.app_bundle_id;
              return (
                <button type="button" key={app.app_bundle_id} aria-pressed={active}
                  aria-label={tr("{0} {1}，{2} 次", active ? tr("清除筛选") : tr("筛选"), name, app.count)}
                  onClick={() => actions.setApp(active ? null : app.app_bundle_id)}>
                  <AppIcon bundleId={app.app_bundle_id} appName={name} size={15} />
                  <span>{name}</span>
                  <span className="kb-track"><i style={{ transform: `scaleX(${app.count / detail.apps[0].count})` }} /></span>
                  <b>{app.count.toLocaleString(getLocale())}</b>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
});
export default KeyDetailPanel;
