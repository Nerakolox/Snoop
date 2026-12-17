// 概览、规律在展开时读取应用的当前归属。设置列表已经持有快照和写入队列，直接复用。
import { tr } from "../../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Tag } from "lucide-react";
import { listClassifiedApps, setAppCategory } from "../../ai/client";
import type { AppCategoryRow } from "../../ai/types";
import { assignableCategories, fillOf, invalidateCategories, labelOf, useCategories } from "../../categories/store";
import { ID_UNCATEGORIZED } from "../../categories/constants";
import { useContextActions } from "../../store/context";
import CategoryMenu from "./CategoryMenu";

type Props = { appId: string; appName: string; assignment?: {
  app: AppCategoryRow;
  label: string;
  onAssign: (id: string | null) => void;
} };

export default function CategoryPicker({ appId, appName, assignment }: Props) {
  const cats = useCategories();
  const actions = useContextActions();
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<"first" | "last" | "current" | "pointer" | null>(null);
  const [current, setCurrent] = useState<AppCategoryRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(""), 1250);
    return () => window.clearTimeout(timer);
  }, [saved]);

  function close(restore: boolean) {
    setOpen(null);
    if (restore) button.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open || assignment) return;
    let cancelled = false;
    setSaved("");
    setCurrent(null);
    setLoading(true);
    setError("");
    listClassifiedApps().then(rows => {
      if (!cancelled) setCurrent(rows.find(r => r.app_id === appId) ?? null);
    }).catch(() => {
      if (!cancelled) setError(tr("无法读取归属，仍可手动指定分类。"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [open, appId, assignment]);

  async function choose(id: string | null) {
    if (busy) return;
    if (assignment) {
      close(true);
      assignment.onAssign(id);
      return;
    }
    if (!id) return;
    setBusy(true);
    setError("");
    try {
      await setAppCategory(appId, appName, id);
      await invalidateCategories();
      setSaved(tr("已将 {0} 移至「{1}」", appName, labelOf(id)));
      const menu = document.getElementById(menuId);
      close(!!menu && (document.activeElement === document.body || menu.contains(document.activeElement)));
    } catch (e) {
      setError(tr("保存失败，{0}", String(e)));
    } finally {
      setBusy(false);
    }
  }

  const item = assignment?.app ?? current ?? { app_id: appId, app_name: appName, source: null, category: null };
  return (
    <>
      <button ref={button} type="button"
        className={assignment ? "cat-choice cat-assign-trigger" : `cat-pick-btn${open ? " is-open" : ""}`}
        data-saved={!!saved}
        title={assignment?.label ?? (saved || tr("修改 {0} 的分类", appName))}
        aria-label={assignment ? tr("{0} 的分类", appName) : tr("改分类：{0}", appName)}
        aria-haspopup="dialog" aria-expanded={!!open} aria-controls={open ? menuId : undefined}
        onKeyDown={e => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen(e.key === "ArrowDown" ? "first" : "last");
        }}
        onClick={e => setOpen(open ? null : e.detail === 0 ? "current" : "pointer")}>
        {assignment ? <>
          <i className="cab-dot" style={{ background: fillOf(item.category ?? ID_UNCATEGORIZED) }} />
          <span>{assignment.label}</span><ChevronDown size={13} />
        </> : saved ? <Check size={15} strokeWidth={2.5} /> : <Tag size={14} />}
      </button>
      {saved && <span className="cat-pick-announcement" role="status">{saved}</span>}
      {open && button.current && (
        <CategoryMenu id={menuId} anchor={button.current} items={[item]} categories={assignableCategories(cats)}
          initialFocus={open === "pointer" ? undefined : open} loading={loading} busy={busy} error={error}
          onChoose={choose} onClose={close}
          onManage={assignment ? undefined : () => {
            close(false);
            actions.navigate({ page: "settings", settingsSub: "categories", focusCategory: null });
          }} />
      )}
    </>
  );
}
