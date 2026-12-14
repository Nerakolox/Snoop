import type Lenis from "lenis";

export interface Chapter {
  start: number;
  end: number;
  height: number;
  paged: boolean;
}

// 滚轮、触摸、按键和章节按钮共用一条翻页曲线。
export function scrollToChapter(lenis: Lenis, y: number, pageTurn: boolean) {
  const distance = Math.abs(y - lenis.actualScroll) / lenis.dimensions.height;
  lenis.scrollTo(y, {
    duration: pageTurn && distance <= 1.01 ? 0.78 : Math.min(2.1, 0.55 + 0.31 * distance),
    easing: (t) => t * t * (3 - 2 * t),
    userData: { pageTurn },
  });
}

// 只接管相邻两幕之间的距离。定格、长章节以及小窗口中超出一屏的正文仍可自由滚动。
export function bindPageTurns(wrapper: HTMLElement, lenis: Lenis | null) {
  let spans: { top: number; bottom: number }[] = [];
  let upward: typeof spans = [];
  const measure = (chapters: Chapter[], height: number) => {
    spans = [];
    for (let i = 1; i < chapters.length; i++) {
      const prev = chapters[i - 1];
      const next = chapters[i];
      if (!prev.paged && !next.paged) continue;
      const top = Math.round(prev.end + Math.max(0, prev.height - height));
      const bottom = Math.round(next.start);
      if (bottom > top) spans.push({ top, bottom });
    }
    upward = spans.slice().reverse();
  };

  const turning = () => lenis?.isScrolling === "smooth" && lenis.userData.pageTurn === true;
  const turn = (y: number) => {
    if (lenis) scrollToChapter(lenis, y, true);
    else wrapper.scrollTop = y;
  };
  const destination = (delta: number) => {
    const y = wrapper.scrollTop;
    const span = spans.find(({ top, bottom }) => delta > 0
      ? y >= top - 1 && y < bottom - 1
      : y <= bottom + 1 && y > top + 1);
    return delta > 0 ? span?.bottom : span?.top;
  };

  // 在 Lenis 收到事件前处理翻页。用同一手势末尾的惯性刷新时间，避免翻过第二页。
  let wheelTime = 0;
  let wheelSum = 0;
  let consumed = false;
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.shiftKey || event.defaultPrevented || !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? wrapper.clientHeight : 1;
    const delta = event.deltaY * unit;
    if (event.timeStamp - wheelTime > 150 || delta * wheelSum < 0) {
      consumed = false;
      wheelSum = 0;
    }
    wheelTime = event.timeStamp;
    wheelSum += delta;
    const to = destination(delta);
    if (!turning() && !consumed && to == null) {
      // 自由滚动的大幅输入先停在边界，保留键盘的最后一段和四季、碎片的开头。
      const y = wrapper.scrollTop;
      const proposed = (lenis?.targetScroll ?? y) + delta;
      const edge = delta > 0
        ? spans.find(({ top }) => top > y && proposed > top)?.top
        : upward.find(({ bottom }) => bottom < y && proposed < bottom)?.bottom;
      if (edge == null) return;
      event.preventDefault();
      if (lenis) lenis.scrollTo(edge, { programmatic: false, lerp: lenis.options.lerp });
      else wrapper.scrollTop = edge;
      return;
    }
    event.preventDefault();
    if (turning()) consumed = true;
    if (consumed || to == null || Math.abs(wheelSum) < 8) return;
    consumed = true;
    turn(to);
  };

  let touchStart = 0;
  let swiped = false;
  const onTouchStart = (event: TouchEvent) => {
    touchStart = event.touches[0].clientY;
    swiped = false;
  };
  const onTouchMove = (event: TouchEvent) => {
    if (!event.cancelable || event.touches.length !== 1) return;
    const delta = touchStart - event.touches[0].clientY;
    const to = destination(delta);
    if (to == null && !turning() && !swiped) return;
    event.preventDefault();
    if (swiped || turning() || to == null || Math.abs(delta) < 28) return;
    swiped = true;
    turn(to);
  };
  // 原生触摸惯性、键盘滚动从长章节落在两页之间时，收齐到最近的锚点。
  const settle = () => {
    if (lenis?.isScrolling === "smooth") return;
    const y = wrapper.scrollTop;
    const span = spans.find(({ top, bottom }) => y > top + 1 && y < bottom - 1);
    if (span) turn(y - span.top < span.bottom - y ? span.top : span.bottom);
  };
  const step = (delta: number) => {
    if (turning()) return true;
    const to = destination(delta);
    if (to == null) return false;
    turn(to);
    return true;
  };
  wrapper.addEventListener("wheel", onWheel, { capture: true, passive: false });
  wrapper.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  wrapper.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  wrapper.addEventListener("scrollend", settle);
  return {
    measure, step,
    destroy() {
      wrapper.removeEventListener("wheel", onWheel, true);
      wrapper.removeEventListener("touchstart", onTouchStart, true);
      wrapper.removeEventListener("touchmove", onTouchMove, true);
      wrapper.removeEventListener("scrollend", settle);
    },
  };
}
