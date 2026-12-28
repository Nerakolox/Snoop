import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { Accessibility, ArrowUpRight, CirclePause, ShieldAlert, X } from "lucide-react";
import { useContextActions } from "../store/context";
import { useAccessibilityStatus } from "../accessibility/status";
import { usePermissionGuide } from "../accessibility/usePermissionGuide";
import {
  ACCESSIBILITY_PREVIEW_EVENT, bannerKind,
  type AccessibilityPreviewDetail,
  type AccessibilityStatus,
} from "../accessibility/types";

function trackingNotice(status: AccessibilityStatus) {
  if (status.listener === "recovering") {
    return [tr("正在恢复键鼠监听"), tr("监听暂时中断，Snoop 会自动重试。这段时间的输入记录可能不完整。")];
  }
  switch (status.reason) {
    case "linux_x11_unavailable":
      return [tr("记录已停止"), tr("暂时无法识别 X11 下的前台应用。")];
    case "linux_wayland_waiting":
      return [tr("仅可回看"), tr("Wayland 下尚未连接 GNOME 或 KDE 扩展，暂不记录新活动。")];
    case "linux_wayland_focus":
      return [tr("仅记录前台时长"), tr("Wayland 下未采集键鼠和输入活跃数据，0 不表示未使用。")];
    case "linux_unsupported":
      return [tr("仅可回看"), tr("无法确定 Linux 桌面会话类型，暂不记录新活动。")];
    case "linux_input_unavailable":
      return [tr("仅记录前台时长"), tr("X11 输入监听不可用，未采集键鼠和输入活跃数据。0 不表示未使用。")];
    default:
      return [tr("键鼠监听已停止"), tr("输入监听意外退出，新的键鼠活动暂时无法记录。")];
  }
}

export default function AccessibilityBanner() {
  const { opening, openGuide } = usePermissionGuide();
  const actions = useContextActions();
  const realStatus = useAccessibilityStatus();
  const [previewStatus, setPreviewStatus] = useState<AccessibilityPreviewDetail>(null);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem("hide_elevated_input_notice") === "true");

  useEffect(() => {
    function onPreview(event: Event) {
      setPreviewStatus((event as CustomEvent<AccessibilityPreviewDetail>).detail);
    }
    window.addEventListener(ACCESSIBILITY_PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(ACCESSIBILITY_PREVIEW_EVENT, onPreview);
  }, []);

  const status = previewStatus ?? realStatus;
  const kind = bannerKind(status, !previewStatus && dismissed);
  if (!status || !kind) return null;

  if (kind === "elevated") {
    function dismiss(always: boolean) {
      if (previewStatus) {
        setPreviewStatus({ ...previewStatus, elevated_window: null });
        return;
      }
      setDismissed(true);
      if (always) localStorage.setItem("hide_elevated_input_notice", "true");
    }
    return (
      <div className="accessibility-banner" role="status">
        <ShieldAlert size={20} />
        <div className="accessibility-banner__text">
          <strong>{tr("检测到以管理员身份运行的窗口")}</strong>
          <span>{tr("Snoop 以普通权限运行时，可能漏记这些窗口中的键鼠输入。")}</span>
        </div>
        <button type="button" className="accessibility-banner__button"
          onClick={() => actions.navigate({ page: "settings", settingsSub: "admin" })}>
          {tr("前往设置")}<ArrowUpRight size={14} />
        </button>
        <button type="button" className="accessibility-banner__quiet" onClick={() => dismiss(true)}>
          {tr("不再提示")}
        </button>
        <button type="button" className="accessibility-banner__quiet" aria-label={tr("关闭")} onClick={() => dismiss(false)}>
          <X size={16} />
        </button>
      </div>
    );
  }

  const isUntrusted = kind === "permission";
  const [title, description] = isUntrusted
    ? [tr("需要输入监控权限"), tr("允许 Snoop 记录键鼠活动。若系统提示重新打开应用，请按提示操作。")]
    : trackingNotice(status);

  return (
    <div className="accessibility-banner" role="alert" key={status.reason}
      data-motion={localStorage.getItem("page_transition_enabled") !== "false"}>
      {isUntrusted ? <Accessibility size={20} /> : <CirclePause size={20} />}
      <div className="accessibility-banner__text">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      {isUntrusted && (
        <button
          type="button"
          className="accessibility-banner__button"
          disabled={opening} aria-busy={opening} onClick={() => openGuide("input_monitoring")}
        >
          {opening ? tr("正在打开…") : tr("前往授权")}<ArrowUpRight size={14} />
        </button>
      )}
    </div>
  );
}
