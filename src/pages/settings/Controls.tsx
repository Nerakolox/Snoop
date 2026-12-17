import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import LocaleText from "../../components/shared/LocaleText";

export function Row({ title, description, icon: Icon, children }: {
  title: string;
  description?: ReactNode;
  icon?: LucideIcon;
  children?: ReactNode;
}) {
  return (
    <div className="pref-row">
      {Icon && <Icon size={18} aria-hidden />}
      <div className="pref-copy">
        <h3><LocaleText>{title}</LocaleText></h3>
        {description && <p>{typeof description === "string" ? <LocaleText>{description}</LocaleText> : description}</p>}
      </div>
      {children}
    </div>
  );
}

export function Switch({ label, checked, onChange, disabled }: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={checked}
      className="pref-switch" aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
      onClick={() => { if (!disabled) onChange(!checked); }}>
      <span />
    </button>
  );
}

// 方向键同时切换焦点和选项。只在独立的选项组内使用。
export function moveSelection(event: KeyboardEvent<HTMLElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled:not([aria-disabled="true"])'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
  if (index < 0 || next === undefined) return;
  event.preventDefault();
  const button = buttons[(next + buttons.length) % buttons.length];
  button.focus();
  button.click();
}

export function Choices<T extends string>({ label, options, value, onChange, disabled }: {
  label: string;
  options: { id: T; label: string; icon?: LucideIcon }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="pref-segments" role="radiogroup" aria-label={label} onKeyDown={moveSelection}
      style={{ "--options": options.length } as CSSProperties}>
      <i aria-hidden style={{ transform: `translateX(${options.findIndex(o => o.id === value) * 100}%)` }} />
      {options.map(({ id, icon: Icon, label }) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} aria-disabled={disabled}
          tabIndex={value === id && !disabled ? 0 : -1} onClick={() => { if (!disabled && value !== id) onChange(id); }}>
          {Icon && <Icon size={15} />}<LocaleText>{label}</LocaleText>
        </button>
      ))}
    </div>
  );
}
