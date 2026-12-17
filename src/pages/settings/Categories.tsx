// 设置 → 应用分类。两种视图共用查询、目录快照、排序与写入队列。
import { tr } from "../../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { arrayMove } from "@dnd-kit/sortable";
import {
  AlertTriangle, Archive, ChevronLeft, LayoutGrid, List, Plus, RefreshCw, Search, Trash2, Undo2, X,
} from "lucide-react";
import SettingsDialog from "../../components/SettingsDialog";
import Tooltip from "../../components/shared/Tooltip";
import CategoryAutomation from "./CategoryAutomation";
import CategoryList from "./CategoryList";
import { Choices } from "./Controls";
import PageShell from "../../components/PageShell";
import { useTopBarTools } from "../../components/topbar/TopBarToolsContext";
import { classifyApps, getClassifyStatus, listClassifiedApps, resetAppCategory, setAppCategory, undoClassifyBatch } from "../../ai/client";
import type { AppCategoryRow, ClassifyStatus } from "../../ai/types";
import {
  createCategory, deleteCategory, getCategoryDeleteImpact,
  reorderCategories, setCategoryArchived, updateCategory,
} from "../../categories/client";
import { categoryById, getCategories, invalidateCategories, useCategories } from "../../categories/store";
import type { CategoryRow, ClassifyScope, DeleteImpact } from "../../categories/types";
import { MAX_ACTIVE_CATEGORIES } from "../../categories/constants";
import { displayHue } from "../../categories/color";
import CategoryEditor, { type EditorResult } from "./CategoryEditor";
import CategoryCabinet, { type DragUndoEntry } from "./CategoryCabinet";

export interface CategoryViewProps {
  order: CategoryRow[];
  apps: AppCategoryRow[];
  q: string;
  atLimit: boolean;
  onEdit: (category: CategoryRow | null) => void;
  onArchive: (category: CategoryRow) => void;
  onRestore: (category: CategoryRow) => void;
  onDelete: (category: CategoryRow) => void;
  onReorder: (fromId: string, targetId: string) => void;
  onAssign: (apps: AppCategoryRow[], categoryId: string) => Promise<boolean>;
  onResetApps: (apps: AppCategoryRow[]) => Promise<boolean>;
}

/** 分类页视图选择（分类柜 / 列表）的 localStorage 键。 */
const VIEW_KEY = "snoop_category_view";

// 写操作串行执行，切出分类页再进来也沿用同一队列。
let reorderQueue = Promise.resolve();

function applyCategoryOrder(rows: CategoryRow[] | null, ids: string[]): CategoryRow[] | null {
  if (!rows) return null;
  const remaining = new Map(rows.map((row) => [row.id, row]));
  const ordered: CategoryRow[] = [];
  for (const id of ids) {
    const row = remaining.get(id);
    if (row) {
      ordered.push(row);
      remaining.delete(id);
    }
  }
  ordered.push(...remaining.values());
  return ordered.every((row, index) => row === rows[index]) ? rows : ordered;
}

const viewOptions = [
  { id: "cabinet", get label() { return tr("分类柜"); }, icon: LayoutGrid },
  { id: "list", get label() { return tr("列表"); }, icon: List },
] as const;

export default function Categories({
  onBack,
  focusId,
}: {
  onBack: () => void;
  /** 深链定位到的分类 id（从概览 / 报告的分类 chip 跳进来时带上）。null = 不定位。 */
  focusId?: string | null;
}) {
  const stored = useCategories();
  const [optimisticOrder, setOptimisticOrder] = useState<{ ids: string[]; saved: boolean } | null>(null);
  const reorderRevision = useRef(0);
  const lastSavedIds = useRef<string[] | null>(null);
  // 只覆盖顺序，应用数量等字段始终跟随共享快照刷新。
  const order = useMemo(
    () => optimisticOrder ? applyCategoryOrder(stored, optimisticOrder.ids) : stored,
    [stored, optimisticOrder],
  );
  useEffect(() => {
    if (optimisticOrder?.saved && order === stored) {
      if (lastSavedIds.current === optimisticOrder.ids) lastSavedIds.current = null;
      setOptimisticOrder((current) => current === optimisticOrder ? null : current);
    }
  }, [optimisticOrder, order, stored]);

  // 从概览定位时暂时打开列表，不覆盖上一次主动选择的视图。
  const [view, setView] = useState<"cabinet" | "list">(() =>
    focusId || localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cabinet",
  );
  const search = useRef<HTMLInputElement>(null);
  const [motion] = useState(() => localStorage.getItem("page_transition_enabled") !== "false");
  useLayoutEffect(() => {
    const main = search.current?.closest(".app-main");
    if (main) main.scrollTop = 0;
  }, [view]);

  useTopBarTools([{
    key: "back",
    node: <button type="button" className="topbar__tool-btn" aria-label={tr("返回设置")} data-tauri-drag-region="false" onClick={onBack}>
      <ChevronLeft size={15} />{tr("设置")}
    </button>,
  }], [onBack]);

  useEffect(() => {
    function find(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    }
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, []);

  const [apps, setApps] = useState<AppCategoryRow[] | null>(null);
  const [writing, setWriting] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // 分类柜「拖入应用以新建分类」：先记下待归类应用，弹出新建分类编辑器，
  // 提交后拿新分类 id 再批量归类。
  const [pendingDropApps, setPendingDropApps] = useState<AppCategoryRow[] | null>(null);

  // undefined = 弹窗关闭；null = 新建；CategoryRow = 编辑
  const [editing, setEditing] = useState<CategoryRow | null | undefined>(undefined);
  const [confirmArchive, setConfirmArchive] = useState<CategoryRow | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ cat: CategoryRow; impact: DeleteImpact } | null>(null);
  const [err, setErr] = useState("");

  // 批量分类
  const [status, setStatus] = useState<ClassifyStatus | null>();
  const [classifying, setClassifying] = useState(false);
  const [classifyMsg, setClassifyMsg] = useState("");

  // 分类柜撤销提示：覆盖两种拖拽写入——
  //   1) 归类/重置（apps 记录原分类，撤销逐个还原）；
  //   2) 「拖入新建分类」（createdCategoryId 标记：撤销时除还原应用外，还要删掉新建的分类）。
  const [undoEntry, setUndoEntry] = useState<{
    apps: DragUndoEntry[];
    targetName: string;
    count: number;
    createdCategoryId?: string;
  } | null>(null);

  // 筛选
  const [q, setQ] = useState("");
  const [filterCat, setFilterCat] = useState(focusId ?? "all");
  const [filterSrc, setFilterSrc] = useState("all");

  useEffect(() => {
    if (focusId) {
      setView("list");
      setFilterCat(focusId);
      setFilterSrc("all");
      setQ("");
    }
  }, [focusId]);

  const active = useMemo(() => (order ?? []).filter((c) => !c.is_archived), [order]);
  const archived = useMemo(() => (order ?? []).filter((c) => c.is_archived), [order]);
  const editingId = editing?.id;
  // 已归档分类仍占用其色相，只排除正在编辑的分类。
  const existingHues = useMemo(
    () => (stored ?? []).filter(c => !c.is_system && c.id !== editingId)
      .map(c => displayHue(c.id, c.hue, c.custom_color)),
    [stored, editingId],
  );
  const reloadApps = useCallback(async () => {
    try {
      setApps(await listClassifiedApps());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  const reloadStatus = useCallback(async () => {
    try {
      const next = await getClassifyStatus();
      setStatus(next);
      return next;
    } catch {
      setStatus(null);
    }
  }, []);

  const load = useCallback(async () => {
    setLoadFailed(false);
    await Promise.all([invalidateCategories(), reloadApps(), reloadStatus()]);
    if (!getCategories()) setLoadFailed(true);
  }, [reloadApps, reloadStatus]);
  useEffect(() => { void load(); }, [load]);

  // 进入页面时后台可能正在分类，结束后同步文件夹和撤销入口。
  useEffect(() => {
    if (!status?.running || classifying) return;
    const timer = window.setTimeout(async () => {
      const next = await reloadStatus();
      if (next && !next.running) await Promise.all([invalidateCategories(), reloadApps()]);
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [status, classifying, reloadApps, reloadStatus]);

  /** 分类表变更后的统一收尾：作废按分类聚合的缓存、重拉分类与应用列表。 */
  const afterMutation = useCallback(async () => {
    await Promise.all([invalidateCategories(), reloadApps(), reloadStatus()]);
  }, [reloadApps, reloadStatus]);

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  // ── 分类目录操作 ──────────────────────────────────────────────────────────

  async function submitEditor(r: EditorResult) {
    const target = editing;
    const pending = pendingDropApps;
    let createdId: string | null = null;
    if (target) {
      // 仅保存用户真正修改过的字段，避免改颜色时把译名写回数据库。
      const raw = categoryById(target.id);
      const name = raw && r.name === target.name ? raw.name : r.name;
      const description = raw && r.description === target.description ? raw.description : r.description;
      await updateCategory(target.id, name, description, r.hue, r.customColor);
    } else {
      createdId = (await createCategory(r.name, r.description, r.hue, r.customColor)).id;
    }
    setEditing(undefined);
    setPendingDropApps(null);
    setErr("");
    setUndoEntry(null);
    if (createdId && !pending?.length && view === "list") {
      setFilterCat(createdId);
      setFilterSrc("all");
    }
    await afterMutation();
    if (createdId && pending?.length && await assignApps(pending, createdId)) {
      if (pending.some(a => a.category && archived.some(c => c.id === a.category))) return;
      setUndoEntry({
        apps: pending.map(app => ({ app, origCategory: app.category })),
        targetName: r.name,
        count: pending.length,
        createdCategoryId: createdId,
      });
    }
  }

  async function doArchive(cat: CategoryRow) {
    setConfirmArchive(null);
    await guard(async () => {
      await setCategoryArchived(cat.id, true);
      setUndoEntry(null);
      await afterMutation();
    });
  }

  const doRestore = useCallback(async (cat: CategoryRow) => {
    await guard(async () => {
      await setCategoryArchived(cat.id, false);
      await afterMutation();
    });
  }, [guard, afterMutation]);

  const askDelete = useCallback(async (cat: CategoryRow) => {
    await guard(async () => {
      setConfirmDelete({ cat, impact: await getCategoryDeleteImpact(cat.id) });
    });
  }, [guard]);

  async function doDelete(cat: CategoryRow) {
    setConfirmDelete(null);
    await guard(async () => {
      await deleteCategory(cat.id);
      setUndoEntry(null);
      setFilterCat(id => id === cat.id ? "all" : id);
      await afterMutation();
    });
  }

  // 分类柜与列表共用顺序预览和持久化。归档项按原相对顺序排在末尾。
  const reorder = useCallback((fromId: string, targetId: string) => {
    const from = active.findIndex((c) => c.id === fromId);
    const to = active.findIndex((c) => c.id === targetId);
    if (from < 0 || to < 0 || from === to) return;

    const ids = [...arrayMove(active, from, to), ...archived].map((c) => c.id);
    const revision = ++reorderRevision.current;
    setErr("");
    setOptimisticOrder({ ids, saved: false });

    reorderQueue = reorderQueue.then(async () => {
      try {
        await reorderCategories(ids);
        lastSavedIds.current = ids;
        await invalidateCategories();
        // 若合流到写入前发起的读取，再读取一次确认新顺序。
        const snapshot = getCategories();
        if (applyCategoryOrder(snapshot, ids) !== snapshot) await invalidateCategories();
        if (reorderRevision.current === revision) setOptimisticOrder({ ids, saved: true });
      } catch (e) {
        if (reorderRevision.current !== revision) return;
        const savedIds = lastSavedIds.current;
        setOptimisticOrder(savedIds ? { ids: savedIds, saved: true } : null);
        setErr(String(e));
      }
    });
  }, [active, archived]);

  // 单条修改与批量拖放共用串行写入。中途失败也要重新读取已成功的部分。
  async function applyAppWrites(tasks: (() => Promise<AppCategoryRow>)[]): Promise<boolean> {
    if (writing || classifying) return false;
    setWriting(true);
    setErr("");
    setClassifyMsg("");
    try {
      const updated: AppCategoryRow[] = [];
      for (const t of tasks) updated.push(await t());
      const byIdMap = new Map(updated.map((u) => [u.app_id, u]));
      setApps((rs) => rs?.map((x) => byIdMap.get(x.app_id) ?? x) ?? null);
      setUndoEntry(null);
      await Promise.all([invalidateCategories(), reloadStatus()]);
      return true;
    } catch (e) {
      setErr(String(e));
      setUndoEntry(null);
      await afterMutation();
      return false;
    } finally {
      setWriting(false);
    }
  }

  async function assignApps(list: AppCategoryRow[], categoryId: string): Promise<boolean> {
    return applyAppWrites(list.map((r) => () => setAppCategory(r.app_id, r.app_name, categoryId)));
  }

  async function resetApps(list: AppCategoryRow[]): Promise<boolean> {
    return applyAppWrites(list.map((r) => () => resetAppCategory(r.app_id, r.app_name)));
  }

  async function doUndo() {
    if (!undoEntry || writing) return;
    await guard(async () => {
      const ok = await applyAppWrites(undoEntry.apps.map(({ app, origCategory }) => () =>
        !origCategory || app.source === "builtin"
          ? resetAppCategory(app.app_id, app.app_name)
          : setAppCategory(app.app_id, app.app_name, origCategory),
      ));
      if (ok && undoEntry.createdCategoryId) {
        // 先还原应用，再移除随拖拽创建的分类。
        await setCategoryArchived(undoEntry.createdCategoryId, true);
        await deleteCategory(undoEntry.createdCategoryId);
        await afterMutation();
      }
    });
  }

  const createAndAssign = useCallback((apps: AppCategoryRow[]) => {
    setPendingDropApps(apps);
    setEditing(null);
  }, []);

  // ── 批量分类 ──────────────────────────────────────────────────────────────

  async function runClassify(s: ClassifyScope) {
    if (classifying || writing || status?.running) return;
    setErr("");
    setClassifying(true);
    setClassifyMsg("");
    try {
      const r = await classifyApps(true, s);
      if (r.classified) setUndoEntry(null);
      setClassifyMsg(r.message);
      await afterMutation();
    } catch (e) {
      setClassifyMsg(String(e));
    } finally {
      setClassifying(false);
    }
  }

  async function undoBatch() {
    if (classifying || writing) return;
    setClassifying(true);
    await guard(async () => {
      const n = await undoClassifyBatch();
      setClassifyMsg(tr("已撤销，还原 {0} 个应用", n));
      await afterMutation();
    });
    setClassifying(false);
  }

  // 手动接口只能指定分类，无法写回原始 AI 置信度。撤销前如实提示来源变化。
  const undoAsManual = undoEntry?.apps.some(e => e.app.source === "ai");
  const undoNotice = undoEntry && (
    <div className="cab-undo-bar" role="status">
      <span>{undoEntry.createdCategoryId ? tr("已新建「{0}」并归入 {1} 个应用", undoEntry.targetName, undoEntry.count)
        : undoEntry.targetName ? tr("已将 {0} 个应用移至「{1}」", undoEntry.count, undoEntry.targetName)
        : tr("已将 {0} 个应用重置为自动分类", undoEntry.count)}</span>
      <button className="pref-link" disabled={writing} onClick={doUndo}
        title={undoAsManual ? tr("原 AI 分类会以手动指定的方式还原") : undefined}>
        <Undo2 size={14} />{tr("撤销")}{undoAsManual && tr("（手动还原）")}
      </button>
      <button className="pref-icon" aria-label={tr("关闭撤销提示")} onClick={() => setUndoEntry(null)}><X size={14} /></button>
    </div>
  );
  const atLimit = active.length >= MAX_ACTIVE_CATEGORIES;
  const busy = writing || classifying || status?.running === true;
  const shared = {
    q, atLimit, onEdit: setEditing, onArchive: setConfirmArchive, onRestore: doRestore, onDelete: askDelete,
    onReorder: reorder, onAssign: assignApps, onResetApps: resetApps,
  };

  return (
    <PageShell className="settings-page categories-page" stickyHeader fill={view === "list"} header={
      <div className="pref-header cat-header" data-motion={motion}>
        <h1>{tr("应用分类")}</h1>
        {apps && <span className="cat-total">{tr("{0} 个应用", apps.length)}</span>}
        <div className="cat-search">
          <Search size={16} />
          <input ref={search} value={q} aria-label={tr("搜索应用")} placeholder={tr("搜索应用或路径")} spellCheck={false}
            onChange={e => setQ(e.target.value)}
            onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) setQ(""); }} />
          {q ? <button className="pref-icon" aria-label={tr("清空搜索")} onClick={() => { setQ(""); search.current?.focus(); }}>
            <X size={14} />
          </button> : <kbd>{document.body.dataset.platform === "macos" ? "⌘ F" : "Ctrl F"}</kbd>}
        </div>
        <Choices<"cabinet" | "list"> label={tr("分类视图")} options={[...viewOptions]} value={view}
          onChange={next => { localStorage.setItem(VIEW_KEY, next); setView(next); }} />
        <Tooltip content={atLimit ? tr("最多启用 {0} 个分类，归档后可继续新建", MAX_ACTIVE_CATEGORIES) : null}>
          <button className="pref-button cat-create" disabled={!order || atLimit || busy} onClick={() => setEditing(null)}>
            <Plus size={16} />{tr("新建分类")}
          </button>
        </Tooltip>
      </div>
    }>
      {err && <div className="pref-error cat-error" role="alert">
        <AlertTriangle size={16} /><span>{err}</span>
        <button className="pref-icon" aria-label={tr("关闭错误")} onClick={() => setErr("")}><X size={16} /></button>
      </div>}

      <CategoryAutomation status={status} busy={classifying} disabled={writing || loadFailed || !order} message={classifyMsg}
        onRun={runClassify} onUndo={undoBatch} onDismiss={() => setClassifyMsg("")} onRetry={reloadStatus} />

      {loadFailed ? <div role="alert" className="pref-error">
        {tr("无法读取应用或分类目录")}
        <button className="pref-link" onClick={load}><RefreshCw size={14} />{tr("重试")}</button>
      </div> : !apps || !order ? (
        <div className="pref-card cat-loading" role="status" aria-label={tr("正在加载应用分类")}>
          {Array.from({ length: 12 }, (_, i) => <i key={i} />)}
        </div>
      ) : (
        <div className="cat-workspace" data-motion={motion} inert={busy} aria-busy={busy}>
          {view === "list" ? (
            <CategoryList {...shared} apps={apps} order={order} filter={filterCat} setFilter={setFilterCat}
              source={filterSrc} setSource={setFilterSrc} clearSearch={() => setQ("")} />
          ) : (
            <CategoryCabinet {...shared} apps={apps} order={order} onSearch={setQ}
              onCreateFromDrop={createAndAssign} onRecordUndo={setUndoEntry} undoNotice={undoNotice} />
          )}
        </div>
      )}

      {editing !== undefined && (
        <CategoryEditor editing={editing} existingHues={existingHues} pendingCount={pendingDropApps?.length}
          onCancel={() => { setEditing(undefined); setPendingDropApps(null); }} onSubmit={submitEditor} />
      )}
      {confirmArchive && (
        <SettingsDialog title={tr("归档「{0}」", confirmArchive.name)} icon={Archive} confirm={tr("归档")}
          onConfirm={() => doArchive(confirmArchive)} onCancel={() => setConfirmArchive(null)}>
          <p>{tr("统计会把这")} <b>{confirmArchive.app_count}</b> {tr("个应用并入「其他」。自动分类和手动归类时会隐藏此分类。")}</p>
          <p>{tr("原有归属会保留，恢复分类后自动生效。")}</p>
        </SettingsDialog>
      )}
      {confirmDelete && (
        <SettingsDialog title={tr("永久删除「{0}」", confirmDelete.cat.name)} icon={Trash2} danger confirm={tr("永久删除")}
          onConfirm={() => doDelete(confirmDelete.cat)} onCancel={() => setConfirmDelete(null)}>
          <p>{tr("将把")} <b>{confirmDelete.impact.app_count}</b> {tr("个应用移回未分类，清除")} <b>{confirmDelete.impact.manual_count}</b> {tr("条手动指定记录和")} <b>{confirmDelete.impact.rule_count}</b> {tr("条内置规则。")}</p>
          <b>{tr("此操作无法撤销。")}</b>
        </SettingsDialog>
      )}

    </PageShell>
  );
}
