import { useMemo } from "react";
import { Globe, Lock } from "lucide-react";
import SiteIcon from "../components/shared/SiteIcon";
import { useSiteIcons, type WebsiteReportSnapshot } from "../data/browserFusion";
import { tr, useLocale } from "../i18n";
import { formatDurationCompact, formatSharePct } from "../utils/format";
import type { ReportKind, ReportView } from "./types";
import "./websites.css";

export interface ReportWebsitesProps {
  snapshot: WebsiteReportSnapshot;
  variant?: "reader" | "facts";
}

export function isPeriodicReportType(reportType: string): reportType is ReportKind {
  return reportType === "day" || reportType === "week" || reportType === "month";
}

export function reportDateOf(detail: ReportView): string {
  if (detail.report_type === "day") return detail.data.date;
  if (detail.report_type === "week") return detail.data.week_start;
  return detail.data.month_start;
}

function duration(ms: number): string {
  return formatDurationCompact(ms < 1000 ? ms : Math.floor(ms / 1000) * 1000);
}

function pct(ratio: number): string {
  return formatSharePct(Math.max(0, Math.min(1, ratio)) * 100);
}

function clampPercent(ratio: number): number {
  return Math.max(0, Math.min(100, ratio * 100));
}

export default function ReportWebsites({ snapshot, variant = "reader" }: ReportWebsitesProps) {
  const locale = useLocale();
  const domains = useMemo(
    () => (snapshot.attributedMs > 0 ? snapshot.topDomains.map((row) => row.domain) : []),
    [snapshot.attributedMs, snapshot.topDomains],
  );
  const icons = useSiteIcons(domains);
  if (snapshot.attributedMs <= 0) return null;

  const titleId = variant === "facts" ? "report-websites-facts-title" : "report-websites-reader-title";
  const matchRatio = snapshot.browserForegroundMs > 0 ? snapshot.attributedMs / snapshot.browserForegroundMs : 0;
  const browsers = snapshot.browsers.filter((b) => b.foregroundMs > 0 || b.attributedMs > 0);
  const maxDomainMs = Math.max(1, ...snapshot.topDomains.map((d) => d.durationMs));

  return (
    <section
      className={`report-websites is-${variant}`}
      data-chapter={variant === "reader" ? "websites" : undefined}
      aria-labelledby={titleId}
    >
      <div className="rw-shell">
        <header className="rw-head">
          <div className="rw-title-wrap">
            {variant === "reader" && <Globe size={17} className="rw-title-icon" aria-hidden="true" />}
            <h3 id={titleId} className="rw-title">{tr("网站明细")}</h3>
          </div>
          <span className="rw-privacy">
            <Lock size={12} aria-hidden="true" />
            <span>{tr("仅本机查看，不进入分享长图与 AI 解读")}</span>
          </span>
        </header>

        <dl className="rw-metrics">
          <div>
            <dt>{tr("已匹配网站时长")}</dt>
            <dd>
              <strong>{duration(snapshot.attributedMs)}</strong>
              {snapshot.browserForegroundMs > 0 && <span className="rw-metric-sub">{pct(matchRatio)}</span>}
            </dd>
          </div>
          <div>
            <dt>{tr("浏览器前台时长")}</dt>
            <dd><strong>{duration(snapshot.browserForegroundMs)}</strong></dd>
          </div>
          <div>
            <dt>{tr("无网站记录")}</dt>
            <dd><strong>{duration(snapshot.unattributedMs)}</strong></dd>
          </div>
          <div>
            <dt>{tr("访问域名数")}</dt>
            <dd><strong>{snapshot.uniqueDomains.toLocaleString(locale)}</strong></dd>
          </div>
        </dl>

        {browsers.length > 0 && (
          <div className="rw-section rw-browsers">
            <div className="rw-subhead">
              <h4>{tr("各浏览器时长")}</h4>
              <span className="rw-legend" aria-hidden="true">
                <span><i className="is-attributed" />{tr("有网站记录")}</span>
                <span><i className="is-unattributed" />{tr("无网站记录")}</span>
              </span>
            </div>
            <ul className="rw-browser-list">
              {browsers.map((browser) => {
                const name = browser.appName || browser.bundleId;
                const attrRatio = browser.foregroundMs > 0 ? browser.attributedMs / browser.foregroundMs : 0;
                const unattrRatio = browser.foregroundMs > 0 ? browser.unattributedMs / browser.foregroundMs : 0;
                const barPct = clampPercent(attrRatio);
                return (
                  <li key={browser.bundleId} className="rw-browser-item">
                    <div className="rw-browser-top">
                      <span className="rw-browser-name" title={name}>{name}</span>
                      <span className="rw-browser-total">{tr("前台 {0}", duration(browser.foregroundMs))}</span>
                    </div>
                    <div className="rw-browser-bar" aria-hidden="true">
                      {browser.attributedMs > 0 && (
                        <i className="rw-browser-fill" style={{ width: `${barPct}%` }} />
                      )}
                    </div>
                    <div className="rw-browser-meta">
                      <span>{tr("有网站记录 {0}（{1}）", duration(browser.attributedMs), pct(attrRatio))}</span>
                      <span>{tr("无网站记录 {0}（{1}）", duration(browser.unattributedMs), pct(unattrRatio))}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {snapshot.topDomains.length > 0 && (
          <div className="rw-section rw-domains">
            <div className="rw-subhead">
              <h4>
                {snapshot.uniqueDomains > snapshot.topDomains.length
                  ? tr("常用网站（前 {0} / 共 {1} 个域名）", snapshot.topDomains.length, snapshot.uniqueDomains)
                  : tr("常用网站")}
              </h4>
            </div>
            <table className="rw-table">
              <thead>
                <tr>
                  <th scope="col">{tr("域名")}</th>
                  <th scope="col">{tr("时长")}</th>
                  <th scope="col">{tr("占已匹配")}</th>
                  <th scope="col">{tr("占浏览器")}</th>
                  <th scope="col">{tr("片段")}</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.topDomains.map((row, index) => (
                  <tr key={row.domain}>
                    <th scope="row">
                      <div className="rw-domain-cell">
                        <span className="rw-rank">{index + 1}</span>
                        <SiteIcon domain={row.domain} size={16} src={icons[row.domain] ?? null} />
                        <span className="rw-domain" title={row.domain}>{row.domain}</span>
                      </div>
                    </th>
                    <td className="rw-duration-cell">
                      <div className="rw-duration-inner">
                        {variant === "reader" && (
                          <span className="rw-domain-bar" aria-hidden="true">
                            <i style={{ width: `${clampPercent(row.durationMs / maxDomainMs)}%` }} />
                          </span>
                        )}
                        <span>{duration(row.durationMs)}</span>
                      </div>
                    </td>
                    <td>{pct(row.shareOfAttributed)}</td>
                    <td>{pct(row.shareOfBrowser)}</td>
                    <td>{tr("{0} 次", row.segmentCount.toLocaleString(locale))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="rw-footnote">
          {tr("网站时长为浏览器前台时间与网站记录的交集，仅用于拆解浏览器内停留分布，不重复计入电脑总时长。")}
        </p>
      </div>
    </section>
  );
}
