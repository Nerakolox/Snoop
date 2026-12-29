import { tr, getLocale } from "../../i18n";
import { memo, type ReactNode } from "react";
import { ArrowUpRight, Footprints, Hourglass, Repeat2, type LucideIcon } from "lucide-react";
import type { WebsiteFusedSegment, WebsiteVisits } from "../../data/browserFusion";
import type { RangeKind } from "../../store/context";
import { formatDurationCompact, formatTime } from "../../utils/format";
import { Duration } from "../overview/OverviewMetrics";
import SiteIcon from "../shared/SiteIcon";
import type { Site } from "./model";

interface Props {
  kind: RangeKind;
  visits: WebsiteVisits | null;
  failed: boolean;
  selected: Site | null;
  icons: Record<string, string>;
  onVisit: (visit: WebsiteFusedSegment) => void;
  onSelect: (domain: string) => void;
  onTrail: () => void;
}

const dayText = (ms: number) => {
  const at = new Date(ms);
  return tr("{0}月{1}日", at.getMonth() + 1, at.getDate());
};

/** 三个小片段：最久的一次、去得最勤的、平均停多久。 */
export default memo(function Moments({ kind, visits, failed, selected, icons, onVisit, onSelect, onTrail }: Props) {
  const longest = visits?.longest ?? null;
  const often = visits?.mostFrequent ?? null;
  const dwell = visits?.dwell;
  const count = dwell ? dwell.glanceCount + dwell.sitCount + dwell.deepCount : 0;
  const average = dwell && count ? (dwell.glanceMs + dwell.sitMs + dwell.deepMs) / count : 0;
  const times = (n: number) => <>{n.toLocaleString(getLocale())}<small>{tr("次")}</small></>;
  const started = longest && (kind === "day" ? formatTime(longest.startedAt)
    : `${dayText(longest.startedAt)} ${formatTime(longest.startedAt)}`);

  const moments: {
    id: string; icon: LucideIcon; label: string; value: ReactNode; detail: string; site?: string; open: () => void;
  }[] = [
    {
      id: "longest", icon: Hourglass, label: tr("最久的一次"),
      value: longest ? <Duration ms={longest.durationMs} /> : "—",
      detail: longest ? (selected ? started! : `${longest.domain} · ${started}`) : tr("无记录"),
      site: longest?.domain,
      open: () => longest && onVisit(longest),
    },
    selected ? {
      id: "often", icon: Repeat2, label: tr("去过几次"), value: times(count),
      detail: count ? tr("平均每次 {0}", formatDurationCompact(average)) : tr("无记录"), open: onTrail,
    } : {
      id: "often", icon: Repeat2, label: tr("去得最勤"), value: often ? times(often.count) : "—",
      detail: often?.domain ?? tr("无记录"), site: often?.domain,
      open: () => often && onSelect(often.domain),
    },
    selected ? {
      id: "pace", icon: Footprints, label: tr("最近一次"), value: count ? formatTime(selected.lastVisitedAt) : "—",
      detail: count ? dayText(selected.lastVisitedAt) : tr("无记录"), open: onTrail,
    } : {
      id: "pace", icon: Footprints, label: tr("平均每次停留"), value: count ? <Duration ms={average} /> : "—",
      detail: tr("一共停留 {0} 次", count), open: onTrail,
    },
  ];

  return (
    <section className="ov-panel ov-inputs ws-moments" aria-label={tr("停留片段")} aria-busy={!visits && !failed}>
      {moments.map(({ id, icon: Icon, label, value, detail, site, open }) => (
        <button key={id} type="button" className="ov-input" data-moment={id} disabled={!count} onClick={open}>
          <span className="ov-input-label">
            <Icon size={17} strokeWidth={1.65} aria-hidden />{label}<ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
          </span>
          <span className="ov-number">{visits ? value : failed ? "—" : "…"}</span>
          <span className="ov-input-detail">{visits ? detail : " "}</span>
          {site && !selected && <span className="ws-moments__site"><SiteIcon domain={site} size={40} src={icons[site] ?? null} /></span>}
        </button>
      ))}
    </section>
  );
});
