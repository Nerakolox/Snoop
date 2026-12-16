import type { ReactNode } from "react";

interface Props {
  className: string;
  label: string;
  values: number[];
  cursor: number | null;
  onCursor: (index: number | null) => void;
  describe: (index: number) => string;
  children?: ReactNode;
}

/** 小趋势和单键时段图共用同一套指针、键盘及读屏交互。无光标时方向键从峰值开始。 */
export default function TimeBars({ className, label, values, cursor, onCursor, describe, children }: Props) {
  const max = Math.max(...values);
  const peak = values.indexOf(max);
  const index = cursor != null && cursor < values.length ? cursor : peak;
  const last = values.length - 1;
  return (
    <div className={className} role="slider" aria-label={label} tabIndex={0}
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={index} aria-valuetext={describe(index)}
      onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) onCursor(index); }}
      onBlur={() => onCursor(null)} onPointerLeave={() => onCursor(null)}
      onKeyDown={(e) => {
        switch (e.key) {
          case "Home": onCursor(0); break;
          case "End": onCursor(last); break;
          case "ArrowDown": case "ArrowLeft": onCursor(Math.max(0, index - 1)); break;
          case "ArrowUp": case "ArrowRight": onCursor(Math.min(last, index + 1)); break;
          default: return;
        }
        e.preventDefault();
      }}>
      {values.map((value, i) => (
        <span key={i} data-active={cursor === i} data-empty={!value} onPointerEnter={() => onCursor(i)}>
          <i style={{ transform: `scaleY(${Math.max(.07, max ? value / max : 0)})` }} />
        </span>
      ))}
      {children}
    </div>
  );
}
