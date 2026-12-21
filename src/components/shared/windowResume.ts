const RESUME_KEY = "snoop.vite.resume";
const QUICK_SWITCH_MS = 250;
const DIM_OPACITY = 0.5;

/** 只过渡右侧内容，保留顶栏、侧栏和滚动位置。 */
export function installWindowResume(layer: HTMLElement) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let hiddenAt = document.hidden ? performance.now() : undefined;
  let resumedAt = -Infinity;
  let frame = 0;
  let animation: Animation | undefined;
  let reconnect: ((animate: boolean) => void) | undefined;
  let fallback: number | undefined;

  function cancel() {
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    animation?.cancel();
    animation = undefined;
  }

  function reveal() {
    if (document.hidden || reduced.matches) return;
    animation = layer.animate(
      [{ opacity: DIM_OPACITY, transform: "translateY(2px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 210, easing: "cubic-bezier(0.22, 0.61, 0.36, 1)" }
    );
  }

  function onVisibilityChange() {
    cancel();
    const now = performance.now();
    if (document.hidden) {
      hiddenAt = now;
      resumedAt = -Infinity;
      return;
    }
    const animate = hiddenAt !== undefined && now - hiddenAt >= QUICK_SWITCH_MS;
    hiddenAt = undefined;
    if (reconnect) {
      reconnect(animate);
      reconnect = undefined;
    } else if (animate) {
      resumedAt = now;
      frame = requestAnimationFrame(reveal);
    }
  }

  // Vite 断线后会重载。断线通知可能先于 visibilitychange，等窗口可见再
  // 淡出旧内容，重载后用一次性时间戳衔接淡入。正式版没有这条路径。
  async function onDisconnect() {
    const animate = document.hidden
      ? await new Promise<boolean>(resolve => { reconnect = resolve; })
      : performance.now() - resumedAt < 1000;
    if (!animate || document.hidden || reduced.matches || !layer.isConnected) return;
    cancel();
    sessionStorage.setItem(RESUME_KEY, String(Date.now()));
    animation = layer.animate(
      [{ opacity: 1 }, { opacity: DIM_OPACITY }],
      { duration: 90, easing: "ease-out", fill: "forwards" }
    );
    // 开发服务器未恢复时还原旧页面，避免停在半透明状态。
    fallback = window.setTimeout(() => {
      sessionStorage.removeItem(RESUME_KEY);
      cancel();
    }, 1500);
    await animation.finished.catch(() => {});
  }

  if (import.meta.hot) {
    import.meta.hot.on("vite:ws:disconnect", onDisconnect);
    const pending = sessionStorage.getItem(RESUME_KEY);
    if (pending) {
      frame = requestAnimationFrame(() => {
        sessionStorage.removeItem(RESUME_KEY);
        if (Date.now() - Number(pending) < 10_000) reveal();
      });
    }
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    cancel();
    reconnect?.(false);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    import.meta.hot?.off("vite:ws:disconnect", onDisconnect);
  };
}
