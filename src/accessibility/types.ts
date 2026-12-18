export type AccessibilityStatus = {
  granted: boolean;
  reason:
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
