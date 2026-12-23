// Windows 窗口先隐藏，WebView2 在宽限期结束后才变为不可见。
// 页面轮询和绘制应在任一层隐藏时暂停，等两层都可见后再恢复一次。
export function isWindowHidden(): boolean {
  return typeof document !== "undefined" &&
    (document.hidden || document.documentElement.dataset.windowHidden !== undefined);
}

export function onWindowVisibilityChange(listener: () => void) {
  let hidden = isWindowHidden();
  const sync = () => {
    const next = isWindowHidden();
    if (next === hidden) return;
    hidden = next;
    listener();
  };
  document.addEventListener("visibilitychange", sync);
  document.addEventListener("snoop-window-visibility", sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    document.removeEventListener("snoop-window-visibility", sync);
  };
}
