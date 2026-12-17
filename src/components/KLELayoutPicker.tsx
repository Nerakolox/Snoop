/**
 * KLE 配列选择器
 * 内置配列构建期内联；用户可从 keyboard-layout-editor.com 导出的 JSON 导入自定义配列。
 */

import { tr } from "../i18n";
import { useState, useEffect, useRef, useMemo } from "react";
import SettingsDialog from "./SettingsDialog";
import { Check, ChevronLeft, ChevronRight, CircleAlert, ExternalLink, Keyboard, Plus, Trash2, X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parseKLE, type KLEKey } from "../kleParser";
import KLELayoutPreview from "./KLELayoutPreview";
import Tooltip from "./shared/Tooltip";
import {
  getAllLayouts,
  getLayoutById,
  addCustomLayout,
  removeCustomLayout,
  validateKleJson,
  getSavedLayoutId,
  saveLayoutId,
  type LayoutEntry,
} from "../layouts";

type KLELayoutPickerProps = {
  value: string;
  onChange: (layoutId: string) => void;
};

type ImportDraft = {
  data: any[];
  previewKeys: KLEKey[];
  unsupportedFeatures: string[];
};

export default function KLELayoutPicker({ value, onChange }: KLELayoutPickerProps) {
  const [layouts, setLayouts] = useState<LayoutEntry[]>(() => getAllLayouts());
  const [currentPage, setCurrentPage] = useState(0);
  const [importError, setImportError] = useState<string | null>(null);
  const [showImportIntro, setShowImportIntro] = useState(false);
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const itemsPerPage = 3;
  const totalPages = Math.max(1, Math.ceil(layouts.length / itemsPerPage));
  const visibleLayouts = layouts.slice(
    currentPage * itemsPerPage,
    (currentPage + 1) * itemsPerPage
  );

  // 预览缓存：id → KLEKey[]
  const previews = useMemo(() => {
    const map = new Map<string, KLEKey[]>();
    for (const l of layouts) {
      try {
        map.set(l.id, parseKLE(l.data).keys.filter(k => !k.decal));
      } catch {
        map.set(l.id, []);
      }
    }
    return map;
  }, [layouts]);

  // 选中项翻页
  useEffect(() => {
    const index = layouts.findIndex((l) => l.id === value);
    if (index >= 0) {
      setCurrentPage(Math.floor(index / itemsPerPage));
    }
  }, [value, layouts]);

  function refreshLayouts() {
    setLayouts(getAllLayouts());
  }

  function openImportIntro() {
    setImportError(null);
    setShowImportIntro(true);
  }

  function proceedToFilePicker() {
    setShowImportIntro(false);
    // 等 overlay 卸载后再打开系统文件框，避免 blur/focus 冲突
    setTimeout(() => fileInputRef.current?.click(), 0);
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // 允许下次选同一文件
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const result = validateKleJson(json);
      if (!result.ok) {
        setImportError(tr("不是有效的 KLE 配列文件：{0}", result.reason));
        return;
      }
      const suggested = file.name.replace(/\.json$/i, "");
      setImportDraft({
        data: json,
        previewKeys: result.keys.filter(k => !k.decal),
        unsupportedFeatures: result.unsupportedFeatures,
      });
      setDraftName(suggested);
    } catch (err) {
      setImportError(tr("无法解析 JSON：{0}", (err as Error).message ?? err));
    }
  }

  function confirmImport() {
    if (!importDraft) return;
    const entry = addCustomLayout(draftName, importDraft.data);
    setImportDraft(null);
    setDraftName("");
    refreshLayouts();
    onChange(entry.id);
  }

  function cancelImport() {
    setImportDraft(null);
    setDraftName("");
  }

  function doDelete(id: string) {
    removeCustomLayout(id);
    setConfirmDelete(null);
    // 如果删除的是当前选中项，回落到第一个内置
    if (value === id) {
      const remaining = getAllLayouts();
      const fallback = remaining.find((l) => l.source === "builtin") ?? remaining[0];
      if (fallback) onChange(fallback.id);
    }
    refreshLayouts();
  }

  function goToPrevPage() {
    setCurrentPage((p) => Math.max(0, p - 1));
  }

  function goToNextPage() {
    setCurrentPage((p) => Math.min(totalPages - 1, p + 1));
  }

  return (
    <div className="pref-card pref-layout-picker">
      <div className="pref-heading">
        <h2>{tr("键盘配列")}</h2>
        <div className="pref-actions">
          {totalPages > 1 && (
            <>
              <button className="pref-icon" aria-label={tr("上一页配列")} onClick={goToPrevPage} disabled={currentPage === 0}>
                <ChevronLeft size={16} />
              </button>
              <span>{currentPage + 1} / {totalPages}</span>
              <button className="pref-icon" aria-label={tr("下一页配列")} onClick={goToNextPage} disabled={currentPage >= totalPages - 1}>
                <ChevronRight size={16} />
              </button>
            </>
          )}
          <button className="pref-button" onClick={openImportIntro}>
            <Plus size={16} />{tr("导入配列")}
          </button>
        </div>
      </div>
      <div className="pref-layout-options" key={currentPage} data-columns={Math.min(layouts.length, itemsPerPage)}>
        {visibleLayouts.map(layout => {
          const keys = previews.get(layout.id) ?? [];
          const name = layout.id === "104" ? tr("全尺寸") : layout.name;
          return (
            <div key={layout.id}>
              <button type="button" className="pref-layout" aria-pressed={layout.id === value}
                onClick={() => onChange(layout.id)}>
                <span className="pref-layout-preview">
                  <KLELayoutPreview keys={keys} width={260} height={92} framed />
                </span>
                <span className="pref-theme-label">
                  <Tooltip content={name}><span>{name}</span></Tooltip>
                  <small>{tr("{0} 个键", keys.length)}</small>
                  <i><Check size={12} /></i>
                </span>
              </button>
              {layout.source === "custom" && (
                <Tooltip content={tr("删除自定义配列")}>
                  <button className="pref-icon pref-layout-delete" aria-label={tr("删除配列 {0}", name)}
                    onClick={() => setConfirmDelete(layout.id)}><X size={14} /></button>
                </Tooltip>
              )}
            </div>
          );
        })}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleFileSelected}
        style={{ display: "none" }}
      />

      {showImportIntro && (
        <SettingsDialog title={tr("导入自定义配列")} icon={Keyboard} confirm={tr("选择 JSON 文件")}
          onCancel={() => setShowImportIntro(false)} onConfirm={proceedToFilePicker}>
          <p>{tr("选择用 Keyboard Layout Editor 制作的配列。编辑完成后，点击网站右上角的「Download JSON」即可下载。")}</p>
          <button className="pref-link" onClick={() => openUrl("https://www.keyboard-layout-editor.com")}>
            keyboard-layout-editor.com<ExternalLink size={14} />
          </button>
        </SettingsDialog>
      )}
      {importError && (
        <SettingsDialog title={tr("导入失败")} icon={CircleAlert} confirm={tr("好的")} onConfirm={() => setImportError(null)}>
          <p>{importError}</p>
          <p>{tr("请从 Keyboard Layout Editor 导出 JSON 文件后再试。")}</p>
        </SettingsDialog>
      )}
      {importDraft && (
        <SettingsDialog title={tr("导入配列")} icon={Keyboard} confirm={tr("导入")} onConfirm={confirmImport} onCancel={cancelImport}>
          <div className="pref-import-preview">
            <KLELayoutPreview keys={importDraft.previewKeys} width={260} height={92} framed />
          </div>
          <p>{tr("已识别")} {importDraft.previewKeys.length} {tr("个按键，给配列起个名字。")}</p>
          {importDraft.unsupportedFeatures.length > 0 && (
            <p>{tr("检测到")} {importDraft.unsupportedFeatures.join(tr("、"))}{tr("，异形键和旋转配列将按矩形近似显示。")}</p>
          )}
          <input aria-label={tr("配列名")} value={draftName} placeholder={tr("配列名")} onChange={e => setDraftName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) confirmImport(); }} />
        </SettingsDialog>
      )}
      {confirmDelete && (
        <SettingsDialog title={tr("删除自定义配列？")} icon={Trash2} confirm={tr("删除")} danger
          onConfirm={() => doDelete(confirmDelete)} onCancel={() => setConfirmDelete(null)}>
          {tr("确认删除「{0}」？此操作不可撤销。", getLayoutById(confirmDelete)?.name ?? tr("该配列"))}
        </SettingsDialog>
      )}
    </div>
  );
}

// ---- 兼容旧调用点（页面在使用这几个导出） ----

export function getSavedLayout(): string {
  return getSavedLayoutId();
}

export function saveLayout(layoutId: string): void {
  saveLayoutId(layoutId);
}

/**
 * 加载配列 JSON（现从内置/自定义注册中心取，不再走 fetch）。
 */
export async function loadLayoutJSON(layoutId: string): Promise<any> {
  const entry = getLayoutById(layoutId);
  if (!entry) throw new Error(`Layout not found: ${layoutId}`);
  return entry.data;
}
