import type { CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";

type Option<T> = { value: T; label: string; icon?: LucideIcon };

export default function DevSwitch<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const index = options.findIndex(option => option.value === value);
  return (
    <div className="dev-switch" role="group" aria-label={label}
      style={{ "--options": options.length } as CSSProperties}>
      <i aria-hidden style={{ transform: `translateX(${index * 100}%)` }} />
      {options.map(({ value: id, label, icon: Icon }) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
          {Icon && <Icon size={15} aria-hidden />}{label}
        </button>
      ))}
    </div>
  );
}
