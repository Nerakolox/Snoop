// 设置 → 分类（分类柜视图）。
//
// 这里只负责**视图**：分类的增删改、颜色算法、归档、AI 批量分类、撤销机制全在
// 父级 Categories.tsx 或 categories/* 里，本组件只消费并触发它们。
//
// 拖拽走 @dnd-kit（core / sortable / modifiers），分两个互不触发的拖拽：
//   - 应用图标归类（useDraggable + 文件夹/待整理区/新建空位/弹层作 useDroppable）；
//   - 文件夹方块重排（useSortable + rectSortingStrategy，写 sortOrder）。
// 悬停弹层由碰撞检测（pointerWithin）驱动：当前碰撞目标持续为某文件夹 0.5s
// 展开，目标离开则收回且不写入。预览统一用 DragOverlay，不用浏览器原生影像。
//
// 文件夹取色走 fillOf。归档管理保留原始色相，便于恢复前识别。

import { tr } from "../../i18n";
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type ReactNode, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  DndContext, DragOverlay, PointerSensor, pointerWithin,
  useDraggable, useDroppable, useSensor, useSensors,
  type DragCancelEvent, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext, rectSortingStrategy, useSortable,
} from "@dnd-kit/sortable";
import { restrictToWindowEdges } from "@dnd-kit/modifiers";
import {
  Archive, ArchiveRestore, ChevronDown, ChevronLeft, ChevronRight, Check, CircleCheck, FolderOpen,
  Inbox, Pencil, Plus, SearchX, Trash2, X,
} from "lucide-react";
import AppIcon from "../../components/AppIcon";
import CategoryMenu from "../../components/shared/CategoryMenu";
import Tooltip from "../../components/shared/Tooltip";
import type { AppCategoryRow } from "../../ai/types";
import type { CategoryViewProps } from "./Categories";
import { assignableCategories, fillOf } from "../../categories/store";
import { categoryColor } from "../../categories/color";
import { ID_OTHER, ID_UNCATEGORIZED } from "../../categories/constants";
import type { CategoryRow } from "../../categories/types";

/** 应用名显示标签的截断上限（中部省略保留首尾的字符预算）。 */
const NAME_MAX = 16;

/** 第二行区分标记的截断上限。 */
const MARKER_MAX = 20;

/** 悬停弹开文件夹的延迟（秒 → 毫秒）。 */
const HOVER_OPEN_MS = 500;

/** 拖拽预览弹层收回前的宽限（毫秒），留给鼠标跨进相邻弹层的间隙。 */
const CLOSE_GRACE_MS = 150;
const OVERLAY_MODIFIERS = [restrictToWindowEdges];
const EMPTY_APPS: AppCategoryRow[] = [];
const FOLDER_BATCH = 32;

// ── 显示标签与同名标记 ──────────────────────────────────────────────────────
//
// 不做应用合并的前提下，同一可执行文件的不同路径各占一个独立图标。区分逻辑：
//   - 应用名统一中部省略（保留首尾），得到「显示标签」；
//   - 两个及以上条目的**显示标签**相同（渲染出来看着一样），这些条目追加第二行
//     标记；不同显示标签的应用不显示标记；
//   - 标记内容优先用可执行文件名（含扩展名，如 voicemeeter_x64.exe）；若可执行
//     文件名也相同（如两条 snoop.exe）退回路径差异段（第一处出现差异的段）；
//   - 标记超长先尾部截断，截断后若仍撞车改用中部省略保留首尾（如
//     voicemeeter…x64.exe）。

function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

/** 可执行文件名（含扩展名）：路径最后一段。 */
function basename(path: string): string {
  const segs = pathSegments(path);
  return segs[segs.length - 1] ?? "";
}

/** 中部省略：保留首尾字符，中间用 … 替换。首尾比尾部截断更能区分同前缀应用。 */
function middleTruncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const keep = max - 1; // 预留一个 … 的位置
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
}

function tailTruncate(s: string, max = MARKER_MAX): string {
  if (s.length <= max) return s;
  return `…${s.slice(s.length - (max - 1))}`;
}

/** 应用名的显示标签：中部省略。渲染与分组共用同一函数，保证二者一致。 */
function displayLabel(name: string): string {
  return middleTruncate(name.trim(), NAME_MAX);
}

function buildMarkers(apps: AppCategoryRow[]): Map<string, string> {
  // 按「显示标签」分组（而非全名）：只有渲染出来看着相同的才需要第二行区分。
  const groups = new Map<string, AppCategoryRow[]>();
  for (const a of apps) {
    const key = displayLabel(a.app_name).toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(a);
    groups.set(key, list);
  }

  const out = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;

    // 组内第一处出现差异的路径段索引（-1 = 无法区分，理论上不会发生）。
    const paths = group.map((a) => pathSegments(a.app_id));
    const maxLen = Math.max(...paths.map((p) => p.length));
    let diffIdx = -1;
    for (let i = 0; i < maxLen; i++) {
      if (new Set(paths.map((p) => p[i] ?? "")).size > 1) {
        diffIdx = i;
        break;
      }
    }

    // 标记 token：优先可执行文件名；组内同名则退回路径差异段。
    const bases = group.map((a) => basename(a.app_id));
    const tokens = bases.map((b, i) => {
      const dupBase = bases.filter((x) => x === b).length > 1;
      if (!dupBase) return b;
      if (diffIdx >= 0) return paths[i][diffIdx] ?? "";
      return b;
    });

    // 截断：先尾部截断；截断后若组内仍撞车（区分不出来），整组改中部省略保留首尾。
    let final = tokens.map((t) => tailTruncate(t));
    if (new Set(final).size !== final.length) {
      final = tokens.map((t) => middleTruncate(t, MARKER_MAX));
    }
    group.forEach((a, i) => {
      if (final[i]) out.set(a.app_id, final[i]);
    });
  }
  return out;
}

/** useSortable 返回的 transform → CSS translate。 */
function transformToString(
  t: { x: number; y: number; scaleX: number; scaleY: number } | null,
): string | undefined {
  if (!t) return undefined;
  return `translate3d(${t.x}px, ${t.y}px, 0) scaleX(${t.scaleX}) scaleY(${t.scaleY})`;
}

/** 从 dnd-kit DragEnd 事件反推落点视口坐标：激活点 + 位移 ≈ 松手瞬间的指针位置。
 *  dnd-kit 的 e.over 由 useEffect 异步更新，快速落点瞬间可能仍是旧值/空值，用它
 *  做「新建分类」这类固定落点的命中判定会漏；直接用坐标做矩形命中更稳。 */
function dropPointOf(e: DragEndEvent): { x: number; y: number } | null {
  const a = e.activatorEvent as MouseEvent | null;
  if (!a || typeof a.clientX !== "number" || typeof a.clientY !== "number") return null;
  return { x: a.clientX + (e.delta?.x ?? 0), y: a.clientY + (e.delta?.y ?? 0) };
}

/** 视口坐标点是否落在某个矩形内（含边界）。 */
function pointInRect(p: { x: number; y: number }, r: DOMRect): boolean {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/** 拖拽源：应用图标（归类）或文件夹方块本体（重排）。二者必须区分。 */
type DragPayload = { kind: "app"; ids: string[] } | { kind: "folder"; id: string };

export interface DragUndoEntry {
  app: AppCategoryRow;
  origCategory: string | null;
}

export default function CategoryCabinet({
  apps,
  order,
  atLimit,
  q,
  onSearch,
  onEdit,
  onArchive,
  onRestore,
  onDelete,
  onAssign,
  onResetApps,
  onCreateFromDrop,
  onReorder,
  onRecordUndo,
  undoNotice,
}: CategoryViewProps & {
  onSearch: (q: string) => void;
  onCreateFromDrop: (apps: AppCategoryRow[]) => void;
  /** 写入成功后上报，父级管理最近一次可撤销的操作。 */
  onRecordUndo: (entry: { apps: DragUndoEntry[]; targetName: string; count: number }) => void;
  undoNotice: ReactNode;
}) {
  const byId = useMemo(() => new Map(order.map((c) => [c.id, c])), [order]);
  const active = useMemo(() => order.filter((c) => !c.is_archived), [order]);
  const archived = useMemo(() => order.filter((c) => c.is_archived), [order]);
  /** 网格里的文件夹：未归档、排除「未分类」，「其他」固定在末尾。 */
  const gridFolders = useMemo(() => {
    const reorderable = active.filter((c) => c.id !== ID_UNCATEGORIZED && c.id !== ID_OTHER);
    const other = active.find((c) => c.id === ID_OTHER);
    return other ? [...reorderable, other] : reorderable;
  }, [active]);
  const sortableIds = useMemo(() => gridFolders.map((c) => `folder:${c.id}`), [gridFolders]);
  const assignable = useMemo(() => assignableCategories(active), [active]);

  const uncategorizedApps = useMemo(
    () => apps.filter((a) => !a.category || !byId.has(a.category)),
    [apps, byId],
  );
  const appsByFolder = useMemo(() => {
    const m = new Map<string, AppCategoryRow[]>();
    for (const a of apps) {
      if (!a.category || !byId.has(a.category)) continue;
      const list = m.get(a.category) ?? [];
      list.push(a);
      m.set(a.category, list);
    }
    return m;
  }, [apps, byId]);

  const markers = useMemo(() => buildMarkers(apps), [apps]);

  // 搜索：就地过滤，不切换视图、不改网格布局。命中集合为 null = 不过滤。
  const matchedIds = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return null;
    return new Set(
      apps
        .filter((a) => a.app_name.toLowerCase().includes(kw) || a.app_id.toLowerCase().includes(kw))
        .map((a) => a.app_id),
    );
  }, [apps, q]);
  // 搜索时把各文件夹里的命中项带到顶行，直接拖放，无需逐个展开。
  const tray = useMemo(() => matchedIds ? apps.filter(a => matchedIds.has(a.app_id)) : uncategorizedApps,
    [apps, matchedIds, uncategorizedApps]);

  // ── 选择与拖拽 ──────────────────────────────────────────────────────────────

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchorRef = useRef<string | null>(null);
  const [drag, setDrag] = useState<DragPayload | null>(null);
  const dragRef = useRef<DragPayload | null>(null);
  /** 应用拖拽时当前碰撞命中的文件夹（用于高亮放置目标）。 */
  const [overFolderId, setOverFolderId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  function beginDrag(p: DragPayload) {
    dragRef.current = p;
    setDrag(p);
  }
  function endDrag() {
    dragRef.current = null;
    setDrag(null);
    setOverFolderId(null);
    clearHoverTimer();
    cancelClose();
    hoverIdRef.current = null;
    if (openModeRef.current === "hover") closeFloat();
  }

  // ── 悬停弹层 ────────────────────────────────────────────────────────────────

  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [openMode, setOpenMode] = useState<"hover" | "click">("hover");
  const openFolderRef = useRef<string | null>(null);
  const openModeRef = useRef<"hover" | "click">("hover");
  const folderRefs = useRef(new Map<string, HTMLElement>());
  const hoverTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const hoverIdRef = useRef<string | null>(null);

  const openFloat = useCallback((id: string, mode: "hover" | "click") => {
    openFolderRef.current = id;
    openModeRef.current = mode;
    setOpenFolderId(id);
    setOpenMode(mode);
  }, []);

  const closeFloat = useCallback(() => {
    openFolderRef.current = null;
    setOpenFolderId(null);
  }, []);
  const openFolderOnClick = useCallback((id: string) => {
    if (openFolderRef.current === id) closeFloat();
    else openFloat(id, "click");
  }, [closeFloat, openFloat]);
  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);
  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);
  function scheduleClose() {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      closeFloat();
      hoverIdRef.current = null;
    }, CLOSE_GRACE_MS);
  }

  const [menu, setMenu] = useState<{ items: AppCategoryRow[]; x: number; y: number } | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  const clearSelection = useCallback(() => {
    setSelected(new Set());
    anchorRef.current = null;
    setMenu(null);
  }, []);
  useLayoutEffect(() => { clearSelection(); closeFloat(); }, [q, apps, clearSelection, closeFloat]);
  useEffect(() => () => { clearHoverTimer(); cancelClose(); }, [clearHoverTimer, cancelClose]);

  useEffect(() => {
    if (!selected.size || menu) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || dragRef.current || document.querySelector("dialog[open]")) return;
      if (!openFolderRef.current) clearSelection();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selected, menu, clearSelection]);

  // ── 已归档折叠区 ────────────────────────────────────────────────────────────

  const [archivedOpen, setArchivedOpen] = useState(false);

  // ── 固定放置目标（待整理区 / 新建空位） ────────────────────────────────────

  // 新建框的节点同时用于落点坐标命中判定，覆盖快速松手时可能滞后的 e.over。
  const newSlotNode = useRef<HTMLButtonElement | null>(null);

  // 文件夹方块 DOM 的稳定访问器（folderRefs 是 ref，读它的函数身份恒定），
  // 避免每次父级渲染都给 FloatPanel 传一个新函数、触发不必要的重定位。
  const getFolderEl = useCallback((id: string) => folderRefs.current.get(id), []);
  const registerFolderEl = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) folderRefs.current.set(id, el);
    else folderRefs.current.delete(id);
  }, []);

  // 分类柜根的 ref + 上边界读取：悬停/单击弹层不得覆盖页面顶部工具条与批量分类区
  // （二者都在分类柜根的上方），弹层翻转后最多上探到分类柜根的上缘。
  const cabinetRef = useRef<HTMLDivElement | null>(null);
  const getTopBoundary = useCallback(() => {
    const el = cabinetRef.current;
    const header = el?.closest(".categories-page")?.querySelector(".page-shell__header");
    return Math.max(header?.getBoundingClientRect().bottom ?? 0, el?.getBoundingClientRect().top ?? 0);
  }, []);

  // ── dnd-kit 拖拽生命周期 ────────────────────────────────────────────────────
  //
  // Esc 取消由 PointerSensor 原生处理（document 级 keydown → handleCancel），
  // 走 onDragCancel 收尾，不写入。

  function onDragStart(e: DragStartEvent) {
    const id = String(e.active.id);
    if (openFolderRef.current !== null) closeFloat();
    if (id.startsWith("app:")) {
      const appId = e.active.data.current?.appId as string;
      const ids = selected.has(appId) ? Array.from(selected) : [appId];
      if (!selected.has(appId)) setSelected(new Set([appId]));
      beginDrag({ kind: "app", ids });
    } else if (id.startsWith("folder:")) {
      beginDrag({ kind: "folder", id: id.slice(7) });
    }
  }

  function onDragOver(e: DragOverEvent) {
    const d = dragRef.current;
    if (!d || d.kind !== "app") return;
    updateAppHover(e.over ? String(e.over.id) : null);
  }

  function onDragEnd(e: DragEndEvent) {
    const d = dragRef.current;
    const overId = e.over ? String(e.over.id) : null;
    // 「新建分类」是固定落点，优先用落点坐标做命中判定：e.over 由 useEffect 异步
    // 更新，快速落点瞬间可能仍是空/旧值，坐标命中与 over 判定任一命中即视为落到
    // 新建框，避免拖进新建框却不触发新建。
    const point = dropPointOf(e);
    const hitNewSlot = point !== null && newSlotNode.current !== null
      ? pointInRect(point, newSlotNode.current.getBoundingClientRect())
      : false;
    if (d?.kind === "app") {
      const list = apps.filter((a) => d.ids.includes(a.app_id));
      if (overId?.startsWith("float:")) {
        void commitMove(list, overId.slice(6));
      } else if (hitNewSlot || overId === "new-category") {
        onCreateFromDrop(list);
      } else if (overId?.startsWith("folder:")) {
        void commitMove(list, overId.slice(7));
      } else if (overId === "inbox") {
        void commitMove(list, null);
      }
    } else if (d?.kind === "folder") {
      if (overId?.startsWith("folder:")) {
        const target = overId.slice(7);
        if (target !== d.id && target !== ID_OTHER) onReorder(d.id, target);
      }
    }
    endDrag();
  }

  function onDragCancel(_e: DragCancelEvent) {
    endDrag();
  }

  // 悬停内探：碰撞目标持续为某文件夹达 0.5s 展开浮层；目标离开（变为其它或空）
  // 则收回且不写入。判定只基于当前碰撞目标，与鼠标在子元素间的进出无关。
  function updateAppHover(overId: string | null) {
    if (overId?.startsWith("folder:")) {
      const id = overId.slice(7);
      cancelClose();
      const cur = openFolderRef.current;
      if (cur !== id) {
        if (cur !== null && openModeRef.current === "hover") closeFloat();
        if (hoverIdRef.current !== id) {
          hoverIdRef.current = id;
          clearHoverTimer();
          hoverTimerRef.current = window.setTimeout(() => {
            hoverTimerRef.current = null;
            if (dragRef.current?.kind === "app" && hoverIdRef.current === id) {
              openFloat(id, "hover");
            }
          }, HOVER_OPEN_MS);
        }
      }
      setOverFolderId(id);
      return;
    }
    if (overId?.startsWith("float:")) {
      cancelClose();
      setOverFolderId(overId.slice(6));
      return;
    }
    clearHoverTimer();
    hoverIdRef.current = null;
    setOverFolderId(null);
    if (openFolderRef.current !== null && openModeRef.current === "hover") {
      scheduleClose();
    }
  }

  // ── 选择交互 ────────────────────────────────────────────────────────────────

  const onAppClick = useCallback((e: React.MouseEvent, app: AppCategoryRow) => {
    const id = app.app_id;
    if (e.ctrlKey || e.metaKey) {
      setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else if (e.shiftKey && anchorRef.current) {
      // 连选只在可见列表内进行，避免跨文件夹时带上隐藏的应用。
      const visible = openFolderId
        ? (appsByFolder.get(openFolderId) ?? []).filter(a => !matchedIds || matchedIds.has(a.app_id))
        : tray;
      const start = visible.findIndex(a => a.app_id === anchorRef.current);
      const end = visible.findIndex(a => a.app_id === id);
      if (start < 0 || end < 0) setSelected(new Set([id]));
      else {
        const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1);
        setSelected(prev => new Set([...prev, ...range.map(a => a.app_id)]));
        return;
      }
    } else {
      setSelected(prev => prev.size === 1 && prev.has(id) ? new Set() : new Set([id]));
    }
    anchorRef.current = id;
  }, [openFolderId, appsByFolder, tray, matchedIds]);

  const onAppContextMenu = useCallback((e: React.MouseEvent, app: AppCategoryRow) => {
    e.preventDefault();
    e.stopPropagation();
    menuAnchor.current = e.currentTarget as HTMLElement;
    const items = selected.has(app.app_id) ? apps.filter(a => selected.has(a.app_id)) : [app];
    if (!selected.has(app.app_id)) setSelected(new Set([app.app_id]));
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ items, x: e.clientX || r.left, y: e.clientY || r.bottom });
  }, [selected, apps]);

  function manageSelection(e: React.MouseEvent) {
    menuAnchor.current = e.currentTarget as HTMLElement;
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ items: apps.filter(a => selected.has(a.app_id)), x: r.left, y: r.bottom + 6 });
  }

  // ── 归类写入 ────────────────────────────────────────────────────────────────

  // 一次拖拽的落点写入：targetId 为 null = 归入待整理（重置为自动），否则归入分类。
  // 过滤掉「本来就在目标里」的条目，避免无意义写入；成功后记撤销条目（按原分类还原）。
  async function commitMove(list: AppCategoryRow[], targetId: string | null) {
    const effective = targetId === null
      ? list.filter((a) => a.category !== null)
      : list.filter((a) => a.category !== targetId);
    if (effective.length === 0) return;
    const ok = targetId === null
      ? await onResetApps(effective)
      : await onAssign(effective, targetId);
    if (ok) {
      // 已归档分类不可写，不能提供无法执行的逆操作。
      if (effective.some(a => a.category && byId.get(a.category)?.is_archived)) return;
      const target = targetId ? byId.get(targetId) : undefined;
      onRecordUndo({
        apps: effective.map((a) => ({ app: a, origCategory: a.category })),
        targetName: target?.name ?? "",
        count: effective.length,
      });
    }
  }

  const openCat = openFolderId ? byId.get(openFolderId) : undefined;
  const dragApps = drag?.kind === "app" ? apps.filter((a) => drag.ids.includes(a.app_id)) : [];
  const dragFolder = drag?.kind === "folder" ? byId.get(drag.id) : undefined;

  return (
    // 默认 WhileDragging 策略：拖拽中注册悬停弹层时会重新测量放置目标。
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div ref={cabinetRef} className="cabinet pref-card" data-drag={drag?.kind}>
        <CabinetInbox apps={tray} hasApps={apps.length > 0} searching={!!matchedIds} clearSearch={() => onSearch("")}
          selected={selected} markers={markers} onClick={onAppClick} onContextMenu={onAppContextMenu}
          onClear={clearSelection} onManage={manageSelection} dragging={drag?.kind === "app"}
          categoryNames={byId} />
        <section className="cabinet-grid">
          <div className="cabinet-section-title">
            <h2>{tr("分类文件夹")}<small>{gridFolders.length}</small></h2>
            {!drag && undoNotice ? undoNotice : (
              <span>{drag?.kind === "folder" ? tr("松开以调整顺序") : drag?.kind === "app" ?
                tr("停留片刻可预览文件夹") : tr("点击查看应用，拖动文件夹排序")}</span>
            )}
          </div>
          <div className="cabinet-grid-inner">
            <SortableContext
              items={sortableIds}
              strategy={rectSortingStrategy}
            >
              {gridFolders.map((c, index) => (
                <FolderSquare
                  key={c.id}
                  cat={c}
                  apps={appsByFolder.get(c.id) ?? EMPTY_APPS}
                  matchedIds={matchedIds}
                  index={index}
                  open={openFolderId === c.id}
                  isOver={overFolderId === c.id}
                  registerRef={registerFolderEl}
                  onClick={openFolderOnClick}
                />
              ))}
            </SortableContext>
            {!atLimit && <NewCategorySlot nodeRef={newSlotNode} onClick={() => onEdit(null)} />}
          </div>
        </section>

        <section className="cabinet-archived">
          <button className="cabinet-archived-head" aria-expanded={archivedOpen}
            onClick={() => setArchivedOpen(v => !v)}>
            <Archive size={15} />{tr("已归档")} <small>{archived.length}</small><ChevronDown size={14} />
          </button>
          {archivedOpen && <div className="cab-archive-list">
            {!archived.length && <p>{tr("暂无已归档的分类")}</p>}
            {archived.map(c => (
              <div className="cab-archive-row" key={c.id}>
                <i className="cab-dot" style={{ background: categoryColor(c.hue, c.custom_color, c.id) }} />
                <strong title={c.name}>{c.name}</strong>
                <span>{c.app_count} {tr("个应用 · 统计并入「其他」")}</span>
                <button className="pref-icon" aria-label={tr("编辑分类")} title={tr("编辑分类")} onClick={() => onEdit(c)}><Pencil size={15} /></button>
                <button className="pref-icon" aria-label={tr("恢复分类")} disabled={atLimit} title={atLimit ? tr("启用分类已达上限") : tr("恢复分类")}
                  onClick={() => onRestore(c)}><ArchiveRestore size={16} /></button>
                <button className="pref-icon" aria-label={tr("永久删除")} title={tr("永久删除")} onClick={() => onDelete(c)}><Trash2 size={15} /></button>
              </div>
            ))}
          </div>}
        </section>

        {/* ── 悬停 / 单击弹层 ── */}
        {openCat && (
          <FloatPanel key={openCat.id}
            folder={openCat}
            onManage={manageSelection}
            menuOpen={!!menu}
            apps={appsByFolder.get(openCat.id) ?? EMPTY_APPS}
            mode={openMode}
            selected={selected}
            matchedIds={matchedIds}
            markers={markers}
            getFolderEl={getFolderEl}
            getTopBoundary={getTopBoundary}
            onClose={closeFloat}
            onEdit={onEdit}
            onArchive={onArchive}
            onAppClick={onAppClick}
            onAppContextMenu={onAppContextMenu}
          />
        )}

        {menu && menuAnchor.current && <CategoryMenu anchor={menuAnchor.current} point={menu}
          items={menu.items} categories={assignable} initialFocus="current"
          onClose={restore => {
            setMenu(null);
            if (restore) menuAnchor.current?.focus({ preventScroll: true });
          }}
          onChoose={target => { setMenu(null); closeFloat(); void commitMove(menu.items, target); }} />}
      </div>

      {/* ── 拖拽预览 ──
          DragOverlay 内部 PositionedOverlay 用 position:fixed + 视口坐标定位，但本页
          .page-layer 带 transform（换页过渡），会让 fixed 相对 .page-layer 而非视口，
          造成拖拽卡片相对光标偏移。这里 portal 到 body，避开任何 transform/filter/
          scroll 祖先，让 fixed 回归视口坐标；抓取点由「预览与源图标同尺寸 + top-left
          对齐」自然保持，不做居中吸附。 */}
      {createPortal(
        <DragOverlay modifiers={OVERLAY_MODIFIERS} dropAnimation={null}>
          {drag?.kind === "app" ? (
            <AppDragPreview apps={dragApps} markers={markers} />
          ) : drag?.kind === "folder" && dragFolder ? (
            <FolderDragPreview cat={dragFolder} apps={appsByFolder.get(dragFolder.id) ?? []} />
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

function NewCategorySlot({ nodeRef, onClick }: { nodeRef: RefObject<HTMLButtonElement | null>; onClick: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: "new-category" });
  const setSlotRef = useCallback((node: HTMLButtonElement | null) => {
    setNodeRef(node);
    nodeRef.current = node;
  }, [setNodeRef, nodeRef]);
  return (
    <button ref={setSlotRef} className="cab-folder cab-folder-dashed" data-over={isOver} onClick={onClick}>
      <span><Plus size={25} /></span>{tr("拖入新建分类")}
    </button>
  );
}

type AppAction = (e: React.MouseEvent, app: AppCategoryRow) => void;

function CabinetInbox({ apps, hasApps, searching, clearSearch, selected, markers, categoryNames, onClick, onContextMenu,
  onClear, onManage, dragging }: {
  apps: AppCategoryRow[];
  hasApps: boolean;
  searching: boolean;
  clearSearch: () => void;
  selected: Set<string>;
  markers: Map<string, string>;
  categoryNames: Map<string, CategoryRow>;
  onClick: AppAction;
  onContextMenu: AppAction;
  onClear: () => void;
  onManage: (e: React.MouseEvent) => void;
  dragging: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: "inbox", disabled: searching });
  const strip = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<HTMLElement, number>());
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  useLayoutEffect(() => {
    const node = strip.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const size = Math.max(1, Math.floor(width / 90));
  const pages = Math.ceil(apps.length / size);
  const current = Math.max(0, Math.min(pages - 1, page));
  const start = current * size;
  // 同名应用需要第二行标记，跨页补位时保持文件夹位置稳定。
  const hasMarkers = searching || apps.some(a => markers.has(a.app_id));
  useLayoutEffect(() => { if (searching) setPage(0); }, [apps, searching]);
  // 同一行里保留下来的图标平移补位。只在数据或分页改变时读取布局。
  useLayoutEffect(() => {
    const el = strip.current!;
    if (!el.closest('[data-motion="true"]') || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const next = new Map(Array.from(el.querySelectorAll<HTMLElement>(".cab-app"), tile => [tile, tile.offsetLeft]));
    for (const [tile, x] of next) {
      const before = positions.current.get(tile);
      if (before === undefined || before === x) continue;
      tile.animate([{ transform: `translateX(${before - x}px)` }, { transform: "none" }],
        { duration: 310, easing: "cubic-bezier(.22,1,.36,1)" });
    }
    positions.current = next;
  }, [apps, start, size]);

  return (
    <section ref={setNodeRef} className="cabinet-inbox" data-over={isOver}>
      <div className="cabinet-section-title">
        <h2>{searching ? tr("搜索结果") : tr("待整理")}<small aria-live="polite">{apps.length}</small></h2>
        {dragging && !searching ? <span>{tr("放回待整理，重置为自动分类")}</span> :
          selected.size ? <div className="cab-selected">
            <span>{tr("已选 {0} 个", selected.size)}</span>
            <button className="pref-link" onClick={onManage}>{tr("归入分类")}<ChevronDown size={13} /></button>
            <button className="pref-icon" aria-label={tr("取消选择")} onClick={onClear}><X size={14} /></button>
          </div> : apps.length > 0 && <span>{tr("拖入文件夹归类 ·")} {document.body.dataset.platform === "macos" ? "⌘" : "Ctrl"} {tr("多选 · Shift 连选")}</span>}
        {pages > 1 && <div className="cat-pager">
          <button className="pref-icon" aria-label={tr("上一组")} disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
          {current + 1} / {pages}
          <button className="pref-icon" aria-label={tr("下一组")} disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
        </div>}
      </div>
      <div ref={strip} className="cabinet-inbox-grid" data-markers={hasMarkers}
        style={{ gridTemplateColumns: `repeat(${size}, minmax(0,1fr))` }}>
        {!apps.length && <div className="cabinet-inbox-empty">
          {searching ? <><SearchX size={18} />{tr("没有匹配的应用")}<button className="pref-link" onClick={clearSearch}>{tr("清空搜索")}</button></> :
            dragging ? <><Inbox size={18} />{tr("放到这里，重置为自动分类")}</> :
            !hasApps ? <><Inbox size={18} />{tr("记录到新应用后，会在这里显示")}</> :
            <><CircleCheck size={17} />{tr("应用已整理完毕")}</>}
        </div>}
        {apps.slice(start, start + size).map(a => (
          <AppTile key={a.app_id} app={a} selected={selected.has(a.app_id)}
            marker={markers.get(a.app_id) ?? (searching ? categoryNames.get(a.category ?? ID_UNCATEGORIZED)?.name : undefined)}
            fromFloat={false} onClick={onClick} onContextMenu={onContextMenu} />
        ))}
      </div>
    </section>
  );
}

// ── 应用图标块（待整理区 + 弹层） ─────────────────────────────────────────────

const AppTile = memo(function AppTile({
  app,
  selected,
  marker,
  fromFloat,
  onClick,
  onContextMenu,
}: {
  app: AppCategoryRow;
  selected: boolean;
  marker?: string;
  fromFloat: boolean;
  onClick: (e: React.MouseEvent, app: AppCategoryRow) => void;
  onContextMenu: (e: React.MouseEvent, app: AppCategoryRow) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `app:${fromFloat ? "folder" : "tray"}:${app.app_id}`,
    data: { appId: app.app_id },
  });
  return (
    <Tooltip content={isDragging ? null : app.app_id}>
      <button
        type="button"
        ref={setNodeRef}
        className={`cab-app${isDragging ? " is-dragging" : ""}`}
        {...attributes}
        {...listeners}
        aria-label={app.app_name}
        aria-pressed={selected}
        onClick={e => e.detail === 0 ? onContextMenu(e, app) : onClick(e, app)}
        onContextMenu={(e) => onContextMenu(e, app)}
      >
        <AppIcon bundleId={app.app_id} appName={app.app_name} size={30} neutralFallback />
        <span className="cab-app-name">{displayLabel(app.app_name)}</span>
        {marker && <span className="cab-app-marker">{marker}</span>}
        {selected && <i><Check size={11} /></i>}
      </button>
    </Tooltip>
  );
});

// ── 文件夹方块 ────────────────────────────────────────────────────────────────

const FolderSquare = memo(function FolderSquare({
  cat, apps, matchedIds, isOver, open, index, registerRef, onClick,
}: {
  cat: CategoryRow;
  apps: AppCategoryRow[];
  matchedIds: Set<string> | null;
  isOver: boolean;
  open: boolean;
  index: number;
  registerRef: (id: string, el: HTMLButtonElement | null) => void;
  onClick: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `folder:${cat.id}`,
  });
  const node = useRef<HTMLButtonElement | null>(null);
  const lastCount = useRef(apps.length);
  useLayoutEffect(() => {
    const grew = lastCount.current < apps.length;
    lastCount.current = apps.length;
    if (!grew || !node.current?.closest('[data-motion="true"]') || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.current.querySelector(".cab-art")?.animate([
      { transform: "scale(1.05)" }, { transform: "scale(1.08,.91)" },
      { transform: "scale(.98,1.04)" }, { transform: "none" },
    ], { duration: 380, easing: "ease-out" });
  }, [apps.length]);
  const setFolderRef = useCallback((el: HTMLButtonElement | null) => {
    node.current = el;
    setNodeRef(el);
    registerRef(cat.id, el);
  }, [setNodeRef, registerRef, cat.id]);
  const matched = useMemo(() => matchedIds ? apps.filter(a => matchedIds.has(a.app_id)) : null, [apps, matchedIds]);
  const reorderable = cat.id !== ID_OTHER;
  return (
    <button ref={setFolderRef} className="cab-folder" data-dragging={isDragging} data-over={isOver}
      data-dim={matched?.length === 0} data-match={!!matched?.length}
      style={{ transform: isDragging ? undefined : transformToString(transform), transition, "--index": index } as CSSProperties}
      onClick={() => onClick(cat.id)} {...(reorderable ? attributes : {})} {...(reorderable ? listeners : {})}
      aria-expanded={open} aria-label={tr("{0}，{1} 个应用", cat.name, apps.length)} title={cat.name}>
      <FolderArt cat={cat} apps={matched?.length ? matched : apps} />
      <span className="cab-folder-label">
        <strong>{cat.name}</strong><small key={apps.length}>{matched?.length ? `${matched.length}/${apps.length}` : apps.length}</small>
      </span>
    </button>
  );
});

// 三层分别运动：背板保持在原位，纸页向上滑出，前盖绕底边翻开。
function FolderArt({ cat, apps }: { cat: CategoryRow; apps: AppCategoryRow[] }) {
  return (
    <span className="cab-art" style={{ "--folder": fillOf(cat.id) } as CSSProperties} aria-hidden>
      <svg className="cab-back" viewBox="0 0 112 80" preserveAspectRatio="none">
        <path d="M2 11Q2 2 12 2H39Q44 2 48 6L52 10Q55 13 61 13H100Q110 13 110 23V66Q110 77 99 77H13Q2 77 2 66Z" />
        <path d="M12 9H34" stroke="white" strokeOpacity=".44" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      {!!apps.length && <span className="cab-sheets" />}
      <span className="cab-front">
        {apps.length ? apps.slice(0, 3).map(a => (
          <AppIcon key={a.app_id} bundleId={a.app_id} appName={a.app_name} size={23} neutralFallback />
        )) : <FolderOpen size={23} />}
      </span>
    </span>
  );
}

// ── 悬停 / 单击弹层（portal 到 body，本身是应用拖拽的放置目标） ──────────────

const FloatPanel = memo(function FloatPanel({
  folder,
  apps,
  onManage,
  menuOpen,
  mode,
  selected,
  matchedIds,
  markers,
  getFolderEl,
  getTopBoundary,
  onClose,
  onEdit,
  onArchive,
  onAppClick,
  onAppContextMenu,
}: {
  folder: CategoryRow;
  onManage: (e: React.MouseEvent) => void;
  menuOpen: boolean;
  apps: AppCategoryRow[];
  mode: "hover" | "click";
  selected: Set<string>;
  matchedIds: Set<string> | null;
  markers: Map<string, string>;
  getFolderEl: (id: string) => HTMLElement | undefined;
  /** 弹层上探的上边界（视口 Y）：分类柜根上缘，避免覆盖工具条与批量分类区。 */
  getTopBoundary: () => number;
  onClose: () => void;
  onEdit: (cat: CategoryRow) => void;
  onArchive: (cat: CategoryRow) => void;
  onAppClick: (e: React.MouseEvent, app: AppCategoryRow) => void;
  onAppContextMenu: (e: React.MouseEvent, app: AppCategoryRow) => void;
}) {
  const { setNodeRef } = useDroppable({ id: `float:${folder.id}` });
  const panelRef = useRef<HTMLDivElement | null>(null);
  const setPanelRef = useCallback((el: HTMLDivElement | null) => {
    setNodeRef(el);
    panelRef.current = el;
  }, [setNodeRef]);

  const [limit, setLimit] = useState(FOLDER_BATCH);
  const shown = useMemo(() => matchedIds ? apps.filter(a => matchedIds.has(a.app_id)) : apps, [apps, matchedIds]);
  const more = useRef<HTMLButtonElement>(null);
  // 大分类按滚动位置分段挂载，拖动预览只申请首屏图标。
  useEffect(() => {
    const end = more.current;
    if (!end || mode !== "click") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit(n => n + FOLDER_BATCH);
    }, { root: end.parentElement, rootMargin: "140px" });
    observer.observe(end);
    return () => observer.disconnect();
  }, [limit, mode, shown]);

  useLayoutEffect(() => {
    if (mode === "click") panelRef.current?.focus({ preventScroll: true });
  }, [mode]);

  // 基于触发它的文件夹方块的实际矩形定位（portal 到 body、视口坐标）。默认在方块
  // 下方左对齐；下方不足翻转到上方，上探最多到分类柜根上缘（不覆盖工具条/批量区）；
  // 左右不足向内夹紧。高度上限由 CSS max-height 55vh + 内部滚动兜住。
  // 定位走命令式（直接改 style），滚动/尺寸变化时重定位不触发整棵子树重渲。
  const place = useCallback(() => {
    const anchor = getFolderEl(folder.id);
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const r = anchor.getBoundingClientRect();
    const fr = { height: panel.offsetHeight, width: panel.offsetWidth };
    const GAP = 8;
    const MARGIN = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minTop = Math.max(MARGIN, Math.min(getTopBoundary(), vh - fr.height - MARGIN));
    let left = r.left;
    let top = r.bottom + GAP;
    if (top + fr.height > vh - MARGIN) {
      top = r.top - GAP - fr.height;
      if (top < minTop) top = minTop;
    }
    left = Math.max(MARGIN, Math.min(vw - fr.width - MARGIN, left));
    panel.style.transformOrigin = `${r.left + r.width / 2 - left}px ${top < r.top ? "bottom" : "top"}`;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;

  }, [folder.id, getFolderEl, getTopBoundary]);

  useLayoutEffect(() => {
    place();
  }, [place, apps, matchedIds, selected.size, limit]);

  // 页面滚动 / 窗口尺寸变化时重新定位：跟随文件夹方块，不停留在错误位置。
  useEffect(() => {
    window.addEventListener("scroll", place, { capture: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [place]);

  // 单击打开的浮层：点外部 / Esc 关闭，不随光标移出收回。
  useEffect(() => {
    if (mode !== "click" || menuOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (panelRef.current?.contains(e.target as Node) || getFolderEl(folder.id)?.contains(e.target as Node)) return;
      onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        getFolderEl(folder.id)?.focus({ preventScroll: true });
        onClose();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [mode, onClose, menuOpen, getFolderEl, folder.id]);

  return createPortal(
    <div ref={setPanelRef} className={`cab-float is-${mode}`} role="dialog" tabIndex={-1} aria-label={folder.name}
      onBlur={e => {
        if (mode !== "click" || menuOpen || !e.relatedTarget || e.currentTarget.contains(e.relatedTarget)) return;
        if ((e.relatedTarget as HTMLElement).closest(".cat-pick-menu, .cab-folder")) return;
        onClose();
      }}>
      <div className="cab-float-head">
        <span className="cab-dot" style={{ background: fillOf(folder.id) }} />
        <strong title={folder.name}>{folder.name}</strong>
        <span>{tr("{0} 个应用", apps.length)}</span>
        {mode === "click" && <div className="cab-float-actions">
          <button className="cat-icon-btn" aria-label={tr("编辑分类")} title={tr("编辑分类")} onClick={() => { onClose(); onEdit(folder); }}>
            <Pencil size={15} />
          </button>
          {!folder.is_system && <button className="cat-icon-btn" aria-label={tr("归档分类")} title={tr("归档分类")}
            onClick={() => { onClose(); onArchive(folder); }}><Archive size={15} /></button>}
          <button className="cat-icon-btn" aria-label={tr("关闭文件夹")} onClick={onClose}><X size={16} /></button>
        </div>}
      </div>
      {folder.description && <p title={folder.description}>{folder.description}</p>}
      <div className="cab-float-body scroll-area">
        {!shown.length && <div className="cab-float-empty">{apps.length ? tr("没有匹配的应用") : tr("暂无应用，可拖入应用归类")}</div>}
        {shown.slice(0, limit).map(a => (
          <AppTile key={a.app_id} app={a} selected={selected.has(a.app_id)} marker={markers.get(a.app_id)}
            fromFloat onClick={onAppClick} onContextMenu={onAppContextMenu} />
        ))}
        {shown.length > limit && mode === "click" && <button ref={more} className="cab-float-more"
          onClick={() => setLimit(n => n + FOLDER_BATCH)}>{tr("显示更多应用")}</button>}
      </div>
      {mode === "hover" ? <div className="cab-float-tip">{tr("松开以归入「{0}」", folder.name)}</div> :
        !!selected.size && <button className="cab-float-tip" onClick={onManage}>{tr("移动选中的")} {tr("{0} 个应用", selected.size)}<ChevronRight size={14} /></button>}
    </div>,
    document.body,
  );
});

// ── 拖拽预览 ──────────────────────────────────────────────────────────────────

function AppDragPreview({
  apps,
  markers,
}: {
  apps: AppCategoryRow[];
  markers: Map<string, string>;
}) {
  const first = apps[0];
  const shown = apps.slice(0, 3);
  return (
    <div className="cab-app cab-drag-preview">
      <div className="cab-drag-preview-icons">
        {shown.map((a) => (
          <span key={a.app_id} className="cab-drag-preview-icon">
            <AppIcon bundleId={a.app_id} appName={a.app_name} size={30} neutralFallback />
          </span>
        ))}
      </div>
      <span className="cab-app-name">{first ? displayLabel(first.app_name) : ""}</span>
      {first && markers.get(first.app_id) && (
        <span className="cab-app-marker">{markers.get(first.app_id)}</span>
      )}
      {apps.length > 1 && <span className="cab-drag-count">{apps.length}</span>}
    </div>
  );
}

function FolderDragPreview({ cat, apps }: { cat: CategoryRow; apps: AppCategoryRow[] }) {
  return (
    <div className="cab-drag-overlay-folder">
      <FolderArt cat={cat} apps={apps} />
      <strong>{cat.name}</strong>
    </div>
  );
}
