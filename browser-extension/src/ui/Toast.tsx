import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import '../ui-styles/controls.css';

export interface Notice { text: string; error?: boolean; action?: { label: string; run: () => void } }

/** 底部提示。悬停或聚焦时不消失；错误要手动关闭。 */
export default function Toast({ notice, close }: { notice: Notice; close: () => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || notice.error) return;
    const timer = window.setTimeout(close, 5000);
    return () => clearTimeout(timer);
  }, [notice, held, close]);
  const { text, error, action } = notice;
  return createPortal(<div className="toast" role={error ? 'alert' : 'status'} data-error={!!error}
    onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
    onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    {error ? <CircleAlert size={16} aria-hidden /> : <CircleCheck size={16} aria-hidden />}
    <span>{text}</span>
    {action && <button type="button" className="toast-action" onClick={() => { close(); action.run(); }}>{action.label}</button>}
    <button type="button" className="toast-close" aria-label="关闭提示" onClick={close}><X size={14} aria-hidden /></button>
  </div>, document.body);
}
