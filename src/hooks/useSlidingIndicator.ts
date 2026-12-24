import { useLayoutEffect, useRef } from "react";

/**
 * 测量分段控件中当前选中项的位置与宽度，驱动 CSS `::before` 圆角滑块平滑滑动。
 * 首次挂载同步落位不产生从 0 滑入的闪烁，下一帧起开启过渡。
 */
export function useSlidingIndicator<T extends HTMLElement>(activeKey: string | number | boolean | null) {
  const ref = useRef<T>(null);
  const readyRef = useRef(false);

  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;

    const place = () => {
      const active = group.querySelector<HTMLElement>(
        '[aria-pressed="true"], [aria-selected="true"], [aria-current="page"]'
      );
      if (!active) {
        group.removeAttribute("data-indicator");
        return;
      }
      group.style.setProperty("--ind-x", `${active.offsetLeft}px`);
      group.style.setProperty("--ind-w", `${active.offsetWidth}px`);
      group.setAttribute("data-indicator", "true");
    };

    place();

    let rafId: number | null = null;
    if (!readyRef.current) {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        readyRef.current = true;
        group.setAttribute("data-indicator-ready", "true");
      });
    } else {
      group.setAttribute("data-indicator-ready", "true");
    }

    const ro = new ResizeObserver(place);
    ro.observe(group);
    const active = group.querySelector<HTMLElement>(
      '[aria-pressed="true"], [aria-selected="true"], [aria-current="page"]'
    );
    if (active) ro.observe(active);

    return () => {
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [activeKey]);

  return ref;
}
