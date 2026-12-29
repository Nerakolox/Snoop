import { tr } from "../../i18n";
import { memo, useState } from "react";
import type { DwellTier, WebsiteDwellSummary } from "../../data/browserFusion";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import { Duration } from "../overview/OverviewMetrics";
import { describeTier, TIERS } from "./dwellTiers";
import "../overview/OverviewBreakdown.css";

interface Props {
  dwell: WebsiteDwellSummary | undefined;
  stale: boolean;
  failed: boolean;
  tier: DwellTier | null;
  onTier: (tier: DwellTier) => void;
}

function verdict(shares: Record<DwellTier, number>) {
  if (shares.deep >= .5) return tr("多半时间坐下来慢慢看");
  if (shares.glance >= .5) return tr("多半时间看一眼就走");
  return tr("有长有短，走走停停");
}

export default memo(function DwellRing({ dwell, stale, failed, tier, onTier }: Props) {
  const [hover, setHover] = useState<DwellTier | null>(null);
  const total = dwell ? dwell.glanceMs + dwell.sitMs + dwell.deepMs : 0;
  let offset = 0;
  const items = TIERS.map((id) => {
    const info = describeTier(id, dwell);
    const fraction = total ? info.ms / total * 100 : 0;
    const gap = fraction === 100 ? 0 : Math.min(.72, fraction * .22);
    const start = offset + gap / 2;
    offset += fraction;
    return { id, ...info, fraction, start, length: fraction - gap };
  });
  const active = items.find((item) => item.id === (hover ?? tier) && item.ms > 0);
  const share = (id: DwellTier) => items.find((item) => item.id === id)!.fraction / 100;

  return (
    <section className="ov-panel ov-cats ws-dwell" aria-label={tr("停留方式")} aria-busy={(stale || !dwell) && !failed}>
      <div className="ov-breakdown-head">
        <h2>{tr("停留方式")}</h2>
        {total > 0 && <span>{verdict({ glance: share("glance"), sit: share("sit"), deep: share("deep") })}</span>}
      </div>
      {!total ? <p className="ov-breakdown-empty">{dwell ? tr("这段时间没有停留记录") : failed ? tr("停留记录读取失败") : tr("加载中…")}</p> : (
        <div className="ov-cats__chart">
          <div className="ov-cats__ring" aria-hidden>
            <svg viewBox="0 0 120 120" onPointerLeave={() => setHover(null)}>
              <g transform="rotate(-90 60 60)" fill="none" strokeWidth="14">
                {items.filter((item) => item.ms > 0).map((item) => (
                  <circle key={item.id} cx="60" cy="60" r="49" pathLength="100" data-tier={item.id}
                    strokeDasharray={`${item.length} 100`} strokeDashoffset={-item.start}
                    data-highlight={active && active === item}
                    onPointerEnter={() => setHover(item.id)} onClick={() => onTier(item.id)} />
                ))}
              </g>
            </svg>
            <div className="ov-cats__center" key={active?.id ?? ""}>
              <span>{active?.name ?? tr("网站时长")}</span>
              <strong><Duration ms={active?.ms ?? total} /></strong>
              {active && <span>{formatSharePct(active.fraction)}</span>}
            </div>
          </div>
          <div className="ov-cats__legend">
            {items.map((item) => (
              <button key={item.id} type="button" className="ov-cats__item" disabled={!item.count}
                aria-pressed={tier === item.id} data-highlight={active && active === item}
                aria-label={`${item.name}，${item.hint}，${formatDurationCompact(item.ms)}，${tr("{0} 次", item.count)}`}
                onPointerEnter={() => setHover(item.id)} onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(item.id)} onBlur={() => setHover(null)}
                onClick={() => onTier(item.id)}>
                <span className="ov-cats__dot" data-tier={item.id} />
                <span className="ov-cats__name">{item.name}<small>{item.hint}</small></span>
                <b>{formatSharePct(item.fraction)}<small>{tr("{0} 次", item.count)}</small></b>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
});
