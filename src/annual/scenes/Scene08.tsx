// Scene 08: 桌角碎片 —— 四段极值记忆，随滚动依次升起

import { tr } from "../../i18n";
import { useEffect, useRef } from "react";
import gsap from "gsap";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { MemoryStamp, type MemoryKind } from "./MemoryStamp";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

interface Beat {
  key: MemoryKind;
  headline: string;
  body: string;
}

export function Scene08({ view, icons }: Props) {
  const copy = view.copy.a08;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);

  const fragments = view.data.fragments;
  const captions = {
    switch: [tr("窗口切换"), fragments.max_switch_day?.date],
    focus: [tr("最长专注"), fragments.longest_focus?.date],
    silent: [tr("安静陪伴"), undefined],
    idle: [tr("闲暇时刻"), fragments.idle_day?.date],
  };
  const beats: Beat[] = [];
  if (copy?.beats) {
    const b = copy.beats;
    if (b.switch) beats.push({ key: "switch", ...b.switch });
    if (b.focus) beats.push({ key: "focus", ...b.focus });
    if (b.silent) beats.push({ key: "silent", ...b.silent });
    if (b.idle) beats.push({ key: "idle", ...b.idle });
  }

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || section.closest('[data-motion="reduced"]')) return;
    const scroller = section.closest(".annual-scroll-wrapper") as HTMLElement | null;

    const ctxAnim = gsap.context(() => {
      section.querySelectorAll<HTMLElement>(".memory-beat").forEach((beat) => {
        const stamp = beat.querySelector(".memory-stamp");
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
        if (stamp) {
          gsap.fromTo(stamp, { y: 26 }, {
            y: -26, ease: "none",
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
    <section className="corridor-section" id="scene-8" data-rail={tr("桌角碎片")} ref={sectionRef}>
      <div className="corridor-head">
        <div className="whisper-time">{tr("桌角碎片 · 这一年的小事")}</div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
      </div>
      <div className="memory-beats" id="a8Corridor">
        {beats.map((beat, i) => (
          <div key={beat.key} className={`memory-beat${i % 2 === 1 ? " right" : ""}`}>
            <MemoryStamp kind={beat.key} date={captions[beat.key][1]?.replace(/-/g, ".") ?? `SNOOP ${view.year}`} />
            <div className="beat-kicker">{String(i + 1).padStart(2, "0")} · {captions[beat.key][0]}</div>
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
