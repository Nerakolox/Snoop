// 共享归类菜单。排行和列表从行侧展开，右键从指针处展开，避免盖住操作对象。
import { tr } from "../../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight, Bot, Check, CodeXml, Compass, Download, FileText, Folder, FolderCog,
  Headphones, Layers, Loader2, MessagesSquare, Monitor, MonitorCog, Palette,
  RotateCcw, Search, Shapes, X, type LucideIcon,
} from "lucide-react";
import type { AppCategoryRow } from "../../ai/types";
import type { CategoryRow } from "../../categories/types";
import { fillOf, categoryById, labelOf } from "../../categories/store";
import { ID_UNCATEGORIZED } from "../../categories/constants";
import AppIcon from "../AppIcon";

const icons: Record<string, LucideIcon> = {
  development: CodeXml, communication: MessagesSquare, browsing: Compass, entertainment: Headphones,
  design: Palette, document: FileText, system: MonitorCog, remote: Monitor, download: Download,
  ai_assistant: Bot, other: Shapes,
};
const sources: Record<string, string> = { get manual() { return tr("手动指定"); }, get builtin() { return tr("内置规则"); }, get ai() { return tr("AI 分类"); } };
type Item = Pick<AppCategoryRow, "app_id" | "app_name" | "category" | "source">;
type Edge = "first" | "last" | "current";

interface Props {
  id?: string;
  anchor: HTMLElement;
  point?: { x: number; y: number };
  items: Item[];
  categories: CategoryRow[];
  initialFocus?: Edge;
  loading?: boolean;
  busy?: boolean;
  error?: string;
  onChoose: (id: string | null) => void;
  onClose: (restore: boolean) => void;
  onManage?: () => void;
}

function buttons(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'));
}

export default function CategoryMenu({
  id, anchor, point, items, categories, initialFocus, loading, busy, error, onChoose, onClose, onManage,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const search = useRef<HTMLInputElement>(null);
  const visible = categories.filter(c => c.name.toLowerCase().includes(filter));
  const first = items[0];
  const many = items.length > 1;
  const current = items.every(a => a.category === first.category) ? first.category : undefined;
  const category = current && categoryById(current);
  const summary = current === undefined ? tr("多个分类") : category
    ? labelOf(category.id) + (category.is_archived ? tr("（已归档）") : "")
    : labelOf(ID_UNCATEGORIZED);
  const source = !many && first.source && sources[first.source];
  const name = many ? tr("已选 {0} 个应用", items.length) : first.app_name;

  useLayoutEffect(() => {
    const el = root.current!;
    // 搜索结果变少时固定搜索框的位置，避免列表收起后输入框跳到窗口底部。
    let maxTop = Infinity;
    function place() {
      const r = anchor.getBoundingClientRect();
      const margin = 12, gap = point ? 4 : 9;
      const w = el.offsetWidth, h = el.offsetHeight;
      const right = (point?.x ?? r.right) + gap;
      const left = (point?.x ?? r.left) - gap - w;
      const x = right + w <= innerWidth - margin ? right : left;
      const y = (point?.y ?? (r.top + r.height / 2)) - (point ? 8 : 35);
      const top = Math.max(margin, Math.min(y, innerHeight - h - margin, maxTop));
      if (search.current) maxTop = top;
      el.style.left = Math.max(margin, Math.min(x, innerWidth - w - margin)) + "px";
      el.style.top = top + "px";
      el.style.transformOrigin = `${x === right ? "left" : "right"} ${Math.min(h, y - top + 35)}px`;
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, point]);

  useLayoutEffect(() => {
    const el = root.current!;
    const options = buttons(el);
    const target = initialFocus === "last" ? options[options.length - 1] :
      initialFocus === "first" ? options[0] : options.find(b => b.getAttribute("aria-current") === "true");
    const focus = initialFocus ? target ?? options[0] : search.current;
    (focus ?? el).focus({ preventScroll: true });
    focus?.scrollIntoView({ block: "nearest" });
  }, [initialFocus]);

  useEffect(() => {
    function outside(e: Event) {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !anchor.contains(t)) onClose(false);
    }
    function scroll(e: Event) {
      if (!root.current?.contains(e.target as Node)) onClose(false);
    }
    const resize = () => onClose(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", resize);
    };
  }, [anchor, onClose]);

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return;
    const key = e.key;
    if (search.current && (e.ctrlKey || e.metaKey) && key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      search.current.focus();
      search.current.select();
      return;
    }
    if (key === "Escape" || key === "Tab") {
      e.stopPropagation();
      if (key === "Escape" && query) {
        setQuery("");
        search.current?.focus();
      } else onClose(true);
      return;
    }
    const options = buttons(e.currentTarget);
    const inSearch = e.target === search.current;
    if (inSearch && key === "Enter") {
      e.preventDefault();
      if (visible.length) options[0]?.click();
      return;
    }
    if (inSearch && !["ArrowDown", "ArrowUp"].includes(key)) return;
    const delta: Record<string, number> = { ArrowUp: -2, ArrowDown: 2, ArrowLeft: -1, ArrowRight: 1 };
    if (!(key in delta) && key !== "Home" && key !== "End") {
      if (search.current && key.length === 1 && key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
        search.current.focus();
      }
      return;
    }
    e.preventDefault();
    const i = options.indexOf(e.target as HTMLButtonElement);
    const last = options.length - 1;
    if (key === "ArrowUp" && i >= 0 && i < 2 && search.current) return search.current.focus();
    const next = key === "Home" ? 0 : key === "End" ? last :
      i < 0 ? (delta[key] > 0 ? 0 : last) : (i + delta[key] + options.length) % options.length;
    options[next]?.focus();
  }

  return createPortal(
    <div id={id} className="cat-pick-menu" ref={root} tabIndex={-1} onKeyDown={keys}
      role="dialog" aria-label={many ? tr("批量归类") : tr("修改 {0} 的分类", name)} aria-busy={busy || loading}>
      <div className="cat-pick-head">
        <span className="cat-pick-avatar" aria-hidden>
          {many ? <Layers size={21} /> : <AppIcon bundleId={first.app_id} appName={name} size={32} />}
        </span>
        <div className="cat-pick-title">
          <strong title={name}>{name}</strong>
          <div className="cat-pick-cur" aria-live="polite">
            {busy ? <><Loader2 className="is-spin" size={13} />{tr("正在保存…")}</> : loading ? tr("正在读取分类…") :
              error && !category && !many ? tr("当前归属未知") :
              <><i style={{ background: fillOf(current ?? ID_UNCATEGORIZED) }} />
                <span title={summary}>{summary}</span>{source && <small>{source}</small>}</>}
          </div>
        </div>
        <button className="cat-pick-close" aria-label={tr("关闭分类菜单")} tabIndex={-1} onClick={() => onClose(true)}>
          <X size={16} />
        </button>
      </div>
      {error && <div className="cat-pick-error" role="alert">{error}</div>}
      {categories.length > 12 && (
        <label className="cat-pick-search">
          <Search size={14} />
          <input ref={search} aria-label={tr("搜索分类")} placeholder={tr("搜索分类")} spellCheck={false}
            value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      )}
      <div className="cat-pick-list scroll-area" role="menu" aria-label={tr("归入分类")}>
        {!visible.length && <div className="cat-pick-empty">{filter ? tr("没有匹配的分类") : tr("暂无可用分类")}</div>}
        {visible.map(c => {
          const Icon = icons[c.id] ?? Folder;
          const selected = !loading && current === c.id;
          return (
            <button key={c.id} type="button" role="menuitem" tabIndex={-1}
              className="cat-pick-item" title={c.name} aria-current={selected} disabled={busy}
              data-custom={!!c.custom_color}
              style={{ "--pick": fillOf(c.id) } as CSSProperties}
              onClick={() => selected ? onClose(true) : onChoose(c.id)}>
              <i><Icon size={17} /></i>
              <span>{c.name}</span>
              {selected && <Check size={15} strokeWidth={2.5} />}
            </button>
          );
        })}
        {!filter && (onManage ?
          <button type="button" className="cat-pick-item cat-pick-action" role="menuitem" tabIndex={-1}
            disabled={busy} onClick={onManage}>
            <i><FolderCog size={17} /></i><span>{tr("管理分类")}</span><ArrowUpRight size={14} />
          </button> :
          <button type="button" className="cat-pick-item cat-pick-action" role="menuitem" tabIndex={-1}
            disabled={busy || items.every(a => !a.category)} onClick={() => onChoose(null)}>
            <i><RotateCcw size={16} /></i><span>{tr("重置为自动")}</span>
          </button>)}
      </div>
    </div>, document.body,
  );
}
