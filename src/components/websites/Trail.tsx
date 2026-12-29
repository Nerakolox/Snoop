import { tr, weekdayLabel } from "../../i18n";
import { memo, useEffect, useMemo, useState, type Ref } from "react";
import { ArrowUpRight, RefreshCw, X } from "lucide-react";
import type { DwellTier, WebsiteFusedSegment } from "../../data/browserFusion";
import { formatAnchor } from "../../data/ranges";
import type { RangeKind } from "../../store/context";
import { formatDurationCompact, formatTime } from "../../utils/format";
import AppIcon from "../AppIcon";
import SiteIcon from "../shared/SiteIcon";
import { describeTier } from "./dwellTiers";
import type { useVisits } from "./useVisits";

const PREVIEW = 12;
const STEP = 36;

interface Props {
  ref: Ref<HTMLElement>;
  kind: RangeKind;
  scope: string;
  visits: ReturnType<typeof useVisits>;
  tier: DwellTier | null;
  /** 只讲一个网站时不重复写域名 */
  single: boolean;
  icons: Record<string, string>;
  /** 同时看多个浏览器时，标出每次停留来自哪一个 */
  showBrowser: boolean;
  onClearTier: () => void;
  onOpen: (visit: WebsiteFusedSegment) => void;
}

const timeOf = (visit: WebsiteFusedSegment) => `${formatTime(visit.startedAt)} – ${formatTime(visit.endedAt)}`;

/** 一路走过来的停留，最近的在前。 */
export default memo(function Trail({ ref, kind, scope, visits, tier, single, icons, showBrowser, onClearTier, onOpen }: Props) {
  const { stale, failed, more, retry } = visits;
  // 换了条件却没读到时，不拿上一次的明细充数
  const result = failed && stale ? null : visits.result;
  const [limit, setLimit] = useState(PREVIEW);
  useEffect(() => setLimit(PREVIEW), [scope]);

  const loaded = result?.visits.length ?? 0;
  useEffect(() => {
    if (result && limit > loaded && loaded < result.total && !failed) more();
  }, [limit, loaded, result, failed, more]);

  const days = useMemo(() => {
    const groups: { key: string; at: Date; visits: WebsiteFusedSegment[] }[] = [];
    for (const visit of result?.visits.slice(0, limit) ?? []) {
      const at = new Date(visit.startedAt);
      const key = formatAnchor(at);
      if (groups[groups.length - 1]?.key !== key) groups.push({ key, at, visits: [] });
      groups[groups.length - 1].visits.push(visit);
    }
    return groups;
  }, [result, limit]);

  return (
    <section ref={ref} className="ov-panel ws-trail" aria-label={tr("最近去过")} aria-busy={!failed && (stale || !result)}>
      <div className="ov-breakdown-head">
        <h2>{tr("最近去过")}</h2>
        {tier ? (
          <button type="button" className="ov-filter" aria-label={tr("清除 {0} 筛选", describeTier(tier).name)} onClick={onClearTier}>
            <span>{describeTier(tier).name}</span><X size={12} aria-hidden />
          </button>
        ) : <span>{tr("点一次停留，看它前后在做什么")}</span>}
      </div>

      {days.map((day) => (
        <div key={day.key} className="ws-trail__day">
          {kind !== "day" && (
            <h3>{tr("{0}月{1}日", day.at.getMonth() + 1, day.at.getDate())} {weekdayLabel(day.at.getDay())}</h3>
          )}
          {day.visits.map((visit) => (
            <button type="button" className="ws-visit" key={`${visit.startedAt}-${visit.appBundleId}-${visit.domain}`}
              aria-description={tr("在时间线中查看")} onClick={() => onOpen(visit)}>
              <SiteIcon domain={visit.domain} size={28} src={icons[visit.domain] ?? null} />
              <span className="ws-visit__text">
                <span>{single ? timeOf(visit) : visit.domain}</span>
                <small>
                  {(showBrowser || single) && <AppIcon bundleId={visit.appBundleId} appName={visit.appName} size={12} />}
                  {single ? visit.appName : timeOf(visit)}
                </small>
              </span>
              <b>{formatDurationCompact(visit.durationMs)}</b>
              <ArrowUpRight size={14} aria-hidden />
            </button>
          ))}
        </div>
      ))}

      {failed ? (
        <p className="ov-breakdown-empty" role="alert">
          {tr("停留记录读取失败")}
          <button type="button" className="ov-breakdown-retry" onClick={retry}><RefreshCw size={12} aria-hidden /> {tr("重试")}</button>
        </p>
      ) : result?.total === 0 ? <p className="ov-breakdown-empty">{tr("这段时间没有停留记录")}</p>
        : result && result.total > limit && (
          <button type="button" className="ws-more" onClick={() => setLimit((n) => n + STEP)}>
            {tr("再看 {0} 条", Math.min(STEP, result.total - limit))}
          </button>
        )}
    </section>
  );
});
