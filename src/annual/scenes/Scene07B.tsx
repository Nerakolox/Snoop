// Scene 07B: 你的鼠标 —— 滑动轨迹 + 按键热度

import { tr, getLocale } from "../../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import gsap from "gsap";
import { autoplay } from "../autoplay";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { formatLargeNumber } from "../format";

interface Props { view: AnnualView; icons: AnnualIcons }

const GLIDE_PATH =
  "M 16 164 C 110 172, 132 42, 238 56 C 344 70, 326 178, 434 152 C 516 132, 540 64, 616 86";

export function Scene07B({ view, icons }: Props) {
  const copy = view.copy.a07b;
  const mouse = view.data.mouse;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);
  const [reading, setReading] = useState("");

  const side = mouse.back + mouse.forward + (mouse.extra ?? 0);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const q = (sel: string) => section.querySelector<SVGElement>(sel);
    const pathEl = q("#annualGlidePath") as SVGPathElement | null;
    const cursor = q("#annualGlideCursor");
    if (!pathEl || !cursor) return;

    const len = pathEl.getTotalLength();
    section.querySelectorAll(".glide-click-dot").forEach((dot, i) => {
      const pt = pathEl.getPointAtLength(len * [0.21, 0.52, 0.82][i]);
      dot.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
    });
    if (section.closest('[data-motion="reduced"]')) return;
    const ctxAnim = gsap.context((context) => {
      gsap.set(pathEl, { strokeDasharray: len, strokeDashoffset: len });
      cursor.setAttribute("transform", "translate(16,164)");
      const glide = { p: 0 };
      autoplay(context, section, 2.15)
        .to(pathEl, { strokeDashoffset: 0, duration: 0.58, ease: "none" }, 0)
        .to(
          glide,
          {
            p: 1,
            duration: 0.58,
            ease: "none",
            onUpdate: () => {
              const pt = pathEl.getPointAtLength(glide.p * len);
              cursor.setAttribute("transform", `translate(${pt.x.toFixed(1)},${pt.y.toFixed(1)})`);
            },
          },
          0
        )
        .to(section.querySelectorAll(".glide-click-dot"), { opacity: 1, stagger: 0.175, duration: 0.15 }, 0.12)
        .from(section.querySelectorAll("#glideNumbers > div"), { y: 18, opacity: 0, stagger: 0.1, duration: 0.28 }, 0.38)
        .to([q("#mRightHeat"), q("#mSideHeat")], { opacity: 0.85, duration: 0.25 }, 0.45)
        .to(q("#mWheelHeat"), { opacity: 0.95, duration: 0.25 }, 0.54)
        .to(q("#mLeftHeat"), { opacity: 1, duration: 0.25 }, 0.62)
        .fromTo(
          section.querySelectorAll(".m-ripple"),
          { scale: 0.6, opacity: 0.75, transformOrigin: "center center" },
          { scale: 1.9, opacity: 0, stagger: 0.14, duration: 0.35, immediateRender: false },
          0.64
        )
        .from(section.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.28 }, 0.82);
    }, section);

    return () => ctxAnim.revert();
  }, []);

  const zone = (name: string, count: number) => {
    const text = tr("{0} · {1} 次", name, count.toLocaleString(getLocale()));
    return {
      tabIndex: 0,
      role: "img",
      "aria-label": text,
      onPointerEnter: () => setReading(text),
      onPointerLeave: () => setReading(""),
      onFocus: () => setReading(text),
      onBlur: () => setReading(""),
      onClick: () => setReading(text),
    };
  };

  return (
    <section className="scene" id="scene-7b" data-rail={tr("你的鼠标")} ref={sectionRef}>
      <div className="scene-wide">
        <div className="whisper-time">{tr("你的鼠标 · 移动与点击")}</div>
        <h1 className="poetic-h1" id="a7bTitle">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="mouse-act-stage">
          <div className="glide-panel">
            <div className="glide-caption">{tr("全年移动距离 · 折合 1080p 屏幕宽度")}</div>
            <svg className="glide-svg" viewBox="0 0 640 210" fill="none">
              <defs>
                <linearGradient id="annualGlide" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#F3C88F" />
                  <stop offset="55%" stopColor="#E68A3C" />
                  <stop offset="100%" stopColor="#D1602C" />
                </linearGradient>
              </defs>
              <path d={GLIDE_PATH} stroke="#E8E3D9" strokeWidth="2" strokeDasharray="4 6" />
              <path id="annualGlidePath" d={GLIDE_PATH} stroke="url(#annualGlide)" strokeWidth="4" strokeLinecap="round" />
              <g className="glide-click-dot" opacity="0">
                <circle cx="0" cy="0" r="5" fill="#D1602C" />
                <circle cx="0" cy="0" r="14" stroke="#E68A3C" strokeWidth="1.5" opacity="0.5" />
              </g>
              <g className="glide-click-dot" opacity="0">
                <circle cx="0" cy="0" r="5" fill="#6D5AE6" />
                <circle cx="0" cy="0" r="14" stroke="#6D5AE6" strokeWidth="1.5" opacity="0.45" />
              </g>
              <g className="glide-click-dot" opacity="0">
                <circle cx="0" cy="0" r="5.5" fill="#D1602C" />
                <circle cx="0" cy="0" r="16" stroke="#D1602C" strokeWidth="1.5" opacity="0.5" />
              </g>
              <g id="annualGlideCursor" transform="translate(616,86)">
                <path
                  d="M 0 0 L 0 20 L 5.5 15 L 9.5 22 L 12.5 20.5 L 8.5 13.5 L 15 13 Z"
                  fill="#2A2730"
                  stroke="#FAF8F5"
                  strokeWidth="1.5"
                />
              </g>
            </svg>
            <div className="glide-numbers" id="glideNumbers">
              <div>
                <div className="gn-k">{tr("光标走过的距离")}</div>
                <div className="gn-v warm">{formatLargeNumber(mouse.screens_1080p)}</div>
                <div className="gn-s">{tr("块 1080p 屏幕的宽度")}</div>
              </div>
              <div>
                <div className="gn-k">{tr("按下的次数")}</div>
                <div className="gn-v">{formatLargeNumber(mouse.clicks_total)}</div>
                <div className="gn-s">{tr("次点击")}</div>
              </div>
              <div>
                <div className="gn-k">{tr("滚轮划过的格子")}</div>
                <div className="gn-v">{formatLargeNumber(mouse.scroll_units)}</div>
                <div className="gn-s">{tr("格")}</div>
              </div>
            </div>
          </div>

          <div className="mouse-showcase">
            <svg className="mouse-svg" viewBox="0 0 240 310" fill="none">
              <rect x="44" y="26" width="152" height="252" rx="76" fill="#F4EFE4" stroke="#CFC8BC" strokeWidth="3" />

              <path
                className="m-zone"
                d="M 118 28 L 118 130 L 46 130 L 46 102 A 74 74 0 0 1 118 28 Z"
                fill="#a05b37" stroke="#CFC8BC" strokeWidth="1.5"
                {...zone(tr("左键"), mouse.left)}
              />
              <path
                id="mLeftHeat" d="M 118 28 L 118 130 L 46 130 L 46 102 A 74 74 0 0 1 118 28 Z"
                fill="#C4632C" opacity="0" pointerEvents="none"
              />

              <path
                className="m-zone"
                d="M 122 28 A 74 74 0 0 1 194 102 L 194 130 L 122 130 Z"
                fill="#F4EFE4" stroke="#CFC8BC" strokeWidth="1.5"
                {...zone(tr("右键"), mouse.right)}
              />
              <path
                id="mRightHeat" d="M 122 28 A 74 74 0 0 1 194 102 L 194 130 L 122 130 Z"
                fill="#E6A961" opacity="0" pointerEvents="none"
              />

              <line x1="120" y1="28" x2="120" y2="130" stroke="#CFC8BC" strokeWidth="2" />
              <line x1="46" y1="130" x2="194" y2="130" stroke="#CFC8BC" strokeWidth="1.5" />

              <rect
                className="m-zone" x="110" y="56" width="20" height="48" rx="10"
                fill="#DFDAD0" stroke="#BDB5A6" strokeWidth="1.5"
                {...zone(tr("中键"), mouse.middle)}
              />
              <rect id="mWheelHeat" x="110" y="56" width="20" height="48" rx="10" fill="#D98A43" opacity="0" pointerEvents="none" />
              <line x1="115" y1="70" x2="125" y2="70" stroke="#FAF8F5" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="115" y1="80" x2="125" y2="80" stroke="#FAF8F5" strokeWidth="1.6" strokeLinecap="round" />
              <line x1="115" y1="90" x2="125" y2="90" stroke="#FAF8F5" strokeWidth="1.6" strokeLinecap="round" />

              <rect
                className="m-zone" x="35" y="138" width="10" height="50" rx="5"
                fill="#E6A961" stroke="#CFC8BC" strokeWidth="1.2"
                {...zone(tr("侧键"), side)}
              />
              <rect id="mSideHeat" x="35" y="138" width="10" height="50" rx="5" fill="#D98A43" opacity="0" pointerEvents="none" />

              <circle className="m-ripple" cx="84" cy="92" r="24" stroke="#D1602C" strokeWidth="1.5" opacity="0" />
              <circle className="m-ripple" cx="156" cy="92" r="20" stroke="#E68A3C" strokeWidth="1.5" opacity="0" />

              <text x="80" y="88" textAnchor="middle" fill="#FAF8F5" fontSize="12" fontWeight="700" fontFamily="ui-monospace,monospace">
                {formatLargeNumber(mouse.left)}
              </text>
              <text x="80" y="104" textAnchor="middle" fill="rgba(250,248,245,0.8)" fontSize="10" fontFamily="sans-serif">{tr("左键")}</text>
              <text x="158" y="88" textAnchor="middle" fill="#2A2730" fontSize="12" fontWeight="700" fontFamily="ui-monospace,monospace">
                {formatLargeNumber(mouse.right)}
              </text>
              <text x="158" y="104" textAnchor="middle" fill="#6B6670" fontSize="10" fontFamily="sans-serif">{tr("右键")}</text>

              <text x="120" y="179" textAnchor="middle" fill="#9B96A0" fontSize="11" fontFamily="ui-monospace,monospace">{tr("总点击")}</text>
              <text x="120" y="207" textAnchor="middle" fill="#2A2730" fontSize="22" fontWeight="700" fontFamily="Georgia,serif">
                {formatLargeNumber(mouse.clicks_total)} {tr("次")}
              </text>
              <text x="120" y="228" textAnchor="middle" fill="#6B6670" fontSize="11" fontFamily="ui-monospace,monospace">
                {tr("中键")} {formatLargeNumber(mouse.middle)}
              </text>
              <text x="120" y="245" textAnchor="middle" fill="#6B6670" fontSize="11" fontFamily="ui-monospace,monospace">
                {tr("侧键")} {formatLargeNumber(side)}
              </text>
            </svg>
            <div className="mouse-readout">
              {reading || tr("悬停鼠标按键，查看准确次数")}
            </div>
          </div>
        </div>
        {copy?.aside && (
          <CatNote id="a7bAside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
