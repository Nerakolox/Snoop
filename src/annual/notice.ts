import { useSyncExternalStore } from "react";
import { useToday } from "../store/context";

// 随版本发布，不在元旦自动切到尚未发布的新一期。
export const ANNUAL_YEAR = 2026;
const FEATURE_END = `${ANNUAL_YEAR + 1}-01-15`;

// 只记录是否看过本期邀请，与封存状态、应用版本无关。
const key = `annual_notice_seen_${ANNUAL_YEAR}`;
const listeners = new Set<() => void>();
let pending = true;
try {
  pending = localStorage.getItem(key) !== "true";
} catch {
  // 存储不可用时仍允许在本次运行内关闭提醒。
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAnnualNotice() {
  // 全局本地日历在跨午夜和休眠唤醒时同步。到期只撤下推荐，不限制年报归档。
  const featured = useToday() < FEATURE_END;
  const unread = useSyncExternalStore(subscribe, () => pending);
  return { featured, showNotice: featured && unread };
}

export function dismissAnnualNotice() {
  if (!pending) return;
  pending = false;
  try {
    localStorage.setItem(key, "true");
  } catch {
    // 只保留本次运行的已读状态。
  }
  listeners.forEach((notify) => notify());
}
