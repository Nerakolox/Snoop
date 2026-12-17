// 新建 / 编辑分类的弹窗 —— 名称、说明、颜色。
//
// 说明字段不是装饰：它会逐条进 AI 分类 prompt，是 AI 判断归属的唯一依据。
// 所以输入框的提示语要把这件事讲清楚，用户才知道该往里写什么。

import { tr } from "../../i18n";
import { useMemo, useState } from "react";
import { AlertTriangle, Folder, RotateCcw } from "lucide-react";
import Modal, { ModalClose } from "../../components/shared/Modal";
import {
  categoryColor, defaultSeed, forbiddenReason,
  hexToOklch,
  isHueAllowed,
  pickNewHue,
} from "../../categories/color";
import type { CategoryRow } from "../../categories/types";
import CategoryColorPicker from "./CategoryColorPicker";

export interface EditorResult {
  name: string;
  description: string;
  hue: number;
  customColor: string | null;
}

const REASON_TEXT: Record<"intensity" | "accent", string> = {
  get intensity() { return tr("该色相已被活跃强度色阶占用"); },
  get accent() { return tr("该色相已被品牌色占用"); },
};

export default function CategoryEditor({
  /** null = 新建 */
  editing,
  /** 现有全部分类的色相（**含已归档**），用于给新分类挑一个不撞的色。 */
  existingHues,
  pendingCount,
  onCancel,
  onSubmit,
}: {
  editing: CategoryRow | null;
  existingHues: number[];
  pendingCount?: number;
  onCancel: () => void;
  onSubmit: (r: EditorResult) => Promise<void>;
}) {
  const defaultHue = useMemo(
    () => (editing ? editing.hue : pickNewHue(existingHues)),
    [editing, existingHues],
  );

  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [hue, setHue] = useState(defaultHue);
  const [customColor, setCustomColor] = useState<string | null>(editing?.custom_color ?? null);
  // 用户选了禁区里的颜色 → 先拦一道，讲清楚为什么，坚持要用再存 customColor。
  const [pendingForbidden, setPendingForbidden] = useState<{ hex: string; reason: string } | null>(
    null,
  );

  function applyHue(h: number) {
    setHue(Math.round(h * 10) / 10);
    setCustomColor(null);
    setPendingForbidden(null);
  }

  function handlePick(hex: string) {
    const o = hexToOklch(hex);
    if (!o) return;
    if (isHueAllowed(o.h)) {
      // 落在允许弧内：只取色相存进去，仍然跟随主题（深浅两态自动适配）。
      setHue(Math.round(o.h * 10) / 10);
      setCustomColor(null);
      setPendingForbidden(null);
      return;
    }
    const reason = forbiddenReason(o.h);
    setPendingForbidden({ hex, reason: REASON_TEXT[reason ?? "accent"] });
  }

  function confirmForbidden() {
    if (!pendingForbidden) return;
    setCustomColor(pendingForbidden.hex);
    setPendingForbidden(null);
  }

  function resetColor() {
    setCustomColor(null);
    setHue(defaultSeed(editing?.id) ?? pickNewHue(existingHues));
    setPendingForbidden(null);
  }

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!name.trim() || saving || pendingForbidden) return;
    setSaving(true);
    try {
      await onSubmit({ name: name.trim(), description: description.trim(), hue, customColor });
    } catch (e) {
      setSaving(false);
      setError(String(e));
    }
  }

  return (
    <Modal className="pref-dialog cat-editor" titleId="cat-editor-title" busy={saving} onDismiss={onCancel}>
      {dismiss => <>
        <header className="modal-head">
          <h2 id="cat-editor-title" className="modal-title">
            <Folder size={22} strokeWidth={1.5} fill="currentColor"
              style={{ color: editing?.is_system ? "var(--neutral-3)" : categoryColor(hue, customColor, editing?.id) }} />
            {editing ? tr("编辑分类") : tr("新建分类")}
          </h2>
          <ModalClose onClick={dismiss} disabled={saving} />
        </header>
        <div className="cat-editor-fields modal-scroll scroll-area">
          {!!pendingCount && <p>{tr("创建后将把选中的 {0} 个应用移入此分类。", pendingCount)}</p>}
          <label className="cat-field">
            {tr("名称")}
            <input value={name} placeholder={tr("例如，写作")} data-initial-focus onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit(); }} />
          </label>
          <label className="cat-field">
            {tr("分类说明")}
            <textarea value={description} rows={3} onChange={e => setDescription(e.target.value)}
              placeholder={tr("例如，写作软件、Markdown 编辑器和校对工具")} />
            <small>{tr("AI 会根据分类说明判断应用归属。")}</small>
          </label>
          {editing?.is_system ? <p>{tr("系统分类在统计中使用固定的中性色。")}</p> : <>
            <div className="pref-heading">
              {tr("分类颜色")}
              <button className="pref-link" onClick={resetColor}><RotateCcw size={13} />{tr("重置为默认色")}</button>
            </div>
            <CategoryColorPicker id={editing?.id} hue={hue} customColor={customColor} existingHues={existingHues}
              pending={!!pendingForbidden} onApplyHue={applyHue} onPickHex={handlePick} />
            {customColor && <p>{tr("自定义颜色")} {customColor} {tr("在深浅主题下保持一致。")}</p>}
            {pendingForbidden && (
              <div className="cat-color-warn" role="alert">
                <AlertTriangle size={16} />{pendingForbidden.reason}
                <button className="pref-link" onClick={() => setPendingForbidden(null)}>{tr("放弃此色")}</button>
                <button className="pref-link" onClick={confirmForbidden}>{tr("仍要使用")}</button>
              </div>
            )}
          </>}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer className="modal-actions">
          <button type="button" className="modal-btn" disabled={saving} onClick={dismiss}>{tr("取消")}</button>
          <button type="button" className="modal-btn" data-action="primary" disabled={!name.trim() || saving || !!pendingForbidden}
            onClick={submit}>{saving ? tr("保存中…") : editing ? tr("保存") : tr("创建")}</button>
        </footer>
      </>}
    </Modal>
  );
}
