import { tr, getLocale } from "../../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowDownUp } from "lucide-react";
import { bucketSimple, intensityVar } from "../../analytics";
import type { InputStats } from "./inputData";
import { listenForMouse } from "./inputFeedback";
import Tooltip from "../shared/Tooltip";

const buttons = [
  ["left", "左键"], ["right", "右键"], ["middle", "中键"],
  ["forward", "前进侧键"], ["back", "后退侧键"],
] as const;
type MouseButton = typeof buttons[number][0];
const buttonNumber = { left: 0, middle: 1, right: 2, back: 3, forward: 4 };
type MouseStats = InputStats["mouse"];

function MouseIllustration({ active, color, onPreview }: {
  active: MouseButton | null;
  color: (button: MouseButton) => string;
  onPreview: (button: MouseButton | null) => void;
}) {
  const id = useId();
  const art = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (art.current) return listenForMouse(art.current);
  }, []);
  const part = (key: MouseButton) => ({
    fill: color(key), className: "kb-mouse-part", "data-active": key === active,
    "data-button": buttonNumber[key],
    onMouseEnter: () => onPreview(key), onMouseLeave: () => onPreview(null),
  });
  const body = "M65 6C33 6 16 24 14 65L11 117C9 153 28 177 65 177S121 153 119 117L116 65C114 24 97 6 65 6Z";
  const left = "M63.8 9C35 9 19 27 17 64L16 80Q37 75 63.8 75Z";
  return (
    <svg ref={art} className="kb-mouse-art" viewBox="0 0 130 190" aria-hidden>
      <defs>
        <linearGradient id={id + "-shell"}>
          <stop stopColor="var(--case-edge)" /><stop offset=".13" stopColor="var(--case-top)" />
          <stop offset=".5" stopColor="var(--case-face)" /><stop offset=".86" stopColor="var(--case-face)" />
          <stop offset="1" stopColor="var(--case-edge)" />
        </linearGradient>
        <linearGradient id={id + "-light"} x2=".22" y2="1">
          <stop stopColor="#fff" stopOpacity=".31" /><stop offset=".45" stopColor="#fff" stopOpacity=".02" />
          <stop offset=".88" stopColor="#58331a" stopOpacity="0" /><stop offset="1" stopColor="#4a2616" stopOpacity=".09" />
        </linearGradient>
      </defs>
      <path d={body} fill="var(--case-edge)" transform="translate(0 3)" />
      <path d={body} fill={`url(#${id}-shell)`} stroke="var(--case-edge)" strokeWidth="1.4" />
      <path {...part("left")} d={left} />
      <path {...part("right")} d={left} transform="translate(130 0) scale(-1 1)" />
      <path d={body} fill={`url(#${id}-light)`} pointerEvents="none" />
      <path d="M16 81Q65 70 114 81" stroke="var(--case-edge)" strokeWidth="1.4" fill="none" />
      <rect x="54" y="28" width="22" height="45" rx="11" fill="var(--case-top)" />
      <rect x="56" y="30" width="18" height="41" rx="9" fill="var(--case-edge)" />
      <rect {...part("middle")} x="58" y="32" width="14" height="37" rx="7" />
      <path className="kb-wheel-ribs" d="M61 39h8m-8 4h8m-8 4h8m-8 4h8m-8 4h8m-8 4h8m-8 4h8" fill="none"
        stroke="#43313b" strokeWidth="1.4" opacity=".43" pointerEvents="none" strokeLinecap="round" />
      <g transform="rotate(3 12 82)" stroke="var(--case-edge)">
        <rect {...part("forward")} x="8" y="59" width="6" height="22" rx="3" />
        <rect {...part("back")} x="8" y="84" width="6" height="22" rx="3" />
      </g>
      <g className="kb-paw" fill="currentColor">
        <ellipse cx="-5" cy="-8" rx="3.6" ry="5.3" transform="rotate(-12 -5 -8)" />
        <ellipse cx="5" cy="-8" rx="3.6" ry="5.3" transform="rotate(12 5 -8)" />
        <ellipse cx="-12.6" cy="-1" rx="3.2" ry="4.5" transform="rotate(-27 -12 -1)" />
        <ellipse cx="12.6" cy="-1" rx="3.2" ry="4.5" transform="rotate(27 12 -1)" />
        <path d="M0-1C-5-1-12 7-10 11S-4 12 0 12S8 15 10 11S5-1 0-1Z" />
      </g>
    </svg>
  );
}

export default function MousePanel({ mouse }: { mouse: MouseStats }) {
  const [active, setActive] = useState<MouseButton | null>(null);
  const max = Math.max(1, mouse.extra, ...buttons.map(([key]) => mouse[key]));
  const extraLabels = Object.entries(mouse.extraButtons).map(([number, count]) => (
    <div key={number}>{tr("按键 {0}", number)} · {count.toLocaleString(getLocale())}</div>
  ));
  const color = (key: MouseButton) => intensityVar(bucketSimple(mouse[key], max));
  return (
    <section className="kb-panel kb-mouse" aria-label={tr("鼠标操作")}>
      <header className="kb-panel-title">
        <h2>{tr("鼠标操作")}</h2>
        <Tooltip content={tr("横向和纵向滚动增量的绝对值之和，不含中键点击")}>
          <span className="kb-scroll"><ArrowDownUp size={13} />{tr("滚动量")} {mouse.scroll.toLocaleString(getLocale())}</span>
        </Tooltip>
      </header>
      <div className="kb-mouse-body">
        <MouseIllustration active={active} color={color} onPreview={setActive} />
        <dl data-extra={mouse.extra > 0}>
          {buttons.map(([key, label]) => (
            <div key={key} data-active={key === active} data-empty={!mouse[key]}
              onMouseEnter={() => setActive(key)} onMouseLeave={() => setActive(null)}>
              <dt>{tr(label)}</dt>
              <dd>
                <span className="kb-track"><i style={{
                  transform: `scaleX(${mouse[key] / max})`, background: color(key),
                }} /></span>
                <b>{mouse[key].toLocaleString(getLocale())}</b>
              </dd>
            </div>
          ))}
          {mouse.extra > 0 && (
            <Tooltip content={extraLabels.length ? extraLabels : null}>
              <div tabIndex={0} data-empty="false">
                <dt>{tr("扩展键")}</dt>
                <dd>
                  <span className="kb-track"><i style={{
                    transform: `scaleX(${mouse.extra / max})`, background: intensityVar(bucketSimple(mouse.extra, max)),
                  }} /></span>
                  <b>{mouse.extra.toLocaleString(getLocale())}</b>
                </dd>
              </div>
            </Tooltip>
          )}
        </dl>
      </div>
    </section>
  );
}
