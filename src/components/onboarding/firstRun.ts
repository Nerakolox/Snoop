const ONBOARDING_COMPLETED_KEY = "snoop.onboarding.completed";
const INVITE_PENDING_KEY = "snoop.qqGroupInvite.pending";

export function readFirstRunStage(): "tour" | "invite" | null {
  try {
    if (localStorage.getItem(ONBOARDING_COMPLETED_KEY) !== "true") return "tour";
    // 只续接被更新重启等打断的邀请，不给已经用过旧版的用户补弹。
    return localStorage.getItem(INVITE_PENDING_KEY) === "true" ? "invite" : null;
  } catch {
    return "tour";
  }
}

export function markTourCompleted(invite = true) {
  try {
    localStorage.setItem(ONBOARDING_COMPLETED_KEY, "true");
    if (invite) localStorage.setItem(INVITE_PENDING_KEY, "true");
    else localStorage.removeItem(INVITE_PENDING_KEY);
  } catch {}
}

// 邀请实际展示后才清除待办，排队期间退出不会丢失。
export function markInviteShown() {
  try {
    localStorage.removeItem(INVITE_PENDING_KEY);
  } catch {}
}
