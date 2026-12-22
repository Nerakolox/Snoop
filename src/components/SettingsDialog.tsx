import { tr } from "../i18n";
import type { ReactNode } from "react";
import { Info, type LucideIcon } from "lucide-react";
import Modal from "./shared/Modal";

export default function SettingsDialog({ title, icon: Icon = Info, confirm, cancel, danger, busy, children, onConfirm, onCancel }: {
  title: string;
  icon?: LucideIcon;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  busy?: boolean;
  children: ReactNode;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  return (
    <Modal className={`pref-dialog confirm-dialog${danger ? " is-danger" : ""}`}
      titleId="pref-confirm-title" descriptionId="pref-confirm-description" busy={busy} onDismiss={onCancel ?? onConfirm}>
      {dismiss => <>
        <div className="confirm-content modal-scroll scroll-area">
          <h2 id="pref-confirm-title" className="modal-title">
            <span className="confirm-icon"><Icon size={21} /></span>{title}
          </h2>
          <div id="pref-confirm-description">{children}</div>
        </div>
        <footer className="modal-actions">
          {onCancel && <button type="button" className="modal-btn" data-initial-focus={danger || undefined}
            disabled={busy} onClick={dismiss}>{cancel ?? tr("取消")}</button>}
          <button type="button" className="modal-btn" data-action={danger ? "danger" : "primary"}
            disabled={busy} onClick={onConfirm}>{confirm}</button>
        </footer>
      </>}
    </Modal>
  );
}
