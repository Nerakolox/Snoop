// Scene 07A: 天亮 · 你的键盘（3D，滚动驱动视角与热度）

import { tr } from "../../i18n";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import type { KeyboardScroll } from "../../components/keyboard/Keyboard3D";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { formatLargeNumber } from "../format";
import { buildNames } from "./shared";
import { getSavedLayoutId } from "../../layouts";
import { getLayoutForId, keyByCode, displayLabel } from "../../keyboardLayout";

const loadKeyboard = () => import("../../components/keyboard/Keyboard3D");
const Keyboard3D = lazy(loadKeyboard);

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene07A({ view, icons }: Props) {
  const copy = view.copy.a07;
  const kb = view.data.keyboard;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const sectionRef = useRef<HTMLElement>(null);
  const [nearby, setNearby] = useState(false);
  const scroll = useRef<KeyboardScroll>({ progress: 0 });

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
    // 翻开正文后先取模块，停下来阅读时再建 GL 上下文；直跳后半段则立即开始。
    let timer = 0;
    const disconnect = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      scroller?.removeEventListener("scroll", schedule);
    };
    const prepare = () => {
      disconnect();
      setNearby(true);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(prepare, 500);
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.intersectionRatio < 0.05) continue;
        if (entry.target.id === "scene-5" || entry.target.id === "scene-6" || entry.target === section) {
          prepare();
          return;
        }
        if (!timer) {
          void loadKeyboard().catch(() => { /* 预取失败，挂载时由 lazy 重试 */ });
          scroller?.addEventListener("scroll", schedule, { passive: true });
          schedule();
        }
      }
    }, { root: scroller, threshold: 0.05 });
    scroller?.querySelectorAll("#scene-1, #scene-2, #scene-3, #scene-4, #scene-5, #scene-6")
      .forEach((scene) => observer.observe(scene));
    observer.observe(section);

    const drive = (next: number) => {
      const state = scroll.current;
      if (state.progress === next) return;
      if (next !== 0 && next !== 1 && Math.abs(next - state.progress) <= 0.004) return;
      state.progress = next;
      state.apply?.(next);
    };
    if (section.closest('[data-motion="reduced"]')) {
      drive(1);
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
        onUpdate: () => drive(pose.progress),
      });
    }, section);
    return () => { disconnect(); ctxAnim.revert(); };
  }, []);

  const placeholder = <div className="kb-hero-placeholder" role="status">{tr("正在加载 3D 键盘…")}</div>;

  return (
    <section className="scene" id="scene-7" data-rail={tr("你的键盘")} ref={sectionRef}>
      <div className="scene-wide">
        <div className="whisper-time">{tr("天亮了 · 你的键盘")}</div>
        <h1 className="poetic-h1" id="a7Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="kb-stage">
          <div className="kb-shell" id="kbShell">
            <div className="kb-top-bar">
              <span>{kb.dedup_since ? tr("键位统计自 {0} 起，长按已去重", kb.dedup_since) : tr("全年键位热力图")}</span>
              <span className="kb-layout-tag">{tr("{0} 个键", layout.keys.length)}</span>
            </div>
            <Suspense fallback={placeholder}>
              {nearby ? <Keyboard3D
                keys={layout.keys}
                keyCounts={keyCounts}
                allKeyCounts={allKeyCounts}
                maxX={layout.maxX}
                maxY={layout.maxY}
                scroll={scroll}
              /> : placeholder}
            </Suspense>
          </div>
        </div>
        <div className="kb-stats-row">
          <div className="kb-top-pills" id="kbTopPills">
            <span className="key-pill">
              {tr("总敲击")} <strong>{formatLargeNumber(kb.key_total)}</strong>
            </span>
            {topKeys.map((k) => (
              <span className="key-pill" key={k.code}>
                {k.label} <strong>{formatLargeNumber(k.count)}</strong>
              </span>
            ))}
          </div>
          <span className="desk-hover">{tr("悬停键帽查看次数")}</span>
        </div>
        {copy?.aside && (
          <CatNote id="a7Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
