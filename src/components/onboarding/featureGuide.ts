import { LAST_RUN_KEY } from "../../changelog/appVersion";
import { readFirstRunStage } from "./firstRun";

// 每个功能独立记录进度，不随应用版本重置。pending 允许托盘期间的提示在重启后续接。
const stages = ["new", "settings", "discovered", "pending", "done"] as const;
// showing 只在界面中存在，实际展示过就落盘为 done，短暂的服务中断也不应重弹。
export type GuideStage = typeof stages[number] | "showing";
export type FeatureStatus = "unavailable" | "available" | "active" | "used";

export function readGuide(id: string) {
  try {
    const saved = localStorage.getItem(`snoop.featureGuide.${id}`);
    const stage = stages.find(value => value === saved);
    // 挂载时取快照，更新日志随后会覆盖上次运行版本。
    const returning = readFirstRunStage() !== "tour" && !!localStorage.getItem(LAST_RUN_KEY);
    return { stage, announce: returning && !stage };
  } catch {
    return { stage: undefined, announce: false };
  }
}

export function saveGuide(id: string, stage: GuideStage) {
  try {
    localStorage.setItem(`snoop.featureGuide.${id}`, stage === "showing" ? "done" : stage);
  } catch { /* 本次会话仍按内存中的进度展示。 */ }
}

export function advanceGuide(
  stage: GuideStage | undefined,
  status: FeatureStatus,
  options: { announce: boolean; wasAvailable: boolean; inSettings: boolean },
): GuideStage | undefined {
  if (stage === "done" || status === "used") return "done";
  if (stage === "showing") return status === "active" ? "showing" : "done";
  if (status === "unavailable") return stage;
  if (status === "active") {
    // 启动时已有来源的用户不用补弹，仅提示本次会话中新启用的功能。
    return stage === "pending" || options.wasAvailable ? "pending" : "done";
  }
  if (stage === "pending") return "done";
  const current = stage ?? (options.announce ? "new" : "discovered");
  return options.inSettings && current === "new" ? "settings" : current;
}
