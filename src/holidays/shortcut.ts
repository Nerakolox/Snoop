import { isWindowHidden } from "../utils/windowVisibility";
import { holidayCodes, type Holiday } from "./calendar";

// 点进当前页后，焦点常留在已选中的导航或时间粒度上。其他控件保留各自的键盘操作。
function ownsKey(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  if (target.closest('.sn-ill, .sidebar-item[aria-current="page"], .topbar__kind-btn[aria-pressed="true"]')) return false;
  return !!target.closest('input, textarea, select, [contenteditable], button, a[href], summary, [role="textbox"], [role="button"], [tabindex="0"]');
}

export function listenForHolidayKey(holiday: Holiday, button: HTMLButtonElement) {
  const code = holidayCodes[holiday];
  const key = code === "Space" ? " " : code;
  function onKeyDown(event: KeyboardEvent) {
    if (event.code !== code && event.key !== key) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || ownsKey(event.target)) return;
    if (isWindowHidden() || button.closest('[hidden], [inert], [aria-hidden="true"]') ||
        document.querySelector('dialog[open], [aria-modal="true"], [role="dialog"], [role="menu"], .topbar [aria-expanded="true"]')) return;

    const rect = button.getBoundingClientRect();
    if (!rect.height) return;
    // 预览页的三张卡可能分行或在首屏下方。概览已滚过卡片时，保留原生翻页。
    const preview = button.closest(".dev-holiday-preview");
    if (!preview && (rect.bottom <= 0 || rect.top >= window.innerHeight)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (preview) {
      button.closest(".ov-holiday")?.scrollIntoView({ block: "nearest" });
      // 切换预览时，别让键盘焦点框停在上一次点击的键帽上。
      if (document.activeElement?.matches(".sn-ill")) button.focus({ preventScroll: true });
    }
    button.click();
  }
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
