import { useId, useLayoutEffect, useRef } from 'react';
import { TriangleAlert } from 'lucide-react';
import '../ui-styles/confirm.css';

export interface Confirmation { title: string; description: string; action: string; note?: string }

export default function ConfirmDialog({ prompt, close, confirm }: {
  prompt: Confirmation;
  close: () => void;
  confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="confirm-dialog" aria-labelledby={`${id}title`} aria-describedby={`${id}copy`}
      onCancel={e => { e.preventDefault(); close(); }}>
      <h2 id={`${id}title`}><TriangleAlert aria-hidden />{prompt.title}</h2>
      <div id={`${id}copy`}>
        <p>{prompt.description}</p>
        <p>{prompt.note ?? '此操作无法撤销。建议先导出 JSON 明细备份。'}</p>
      </div>
      <div className="confirm-actions">
        <button type="button" onClick={close}>取消</button>
        <button type="button" className="confirm-danger" onClick={() => { close(); confirm(); }}>
          {prompt.action}
        </button>
      </div>
    </dialog>
  );
}
