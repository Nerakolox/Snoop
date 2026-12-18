import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { Accessibility, ArrowUpRight, CirclePause } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { usePermissionGuide } from "../accessibility/usePermissionGuide";
import {
  ACCESSIBILITY_PREVIEW_EVENT,
  type AccessibilityPreviewDetail,
  type AccessibilityStatus,
} from "../accessibility/types";

function trackingNotice(reason: AccessibilityStatus["reason"]) {
  switch (reason) {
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
  const isLinux = document.body.dataset.platform === "linux";
  const [realStatus, setRealStatus] = useState<AccessibilityStatus | null>(null);
  // Dev →「弹窗预览」塞进来的假状态；null 表示按真实状态显示
  const [previewStatus, setPreviewStatus] = useState<AccessibilityStatus | null>(null);

  useEffect(() => {
    let disposed = false;
    let revision = 0;
    let timer: number | undefined;

    function refresh() {
      const request = ++revision;
      if (isLinux) {
        window.clearTimeout(timer);
        if (document.hidden) return;
        timer = window.setTimeout(refresh, 15_000);
      }
      invoke<AccessibilityStatus>("get_accessibility_status")
        .then((status) => {
          if (!disposed && request === revision) setRealStatus(status);
        })
        .catch(() => {});
    }

    const unlistenPromise = listen<AccessibilityStatus>(
      "accessibility-permission",
      ({ payload }) => {
        if (disposed) return;
        revision++;
        setRealStatus(payload);
      },
    );

    function onPreview(event: Event) {
      const { detail } = event as CustomEvent<AccessibilityPreviewDetail>;
      setPreviewStatus(detail);
      if (!detail) refresh();
    }

    refresh();
    if (isLinux) {
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
    }
    window.addEventListener(ACCESSIBILITY_PREVIEW_EVENT, onPreview);
    return () => {
      disposed = true;
      unlistenPromise.then((un) => un()).catch(() => {});
      if (isLinux) {
        window.clearTimeout(timer);
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      }
      window.removeEventListener(ACCESSIBILITY_PREVIEW_EVENT, onPreview);
    };
  }, [isLinux]);

  const status = previewStatus ?? realStatus;

  // 已授权（或还没收到状态）时不显示
  if (!status || status.granted) return null;

  const isUntrusted = status.reason === "untrusted" && (!isLinux || previewStatus !== null);
  const [title, description] = isUntrusted
    ? [tr("需要输入监控权限"), tr("允许 Snoop 记录键鼠活动。若系统提示重新打开应用，请按提示操作。")]
    : trackingNotice(status.reason);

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
