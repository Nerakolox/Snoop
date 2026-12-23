import { useEffect, useLayoutEffect, useRef } from "react";
import { ArrowRight, Globe, X } from "lucide-react";
import { tr } from "../../i18n";
import type { ReleaseHighlight } from "./FeatureGuideProvider";

interface FeatureTipProps extends ReleaseHighlight {
  target: string;
  preview: boolean;
  onDismiss(): void;
}

// 不抢走当前控件的焦点，点击其他地方仍可继续操作。
export default function FeatureTip({ target, preview, title, body, action, onAction, onDismiss }: FeatureTipProps) {
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const panel = card.current!;
    const anchor = document.querySelector<HTMLElement>(target);
    const position = () => {
      const rect = anchor?.getBoundingClientRect();
      const room = window.innerWidth - panel.offsetWidth;
      const bottom = window.innerHeight - panel.offsetHeight;
      const beside = rect && rect.width && rect.height && rect.right + 32 <= room;
      const top = beside ? Math.min(Math.max(rect.top - 10, 16), bottom - 16) : bottom / 2;
      panel.style.left = `${beside ? rect.right + 16 : room / 2}px`;
      panel.style.top = `${top}px`;
      panel.toggleAttribute("data-anchored", !!beside);
      if (beside) panel.style.setProperty("--tip-offset", `${rect.top + rect.height / 2 - top}px`);
    };
    position();
    anchor?.setAttribute("data-feature-target", "");
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    if (anchor) observer.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      anchor?.removeAttribute("data-feature-target");
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [target]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!card.current?.contains(event.target as Node)) onDismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [onDismiss]);

  return (
    <aside ref={card} className="onboarding-card feature-tip" aria-labelledby="feature-tip-title"
      data-motion={localStorage.getItem("page_transition_enabled") !== "false"}>
      <header>
        <Globe size={16} aria-hidden />
        <span>{preview ? tr("弹窗预览") : tr("新功能")}</span>
        <button type="button" className="feature-tip-close" aria-label={tr("关闭")} onClick={onDismiss}>
          <X size={16} aria-hidden />
        </button>
      </header>
      <div role="status">
        <h2 id="feature-tip-title">{title}</h2>
        <p>{body}</p>
      </div>
      <button type="button" className="feature-tip-action" onClick={onAction}>
        {action}<ArrowRight size={15} aria-hidden />
      </button>
    </aside>
  );
}
