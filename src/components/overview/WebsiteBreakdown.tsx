import { tr } from "../../i18n";
import { memo, useMemo } from "react";
import { ArrowUpRight } from "lucide-react";
import { useSiteIcons, type WebsiteRangeSummary } from "../../data/browserFusion";
import { ALL_SITES, useContextActions, useContextState } from "../../store/context";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import SiteIcon from "../shared/SiteIcon";
import { useToast } from "../shared/Toast";
import Tooltip from "../shared/Tooltip";
import { Duration } from "./OverviewMetrics";

interface Props {
  summary: WebsiteRangeSummary;
  appName?: string;
}

function WebsiteBreakdown({ summary, appName }: Props) {
  const actions = useContextActions();
  const { appId } = useContextState();
  const toast = useToast();

  const topDomains = useMemo(() => summary.domains.slice(0, 5), [summary.domains]);
  const topDomainNames = useMemo(() => topDomains.map((d) => d.domain), [topDomains]);
  const icons = useSiteIcons(topDomainNames);
  const maxDurationMs = topDomains[0]?.durationMs || 1;
  const attributedPct =
    summary.browserForegroundMs > 0
      ? (summary.attributedMs / summary.browserForegroundMs) * 100
      : 0;
  const unattributedPct =
    summary.browserForegroundMs > 0
      ? (summary.unattributedMs / summary.browserForegroundMs) * 100
      : 0;

  // 概览正看着某个浏览器时，网站页沿用同一范围
  function openWebsites(domain: string | null) {
    actions.navigate({ page: "websites", sites: { ...ALL_SITES, browserId: appId, domain } });
    toast.show({ message: tr("已跳转到网站统计"), undoLabel: tr("返回") });
  }

  return (
    <section className="ov-panel ov-websites" aria-label={tr("网站明细")}>
      <div className="ov-breakdown-head ov-websites__head">
        <h2>{tr("网站明细")}</h2>
        <span>
          {appName ?? tr("全部浏览器")} · {tr("{0} 个网站", summary.uniqueDomains)}
        </span>
        <button
          type="button"
          className="ov-websites__all"
          onClick={() => openWebsites(null)}
        >
          <span>{tr("查看全部网站")}</span>
          <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden />
        </button>
      </div>

      <div className="ov-websites__body">
        <div className="ov-websites__summary">
          <div className="ov-websites__headline">
            <div className="ov-websites__metric">
              <span className="ov-websites__metric-label">
                <i className="ov-websites__swatch ov-websites__swatch--attr" aria-hidden />
                {tr("网站时长")}
                <b>{formatSharePct(attributedPct)}</b>
              </span>
              <strong className="ov-websites__metric-num">
                <Duration ms={summary.attributedMs} />
              </strong>
            </div>

            <div className="ov-websites__metric ov-websites__metric--sub">
              <span className="ov-websites__metric-label">
                {tr("浏览器前台")}
              </span>
              <span className="ov-websites__metric-subval">
                {formatDurationCompact(summary.browserForegroundMs)}
              </span>
            </div>
          </div>

          <Tooltip
            content={tr(
              "有网站记录 {0} · 无网站记录 {1}",
              formatDurationCompact(summary.attributedMs),
              formatDurationCompact(summary.unattributedMs)
            )}
          >
            <div className="ov-websites__bar" aria-hidden>
              <span
                className={`ov-websites__bar-fill${attributedPct >= 99.5 ? " is-full" : ""}`}
                style={{ width: `${Math.min(100, Math.max(0, attributedPct))}%` }}
              />
            </div>
          </Tooltip>

          <div className="ov-websites__legend">
            <span>
              <i className="ov-websites__swatch ov-websites__swatch--attr" aria-hidden />
              {tr("有网站记录")} <strong>{formatDurationCompact(summary.attributedMs)}</strong>
            </span>
            <span>
              <i className="ov-websites__swatch ov-websites__swatch--unattr" aria-hidden />
              {tr("无网站记录")} <strong>{formatDurationCompact(summary.unattributedMs)}</strong>
              <em>{formatSharePct(unattributedPct)}</em>
            </span>
          </div>

          <p className="ov-websites__note">
            {tr("按浏览器前台交集计算，不重复计入总时长")}
          </p>
        </div>

        <div className="ov-websites__list">
          {topDomains.map((d, index) => (
            <button
              key={d.domain}
              type="button"
              className="ov-websites__row"
              onClick={() => openWebsites(d.domain)}
              title={d.domain}
            >
              <span className="ov-websites__domain">
                <SiteIcon domain={d.domain} size={18} src={icons[d.domain] ?? null} />
                <span className="ov-websites__name">{d.domain}</span>
              </span>
              <span className="ov-websites__track" aria-hidden>
                <span
                  style={{
                    transform: `scaleX(${Math.max(0.02, d.durationMs / maxDurationMs)})`,
                    animationDelay: `${index * 45}ms`,
                  }}
                />
              </span>
              <span className="ov-websites__time">
                {formatDurationCompact(d.durationMs)}
              </span>
              <span className="ov-websites__share">
                {formatSharePct(d.shareOfAttributed * 100)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export default memo(WebsiteBreakdown);
