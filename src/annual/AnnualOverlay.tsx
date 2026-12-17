import { tr, useLocale } from "../i18n";
import { localizedAnnualCopy } from "../i18n/annualCopy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { createPortal } from "react-dom";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import type { AnnualContent } from "./types";
import { autoplay } from "./autoplay";
import { useChapters } from "./useChapters";
import { CatMark } from "./scenes/CatMark";
import { Cover } from "./scenes/Cover";
import { Scene01 } from "./scenes/Scene01";
import { Scene02 } from "./scenes/Scene02";
import { Scene03 } from "./scenes/Scene03";
import { Scene04 } from "./scenes/Scene04";
import { Scene05 } from "./scenes/Scene05";
import { Scene06 } from "./scenes/Scene06";
import { Scene07A } from "./scenes/Scene07A";
import { Scene07B } from "./scenes/Scene07B";
import { Scene08 } from "./scenes/Scene08";
import { Scene09 } from "./scenes/Scene09";
import { Scene10 } from "./scenes/Scene10";
import { LightCard } from "./scenes/LightCard";
import "./annual-tokens.css";
import "./annual.css";

gsap.registerPlugin(ScrollTrigger);

interface AnnualOverlayProps {
  year: number;
  content: AnnualContent | null;
  loading?: boolean;
  preview?: boolean;
  onClose: () => void;
  onSeal?: () => Promise<void>;
}

export function AnnualOverlay({ year, content: report, loading = false, preview, onClose, onSeal }: AnnualOverlayProps) {
  const [mounted, setMounted] = useState(false);
  const [reduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [sealing, setSealing] = useState(false);
  const [sealError, setSealError] = useState("");
  const locale = useLocale();
  const original = report?.view;
  const view = useMemo(() => {
    if (locale === "zh-CN" || original?.narrative_source !== "template") return original;
    return { ...original, copy: localizedAnnualCopy(original) };
  }, [original, locale]);
  const hasStory = view?.status === "ok";
  const showIntro = loading || hasStory;

  const dialogRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    setMounted(true);
    document.body.classList.add("scroll-locked");
    return () => {
      document.body.classList.remove("scroll-locked");
    };
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const previousFocus = document.activeElement;
    const appRoot = document.getElementById("root");
    const wasInert = appRoot?.inert ?? false;
    if (appRoot) appRoot.inert = true;
    dialogRef.current?.focus({ preventScroll: true });
    const handleDialogKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      const controls = Array.from(dialog?.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), [tabindex="0"]') ?? [])
        .filter((element) => element.getClientRects().length);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", handleDialogKey);
    return () => {
      document.removeEventListener("keydown", handleDialogKey);
      if (appRoot) appRoot.inert = wasInert;
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, [mounted, onClose]);

  // 在首帧前摆好开场，读者可以停下来观看，也可以随时翻页。
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!mounted || !showIntro || reduced || !content) return;
    const ctx = gsap.context((context) => {
      const cover = content.querySelector<HTMLElement>("#scene-0");
      const spread = cover?.querySelector<HTMLElement>(".cover-spread");
      const year = cover?.querySelector<HTMLElement>(".portal-year");
      if (cover && spread && year) {
        autoplay(context, cover, 1.55)
          .from(year, {
            scale: () => Math.min(2.35, spread.clientWidth * 1.08 / year.offsetWidth),
            x: () => (spread.clientWidth - year.offsetWidth) / 2 - year.offsetLeft,
            opacity: 0.22, duration: 1.1, ease: "power2.out",
          }, 0)
          .from(cover.querySelector(".cover-art"), {
            scale: 1.08, xPercent: 10, yPercent: -4, opacity: 0, duration: 0.88, ease: "power2.out",
          }, 0.35)
          .from(cover.querySelectorAll(".cover-edition, .cover-sub, .scroll-cue"), {
            y: 18, opacity: 0, stagger: 0.12, duration: 0.55, ease: "power2.out",
          }, 0.46)
          .from(cover.querySelector(".scroll-cue svg"), {
            y: -4, opacity: 0, duration: 0.38, ease: "power2.out",
          }, 1.12);
      }
    }, content);
    return () => ctx.revert();
  }, [mounted, showIntro, reduced]);

  // 数据和图标分别到达时，不重播封面或重置已开始的章节动画。
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!mounted || view?.status !== "ok" || reduced || !content) return;
    const ctx = gsap.context((context) => {
      // SCENE 1：逐句显现 + 日历暖点逐周亮起
      const scene1 = content.querySelector<HTMLElement>("#scene-1");
      if (scene1) {
        autoplay(context, scene1, 2)
          .to(scene1.querySelectorAll(".scrub-phrase"), {
            opacity: 1, stagger: 0.14, duration: 0.4, ease: "none",
          }, 0)
          .to(scene1.querySelectorAll(".cal-week"), {
            opacity: 1, scale: 1,
            stagger: { amount: 0.85, from: "start" },
            duration: 0.25, ease: "power2.out",
          }, 0.14)
          .from(scene1.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.35 }, 0.82);
      }

      // SCENE 2：先铺满整段亮屏时间，再收回到双手实际活跃的部分。
      const scene2 = content.querySelector<HTMLElement>("#scene-2");
      if (scene2) {
        const { foreground_ms, active_ms } = view.data.totals;
        const ratio = foreground_ms > 0 ? active_ms / foreground_ms : 0;
        const bar = scene2.querySelector("#a2CompressBar");
        const timeline = autoplay(context, scene2, 2.25);
        const count = (selector: string, ms: number, start: number) => {
          const el = scene2.querySelector<HTMLElement>(selector);
          if (!el) return;
          const counter = { hours: 0 };
          el.textContent = "0.0";
          timeline.to(counter, {
            hours: ms / 3600000, duration: 0.45, ease: "none",
            onUpdate: () => { el.textContent = counter.hours.toFixed(1); },
          }, start);
        };
        count("#a2FgCounter", foreground_ms, 0);
        count("#a2ActCounter", active_ms, 0.48);
        timeline
          .fromTo(bar, { scaleX: 0 }, { scaleX: 1, duration: 0.45, ease: "power1.out" }, 0)
          .from(scene2.querySelector("#a2HotCol"), { y: 24, opacity: 0, duration: 0.35 }, 0.42)
          .to(bar, { scaleX: ratio, duration: 0.48, ease: "power2.inOut" }, 0.48)
          .from(scene2.querySelector(".ribbon-legend"), { opacity: 0, duration: 0.25 }, 0.72)
          .from(scene2.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.35 }, 0.82);
      }

      // SCENE 3：熟面孔从左侧滑入，主角逐条浮起
      const scene3 = content.querySelector<HTMLElement>("#scene-3");
      if (scene3) {
        const timeline = autoplay(context, scene3, 1.65);
        const loyalty = scene3.querySelectorAll(".loyalty-item");
        const heroes = scene3.querySelectorAll(".hero-item");
        if (loyalty.length) timeline.from(loyalty, { x: -24, opacity: 0, stagger: 0.08, duration: 0.35 }, 0);
        if (heroes.length) {
          timeline.from(heroes, { y: 20, opacity: 0, stagger: 0.08, duration: 0.3 }, 0.08)
            .from(scene3.querySelectorAll(".hero-line-fill"), { scaleX: 0, stagger: 0.09, duration: 0.42, ease: "power2.out" }, 0.2);
        }
        timeline.from(scene3.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.3 }, 0.72);
      }
    }, content);
    return () => ctx.revert();
  }, [mounted, view, reduced]);

  // 章节动画仅绑定到当前手账，保留页面自身的滚动和动画设置。
  useEffect(() => {
    if (!mounted || !hasStory || reduced) return;
    const wrapper = wrapperRef.current;
    const content = contentRef.current;
    if (!wrapper || !content) return;
    // Lenis：用浮层自身的滚动容器，不用 window
    const lenis = new Lenis({
      lerp: 0.1,
      wrapper,
      content,
      autoRaf: false,
      // 翻页手势已经由章节导航接管，避免滚轮或松手事件中断对齐。
      virtualScroll: ({ event }) => !event.defaultPrevented &&
        !(event.type === "touchend" && lenisRef.current?.userData.pageTurn),
    });
    lenisRef.current = lenis;

    // 着色器初始化等长帧后，避免滚动一次跳过半段黄昏。
    let elapsed = 0;
    const tickerCb = (_time: number, delta: number) => {
      elapsed += Math.min(delta, 32);
      lenis.raf(elapsed);
    };
    gsap.ticker.add(tickerCb);
    lenis.on("scroll", () => ScrollTrigger.update());

    const ctx = gsap.context(() => {
      // 热烈的一天和入夜沿用原来的定格距离，滚动控制图表进度。
      const pinned = (trigger: HTMLElement, distance: number) => gsap.timeline({
        scrollTrigger: {
          scroller: wrapper, trigger, start: "top top", end: `+=${distance}%`,
          pin: true, scrub: 1,
        },
      });

      // SCENE 4：季节河流——脊线随滚动生长，每站亮起
      const riverBody = content.querySelector<HTMLElement>("#riverBody");
      if (riverBody) {
        gsap.to(content.querySelector("#riverSpineFill"), {
          scaleY: 1, ease: "none",
          scrollTrigger: { scroller: wrapper, trigger: riverBody, start: "top 62%", end: "bottom 58%", scrub: 0.6 },
        });
        content.querySelectorAll<HTMLElement>("#a4River .river-stop").forEach((stop) => {
          const body = stop.querySelector(".river-content");
          const wm = stop.querySelector(".river-wm");
          const bar = stop.querySelector(".river-bar > i");
          if (body) {
            gsap.fromTo(body, { y: 56, opacity: 0.12 }, {
              y: 0, opacity: 1, ease: "none",
              scrollTrigger: {
                scroller: wrapper, trigger: stop, start: "top 86%", end: "top 42%", scrub: 1,
                onEnter: () => stop.classList.add("lit"),
                onLeaveBack: () => stop.classList.remove("lit"),
              },
            });
          }
          if (wm) {
            gsap.fromTo(wm, { y: 44 }, {
              y: -44, ease: "none",
              scrollTrigger: { scroller: wrapper, trigger: stop, start: "top bottom", end: "bottom top", scrub: 1 },
            });
          }
          if (bar) {
            gsap.fromTo(bar, { scaleX: 0 }, {
              scaleX: 1, ease: "none",
              scrollTrigger: { scroller: wrapper, trigger: stop, start: "top 76%", end: "top 40%", scrub: 1 },
            });
          }
        });
      }

      // SCENE 5：峰值日——水印漂移 + 24 根柱子长出来
      const scene5 = content.querySelector<HTMLElement>("#scene-5");
      if (scene5) {
        const timeline = pinned(scene5, 150)
          .fromTo(scene5.querySelector("#a5Watermark"), { y: 65 }, { y: -65, ease: "none", duration: 1 }, 0)
          .from(scene5.querySelectorAll(".h-bar"), { scaleY: 0, stagger: 0.024, duration: 0.45, ease: "power2.out" }, 0.05);
        const comparison = scene5.querySelector("#a5Contrast");
        if (comparison) timeline.from(comparison, { y: 16, opacity: 0, duration: 0.3 }, 0.56);
        timeline.from(scene5.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.3 }, 0.72);
      }

      // SCENE 6：入夜——曲线描边、夜带与面积浮起、三处锚点依次落位。
      const scene6El = content.querySelector<HTMLElement>("#scene-6");
      const strokePath = scene6El?.querySelector<SVGPathElement>("#a6Stroke") ?? null;
      if (scene6El && strokePath) {
        const pathLen = strokePath.getTotalLength();
        const pins = scene6El.querySelectorAll(".horizon-pin");
        const fills = [
          scene6El.querySelector("#a6Area"),
          scene6El.querySelector("#a6NightBand"),
        ].filter(Boolean);
        gsap.set(strokePath, { strokeDasharray: pathLen, strokeDashoffset: pathLen });
        gsap.set(pins, { opacity: 0, y: 10 });
        pinned(scene6El, 185)
          // 曲线从 00:00 一路描到 23:00
          .to(strokePath, { strokeDashoffset: 0, duration: 0.65, ease: "none" }, 0)
          // 凌晨夜带与曲线下的面积随后浮起
          .to(fills, { opacity: 1, duration: 0.35 }, 0.28)
          // 三处锚点依次落位：过了零点的夜晚 → 最安静的谷底 → 最清醒的峰值
          .to(pins, { opacity: 1, y: 0, stagger: 0.16, duration: 0.28, ease: "power2.out" }, 0.32)
          .from(scene6El.querySelectorAll(".night-bottom"), { y: 20, opacity: 0, duration: 0.3 }, 0.78);
      }

      const share = content.querySelector<HTMLElement>("#scene-10");
      if (share) {
        gsap.timeline({
          scrollTrigger: { scroller: wrapper, trigger: share, start: "top 78%", end: "top 16%", scrub: 1 },
        })
          .from(share.querySelector(".share-preview"), { y: 54, scale: 0.94, opacity: 0.15, duration: 0.65 }, 0)
          .from(share.querySelector(".poster-side"), { y: 24, opacity: 0, duration: 0.5 }, 0.25);
      }

      // 子组件先创建动画，按文档顺序刷新，才能计入前面各幕的固定距离。
      ScrollTrigger.sort();
      ScrollTrigger.refresh();
    }, content);

    return () => {
      ctx.revert();
      lenis.destroy();
      gsap.ticker.remove(tickerCb);
      lenisRef.current = null;
    };
  }, [mounted, hasStory, reduced]);

  const { labels, current, jump } = useChapters(mounted && hasStory, wrapperRef, lenisRef, reduced, preview);

  // 翻到新章节只更新页码，避免在昼夜交界重新渲染整本手账。
  const chapters = useMemo(() => {
    if (!report || view?.status !== "ok") return null;
    const { icons } = report;
    return (
      <>
        <Scene01 view={view} icons={icons} />
        <Scene02 view={view} icons={icons} />
        <Scene03 view={view} icons={icons} />
        <Scene04 view={view} icons={icons} />
        <Scene05 view={view} icons={icons} />
        <Scene06 view={view} icons={icons} />
        <Scene07A view={view} icons={icons} />
        <Scene07B view={view} icons={icons} />
        <Scene08 view={view} icons={icons} />
        <Scene09 view={view} icons={icons} />
        <Scene10 view={view} icons={icons} preview={preview} onRestart={() => { jump(0); dialogRef.current?.focus({ preventScroll: true }); }} />
      </>
    );
  }, [report, view, preview, jump]);

  if (!mounted) return null;

  const handleSeal = async () => {
    if (!onSeal || sealing) return;
    setSealing(true);
    setSealError("");
    try {
      await onSeal();
    } catch (err) {
      setSealError(String(err));
    } finally {
      setSealing(false);
    }
  };

  return createPortal(
    <div
      className="annual-overlay"
      data-motion={reduced ? "reduced" : "full"}
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={tr("{0} 年度手账", year)}
    >
      {/* 整扇窗口共用一片天空，页眉和正文一起变色。 */}
      <div className="sun-wash" />
      <div className="twilight-wash" />
      <div className="night-wash" />
      <div className="paper-grain" />
      <div className="annual-overlay-drag" data-tauri-drag-region>
        <div className="annual-byline">
          <CatMark /><b>Snoop</b><span>{year} {tr("年度手账")}</span>
          {preview ? <small>{tr("开发预览")}</small> : view && <small>{tr("已封存")}</small>}
        </div>
        {hasStory && labels.length > 0 && (
          <div className="annual-pager">
            <button type="button" aria-label={tr("上一章")} title={tr("上一章（←）")} onClick={() => jump(current - 1)} disabled={current === 0}>
              <ArrowLeft size={16} />
            </button>
            <span aria-live="polite" aria-atomic="true">
              <b>{String(current + 1).padStart(2, "0")}</b> / {labels.length} <em>{labels[current]}</em>
            </span>
            <button type="button" aria-label={tr("下一章")} title={tr("下一章（→）")} onClick={() => jump(current + 1)} disabled={current === labels.length - 1}>
              <ArrowRight size={16} />
            </button>
          </div>
        )}
        <button type="button" className="annual-overlay-close" onClick={onClose} aria-label={tr("关闭年报")} title={tr("关闭（Esc）")}>
          <X size={17} />
        </button>
      </div>

      {hasStory && (
        <>
          <div className="annual-scroll-thread">
            <div className="annual-scroll-thread-fill" />
          </div>

          <nav className="annual-rail" aria-label={tr("章节导航")}>
            {labels.map((label, i) => (
              <button
                type="button"
                key={label}
                className={`annual-rail-dot${current === i ? " active" : ""}`}
                data-label={label}
                aria-current={current === i ? "step" : undefined}
                tabIndex={current === i ? 0 : -1}
                aria-label={tr("跳到：{0}", label)}
                onClick={() => jump(i)}
              />
            ))}
          </nav>
        </>
      )}

      {/* 滚动区（Lenis wrapper） */}
      <div className="annual-scroll-wrapper" ref={wrapperRef} tabIndex={-1}>
        {/* Lenis content */}
        <div className="annual-scroll-content" ref={contentRef}>
          {/* 叙事主体 */}
          <main className="story-main">
            {view?.status === "too_little" ? (
              <LightCard view={view} />
            ) : (
              <>
                <Cover
                  year={year}
                  opened={hasStory}
                  loading={loading}
                  preview={preview}
                  onStart={() => { jump(1); dialogRef.current?.focus({ preventScroll: true }); }}
                  onSeal={handleSeal}
                  sealing={sealing}
                  error={sealError}
                />
                {chapters}
              </>
            )}
          </main>
        </div>
      </div>
    </div>,
    document.body
  );
}
