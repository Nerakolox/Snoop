import { tr } from "../../i18n";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatIntensity, intensityVar, type AppLane, type Intensity } from "../../analytics";
import AppIcon from "../AppIcon";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import { positionTooltip } from "../shared/tooltipPosition";

export type SpikePopoverAnchor = {
  time: number;
  interval: string;
  previous: Intensity | null;
  level: Intensity;
  app?: AppLane;
  /** 猫吐槽正文 */
  text: string;
  /** 标记的 viewport 中心 x 坐标 */
  anchorX: number;
  /** 标记的 viewport 底部 y 坐标 */
  anchorY: number;
};

type Props = {
  anchor: SpikePopoverAnchor;
  onClose: () => void;
};

const OFFSET = 10;

/** 突变标记气泡 —— Portal 到 document.body，position: fixed，贴标记下方弹出，
 * 上下/左右碰边自动翻转 + clamp 进视口。标题在气泡内，不是浮在外面的独立标签。 */
export default function SpikePopover({ anchor, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { app, level, previous } = anchor;

  useEffect(() => {
    window.addEventListener("scroll", onClose, { capture: true });
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("scroll", onClose, { capture: true });
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    const { left, top } = positionTooltip(
      tip,
      anchor.anchorX,
      anchor.anchorY,
      OFFSET,
      { placement: "bottom" }
    );
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.style.visibility = "visible";
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      role="status"
      className="swimlane-spike-popover"
      style={{ left: 0, top: 0, visibility: "hidden" }}
    >
      <div className="swimlane-spike-popover-title">
        <span className="swimlane-spike-key">{tr("活跃突增")}</span>
        <span>{anchor.interval}</span>
      </div>
      <div className="swimlane-tooltip-stat">
        {tr("活跃强度")}
        <b>
          {previous === null ? <span>{tr("前段无记录")}</span> : (
            <><i style={{ backgroundColor: intensityVar(previous) }} />{formatIntensity(previous)}</>
          )}
          <span>→</span>
          <i style={{ backgroundColor: intensityVar(level) }} />{formatIntensity(level)}
        </b>
      </div>
      {app && (
        <div className="swimlane-tooltip-stat">
          {tr("主要应用")}
          <b>
            <AppIcon bundleId={app.app_bundle_id} appName={app.app_name} size={16} />
            <span>{app.app_name || app.app_bundle_id}</span>
          </b>
        </div>
      )}
      <div className="swimlane-spike-popover-body">
        <svg width="26" height="23" viewBox="-108 -98 216 196" aria-hidden>
          <SnoopCatFace expression="surprised" outlineWidth={7} />
        </svg>
        {anchor.text}
      </div>
    </div>,
    document.body
  );
}
