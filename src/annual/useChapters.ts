import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type Lenis from "lenis";
import { bindPageTurns, scrollToChapter, type Chapter } from "./chapterPaging";

const pageIds = new Set(["scene-0", "scene-1", "scene-2", "scene-3", "scene-7b"]);

// 在两个阈值之间淡入，首尾速度为零，停在中间或反向滚动也不会跳色。
function smoothstep(from: number, to: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

// 章节以实际渲染的幕为准。数据不足时，省略的幕不能让后面的导航错位。
export function useChapters(
  visible: boolean,
  wrapperRef: RefObject<HTMLDivElement | null>,
  lenisRef: RefObject<Lenis | null>,
  reduced: boolean,
  preview?: boolean,
) {
  const [labels, setLabels] = useState<string[]>([]);
  const [current, setCurrent] = useState(0);
  const chapters = useRef<Chapter[]>([]);
  const reading = useRef(0);
  const jump = useCallback((index: number, fraction?: number) => {
    const target = chapters.current[index];
    const wrapper = wrapperRef.current;
    if (!target || !wrapper) return;
    const { start, end } = target;
    const y = Math.round(start + (end - start) * (fraction ?? (index === 0 ? 0 : 1)));
    const lenis = lenisRef.current;
    if (!lenis) {
      wrapper.scrollTop = y;
      return;
    }

    // 相邻页沿原路线翻动。自由滚动段仍能中途接管日落和天亮的进度。
    if (fraction == null && Math.abs(index - reading.current) <= 1) {
      scrollToChapter(lenis, y, target.paged || chapters.current[reading.current]?.paged);
      return;
    }
    // 远距离跳转直接叠化到目标，避免中间章节一闪而过。
    const seek = () => {
      if (lenis !== lenisRef.current) return;
      lenis.scrollTo(y, { immediate: true });
      ScrollTrigger.update();
      for (const st of ScrollTrigger.getAll()) {
        if (st.scroller !== wrapper) continue;
        const tween = st.getTween();
        if (tween) tween.progress(1);
      }
    };
    if (fraction == null && document.startViewTransition) document.startViewTransition(seek);
    else seek();
  }, [lenisRef, wrapperRef]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const content = wrapper?.querySelector<HTMLElement>(".annual-scroll-content");
    const overlay = wrapper?.closest<HTMLElement>(".annual-overlay");
    if (!visible || !wrapper || !content || !overlay) return;
    const sections = Array.from(content.querySelectorAll<HTMLElement>("[data-rail]"));
    const paging = bindPageTurns(wrapper, lenisRef.current);
    const fill = overlay.querySelector<HTMLElement>(".annual-scroll-thread-fill");
    const twilight = overlay.querySelector<HTMLElement>(".twilight-wash");
    const night = overlay.querySelector<HTMLElement>(".night-wash");
    const nightIndex = sections.findIndex((sec) => sec.id === "scene-6");
    setLabels(sections.map((sec) => sec.dataset.rail!));
    reading.current = -1;
    let height = 0;
    let max = 0;
    let lastLight: number | undefined;
    let position = 0;
    let resizing = false;
    let resizeTimer = 0;
    const track = () => {
      if (resizing) return;
      const y = wrapper.scrollTop;
      const list = chapters.current;
      let next = 0;
      while (next + 1 < list.length && list[next + 1].start <= y + height * 0.48) next++;
      if (next !== reading.current) {
        reading.current = next;
        setCurrent(next);
      }
      position = y;
      if (fill) fill.style.transform = `scaleX(${max ? y / max : 0})`;
      const chapter = list[nightIndex];
      if (chapter && twilight && night && height) {
        // 夜幕在视口中的占比是唯一进度。跨章、倒滚、调整窗口时无需重放进出事件。
        const untilNight = chapter.start - y;
        const sinceNight = y + height - (chapter.end + chapter.height);
        const phase = Math.max(0, 1 - Math.max(untilNight, sinceNight, 0) / height);
        const dawn = sinceNight > 0;
        const light = dawn ? -phase : phase;
        if (light === lastLight) return;
        lastLight = light;
        twilight.classList.toggle("dawn", dawn);
        twilight.style.opacity = String(smoothstep(0, 0.62, phase));
        night.style.opacity = String(smoothstep(0.38, 1, phase));
        overlay.classList.toggle("annual-in-night", phase > (dawn ? 0.36 : 0.62));
        const dayOpacity = String(1 - smoothstep(0.44, 0.67, phase));
        sections[nightIndex].style.opacity = String(smoothstep(0.32, 0.55, phase));
        sections[nightIndex - 1].style.opacity = dayOpacity;
        sections[nightIndex + 1].style.opacity = dayOpacity;
      }
    };
    const measure = () => {
      if (resizing) return;
      const pins = ScrollTrigger.getAll().filter((st) => st.scroller === wrapper && st.pin);
      const origin = wrapper.getBoundingClientRect().top - wrapper.scrollTop;
      height = wrapper.clientHeight;
      max = Math.max(0, wrapper.scrollHeight - height);
      chapters.current = sections.map((section) => {
        const pin = pins.find((st) => st.trigger === section);
        const start = pin?.start ?? section.getBoundingClientRect().top - origin;
        return { start, end: pin?.end ?? start, height: section.offsetHeight, paged: pageIds.has(section.id) };
      });
      paging.measure(chapters.current, height);
      lenisRef.current?.resize();
      track();
    };
    // 最大化或拖动窗口时，保留定格动画进度或长章节中的阅读位置。
    const rememberPosition = () => {
      resizing = true;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const chapterIndex = reading.current;
        const previous = chapters.current[chapterIndex];
        const delta = position - previous.start;
        const duration = previous.end - previous.start;
        const progress = duration > 0 && delta >= 0 && delta <= duration + 1
          ? Math.min(1, delta / duration) : null;
        const offset = (delta - (delta > 0 ? duration : 0)) / previous.height;
        if (!reduced) ScrollTrigger.refresh();
        resizing = false;
        measure();
        if (progress != null) jump(chapterIndex, progress);
        else {
          const chapter = chapters.current[chapterIndex];
          const y = (delta > 0 ? chapter.end : chapter.start) + offset * chapter.height;
          if (lenisRef.current) lenisRef.current.scrollTo(y, { immediate: true });
          else wrapper.scrollTop = y;
        }
        track();
      }, 100);
    };
    measure();
    window.addEventListener("resize", rememberPosition);
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    observer.observe(wrapper);
    ScrollTrigger.addEventListener("refresh", measure);
    // 和 Lenis 在同一帧更新天光，避免背景比正文晚一帧。
    const untrack = lenisRef.current?.on("scroll", track);
    if (!untrack) wrapper.addEventListener("scroll", track, { passive: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const index = reading.current;
      if (event.target instanceof Element && event.target.closest('[role="slider"]') &&
          sections[index]?.contains(event.target)) return;
      const forward = event.key === "ArrowDown" || event.key === "PageDown" ||
        (event.key === " " && !(event.target instanceof Element && event.target.closest("button")));
      const backward = event.key === "ArrowUp" || event.key === "PageUp";
      if ((forward || backward) && paging.step(forward ? 1 : -1)) {
        event.preventDefault();
        return;
      }
      const destinations: Record<string, number> = {
        ArrowLeft: index - 1, ArrowRight: index + 1,
        Home: 0, End: sections.length - 1,
      };
      const to = destinations[event.key];
      if (to == null) return;
      event.preventDefault();
      jump(to);
    };
    // Tab 到下一张图表时，让控件与其数据一起进入可视区。
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(":focus-visible")) return;
      const section = event.target.closest<HTMLElement>("[data-rail]");
      if (!section) return;
      const to = sections.indexOf(section);
      if (to >= 0 && (reading.current !== to || position < chapters.current[to].end - 1)) jump(to, to === 0 ? 0 : 1);
    };
    wrapper.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    // 浏览器开发预览可定位到某一幕，或查看定格动画中的指定进度。
    const params = new URLSearchParams(location.search);
    const scene = preview && params.get("scene");
    const initial = scene === "end" ? sections.length - 1 : sections.findIndex((sec) => sec.id === `scene-${scene}`);
    let active = true;
    if (scene && initial >= 0) {
      void document.fonts.ready.then(() => requestAnimationFrame(() => {
        if (!active) return;
        // 等收束页的定格占位完成，再定位分享页。
        if (!reduced) ScrollTrigger.refresh();
        measure();
        jump(initial, Math.min(1, Math.max(0, Number(params.get("p") ?? (initial === 0 ? 0 : 1)) || 0)));
      }));
    }
    return () => {
      active = false;
      paging.destroy();
      observer.disconnect();
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", rememberPosition);
      ScrollTrigger.removeEventListener("refresh", measure);
      untrack?.();
      wrapper.removeEventListener("scroll", track);
      wrapper.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
    };
  }, [visible, wrapperRef, lenisRef, preview, jump, reduced]);

  return { current, labels, jump };
}
