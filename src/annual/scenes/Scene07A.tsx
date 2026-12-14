// Scene 07A: 天亮 · 你的键盘（3D，滚动驱动视角与热度）

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { formatLargeNumber } from "../format";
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
  const [nearby, setNearby] = useState(false);
  const [progress, setProgress] = useState(0);

  // 配列沿用用户在 Snoop 里的选择
  const [layout] = useState(() => getLayoutForId(getSavedLayoutId()));

  const keyCounts = kb.key_counts;
  const allKeyCounts = useMemo(() => Object.values(keyCounts), [keyCounts]);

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
    const scroller = section.closest<HTMLElement>(".annual-scroll-wrapper");
    // 等读者进入四季并停下后再准备纹理和着色器，避开前几章的自动播放。
    const seasons = scroller?.querySelector("#scene-4");
    let timer = 0;
    const prepare = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const top = scroller?.getBoundingClientRect().top ?? 0;
        if (seasons && seasons.getBoundingClientRect().top <= top + 1 &&
            section.getBoundingClientRect().bottom > top + 1) load();
      }, 850);
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) load();
    }, { root: scroller });
    const disconnect = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      scroller?.removeEventListener("scroll", prepare);
    };
    const load = () => {
      disconnect();
      setNearby(true);
    };
    scroller?.addEventListener("scroll", prepare, { passive: true });
    observer.observe(section);
    prepare();

    if (section.closest('[data-motion="reduced"]')) {
      setProgress(1);
      return disconnect;
    }

    // scrub 作用于动画本身，直接读 ScrollTrigger.progress 会跳过缓动。
    const pose = { progress: 0 };
    const ctxAnim = gsap.context(() => {
      gsap.to(pose, {
        progress: 1, ease: "none",
        scrollTrigger: {
          trigger: section, scroller: scroller ?? undefined,
          start: "top top", end: "+=175%", pin: true, scrub: 1,
        },
        onUpdate: () => {
          const next = pose.progress;
          setProgress((prev) => next === 0 || next === 1 || Math.abs(next - prev) > 0.004 ? next : prev);
        },
      });
    }, section);
    return () => { disconnect(); ctxAnim.revert(); };
  }, []);

  const placeholder = <div className="kb-hero-placeholder" role="status">正在加载 3D 键盘…</div>;

  return (
    <section className="scene" id="scene-7" data-rail="你的键盘" ref={sectionRef}>
      <div className="scene-wide">
        <div className="whisper-time">天亮了 · 你的键盘</div>
        <h1 className="poetic-h1" id="a7Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="kb-stage">
          <div className="kb-shell" id="kbShell">
            <div className="kb-top-bar">
              <span>{kb.dedup_since ? `键位统计自 ${kb.dedup_since} 起，长按已去重` : "全年键位热力图"}</span>
              <span className="kb-layout-tag">{layout.keys.length} 键</span>
            </div>
            <Suspense fallback={placeholder}>
              {nearby ? <Keyboard3D
                keys={layout.keys}
                keyCounts={keyCounts}
                allKeyCounts={allKeyCounts}
                maxX={layout.maxX}
                maxY={layout.maxY}
                scrollDriven
                progress={progress}
              /> : placeholder}
            </Suspense>
          </div>
        </div>
        <div className="kb-stats-row">
          <div className="kb-top-pills" id="kbTopPills">
            <span className="key-pill">
              总敲击 <strong>{formatLargeNumber(kb.key_total)}</strong>
            </span>
            {topKeys.map((k) => (
              <span className="key-pill" key={k.code}>
                {k.label} <strong>{formatLargeNumber(k.count)}</strong>
              </span>
            ))}
          </div>
          <span className="desk-hover">悬停键帽查看次数</span>
        </div>
        {copy?.aside && (
          <CatNote id="a7Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
