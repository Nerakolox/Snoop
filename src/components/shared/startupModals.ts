import { useEffect, useState } from "react";
import { isWindowHidden, onWindowVisibilityChange } from "../../utils/windowVisibility";

// 数据库就绪后才挂载 App。延迟只控制最早展示时间，不决定排队顺序。
const prompts = {
  onboarding: { priority: 1, delay: 900 },
  update: { priority: 2, delay: 1200 },
  changelog: { priority: 3, delay: 1400 },
  qq: { priority: 4, delay: 450 },
  feature: { priority: 5, delay: 350 },
};
type Prompt = keyof typeof prompts;
interface Request {
  priority: number;
  readyAt: number;
  open: () => void;
}

const queue = new Set<Request>();
let active: Request | null = null;
let timer: number | undefined;
let stopWatching: (() => void) | undefined;

function scheduleNext() {
  window.clearTimeout(timer);
  stopWatching?.();
  stopWatching = undefined;
  if (active || !queue.size) return;
  const next = [...queue].sort((a, b) => a.priority - b.priority)[0];
  function tryOpen() {
    // 开机自启可能只驻留托盘，不能在后台消耗一次性提示。
    if (isWindowHidden()) {
      stopWatching = onWindowVisibilityChange(scheduleNext);
      return;
    }
    // 手动弹窗、年度手账等不入队，也不能被自动提示抢走焦点。
    if (document.querySelector('dialog[open], [aria-modal="true"], #root[inert]')) {
      timer = window.setTimeout(tryOpen, 400);
      return;
    }
    // 先占位，再通知 React 渲染；不能等 dialog 挂到 DOM 上才算占用。
    active = next;
    next.open();
  }
  // 即使已过最早展示时间，切换弹窗也留一点间隔，避免连点误触。
  timer = window.setTimeout(tryOpen, Math.max(300, next.readyAt - Date.now()));
}

/** 返回的清理函数同时负责取消排队和归还已占用的展示位。 */
export function requestStartupModal(kind: Prompt, open: () => void) {
  const { priority, delay } = prompts[kind];
  const request = { priority, readyAt: Date.now() + delay, open };
  queue.add(request);
  scheduleNext();
  return () => {
    if (!queue.delete(request)) return;
    if (active === request) active = null;
    scheduleNext();
  };
}

/** 从需要展示到弹窗退场，requested 应一直为 true。卸载或撤回时自动放行下一项。 */
export function useStartupModal(kind: Prompt, requested: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!requested) {
      setVisible(false);
      return;
    }
    return requestStartupModal(kind, () => setVisible(true));
  }, [kind, requested]);
  return requested && visible;
}
