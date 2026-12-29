import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const preference = matchMedia('(prefers-reduced-motion: reduce)');
export const reduceMotion = () => preference.matches;

// Measure only on selection or resize. CSS retargets a running slide from its current position.
export function useIndicator<T extends HTMLElement>(selection: string | boolean) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    const active = group?.querySelector<HTMLElement>('[aria-current="page"], [aria-pressed="true"]');
    // 没有选中项（自选范围）时收起滑块。
    if (!group || !active) { group?.removeAttribute('data-pill'); return; }
    const place = () => {
      const { offsetLeft, offsetWidth } = active;
      group.style.setProperty('--pill-x', `${offsetLeft}px`);
      group.style.setProperty('--pill-width', `${offsetWidth}px`);
    };
    place();
    group.toggleAttribute('data-pill', true);
    const resize = new ResizeObserver(place);
    resize.observe(group);
    resize.observe(active);
    return () => resize.disconnect();
  }, [selection]);
  return ref;
}

// Keep at most one outgoing face, never a second interactive control or live announcement.
// The live face has the final dimensions from frame one; timers, polls and hovers don't replay it.
export function Swap({ value, children, className, reverse = false }: {
  value: string; children: ReactNode; className: string; reverse?: boolean;
}) {
  const last = useRef({ value, children });
  const [leaving, setLeaving] = useState<typeof last.current>();
  useLayoutEffect(() => {
    if (value !== last.current.value) setLeaving(reduceMotion() ? undefined : last.current);
    last.current = { value, children };
  });
  useLayoutEffect(() => {
    if (!leaving) return;
    // Also release the outgoing face when the OS disables animation mid-transition.
    const release = () => setLeaving(undefined);
    preference.addEventListener('change', release);
    return () => preference.removeEventListener('change', release);
  }, [leaving]);
  return <div className={`motion-swap ${className}`} data-moving={!!leaving} data-reverse={reverse}>
    {leaving && <div key={`out:${leaving.value}`} className="motion-out" aria-hidden inert>{leaving.children}</div>}
    <div key={`in:${value}`} className="motion-in"
      onAnimationEnd={event => { if (event.target === event.currentTarget) setLeaving(undefined); }}>{children}</div>
  </div>;
}
