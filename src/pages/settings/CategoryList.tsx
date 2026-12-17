import { tr } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import {
  Archive, ArchiveRestore, Check, ChevronDown, GripVertical,
  Layers, ListFilter, Pencil, RotateCcw, SearchX, Trash2,
} from "lucide-react";
import { categoryColor } from "../../categories/color";
import { ID_OTHER, ID_UNCATEGORIZED } from "../../categories/constants";
import { fillOf } from "../../categories/store";
import type { CategoryRow } from "../../categories/types";
import AppIcon from "../../components/AppIcon";
import CategoryPicker from "../../components/shared/CategoryPicker";
import Pagination from "../../components/shared/Pagination";
import Tooltip from "../../components/shared/Tooltip";
import type { CategoryViewProps } from "./Categories";

const sources: Record<string, string> = {
  get all() { return tr("全部来源"); }, get manual() { return tr("手动指定"); }, ai: "AI", get builtin() { return tr("内置规则"); }, get none() { return tr("未分类"); }, get review() { return tr("AI 待确认"); },
};
const pageSize = 30;
const modifiers = [restrictToVerticalAxis, restrictToParentElement];

function dot(cat: CategoryRow) {
  return cat.is_archived ? categoryColor(cat.hue, cat.custom_color, cat.id) : fillOf(cat.id);
}

function DirectoryItem({ cat, selected, onClick }: { cat: CategoryRow; selected: boolean; onClick: () => void }) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: cat.id, disabled: cat.is_archived,
  });
  return (
    <div ref={setNodeRef} className="cat-directory-row" data-dragging={isDragging}
      style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}>
      <button aria-pressed={selected} className="cat-directory-option" onClick={onClick} title={cat.name}>
        <i className="cab-dot" style={{ background: dot(cat) }} />
        <span>{cat.name}</span><small>{cat.app_count}</small>
      </button>
      {!cat.is_archived && <button ref={setActivatorNodeRef} className="cat-grip" {...attributes} {...listeners}
        aria-label={tr("拖动排序，{0}", cat.name)} title={tr("拖动排序，或按空格后用方向键移动")}><GripVertical size={14} /></button>}
    </div>
  );
}

export default function CategoryList({
  apps, order, q, filter, setFilter, source, setSource, clearSearch, atLimit,
  onReorder, onAssign, onResetApps, onEdit, onArchive, onRestore, onDelete,
}: CategoryViewProps & {
  filter: string;
  setFilter: (id: string) => void;
  source: string;
  setSource: (id: string) => void;
  clearSearch: () => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const active = order.filter(c => !c.is_archived);
  const archived = order.filter(c => c.is_archived);
  const byId = useMemo(() => new Map(order.map(c => [c.id, c])), [order]);
  const current = byId.get(filter);
  const inArchive = filter === "archived" || !!current?.is_archived;
  const directory = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const results = useMemo(() => {
    const keyword = q.trim().toLowerCase();
    return apps.filter(a => {
      if (keyword && !a.app_name.toLowerCase().includes(keyword) && !a.app_id.toLowerCase().includes(keyword)) return false;
      if (source === "review" && !a.needs_confirmation) return false;
      if (source !== "all" && source !== "review" && source !== (a.source ?? "none")) return false;
      if (filter === "archived") return !!a.category && byId.get(a.category)?.is_archived;
      return !current || (a.category ?? ID_UNCATEGORIZED) === filter;
    });
  }, [apps, q, filter, source, byId, current]);
  const pages = Math.ceil(results.length / pageSize);
  const index = Math.max(0, Math.min(pages - 1, page));
  const start = index * pageSize;
  const rows = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { setPage(0); }, [q, source, filter]);
  useLayoutEffect(() => { if (rows.current) rows.current.scrollTop = 0; }, [q]);
  useLayoutEffect(() => {
    directory.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [filter, inArchive]);

  return (
    <div className="cat-list-view">
      <section className="pref-card cat-directory">
        <h2>{tr("分类目录")}<small>{active.length}</small></h2>
        <div className="scroll-area" ref={directory}>
          <button className="cat-directory-option" aria-pressed={!current && !inArchive} onClick={() => setFilter("all")}>
            <Layers size={16} /><span>{tr("全部应用")}</span><small>{apps.length}</small>
          </button>
          <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={modifiers}
            onDragEnd={({ active, over }) => { if (over) onReorder(String(active.id), String(over.id)); }}>
            <SortableContext items={active} strategy={verticalListSortingStrategy}>
              <div className="cat-directory-sort">
                {active.map(c => <DirectoryItem key={c.id} cat={c} selected={filter === c.id} onClick={() => setFilter(c.id)} />)}
              </div>
            </SortableContext>
          </DndContext>
          <button className="cat-directory-option" aria-pressed={filter === "archived"}
            aria-expanded={inArchive} onClick={() => setFilter(filter === "archived" ? "all" : "archived")}>
            <Archive size={16} /><span>{tr("已归档")}</span><small>{archived.length}</small>
          </button>
          {inArchive && archived.map(c =>
            <DirectoryItem key={c.id} cat={c} selected={filter === c.id} onClick={() => setFilter(c.id)} />)}
        </div>
      </section>
      <section className="pref-card cat-results">
        <div className="cat-results-head">
          <h2 title={current?.name}>{current?.name ?? (inArchive ? tr("已归档") : tr("全部应用"))}</h2>
          <small aria-live="polite">{tr("{0} 个应用", results.length)}</small>
          {current && <>
            <button className="pref-icon" aria-label={tr("编辑分类")} title={tr("编辑分类")} onClick={() => onEdit(current)}><Pencil size={15} /></button>
            {current.is_archived ? <>
              <button className="pref-icon" disabled={atLimit} aria-label={tr("恢复分类")} title={atLimit ? tr("启用分类已达上限") : tr("恢复分类")}
                onClick={() => onRestore(current)}><ArchiveRestore size={16} /></button>
              <button className="pref-icon" aria-label={tr("永久删除")} title={tr("永久删除")} onClick={() => onDelete(current)}><Trash2 size={15} /></button>
            </> : !current.is_system && <button className="pref-icon" aria-label={tr("归档分类")} title={tr("归档分类")}
              onClick={() => onArchive(current)}><Archive size={15} /></button>}
          </>}
          <label className="cat-choice cat-source-filter">
            <ListFilter size={15} />{sources[source]}<ChevronDown size={13} />
            <select aria-label={tr("筛选分类来源")} value={source} onChange={e => setSource(e.target.value)}>
              {Object.entries(sources).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </div>
        {current && <p className="cat-description" title={current.description}>
          {current.is_archived ? tr("统计已并入「其他」，恢复分类即可还原。") : current.description || tr("暂无说明，编辑分类后可添加 AI 归类依据。")}
        </p>}
        <div className="cat-table-label"><span>{tr("应用")}</span><span>{tr("来源")}</span><span>{tr("所属分类")}</span></div>
        <div key={`${filter}-${index}-${source}`} className="cat-table scroll-area" ref={rows}>
          {!results.length && <div className="cat-empty">
            <SearchX size={26} />
            {q || source !== "all" ? <>{tr("没有符合条件的应用")}<button className="pref-link" onClick={() => {
              clearSearch(); setSource("all");
            }}>{tr("清除搜索和来源筛选")}</button></> : inArchive && !archived.length ? tr("暂无已归档的分类") : tr("暂无应用")}
          </div>}
          {results.slice(start, start + pageSize).map(app => {
            const cat = app.category ? byId.get(app.category) : undefined;
            const label = cat?.is_archived ? tr("{0}（原{1}，已归档）", byId.get(ID_OTHER)?.name ?? tr("其他"), cat.name) :
              cat?.name ?? byId.get(ID_UNCATEGORIZED)?.name ?? tr("未分类");
            return (
              <div className="cat-app-row" key={app.app_id}>
                <Tooltip content={app.app_id}>
                  <div className="cat-name">
                    <AppIcon bundleId={app.app_id} appName={app.app_name} size={29} neutralFallback />
                    <div><strong>{app.app_name}</strong><small>{app.app_id}</small></div>
                  </div>
                </Tooltip>
                <span className="cat-source" data-source={app.source}>{app.needs_confirmation ? tr("AI 待确认") : sources[app.source ?? "none"]}</span>
                <div className="cat-assignment">
                  <CategoryPicker appId={app.app_id} appName={app.app_name}
                    assignment={{ app, label, onAssign: id => id ? onAssign([app], id) : onResetApps([app]) }} />
                  {app.source === "manual" ?
                    <button className="pref-icon" title={tr("重置为自动")} aria-label={tr("将 {0} 重置为自动", app.app_name)}
                      onClick={() => onResetApps([app])}><RotateCcw size={15} /></button> :
                    app.needs_confirmation && cat && !cat.is_archived &&
                      <button className="pref-icon" aria-label={tr("确认 {0} 的分类", app.app_name)} title={tr("确认为手动分类")}
                        onClick={() => onAssign([app], cat.id)}><Check size={16} /></button>}
                </div>
              </div>
            );
          })}
        </div>
        <Pagination label={tr("应用列表分页")} page={index + 1} pageSize={pageSize} total={results.length}
          onChange={n => setPage(n - 1)} />
      </section>
    </div>
  );
}
