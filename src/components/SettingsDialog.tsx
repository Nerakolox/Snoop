import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export default function SettingsDialog({ title, icon: Icon, confirm, danger, children, onConfirm, onCancel }: {
  title: string;
  icon?: LucideIcon;
  confirm: string;
  danger?: boolean;
  children: ReactNode;
  onConfirm: () => void;
  onCancel?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const dismiss = onCancel ?? onConfirm;
  return (
    <dialog className="pref-dialog" ref={ref} aria-labelledby="pref-confirm-title"
      aria-describedby="pref-confirm-description" onCancel={dismiss}
      onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
      <div>
        <h2 id="pref-confirm-title">{Icon && <Icon size={19} />}{title}</h2>
        <div id="pref-confirm-description">{children}</div>
        <div className="pref-actions">
          {onCancel && <button className="pref-button" onClick={onCancel}>取消</button>}
          <button className="pref-button" data-action={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}
