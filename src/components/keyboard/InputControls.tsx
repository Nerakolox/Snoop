import { tr } from "../../i18n";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { Box, Check, ChevronDown, Keyboard, PanelsTopLeft } from "lucide-react";
import { getAllLayouts, saveLayoutId, type LayoutEntry } from "../../layouts";
import { parseKLE } from "../../kleParser";
import KLELayoutPreview from "../KLELayoutPreview";

function layoutTitle(layout: LayoutEntry) {
  if (layout.id === "104") return tr("全尺寸 104 键");
  if (layout.id === "87") return tr("TKL 87 键");
  return layout.name;
}

function LayoutPicker({ value }: { value: string }) {
  const choices = useMemo(() => getAllLayouts(), [value]);
  const selected = choices.find((l) => l.id === value);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const previews = useMemo(() => open ? choices.map((layout) => {
    try {
      return parseKLE(layout.data).keys;
    } catch {
      return [];
    }
  }) : [], [open, choices]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="kb-picker" ref={root}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          dismiss();
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        if (!open) return setOpen(true);
        const options = Array.from(menu.current!.querySelectorAll("button"));
        const index = options.indexOf(e.target as HTMLButtonElement);
        options[(index + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
      }}>
      <button type="button" ref={trigger} className="kb-picker-toggle"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}>
        <Keyboard size={16} /><span>{selected ? layoutTitle(selected) : tr("键盘配列")}</span><ChevronDown size={14} />
      </button>
      {open && (
        <div id={id} role="menu" aria-label={tr("键盘配列")} className="kb-layout-menu scroll-area" ref={menu}>
          {choices.map((layout, index) => (
            <button key={layout.id} type="button" role="menuitemradio" tabIndex={-1}
              aria-checked={layout.id === value}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                saveLayoutId(layout.id);
                window.dispatchEvent(new CustomEvent("kle-layout-change", { detail: layout.id }));
                dismiss();
              }}>
              <KLELayoutPreview keys={previews[index]} width={60} height={24} />
              <span>{layoutTitle(layout)}</span>
              {layout.id === value && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function InputControls({ layoutId, mode }: { layoutId: string; mode: "2d" | "3d" }) {
  return (
    <div className="kb-controls">
      <LayoutPicker value={layoutId} />
      <div className="kb-mode" data-mode={mode} role="group" aria-label={tr("键盘视图")}>
        {(["2d", "3d"] as const).map((value) => (
          <button type="button" key={value} aria-pressed={mode === value}
            onClick={() => {
              localStorage.setItem("kb_render_mode", value);
              window.dispatchEvent(new CustomEvent("kb-render-mode-change", { detail: value }));
            }}>
            {value === "2d" ? <PanelsTopLeft size={14} /> : <Box size={15} />}
            {value.toUpperCase()}
          </button>
        ))}
      </div>
    </div>
  );
}

export default memo(InputControls);
