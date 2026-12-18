/**
 * 导出成图对话框 —— 预览 + 保存。
 *
 * 预览与导出走**同一个** <ReportSheet>（foreignObject 方案的优势：所见即所得）。
 * 纸张固定 1080px 宽，预览可在整张和适合宽度之间切换。
 * 保存时取 `.rsheet` 根节点的 offsetWidth/offsetHeight 作为 canvas 尺寸，生成真 1080×H PNG，
 * 预览缩放不影响导出像素。标题与保存按钮固定，只有预览区滚动。
 *
 * 复用报告已解析的图标，等图标就绪后才渲染纸张并启用保存。
 */

import { tr } from "../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { Download, Maximize, MoveHorizontal, RefreshCw } from "lucide-react";
import Modal, { ModalClose } from "../components/shared/Modal";
import { useToast } from "../components/shared/Toast";
import type { ReportView } from "./types";
import { captureNodeAsPng } from "./export";
import { EXPORT_WIDTH } from "./format";
import { saveReportPng } from "./client";
import type { ResolvedIconMap } from "./icons";
import ReportSheet from "./sheet/ReportSheet";
import sheetCss from "./sheet/sheet.css?inline";

const PREVIEW_INSET = 20;

const KIND_CN: Record<ReportView["report_type"], string> = {
  get day() { return tr("日报"); },
  get week() { return tr("周报"); },
  get month() { return tr("月报"); },
};

/** 各报的规范化周期日期，作为建议文件名的日期段。 */
function canonicalDate(detail: ReportView): string {
  if (detail.report_type === "day") return detail.data.date;
  if (detail.report_type === "week") return detail.data.week_start;
  return detail.data.month_start;
}

export default function ExportDialog({
  detail,
  icons,
  note,
  onClose,
}: {
  detail: ReportView;
  icons: ResolvedIconMap | null;
  note: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardH, setCardH] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);

  const previewRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(false);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });

  // 只缩放预览。度量原稿和可视区域，调整窗口或错误提示出现时仍能看全整张。
  useLayoutEffect(() => {
    const preview = previewRef.current;
    const sheet = cardRef.current?.querySelector<HTMLElement>(".rsheet");
    if (!preview || !sheet) return;
    const measure = () => {
      setCardH(sheet.offsetHeight);
      setBounds({
        width: preview.clientWidth - 2 * PREVIEW_INSET,
        height: preview.clientHeight - 2 * PREVIEW_INSET,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [icons, detail]);

  const scale = Math.min(bounds.width / EXPORT_WIDTH, fit && cardH ? bounds.height / cardH : 1);

  async function handleSave() {
    const root = cardRef.current?.querySelector<HTMLElement>(".rsheet");
    if (!root) return;
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    setCapturing(true);
    setError(null);
    try {
      const pngBase64 = await captureNodeAsPng(root, width, height, sheetCss);
      const name = `Snoop-${KIND_CN[detail.report_type]}-${canonicalDate(detail)}.png`;
      const savedPath = await saveReportPng(pngBase64, name);
      if (savedPath) {
        toast.show({ message: tr("已保存：{0}", savedPath) });
        onClose();
      }
      // savedPath === null → 用户在系统保存框里取消了，留在对话框里不动。
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCapturing(false);
    }
  }

  return (
    <Modal className="export-dialog" titleId="export-title" onDismiss={onClose} busy={capturing}>
      {dismiss => <>
        <header className="modal-head">
          <h2 id="export-title" className="modal-title">{tr("导出成图")}</h2>
          <button type="button" className="export-fit" disabled={!cardH}
            onClick={() => setFit(!fit)}>
            {fit ? <><MoveHorizontal size={15} />{tr("适合宽度")}</> : <><Maximize size={14} />{tr("查看整张")}</>}
          </button>
          <ModalClose onClick={dismiss} disabled={capturing} />
        </header>
        <div className="export-dialog__preview-scroll scroll-area modal-scroll" ref={previewRef}
          style={{ padding: PREVIEW_INSET }} tabIndex={0} aria-label={tr("报告预览")}>
          {icons ? (
            <div className="export-dialog__preview" style={{
              width: Math.round(EXPORT_WIDTH * scale),
              height: Math.round(cardH * scale),
            }}>
              <div className="export-dialog__scaled" ref={cardRef} style={{ transform: `scale(${scale})` }}>
                <ReportSheet detail={detail} icons={icons} note={note} />
              </div>
            </div>
          ) : (
            <div role="status" className="export-dialog__loading">{tr("正在准备应用图标…")}</div>
          )}
        </div>
        {error && <p role="alert" className="modal-error">{error}</p>}
        <footer className="modal-actions">
          <span className="export-size">{cardH > 0 && `${EXPORT_WIDTH} × ${cardH} px`}</span>
          <button type="button" className="modal-btn" disabled={capturing} onClick={dismiss}>{tr("取消")}</button>
          <button type="button" className="modal-btn" data-action="primary" onClick={handleSave}
            aria-busy={capturing} disabled={capturing || !icons || !cardH}>
            {capturing ? <><RefreshCw size={15} className="modal-spin" />{tr("生成中…")}</> : <><Download size={15} />{tr("保存 PNG")}</>}
          </button>
        </footer>
      </>}
    </Modal>
  );
}
