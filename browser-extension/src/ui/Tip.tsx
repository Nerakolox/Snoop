import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import '../ui-styles/controls.css';

interface Shown { node: HTMLElement; text: string; x?: number }

// 全页共用一个提示层，元素只写 data-tip：
//   data-cut      仅在文字被截断时提示
//   data-follow   立即出现并跟随指针（时间线色块）
export default function TipLayer() {
  const [tip, setTip] = useState<Shown>();
  const bubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let over: HTMLElement | null = null;
    let timer = 0;
    const hide = () => { clearTimeout(timer); over = null; setTip(undefined); };
    function show(node: HTMLElement, x?: number) {
      const text = node.dataset.tip;
      const label = node.querySelector<HTMLElement>('.web-truncate') ?? node;
      if (!text || !node.isConnected || ('cut' in node.dataset && label.scrollWidth <= label.clientWidth)) return;
      setTip({ node, text, x });
    }
    function onOver(e: PointerEvent) {
      if (e.pointerType === 'touch') return;
      const node = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null;
      if (node === over) return;
      hide();
      over = node;
      if (!node) return;
      if ('follow' in node.dataset) { if (!e.buttons) show(node, e.clientX); }
      else timer = window.setTimeout(() => show(node), 300);
    }
    function onMove(e: PointerEvent) {
      if (over && 'follow' in over.dataset && !e.buttons) show(over, e.clientX);
    }
    function onFocus(e: FocusEvent) {
      const node = e.target instanceof HTMLElement && e.target.matches(':focus-visible') ? e.target.closest<HTMLElement>('[data-tip]') : null;
      if (node) { hide(); over = node; show(node); }
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    const options = { capture: true, passive: true };
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, options);
    document.addEventListener('keydown', onKey, options);
    window.addEventListener('scroll', hide, options);
    window.addEventListener('resize', hide);
    document.documentElement.addEventListener('pointerleave', hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, options);
      document.removeEventListener('keydown', onKey, options);
      window.removeEventListener('scroll', hide, options);
      window.removeEventListener('resize', hide);
      document.documentElement.removeEventListener('pointerleave', hide);
    };
  }, []);
  // 默认在上方居中，放不下翻到下方，并收进视口。
  useLayoutEffect(() => {
    const node = bubble.current;
    if (!tip || !node) return;
    const rect = tip.node.getBoundingClientRect();
    const x = (tip.x ?? rect.left + rect.width / 2) - node.offsetWidth / 2;
    const above = rect.top - 8 - node.offsetHeight;
    node.style.left = `${Math.max(8, Math.min(document.documentElement.clientWidth - node.offsetWidth - 8, x))}px`;
    node.style.top = `${above < 8 ? rect.bottom + 8 : above}px`;
  }, [tip]);
  return tip ? createPortal(<div ref={bubble} className="tip" role="tooltip">{tip.text}</div>, document.body) : null;
}
