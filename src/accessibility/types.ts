export type AccessibilityStatus = {
  revision: number;
  permission_granted: boolean | null;
  listener: "starting" | "running" | "recovering" | "stopped";
  elevated_window: { app_name: string; timestamp_ms: number } | null;
  granted: boolean;
  reason:
    | "starting"
    | "listener_disabled"
    | "granted"
    | "untrusted"
    | "listener_stopped"
    | "listener_error"
    | "linux_x11_unavailable"
    | "linux_wayland_waiting"
    | "linux_wayland_focus"
    | "linux_unsupported"
    | "linux_input_unavailable";
};

/** 开发预览通道：Dev →「弹窗预览」派发，detail 为 null 表示退出预览。 */
export const ACCESSIBILITY_PREVIEW_EVENT = "snoop:accessibility-preview";
export type AccessibilityPreviewDetail = AccessibilityStatus | null;

export function bannerKind(status: AccessibilityStatus | null, dismissed: boolean) {
  if (!status || status.listener === "starting") return null;
  if (!status.granted) return status.reason === "untrusted" ? "permission" : "listener";
  return !dismissed && status.elevated_window ? "elevated" : null;
}

export function newerStatus(current: AccessibilityStatus | null, next: AccessibilityStatus) {
  return !current || next.revision > current.revision ? next : current;
}
