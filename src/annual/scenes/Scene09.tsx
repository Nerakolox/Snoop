// Scene 09: 收束 —— 年度标签、原型标题与整年总结

import { tr } from "../../i18n";
import { useEffect, useRef } from "react";
import gsap from "gsap";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene09({ view, icons }: Props) {
  const copy = view.copy.a09;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || section.closest('[data-motion="reduced"]')) return;
    const scroller = section.closest(".annual-scroll-wrapper") as HTMLElement | null;

    const ctxAnim = gsap.context(() => {
      gsap.timeline({
        scrollTrigger: {
          trigger: section,
          scroller: scroller ?? undefined,
          start: "top top",
          end: "+=165%",
          pin: true,
          scrub: 1,
        },
      })
        .from(section.querySelector(".climax-cue"), { y: 14, opacity: 0.6, duration: 0.2 }, 0)
        .from(section.querySelectorAll(".annual-tag"), {
          y: 18, opacity: 0, stagger: 0.07, duration: 0.3, ease: "power2.out",
        }, 0.12)
        .from(section.querySelector(".climax-archetype"), { y: 34, scale: 0.94, opacity: 0, duration: 0.38, ease: "power2.out" }, 0.36)
        .from(section.querySelector(".climax-summary"), { y: 24, opacity: 0, duration: 0.32 }, 0.56)
        .from(section.querySelector(".climax-cat-line"), { y: 22, opacity: 0, duration: 0.3 }, 0.74)
        .from(section.querySelector(".climax-foot"), { opacity: 0, duration: 0.2 }, 0.9);
    }, section);

    return () => ctxAnim.revert();
  }, []);

  if (!copy) return null;

  return (
    <section className="scene" id="scene-9" data-rail={tr("收束")} ref={sectionRef}>
      <div className="climax-wrap">
        <div className="climax-cue">{view.year} {tr("· 你的年度称号")}</div>
        <div className="climax-tags" id="c9Tags">
          {copy.tags.map((tag, i) => (
            <span key={i} className="annual-tag">
              <i />
              {tag}
            </span>
          ))}
        </div>
        <h1 className="climax-archetype" id="c9Title">
          {renderMarkup(copy.title, ctx)}
        </h1>
        <p className="climax-summary" id="c9Summary">
          {renderMarkup(copy.summary, ctx)}
        </p>
        <p className="climax-cat-line" id="c9CatLine">
          {renderMarkup(copy.monologue, ctx)}
        </p>
        <div className="climax-foot" id="c9Cue">{tr("向下翻，挑一张年度明信片")}</div>
      </div>
    </section>
  );
}
