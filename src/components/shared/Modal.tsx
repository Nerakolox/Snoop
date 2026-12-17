import { tr } from "../../i18n";
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";

/** 启动提示等正在操作的弹窗退场再出现，避免抢走输入焦点。 */
export function scheduleModal(delay: number, open: () => void) {
  function tryOpen() {
    if (document.querySelector('dialog[open], [aria-modal="true"]')) {
      timer = window.setTimeout(tryOpen, 400);
    } else {
      open();
    }
  }
  let timer = window.setTimeout(tryOpen, delay);
  return () => window.clearTimeout(timer);
}

interface ModalProps {
  className: string;
  titleId: string;
  descriptionId?: string;
  busy?: boolean;
  onDismiss: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
  children: (dismiss: () => void) => ReactNode;
}

// 原生 dialog 会允许 Tab 进入浏览器工具栏。桌面窗口没有工具栏，直接在两端循环。
function cycleFocus(e: KeyboardEvent<HTMLDialogElement>) {
  const stops = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
    "button, input, select, textarea, a[href], [tabindex]",
  )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled, [inert] *") && el.getClientRects().length);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || document.activeElement === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
}

/** 原生顶层负责焦点隔离、还原和遮罩，保留页面内的主题变量。 */
export default function Modal({
  className, titleId, descriptionId, busy, onDismiss, onKeyDown, children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    return () => el.close();
  }, []);

  function dismiss() {
    const el = ref.current;
    if (!el || busy || el.dataset.closing) return;
    el.dataset.closing = "true";
    const exit = el.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === "modal-exit");
    if (!exit) return onDismiss();
    // 减少动态效果在退场中途开启时，动画会被取消，也需要完成关闭。
    const finish = () => { if (el.open) onDismiss(); };
    void exit.finished.then(finish, finish);
  }

  return (
    <dialog ref={ref} className={`modal ${className}`} aria-modal="true"
      aria-labelledby={titleId} aria-describedby={descriptionId} aria-busy={busy}
      data-motion={localStorage.getItem("page_transition_enabled") !== "false"}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.currentTarget.dataset.closing) e.preventDefault();
        else if (e.key === "Tab" && !e.defaultPrevented) cycleFocus(e);
        else if (!e.nativeEvent.isComposing) onKeyDown?.(e);
      }}
      onCancel={e => { e.preventDefault(); dismiss(); }}
      onPointerDown={e => { pressedOutside.current = e.target === e.currentTarget; }}
      onClick={e => {
        e.stopPropagation();
        if (pressedOutside.current && e.target === e.currentTarget) dismiss();
        pressedOutside.current = false;
      }}>
      <div className="modal-panel">{children(dismiss)}</div>
    </dialog>
  );
}

export function ModalClose({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="modal-close" aria-label={tr("关闭")} disabled={disabled} onClick={onClick}>
      <X size={17} />
    </button>
  );
}
