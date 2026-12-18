import type { LayoutKey } from "../../keyboardLayout";

// 只响应当前 WebView 的前台事件。短敲至少显示一瞬，长按则一直保持到松开。
const TAP_MS = 90;

function canRespond(event: Event) {
  return !document.hidden && document.hasFocus() &&
    !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="dialog"], dialog')) &&
    !document.querySelector('dialog[open], [aria-modal="true"]');
}

function presses<T>(paint: (key: T, down: boolean) => void) {
  const held = new Map<T, { since: number; timer?: number }>();
  function down(key: T) {
    const prev = held.get(key);
    window.clearTimeout(prev?.timer);
    held.set(key, { since: performance.now() });
    if (!prev) paint(key, true);
  }
  function release(key: T) {
    held.delete(key);
    paint(key, false);
  }
  function up(key: T) {
    const press = held.get(key);
    if (!press || press.timer !== undefined) return;
    const remaining = TAP_MS - (performance.now() - press.since);
    if (remaining > 0) press.timer = window.setTimeout(() => release(key), remaining);
    else release(key);
  }
  function reset() {
    for (const [key, press] of held) {
      window.clearTimeout(press.timer);
      release(key);
    }
  }
  return { down, up, reset, held };
}

export function listenForKeys(root: HTMLElement, keys: LayoutKey[], paint: (code: string, down: boolean) => void) {
  const mapped = new Set(keys.map(key => key.code));
  const keysDown = presses<string>((code, down) => {
    paint(code, down);
    root.toggleAttribute("data-typing", keysDown.held.size > 0);
  });
  const onDown = (e: KeyboardEvent) => {
    if (e.repeat || e.isComposing || !mapped.has(e.code) || !canRespond(e)) return;
    keysDown.down(e.code);
    // macOS 的大写锁定可能直到下一次切换才收到 keyup。
    if (e.code === "CapsLock") keysDown.up(e.code);
  };
  const onUp = (e: KeyboardEvent) => {
    keysDown.up(e.code);
    // macOS 可能吞掉 ⌘ 组合中普通键的 keyup，放开 ⌘ 时一并复位。
    if (e.code.startsWith("Meta") && !e.metaKey) {
      for (const code of keysDown.held.keys()) {
        if (!/^(Shift|Control|Alt)/.test(code)) keysDown.up(code);
      }
    }
  };
  const controller = new AbortController();
  const { signal } = controller;
  window.addEventListener("keydown", onDown, { signal });
  window.addEventListener("keyup", onUp, { signal, capture: true });
  window.addEventListener("blur", keysDown.reset, { signal });
  document.addEventListener("visibilitychange", keysDown.reset, { signal });
  return () => { controller.abort(); keysDown.reset(); };
}

export function listenForMouse(root: SVGSVGElement) {
  const buttons = presses<number>((button, down) => {
    root.querySelector(`[data-button="${button}"]`)?.toggleAttribute("data-down", down);
  });
  let wheelTimer: number | undefined;
  const stopWheel = () => root.removeAttribute("data-roll");
  const reset = () => {
    buttons.reset();
    window.clearTimeout(wheelTimer);
    stopWheel();
  };
  const controller = new AbortController();
  const { signal } = controller;
  window.addEventListener("mousedown", e => {
    if (e.button >= 0 && e.button <= 4 && canRespond(e)) buttons.down(e.button);
  }, { signal, capture: true });
  window.addEventListener("mouseup", e => buttons.up(e.button), { signal, capture: true });
  // 拖动原生窗口时 WebView 可能收不到 mouseup。
  window.addEventListener("mousemove", e => {
    if (!e.buttons && buttons.held.size) {
      for (const button of buttons.held.keys()) buttons.up(button);
    }
  }, { signal });
  window.addEventListener("wheel", e => {
    if (!e.deltaY || !canRespond(e)) return;
    root.dataset.roll = e.deltaY > 0 ? "down" : "up";
    window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(stopWheel, 150);
  }, { signal, passive: true, capture: true });
  window.addEventListener("blur", reset, { signal });
  window.addEventListener("pointercancel", reset, { signal });
  document.addEventListener("visibilitychange", reset, { signal });
  return () => { controller.abort(); reset(); };
}
