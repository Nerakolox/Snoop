import type { ReactNode } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";

interface Props {
  header: ReactNode;
  children: ReactNode;
  className?: string;
  busy?: boolean;
  stickyHeader?: boolean;
  fill?: boolean;
}

export default function PageShell({ className = "", header, children, stickyHeader, fill, busy }: Props) {
  return <div className={`page-shell ${fill ? "page-shell--fill" : ""} ${className}`}>
    <div className={`page-shell__header ${stickyHeader ? "page-shell__header--sticky" : ""}`}>{header}</div>
    <div className="page-shell__body" inert={busy}>{children}</div>
  </div>;
}

export function PauseControl({ paused, desktopPaused, disabled, onClick }: {
  paused: boolean; desktopPaused?: boolean; disabled: boolean; onClick: () => void;
}) {
  const Symbol = paused ? Play : Pause;
  return <button type="button" className="web-pause" disabled={disabled} onClick={onClick}>
    <Symbol size={14} aria-hidden />{desktopPaused ? paused ? "解除本地暂停" : "本地暂停" : paused ? "恢复采集" : "暂停采集"}
  </button>;
}

export function ReadError({ onRetry }: { onRetry: () => void }) {
  return <div className="web-error" role="alert">
    无法读取网站记录<button type="button" onClick={onRetry}><RefreshCw size={14} aria-hidden />重试</button>
  </div>;
}
