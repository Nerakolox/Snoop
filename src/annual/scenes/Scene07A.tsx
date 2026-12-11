// Scene 07A: 天亮 · 你的键盘（3D，滚动驱动视角与热度）

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { getSavedLayoutId } from "../../layouts";
import { getLayoutForId, keyByCode, displayLabel } from "../../keyboardLayout";

const Keyboard3D = lazy(() => import("../../components/keyboard/Keyboard3D"));

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene07A({ view, icons }: Props) {
  const copy = view.copy.a07;
  const kb = view.data.keyboard;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);
  const [progress, setProgress] = useState(0);

  // 配列沿用用户在 Snoop 里的选择
  const [layout] = useState(() => getLayoutForId(getSavedLayoutId()));

  const keyCounts = kb.key_counts;
  const allKeyCounts = Object.values(keyCounts);

  const topKeys = kb.top_keys.slice(0, 5).map((k) => {
    const key = keyByCode(k.code);
    return {
      code: k.code,
      label: key ? displayLabel(key) : k.code,
      count: k.count,
    };
  });

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const scroller = section.closest(".annual-scroll-wrapper") as HTMLElement | null;

    const st = ScrollTrigger.create({
      trigger: section,
      scroller: scroller ?? undefined,
      start: "top top",
      end: "+=175%",
      pin: true,
      scrub: 1,
      onUpdate: (self) => {
        // 只在变化明显时 setState，避免每帧重渲染
        setProgress((prev) =>
          Math.abs(self.progress - prev) > 0.004 ? self.progress : prev
        );
      },
    });

    return () => st.kill();
  }, []);

  return (
    <section className="scene" id="scene-7" data-rail="你的键盘" ref={sectionRef}>
      <div className="scene-wide">
        <div className="whisper-time">天亮了 · 用你在 Snoop 里选的那把键盘，回看这一年的敲击</div>
        <h1 className="poetic-h1" id="a7Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="kb-stage">
          <div className="kb-shell" id="kbShell">
            <div className="kb-top-bar">
              <span>沿用你在 Snoop 里选的配列，镜头跟着滚动压平</span>
              <span className="kb-layout-tag">{layout.keys.length} 键</span>
            </div>
            <Suspense
              fallback={<div className="kb-hero-placeholder" role="status">正在加载 3D 键盘…</div>}
            >
              <Keyboard3D
                keys={layout.keys}
                keyCounts={keyCounts}
                allKeyCounts={allKeyCounts}
                maxX={layout.maxX}
                maxY={layout.maxY}
                scrollDriven
                progress={progress}
              />
            </Suspense>
          </div>
        </div>
        <div className="kb-stats-row">
          <div className="kb-top-pills" id="kbTopPills">
            <span className="key-pill">
              总敲击 <strong>{Math.round(kb.key_total / 10000)}万</strong>
            </span>
            {topKeys.map((k) => (
              <span className="key-pill" key={k.code}>
                {k.label} <strong>{Math.round(k.count / 10000)}万</strong>
              </span>
            ))}
          </div>
          <span className="desk-hover">轻触任意键帽查看真实敲击次数</span>
        </div>
        {copy?.aside && (
          <CatNote id="a7Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
