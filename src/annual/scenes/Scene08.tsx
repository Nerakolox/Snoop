// Scene 08: 桌角碎片 —— 四段极值记忆，随滚动依次升起

import { useEffect, useRef } from "react";
import gsap from "gsap";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

interface Beat {
  key: string;
  num: string;
  headline: string;
  body: string;
}

export function Scene08({ view, icons }: Props) {
  const copy = view.copy.a08;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);

  const beats: Beat[] = [];
  if (copy?.beats) {
    const b = copy.beats;
    if (b.switch) beats.push({ key: "switch", num: "01", ...b.switch });
    if (b.focus) beats.push({ key: "focus", num: "02", ...b.focus });
    if (b.silent) beats.push({ key: "silent", num: "03", ...b.silent });
    if (b.idle) beats.push({ key: "idle", num: "04", ...b.idle });
  }

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const scroller = section.closest(".annual-scroll-wrapper") as HTMLElement | null;

    const ctxAnim = gsap.context(() => {
      section.querySelectorAll<HTMLElement>(".memory-beat").forEach((beat) => {
        const bgNum = beat.querySelector(".beat-bg-num");
        gsap.fromTo(beat, { y: 64, opacity: 0.12 }, {
          y: 0, opacity: 1, ease: "none",
          scrollTrigger: {
            trigger: beat,
            scroller: scroller ?? undefined,
            start: "top 86%",
            end: "top 38%",
            scrub: 1,
          },
        });
        if (bgNum) {
          gsap.fromTo(bgNum, { y: 50 }, {
            y: -50, ease: "none",
            scrollTrigger: {
              trigger: beat,
              scroller: scroller ?? undefined,
              start: "top bottom",
              end: "bottom top",
              scrub: 1,
            },
          });
        }
      });
    }, section);

    return () => ctxAnim.revert();
  }, []);

  if (beats.length === 0) return null;

  return (
    <section className="corridor-section" id="scene-8" data-rail="桌角碎片" ref={sectionRef}>
      <div className="corridor-head">
        <div className="whisper-time">沿着这一年慢慢往下走 · 四段散落在角落的记忆</div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
      </div>
      <div className="memory-beats" id="a8Corridor">
        {beats.map((beat, i) => (
          <div key={beat.key} className={`memory-beat${i % 2 === 1 ? " right" : ""}`}>
            <div className="beat-bg-num">{beat.num}</div>
            <div className="beat-kicker">{beat.num} · 桌角碎片</div>
            <div className="beat-headline">{renderMarkup(beat.headline, ctx)}</div>
            <p className="beat-body">{renderMarkup(beat.body, ctx)}</p>
          </div>
        ))}
      </div>
      {copy?.aside && (
        <div className="corridor-foot">
          <CatNote id="a8Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        </div>
      )}
    </section>
  );
}
