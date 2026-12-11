// 年报浮层 —— 第 3 步：Lenis + ScrollTrigger + 昼夜背景 + 右侧章节导航

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { type AnnualView, type AnnualIcons } from "./types";
import { sealAnnualReport } from "./client";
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
import "./annual.css";

gsap.registerPlugin(ScrollTrigger);

interface AnnualOverlayProps {
  view: AnnualView;
  icons: AnnualIcons;
  onClose: () => void;
  /** 封存成功后的回调（入口页用它把本地状态对齐）。 */
  onSeal?: () => void | Promise<void>;
}

export function AnnualOverlay({ view, icons, onClose, onSeal }: AnnualOverlayProps) {
  const [mounted, setMounted] = useState(false);
  const [activeRail, setActiveRail] = useState(0);
  const [sealed, setSealed] = useState(view.sealed_at_ms > 0);
  const [sealing, setSealing] = useState(false);

  const overlayRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const moodRef = useRef<HTMLDivElement>(null);
  const sunRef = useRef<HTMLDivElement>(null);
  const nightRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<gsap.Context | null>(null);
  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    setMounted(true);
    document.body.classList.add("scroll-locked");
    return () => {
      document.body.classList.remove("scroll-locked");
    };
  }, []);

  // Lenis + GSAP セットアップ
  useEffect(() => {
    if (!mounted) return;
    const wrapper = wrapperRef.current;
    const content = contentRef.current;
    if (!wrapper || !content) return;

    // Lenis：用浮层自身的滚动容器，不用 window
    const lenis = new Lenis({
      wrapper,
      content,
      autoRaf: false,
    });
    lenisRef.current = lenis;

    const tickerCb = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(tickerCb);
    gsap.ticker.lagSmoothing(0);

    // ScrollTrigger 绑到浮层滚动容器
    ScrollTrigger.defaults({ scroller: wrapper });
    lenis.on("scroll", () => ScrollTrigger.update());

    const ctx = gsap.context(() => {
      // 场景 0 离场：年份放大淡出
      const scene0 = content.querySelector<HTMLElement>("#scene-0");
      if (scene0) {
        gsap.timeline({
          scrollTrigger: {
            trigger: scene0,
            start: "top top",
            end: "+=105%",
            pin: true,
            scrub: 1,
          },
        })
          .to(scene0.querySelector(".portal-year"), {
            scale: 2.35,
            opacity: 0,
            ease: "power2.in",
          }, 0)
          .to(
            [
              scene0.querySelector(".clock-line"),
              scene0.querySelector(".cover-sub"),
              scene0.querySelector(".seal-slip"),
              scene0.querySelector(".cover-actions"),
              scene0.querySelector(".scroll-cue"),
            ].filter(Boolean),
            { y: -32, opacity: 0, stagger: 0.04, ease: "power1.in" },
            0
          );
      }

      // SCENE 1：逐句显现 + 日历暖点逐个亮起
      const scene1 = content.querySelector<HTMLElement>("#scene-1");
      if (scene1) {
        gsap.timeline({
          scrollTrigger: { trigger: scene1, start: "top top", end: "+=150%", pin: true, scrub: 1 },
        })
          .to(scene1.querySelectorAll(".scrub-phrase"), {
            opacity: 1, stagger: 0.14, duration: 0.4, ease: "none",
          }, 0)
          .to(scene1.querySelectorAll(".cal-cell"), {
            opacity: 1, scale: 1,
            stagger: { amount: 0.85, from: "start" },
            duration: 0.25, ease: "back.out(1.4)",
          }, 0.14)
          .from(scene1.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.35 }, 0.82);
      }

      // SCENE 2：前台时长计数 → 压缩条收到实际占比
      const scene2 = content.querySelector<HTMLElement>("#scene-2");
      if (scene2) {
        const fgEl = scene2.querySelector<HTMLElement>("#a2FgCounter");
        const actEl = scene2.querySelector<HTMLElement>("#a2ActCounter");
        const bar = scene2.querySelector<HTMLElement>("#a2CompressBar");
        const fgH = Number(fgEl?.textContent ?? 0);
        const actH = Number(actEl?.textContent ?? 0);
        const ratio = fgH > 0 ? actH / fgH : 0;
        const counters = { fg: 0, act: 0 };
        const tl = gsap.timeline({
          scrollTrigger: { trigger: scene2, start: "top top", end: "+=165%", pin: true, scrub: 1 },
        });
        if (bar) tl.fromTo(bar, { scaleX: 0 }, { scaleX: 1, duration: 0.45, ease: "power1.out" }, 0);
        tl.to(counters, {
          fg: fgH, duration: 0.45, ease: "none",
          onUpdate: () => { if (fgEl) fgEl.textContent = counters.fg.toFixed(1); },
        }, 0)
          .from(scene2.querySelector("#a2HotCol"), { y: 24, opacity: 0.2, duration: 0.35 }, 0.42)
          .to(counters, {
            act: actH, duration: 0.45, ease: "none",
            onUpdate: () => { if (actEl) actEl.textContent = counters.act.toFixed(1); },
          }, 0.48);
        if (bar) tl.to(bar, { scaleX: ratio, duration: 0.48, ease: "power2.inOut" }, 0.48);
        tl.from(scene2.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.35 }, 0.82);
      }

      // SCENE 3：熟面孔从左侧滑入，主角逐条浮起
      const scene3 = content.querySelector<HTMLElement>("#scene-3");
      if (scene3) {
        gsap.timeline({
          scrollTrigger: { trigger: scene3, start: "top top", end: "+=135%", pin: true, scrub: 1 },
        })
          .from(scene3.querySelectorAll(".loyalty-item"), { x: -24, opacity: 0, stagger: 0.08, duration: 0.35 }, 0)
          .from(scene3.querySelectorAll(".hero-item"), { y: 20, opacity: 0, stagger: 0.08, duration: 0.3 }, 0.08)
          .from(scene3.querySelectorAll(".hero-line-fill"), { scaleX: 0, stagger: 0.09, duration: 0.42, ease: "power2.out" }, 0.2)
          .from(scene3.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.3 }, 0.72);
      }

      // SCENE 4：季节河流——脊线随滚动生长，每站亮起
      const riverBody = content.querySelector<HTMLElement>("#riverBody");
      if (riverBody) {
        gsap.to(content.querySelector("#riverSpineFill"), {
          scaleY: 1, ease: "none",
          scrollTrigger: { trigger: riverBody, start: "top 62%", end: "bottom 58%", scrub: 0.6 },
        });
        content.querySelectorAll<HTMLElement>("#a4River .river-stop").forEach((stop) => {
          const body = stop.querySelector(".river-content");
          const wm = stop.querySelector(".river-wm");
          const bar = stop.querySelector(".river-bar > i");
          if (body) {
            gsap.fromTo(body, { y: 56, opacity: 0.12 }, {
              y: 0, opacity: 1, ease: "none",
              scrollTrigger: {
                trigger: stop, start: "top 86%", end: "top 42%", scrub: 1,
                onEnter: () => stop.classList.add("lit"),
                onLeaveBack: () => stop.classList.remove("lit"),
              },
            });
          }
          if (wm) {
            gsap.fromTo(wm, { y: 44 }, {
              y: -44, ease: "none",
              scrollTrigger: { trigger: stop, start: "top bottom", end: "bottom top", scrub: 1 },
            });
          }
          if (bar) {
            gsap.fromTo(bar, { scaleX: 0 }, {
              scaleX: 1, ease: "none",
              scrollTrigger: { trigger: stop, start: "top 76%", end: "top 40%", scrub: 1 },
            });
          }
        });
      }

      // SCENE 5：峰值日——水印漂移 + 24 根柱子长出来
      const scene5 = content.querySelector<HTMLElement>("#scene-5");
      if (scene5) {
        gsap.timeline({
          scrollTrigger: { trigger: scene5, start: "top top", end: "+=150%", pin: true, scrub: 1 },
        })
          .fromTo(scene5.querySelector("#a5Watermark"), { y: 65 }, { y: -65, ease: "none", duration: 1 }, 0)
          .from(scene5.querySelectorAll(".h-bar"), { scaleY: 0, stagger: 0.024, duration: 0.45, ease: "power2.out" }, 0.05)
          .from(scene5.querySelector("#a5Contrast"), { y: 16, opacity: 0, duration: 0.3 }, 0.56)
          .from(scene5.querySelector(".cat-note"), { y: 20, opacity: 0, duration: 0.3 }, 0.72);
      }

      // SCENE 6：入夜——曲线描边、夜带与面积浮起、三处锚点依次落位。
      // SVG 由 Scene06 的 effect 生成（子组件 effect 先于这里执行），这里在
      // 第 5 幕之后、按页面顺序建 pin，起止位置才会算上前面各幕的 pin 占位。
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
        gsap.timeline({
          scrollTrigger: { trigger: scene6El, start: "top top", end: "+=185%", pin: true, scrub: 1 },
        })
          // 曲线从 00:00 一路描到 23:00
          .to(strokePath, { strokeDashoffset: 0, duration: 0.65, ease: "none" }, 0)
          // 凌晨夜带与曲线下的面积随后浮起
          .to(fills, { opacity: 1, duration: 0.35 }, 0.28)
          // 三处锚点依次落位：过了零点的夜晚 → 最安静的谷底 → 最清醒的峰值
          .to(pins, { opacity: 1, y: 0, stagger: 0.16, duration: 0.28, ease: "power2.out" }, 0.32)
          .from(scene6El.querySelector(".night-bottom"), { y: 20, opacity: 0, duration: 0.3 }, 0.78);
      }

      // ---- 以上是所有 pin。先把 pin 占位落定，再建依赖整体布局的触发器：----
      // 在 pin 之前创建的触发器拿到的是未计入占位的旧坐标，会让进度线和
      // 昼夜背景在错误的滚动位置上触发。
      //
      // 各幕组件（06/07A/07B/08/09）在自己的 effect 里建 pin，React 里子组件的
      // effect 比这里先跑，所以创建顺序 ≠ 页面顺序。ScrollTrigger 按数组顺序刷新、
      // 每个 pin 只把占位叠加给排在它后面的触发器，必须先按页面位置排一次序。
      ScrollTrigger.sort();
      ScrollTrigger.refresh();

      // 下面这些触发器横跨多幕，统一 refreshPriority: -1，排在所有 pin 之后刷新
      const LATE = -1;

      // 顶部进度线
      if (threadRef.current) {
        gsap.to(threadRef.current, {
          scaleX: 1,
          ease: "none",
          scrollTrigger: {
            trigger: content,
            start: "top top",
            end: "bottom bottom",
            scrub: 0.2,
            refreshPriority: LATE,
          },
        });
      }

      // 右侧章节导航：监听每个 [data-rail] 幕
      content.querySelectorAll<HTMLElement>("[data-rail]").forEach((sec, idx) => {
        ScrollTrigger.create({
          trigger: sec,
          start: "top 55%",
          end: "bottom 55%",
          refreshPriority: LATE,
          onEnter: () => setActiveRail(idx),
          onEnterBack: () => setActiveRail(idx),
        });
      });

      // 昼→夜：scene-6 进入
      const scene6 = content.querySelector<HTMLElement>("#scene-6");
      if (scene6 && moodRef.current && sunRef.current && nightRef.current) {
        const mood = moodRef.current;
        const sun = sunRef.current;
        const night = nightRef.current;
        gsap.timeline({
          scrollTrigger: { trigger: scene6, start: "top 80%", end: "top 15%", scrub: 1, refreshPriority: LATE },
        })
          .to(mood, { backgroundColor: "#171422", ease: "none" }, 0)
          .to(sun, { opacity: 0, ease: "none" }, 0)
          .to(night, { opacity: 1, ease: "none" }, 0);
      }

      // 夜→晨：scene-7 进入
      const scene7 = content.querySelector<HTMLElement>("#scene-7");
      if (scene7 && moodRef.current && sunRef.current && nightRef.current) {
        const mood = moodRef.current;
        const sun = sunRef.current;
        const night = nightRef.current;
        gsap.timeline({
          scrollTrigger: { trigger: scene7, start: "top 80%", end: "top 15%", scrub: 1, refreshPriority: LATE },
        })
          .to(mood, { backgroundColor: "#FAF8F5", ease: "none" }, 0)
          .to(sun, { opacity: 1, ease: "none" }, 0)
          .to(night, { opacity: 0, ease: "none" }, 0);
      }

      // 夜间配色区间：scene-6 进入 → scene-7 进入。用 onToggle，
      // 直接跳转（拖滚动条 / ?scene=N）时也能正确切换
      if (scene6 && scene7) {
        const overlay = overlayRef.current;
        ScrollTrigger.create({
          trigger: scene6,
          start: "top 80%",
          endTrigger: scene7,
          end: "top 15%",
          refreshPriority: LATE,
          onToggle: (self) =>
            overlay?.classList.toggle("annual-in-night", self.isActive),
        });
      }

      ScrollTrigger.sort();
      ScrollTrigger.refresh();

      ScrollTrigger.refresh();

      // 开发预览：?scene=N 挂载后直接跳到第 N 幕
      const sceneParam = new URLSearchParams(location.search).get("scene");
      if (sceneParam !== null) {
        // ?p=0.6：在目标幕的 pin 区间里取进度，方便看中段状态
        const pParam = Number(new URLSearchParams(location.search).get("p") ?? "0");
        const jump = () => {
          ScrollTrigger.refresh();
          // pin 占位是在挂载后才插入的，Lenis 缓存的滚动上限可能还是旧的
          lenis.resize();
          if (sceneParam === "end") {
            let n = 0;
            const toBottom = () => {
              // 直接写 scrollTop：Lenis 的上限在 pin 占位插入后可能还没更新
              wrapper.scrollTop = wrapper.scrollHeight;
              n += 1;
              if (n < 8) requestAnimationFrame(toBottom);
            };
            toBottom();
            return;
          }
          const target = content.querySelector<HTMLElement>(`#scene-${sceneParam}`);
          if (!target) return;
          // 反复校正到目标幕顶部与滚动容器顶部对齐。注意要减去容器自身的
          // 视口偏移（顶部 44px 拖拽条）：被 pin 住的幕相对视口永远是 44，
          // 拿视口坐标判断会每帧多滚 44px、一路漂走。
          let tries = 0;
          const settle = () => {
            const top =
              target.getBoundingClientRect().top - wrapper.getBoundingClientRect().top;
            if (Math.abs(top) < 2 || tries >= 25) {
              if (pParam > 0) {
                // 同一幕上挂着导航、昼夜背景、pin 动画等多个触发器，
                // 优先取 pin 那条——它的区间才是这一幕的动画区间
                const all = ScrollTrigger.getAll().filter((x) => x.trigger === target);
                const t = all.find((x) => x.pin) ?? all[0];
                if (t) {
                  lenis.scrollTo(t.start + (t.end - t.start) * Math.min(1, pParam), {
                    immediate: true,
                  });
                }
              }
              return;
            }
            tries += 1;
            lenis.scrollTo(wrapper.scrollTop + top, { immediate: true });
            requestAnimationFrame(settle);
          };
          ScrollTrigger.refresh();
          settle();
        };
        jump();
        // 字体与图片落定后高度会变，再校正一次
        void document.fonts?.ready.then(jump);
        window.setTimeout(jump, 800);
      }
    }, content);

    ctxRef.current = ctx;

    return () => {
      ctx.revert();
      lenis.destroy();
      gsap.ticker.remove(tickerCb);
      ScrollTrigger.defaults({ scroller: window });
      lenisRef.current = null;
      ctxRef.current = null;
    };
  }, [mounted]);

  if (!mounted) return null;

  const handleSeal = async () => {
    if (sealing) return;
    setSealing(true);
    try {
      await sealAnnualReport(view.year);
      setSealed(true);
      await onSeal?.();
    } catch (e) {
      // 浏览器预览没有 Tauri：直接放行，方便本地看后续各幕
      const msg = String(e);
      if (msg.includes("__TAURI_INTERNALS__") || msg.includes("not a function") || msg.includes("undefined")) {
        setSealed(true);
      } else {
        window.alert(`封存失败：${msg}`);
      }
    } finally {
      setSealing(false);
      requestAnimationFrame(() => ScrollTrigger.refresh());
    }
  };

  const handleIgnore = () => {
    onClose();
  };

  const railLabels =
    view.status === "too_little"
      ? ["启封"]
      : [
          "启封", "初见", "亮屏与双手", "陪伴与偏爱", "四季风景",
          "热烈的一天", "入夜", "你的键盘", "你的鼠标",
          "桌角碎片", "收束", "分享",
        ];

  return createPortal(
    <div className="annual-overlay" ref={overlayRef}>
      <div className="annual-overlay-drag" data-tauri-drag-region>
        <button className="annual-overlay-close" onClick={onClose} aria-label="关闭年报">✕</button>
      </div>

      <div className="annual-scroll-thread">
        <div className="annual-scroll-thread-fill" ref={threadRef} />
      </div>

      <nav className="annual-rail" aria-label="章节导航">
        {railLabels.map((label, i) => (
          <button
            key={i}
            className={`annual-rail-dot${activeRail === i ? " active" : ""}`}
            data-label={label}
            aria-label={`跳到：${label}`}
            onClick={() => {
              const wrapper = wrapperRef.current;
              const content = contentRef.current;
              if (!wrapper || !content) return;
              const sections = content.querySelectorAll<HTMLElement>("[data-rail]");
              const target = sections[i];
              if (target) {
                lenisRef.current?.scrollTo(target, { offset: 0 });
              }
            }}
          />
        ))}
      </nav>

      {/* 滚动区（Lenis wrapper） */}
      <div className="annual-scroll-wrapper" ref={wrapperRef}>
        {/* Lenis content */}
        <div className="annual-scroll-content" ref={contentRef}>
          {/* 背景层 */}
          <div className="mood-canvas" ref={moodRef} />
          <div className="sun-wash" ref={sunRef} />
          <div className="night-wash" ref={nightRef} />
          <div className="paper-grain" />

          {/* 叙事主体 */}
          <main className="story-main">
            {view.status === "too_little" ? (
              <LightCard view={view} />
            ) : (
              <>
                <Cover
                  view={view}
                  icons={icons}
                  onSeal={handleSeal}
                  onIgnore={handleIgnore}
                  sealed={sealed}
                  sealing={sealing}
                />
                {sealed && (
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
                    <Scene10 view={view} icons={icons} />
                  </>
                )}
              </>
            )}
          </main>
        </div>
      </div>
    </div>,
    document.body
  );
}
