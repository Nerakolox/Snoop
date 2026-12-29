import { tr } from "../../i18n";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import AppIcon from "../AppIcon";
import type { WebsiteSourceOption } from "../../data/browserFusion";

function formatSourceLabel(
  source: WebsiteSourceOption,
  browserNames: Map<string, string>
): string {
  const shortId = source.sourceId.slice(0, 8);
  const base = source.label?.trim() || tr("浏览器来源 {0}", shortId);
  const browserName =
    (source.browserBundleId && browserNames.get(source.browserBundleId)) ||
    (source.family === "chrome"
      ? "Chrome"
      : source.family === "edge"
        ? "Edge"
        : null);
  if (browserName && !base.toLowerCase().includes(browserName.toLowerCase())) {
    return `${base} (${browserName})`;
  }
  return base;
}

interface SourcePickerProps {
  sources: WebsiteSourceOption[];
  value: string | null;
  browserNames: Map<string, string>;
  onChange: (next: string | null) => void;
}

export default memo(function SourcePicker({
  sources,
  value,
  browserNames,
  onChange,
}: SourcePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const selected = useMemo(
    () => (value ? sources.find((s) => s.sourceId === value) ?? null : null),
    [sources, value]
  );

  const selectedLabel = selected
    ? formatSourceLabel(selected, browserNames)
    : tr("全部来源");

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: globalThis.PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside);
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?.focus();
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [open]);

  const dismiss = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const selectValue = (next: string | null) => {
    onChange(next);
    dismiss();
  };

  return (
    <div
      className="ws-picker"
      ref={rootRef}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          dismiss();
          return;
        }
        if (
          e.key !== "ArrowDown" &&
          e.key !== "ArrowUp" &&
          e.key !== "Home" &&
          e.key !== "End"
        ) {
          return;
        }
        e.preventDefault();
        if (!open) {
          setOpen(true);
          return;
        }
        const options = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []
        );
        if (!options.length) return;
        const idx = options.indexOf(e.target as HTMLButtonElement);
        const nextIdx =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? options.length - 1
              : (idx + (e.key === "ArrowDown" ? 1 : -1) + options.length) %
                options.length;
        options[nextIdx]?.focus();
      }}
    >
      <button
        type="button"
        ref={triggerRef}
        className="ws-picker__toggle"
        data-filtered={value !== null || undefined}
        aria-label={tr("按来源筛选")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        {selected?.browserBundleId ? (
          <AppIcon
            bundleId={selected.browserBundleId}
            appName={
              browserNames.get(selected.browserBundleId) ?? selectedLabel
            }
            size={14}
          />
        ) : (
          <Globe size={14} className="ws-picker__globe" aria-hidden />
        )}
        <span className="ws-truncate">{selectedLabel}</span>
        <ChevronDown size={13} className="ws-picker__chevron" aria-hidden />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={tr("按来源筛选")}
          className="ws-picker__menu scroll-area"
          ref={menuRef}
        >
          <button
            type="button"
            role="menuitemradio"
            tabIndex={-1}
            aria-checked={value === null}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => selectValue(null)}
          >
            <Globe size={14} className="ws-picker__globe" aria-hidden />
            <span className="ws-truncate">{tr("全部来源")}</span>
            {value === null && (
              <Check size={14} className="ws-picker__check" aria-hidden />
            )}
          </button>

          {sources.map((src) => {
            const label = formatSourceLabel(src, browserNames);
            const checked = value === src.sourceId;
            return (
              <button
                key={src.sourceId}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={checked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectValue(src.sourceId)}
              >
                {src.browserBundleId ? (
                  <AppIcon
                    bundleId={src.browserBundleId}
                    appName={browserNames.get(src.browserBundleId) ?? label}
                    size={14}
                  />
                ) : (
                  <Globe size={14} className="ws-picker__globe" aria-hidden />
                )}
                <span className="ws-truncate">{label}</span>
                {checked && (
                  <Check size={14} className="ws-picker__check" aria-hidden />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
