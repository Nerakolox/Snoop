import { tr } from "../../i18n";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import AppIcon from "../AppIcon";
import SiteIcon from "../shared/SiteIcon";
import { formatTime, formatDuration } from "../../utils/format";
import { formatIntensity, intensityRank, intensityVar, type Intensity } from "../../analytics";
import { positionTooltip } from "../shared/tooltipPosition";

export type HoverTarget = {
  app: string;
  bundleId: string;
  startMs: number;
  endMs: number;
  foregroundMs: number;
  avgIntensity: number;
  peakLevel: Intensity;
  exact: boolean;
  switches?: number;
  visits?: number;
  anchorX: number;
  anchorY: number;
  website?: {
    domain: string;
    browserName: string;
    unattributed?: boolean;
    otherCount?: number;
    color?: string;
  };
};

export function intervalText(start: number, end: number) {
  const withSeconds = start % 60_000 !== 0 || end % 60_000 !== 0;
  const stamp = (ms: number) => withSeconds
    ? `${formatTime(ms)}:${String(new Date(ms).getSeconds()).padStart(2, "0")}` : formatTime(ms);
  return `${stamp(start)} – ${stamp(end)}`;
}

export default function TimelineTooltip({ hovered, onClose }: { hovered: HoverTarget; onClose: () => void }) {
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("scroll", onClose, { capture: true });
    window.addEventListener("resize", onClose);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("scroll", onClose, { capture: true });
      window.removeEventListener("resize", onClose);
      window.removeEventListener("keydown", escape);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const tip = tooltipRef.current;
    if (!tip) return;
    // 让开纵向游标，第一行也能同时读到时间刻度与明细。
    const offset = tip.offsetWidth / 2 + 36;
    const x = hovered.anchorX + (hovered.anchorX > window.innerWidth / 2 ? -offset : offset);
    const { left, top } = positionTooltip(tip, x, hovered.anchorY, 9);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }, [hovered]);

  const { app, bundleId, startMs, endMs, exact, avgIntensity, peakLevel, foregroundMs, website } = hovered;
  if (website) {
    const isSpecificDomain = !website.unattributed && !website.otherCount;
    const title = website.unattributed
      ? tr("无网站记录")
      : website.otherCount
        ? tr("其他网站")
        : website.domain;
    return createPortal(
      <div ref={tooltipRef} role="tooltip" className="swimlane-tooltip">
        <div className="swimlane-tooltip-app">
          {isSpecificDomain ? (
            <SiteIcon domain={website.domain} size={16} />
          ) : (
            <span
              aria-hidden
              className={`swimlane-tooltip-dot${website.unattributed ? " swimlane-tooltip-dot--unattributed" : ""}`}
              style={!website.unattributed && website.color ? { backgroundColor: website.color } : undefined}
            />
          )}
          <strong>{title}</strong>
        </div>
        <div className="swimlane-tooltip-time">
          {intervalText(startMs, endMs)}
        </div>
        <div className="swimlane-tooltip-stat">
          <span>{tr("所属浏览器")}</span>
          <b className="swimlane-tooltip-browser">
            <AppIcon bundleId={bundleId} appName={website.browserName} size={14} />
            <span>{website.browserName}</span>
          </b>
        </div>
        <div className="swimlane-tooltip-stat">
          <span>{website.unattributed ? tr("前台时长") : tr("时长")}</span>
          <b>{formatDuration(foregroundMs)}</b>
        </div>
        {!!website.otherCount && (
          <div className="swimlane-tooltip-stat">
            <span>{tr("包含网站")}</span>
            <b>{tr("{0} 个网站", website.otherCount)}</b>
          </div>
        )}
        <div className="swimlane-tooltip-note">
          {website.unattributed
            ? tr("浏览器前台期间未能匹配到具体网站，不重复计入总时长")
            : tr("浏览器前台子明细，不重复计入总时长")}
        </div>
      </div>,
      document.body
    );
  }
  return createPortal(
    <div ref={tooltipRef} role="tooltip" className="swimlane-tooltip">
      <div className="swimlane-tooltip-app">
        <AppIcon bundleId={bundleId} appName={app} size={19} />
        <strong>{app}</strong>
      </div>
      <div className="swimlane-tooltip-time">
        {intervalText(startMs, endMs)}
      </div>
      <div className="swimlane-tooltip-stat">
        {hovered.switches ? tr("本应用停留 {0} 次", hovered.visits ?? 1) : tr("前台时长")}
        <b>{formatDuration(foregroundMs)}</b>
      </div>
      {!!hovered.switches && (
        <div className="swimlane-tooltip-stat">
          <span>{tr("时段内切换 {0} 次", hovered.switches)}</span><b>{tr("点击放大")}</b>
        </div>
      )}
      <div className="swimlane-tooltip-stat">
        {exact ? tr("活跃强度") : tr("平均强度")}
        <b><i style={{ backgroundColor: intensityVar(Math.round(avgIntensity) as Intensity) }} />{formatIntensity(avgIntensity)}</b>
      </div>
      {!exact && intensityRank(peakLevel) > intensityRank(avgIntensity) && (
        <div className="swimlane-tooltip-stat">
          {tr("峰值强度")}
          <b><i style={{ backgroundColor: intensityVar(peakLevel) }} />{formatIntensity(peakLevel)}</b>
        </div>
      )}
    </div>,
    document.body
  );
}
