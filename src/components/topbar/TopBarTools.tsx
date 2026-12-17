import { tr } from "../../i18n";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { MoreHorizontal, X } from "lucide-react";
import { inputKeyLabel } from "../../keyboardLayout";
import { useContextState, useContextActions } from "../../store/context";
import { useTopBarToolItems, type TopBarToolItem } from "./TopBarToolsContext";

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function ContextChip({ label, clearLabel, onClear }: {
  label: string;
  clearLabel: string;
  onClear: () => void;
}) {
  return (
    <span className="topbar__chip topbar__chip--context is-filtered">
      <span className="topbar__label">{label}</span>
      <button
        type="button"
        className="topbar__chip-clear"
        data-tauri-drag-region="false"
        aria-label={clearLabel}
        onClick={onClear}
      >
        <X size={12} />
      </button>
    </span>
  );
}

export default function TopBarTools({ placement = "leading" }: { placement?: "leading" | "trailing" }) {
  return placement === "trailing" ? <TrailingTools /> : <LeadingTools />;
}

function LeadingTools() {
  const { page, focusHour, selectedKey } = useContextState();
  const actions = useContextActions();
  // 保持工具列表的引用稳定，避免每次测量后重新订阅 ResizeObserver。
  const rawItems = useTopBarToolItems();
  const pageItems = useMemo(
    () => rawItems.filter((it) => (it.placement ?? "leading") === "leading"),
    [rawItems],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const focusOnOpen = useRef<"first" | "last" | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());

  // 内建上下文芯片：由这里直接从 store 读，页面不用管（见 S2 文档 4.2）
  const builtins: TopBarToolItem[] = useMemo(() => {
    const list: TopBarToolItem[] = [];
    if (page === "timeline" && focusHour !== null) {
      list.push({
        key: "__builtin-focus-hour",
        priority: "high",
        node: (
          <ContextChip
            label={tr("定位 · {0}", formatHour(focusHour))}
            clearLabel={tr("清除定位")}
            onClear={() => actions.setFocusHour(null)}
          />
        ),
      });
    }
    if (page === "input" && selectedKey !== null) {
      list.push({
        key: "__builtin-selected-key",
        priority: "high",
        node: (
          <ContextChip
            label={tr("单键 · {0}", inputKeyLabel(selectedKey))}
            clearLabel={tr("清除单键筛选")}
            onClear={() => actions.setSelectedKey(null)}
          />
        ),
      });
    }
    return list;
  }, [page, focusHour, selectedKey, actions]);

  const allItems = useMemo(() => [...builtins, ...pageItems], [builtins, pageItems]);
  const visibleItems = allItems.filter((it) => visibleKeys.has(it.key));
  const overflowItems = allItems.filter((it) => !visibleKeys.has(it.key));

  useLayoutEffect(() => {
    const containerEl = containerRef.current;
    const measureEl = measureRef.current;
    if (!containerEl || !measureEl) return;

    function recompute() {
      if (!containerEl || !measureEl) return;
      const spacerEl = containerEl.nextElementSibling as HTMLElement | null;
      const spacerWidth = spacerEl?.getBoundingClientRect().width ?? 0;
      const containerWidth = containerEl.getBoundingClientRect().width;
      const available = containerWidth + spacerWidth;

      // 使用实际工具行的间距与更多按钮宽度，避免窗口变窄时裁掉最后一项。
      const styles = getComputedStyle(measureEl);
      const gap = parseFloat(styles.columnGap) || 0;
      const moreWidth = parseFloat(styles.getPropertyValue("--topbar-more-size"));

      const widths = new Map<string, number>();
      measureEl.querySelectorAll<HTMLElement>("[data-key]").forEach((el) => {
        widths.set(el.dataset.key as string, el.getBoundingClientRect().width);
      });

      // 排序键 = priority（high 在前）+ 原注册顺序（tiebreak）
      const ordered = allItems.map((it, i) => ({ ...it, i })).sort((a, b) => {
        const pa = a.priority === "high" ? 0 : 1;
        const pb = b.priority === "high" ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return a.i - b.i;
      });

      function pack(budget: number): Set<string> {
        const keys = new Set<string>();
        let used = 0;
        for (const it of ordered) {
          const w = widths.get(it.key) ?? 0;
          const addition = (keys.size > 0 ? gap : 0) + w;
          if (used + addition > budget) break;
          used += addition;
          keys.add(it.key);
        }
        return keys;
      }

      let visible = pack(available);
      if (visible.size < allItems.length) {
        visible = pack(available - moreWidth - gap);
      }

      setVisibleKeys((prev) =>
        prev.size === visible.size && [...visible].every((key) => prev.has(key)) ? prev : visible
      );
    }

    recompute();

    const ro = new ResizeObserver(recompute);
    ro.observe(containerEl);
    ro.observe(measureEl);
    const spacerEl = containerEl.nextElementSibling as HTMLElement | null;
    if (spacerEl) ro.observe(spacerEl);

    return () => ro.disconnect();
  }, [allItems]);

  useLayoutEffect(() => {
    if (overflowItems.length === 0) setMenuOpen(false);
  }, [overflowItems.length]);

  useLayoutEffect(() => setMenuOpen(false), [page]);

  function focusTool(direction: "first" | "last" | "next" | "previous") {
    const buttons = menuRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled");
    if (!buttons?.length) return;
    const index = Array.from(buttons).findIndex((btn) => btn === document.activeElement);
    const last = buttons.length - 1;
    if (direction === "first") buttons[0].focus();
    if (direction === "last") buttons[last].focus();
    if (direction === "next") buttons[index === last ? 0 : index + 1].focus();
    if (direction === "previous") buttons[index <= 0 ? last : index - 1].focus();
  }

  function moveFocus(event: ReactKeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const down = event.key === "ArrowDown";
    if (menuOpen) {
      focusTool(down ? "next" : "previous");
    } else {
      focusOnOpen.current = down ? "first" : "last";
      setMenuOpen(true);
    }
  }

  function dismissMenu() {
    setMenuOpen(false);
    moreBtnRef.current?.focus();
  }

  useLayoutEffect(() => {
    if (!menuOpen) return;
    if (focusOnOpen.current) {
      focusTool(focusOnOpen.current);
      focusOnOpen.current = null;
    }
    function onOutside(e: Event) {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (moreBtnRef.current?.contains(target)) return;
      setMenuOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") dismissMenu();
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("focusin", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("focusin", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  if (allItems.length === 0) {
    return <div className="topbar__tools" ref={containerRef} />;
  }

  return (
    <div className="topbar__tools" ref={containerRef}>
      {/* 裁剪只作用于这一行，菜单是它的外部兄弟，不会被 overflow:hidden 一起裁掉 */}
      <div className="topbar__tools-row">
        <div className="topbar__tools-measure" aria-hidden inert ref={measureRef}>
          {allItems.map((it) => (
            <div className="topbar__tools-item" key={it.key} data-key={it.key}>
              {it.node}
            </div>
          ))}
        </div>

        {visibleItems.map((it) => (
          <div className="topbar__tools-item" key={it.key}>
            {it.node}
          </div>
        ))}

        {overflowItems.length > 0 && (
          <button
            ref={moreBtnRef}
            type="button"
            className="topbar__tools-more"
            data-tauri-drag-region="false"
            aria-label={tr("更多工具")}
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            onKeyDown={moveFocus}
            onClick={(e) => {
              focusOnOpen.current = !menuOpen && e.detail === 0 ? "first" : null;
              setMenuOpen(!menuOpen);
            }}
          >
            <MoreHorizontal size={16} />
          </button>
        )}
      </div>

      {menuOpen && overflowItems.length > 0 && (
        <div
          id={menuId}
          className="topbar__tools-menu"
          role="group"
          aria-label={tr("更多工具")}
          data-tauri-drag-region="false"
          ref={menuRef}
          onKeyDown={moveFocus}
          onClick={(e) => {
            if ((e.target as Element).closest("button")) dismissMenu();
          }}
        >
          {overflowItems.map((it) => (
            <div className="topbar__tools-menu-row" key={it.key}>
              {it.node}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 顶栏右侧（spacer 之后、全局返回按钮之前）的工具槽。
 *
 * 用于设置二级页把「视图切换」这类操作放到右侧：数量少、永不溢出，故不做
 * 测量/「⋯」折叠，直接一行排开——leading 槽已有完整的溢出收纳逻辑，这里不必重复。
 */
function TrailingTools() {
  const items = useTopBarToolItems().filter((it) => (it.placement ?? "leading") === "trailing");
  if (items.length === 0) return <div className="topbar__tools" />;
  return (
    <div className="topbar__tools topbar__tools--trailing">
      {items.map((it) => (
        <div className="topbar__tools-item" key={it.key}>
          {it.node}
        </div>
      ))}
    </div>
  );
}
