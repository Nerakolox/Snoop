import { tr } from "../i18n";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Accessibility, Clock3, LockKeyhole, Play, RotateCcw, X } from "lucide-react";
import { DatabaseUpgrade } from "../components/DatabaseUpgrade";
import PageShell from "../components/PageShell";
import SettingsDialog from "../components/SettingsDialog";
import ReleaseArt from "../components/shared/ReleaseArt";
import { useChangelogDialog } from "../components/changelog/ChangelogProvider";
import { useToast } from "../components/shared/Toast";
import { UPDATE_PREVIEW_EVENT, type UpdateState } from "../updater/types";
import { ACCESSIBILITY_PREVIEW_EVENT, type AccessibilityPreviewDetail } from "../accessibility/types";
import { useOnboarding } from "../components/onboarding/OnboardingProvider";
import { useFeatureGuide } from "../components/onboarding/FeatureGuideProvider";
import QQGroupInvite from "../components/onboarding/QQGroupInvite";
import HolidayNote from "../holidays/HolidayNote";
import { holidays, previewDates } from "../holidays/calendar";
import DevSwitch from "./dev/DevSwitch";
import "../styles/dev.css";

const PREVIEW_VERSION_PARTS = [9, 9, 9] as const;
const PREVIEW_VERSION = PREVIEW_VERSION_PARTS.join(".");
const PREVIEW_URL = "https://github.com/Nerakolox/Snoop/releases";
const BANNERS = [
  { value: "real", get label() { return tr("真实状态"); }, get hint() { return tr("按系统权限显示。切换模拟状态只影响横幅，离开本页自动恢复。"); } },
  { value: "untrusted", get label() { return tr("未授权"); }, get hint() { return tr("顶栏下方显示授权提示。点击「前往授权」会尝试打开 macOS 系统设置。"); } },
  { value: "listener_stopped", get label() { return tr("监听已停止"); }, get hint() { return tr("顶栏下方显示停止监听的提示，不提供授权入口。"); } },
  { value: "listener_error", get label() { return tr("监听错误"); }, get hint() { return tr("监听暂时中断，Snoop 会自动重试。这段时间的输入记录可能不完整。"); } },
  { value: "listener_disabled", get label() { return tr("恢复中"); }, get hint() { return tr("监听暂时中断，Snoop 会自动重试。这段时间的输入记录可能不完整。"); } },
  { value: "elevated", get label() { return tr("管理员窗口"); }, get hint() { return tr("Snoop 以普通权限运行时，可能漏记这些窗口中的键鼠输入。"); } },
  { value: "granted", get label() { return tr("已授权"); }, get hint() { return tr("权限横幅已隐藏。模拟状态不会更改系统权限。"); } },
] as const;
type Banner = typeof BANNERS[number]["value"];
type Preview = "upgrade" | "history" | "ready" | "manual_download" | "notification" | "onboarding" | "websites" | "qq" | "encryption";

function setBannerPreview(reason: Banner) {
  const granted = reason === "granted" || reason === "elevated";
  const detail: AccessibilityPreviewDetail = reason === "real" ? null : {
    granted, revision: 0, reason: reason === "elevated" ? "granted" : reason,
    permission_granted: reason !== "untrusted",
    listener: granted ? "running" : reason === "untrusted" || reason === "listener_stopped" ? "stopped" : "recovering",
    elevated_window: reason === "elevated" ? { app_name: "Example", timestamp_ms: Date.now() } : null,
  };
  window.dispatchEvent(new CustomEvent(ACCESSIBILITY_PREVIEW_EVENT, { detail }));
}

/** 缩略图沿用实际弹窗插画，预览仍走全局入口。 */
function DialogSketch({ update = false, tour = false }: { update?: boolean; tour?: boolean }) {
  if (tour) {
    return (
      <div className="dev-sketch dev-tour-sketch" aria-hidden>
        <div className="dev-tour-window">
          <aside><i /><i /><i /><i /></aside>
          <div className="dev-tour-content">
            <div className="dev-tour-toolbar"><i /><i /><i /></div>
            <div className="dev-tour-grid"><b /><b /><b /><b /></div>
          </div>
          <div className="dev-tour-popover"><i /><i /><b /></div>
        </div>
      </div>
    );
  }
  return (
    <div className="dev-sketch" aria-hidden>
      <div className={`dev-window${update ? " is-update" : ""}`}>
        <X size={11} />
        {update ? <>
          <ReleaseArt />
          <i /><i />
          <div className="dev-window-actions"><b /><b /></div>
        </> : <>
          <aside><i /><i /><i /><i /></aside>
          <div className="dev-window-notes">
            <ReleaseArt book />
            <i /><i /><i /><i /><i />
          </div>
        </>}
      </div>
    </div>
  );
}

export default function PopupPreview() {
  const { previewUpgrade, open } = useChangelogDialog();
  const { preview: previewOnboarding } = useOnboarding();
  const { previewWebsiteTip } = useFeatureGuide();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [invite, setInvite] = useState(false);
  const [pending, setPending] = useState<Preview | null>(null);
  const [databaseStage, setDatabaseStage] = useState<"encrypting" | "verifying" | null>(null);
  const [banner, setBanner] = useState<Banner>("real");

  const simulating = banner !== "real";
  useEffect(() => {
    if (simulating) return () => setBannerPreview("real");
  }, [simulating]);

  useEffect(() => {
    if (!pending || pending === "notification") return;
    const timer = window.setTimeout(() => setPending(null), pending === "upgrade" ? 1400 : 1200);
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (!databaseStage) return;
    const encrypting = databaseStage === "encrypting";
    const timer = window.setTimeout(() => setDatabaseStage(encrypting ? "verifying" : null), encrypting ? 3000 : 2000);
    return () => window.clearTimeout(timer);
  }, [databaseStage]);

  async function previewNotification() {
    if (!isTauri() || document.body.dataset.platform === "linux") {
      toast.show({ message: tr("请在 Windows 或 macOS 桌面版中预览系统通知") });
      return;
    }
    setPending("notification");
    try {
      await invoke("preview_update_notification", { version: PREVIEW_VERSION_PARTS });
      toast.show({ message: tr("已向系统提交测试通知") });
    } catch (error) {
      toast.show({ message: tr("发送测试通知失败：{0}", String(error)) });
    } finally {
      setPending(null);
    }
  }

  function preview(kind: Preview) {
    if (pending) return;
    if (kind === "notification") return void previewNotification();
    if (kind === "history") return open();
    if (kind === "onboarding") return previewOnboarding();
    if (kind === "websites") return previewWebsiteTip();
    if (kind === "qq") return setInvite(true);
    if (kind === "encryption") return setDatabaseStage("encrypting");
    setPending(kind);
    if (kind === "upgrade") return previewUpgrade();
    const detail: UpdateState = kind === "ready"
      ? { status: kind, version: PREVIEW_VERSION }
      : { status: kind, version: PREVIEW_VERSION, url: PREVIEW_URL };
    window.dispatchEvent(new CustomEvent(UPDATE_PREVIEW_EVENT, { detail }));
  }

  function resetUpgradeRecord() {
    setConfirm(false);
    try {
      localStorage.removeItem("snoop.app.lastRunVersion");
      localStorage.removeItem("snoop.changelog.seen");
      toast.show({ message: tr("已清除记录，重启后可验证升级弹窗") });
    } catch {
      toast.show({ message: tr("清除失败，请检查本地存储权限") });
    }
  }

  function row(kind: Preview, title: string, note: string) {
    const waiting = pending === kind;
    return (
      <div className="dev-scenario">
        <div><h3>{title}</h3><p>{note}</p></div>
        <button className="dev-btn" disabled={!!pending && !waiting} aria-disabled={waiting} aria-busy={waiting}
          aria-label={tr("预览{0}", title)} onClick={() => preview(kind)}>
          {waiting ? <><Clock3 size={14} />{tr("等待中")}</> : <><Play size={14} />{tr("预览")}</>}
          {waiting && <i style={{ animationDuration: kind === "upgrade" ? "1.4s" : "1.2s" }} />}
        </button>
      </div>
    );
  }

  return (
    <PageShell className="dev-page dev-preview" header={
      <div className="dev-header">
        <h1>{tr("弹窗预览")}</h1>
        <button className="dev-btn dev-actions" onClick={() => setConfirm(true)} disabled={!!pending}>
          <RotateCcw size={14} />{tr("清除升级记录")}
        </button>
      </div>
    }>
      <div className="dev-preview-columns">
        <section className="dev-panel">
          <DialogSketch />
          <h2>{tr("更新日志")}</h2>
          {row("upgrade", tr("升级后首次启动"), tr("延迟 1.4 秒，优先展示当前版本和新功能入口"))}
          {row("history", tr("完整更新日志"), tr("立即打开，并将最新版本标为已读"))}
        </section>
        <section className="dev-panel">
          <DialogSketch update />
          <h2>{tr("更新提示")} <small>{tr("模拟版本 v")}{PREVIEW_VERSION} {tr("· 延迟 1.2 秒")}</small></h2>
          {row("ready", tr("Windows · 新版本已就绪"), tr("「重启并安装」会调用真实安装命令"))}
          {row("manual_download", tr("macOS · 发现新版本"), tr("「打开下载页」会跳转至 GitHub"))}
          {row("notification", tr("新版本系统通知"), tr("发送一条本机通知，不会下载或安装更新"))}
        </section>
        <section className="dev-panel dev-onboarding-preview">
          <DialogSketch tour />
          <h2>{tr("初次使用向导")}</h2>
          {row("onboarding", tr("预览首次启动向导"), tr("分步了解 Snoop 的主要页面和使用方式"))}
          {row("websites", tr("网站统计引导"), tr("模拟首次连接后的提示，不影响配对和引导记录"))}
          {row("qq", tr("QQ 群邀请"), tr("仅首次使用时显示，预览不影响记录"))}
        </section>
        <section className="dev-panel">
          <div className="dev-sketch" aria-hidden>
            <div className="dev-window is-encryption">
              <span><LockKeyhole size={14} /><i /></span>
              <i /><i /><b />
            </div>
          </div>
          <h2>{tr("数据库加密")}</h2>
          {row("encryption", tr("加密与校验"), tr("5 秒后自动关闭，不会修改本地数据"))}
        </section>
      </div>
      <section className="dev-holiday-preview" aria-label={tr("节日彩蛋预览")}>
        <h2>{tr("节日彩蛋")}</h2>
        {holidays.map(holiday => (
          <HolidayNote key={holiday} holiday={holiday} today={previewDates[holiday]} spaces={1225} />
        ))}
      </section>
      <section className="dev-panel dev-banner">
        <div>
          <h2><Accessibility size={18} />{tr("输入权限横幅")}</h2>
          <DevSwitch label={tr("输入权限横幅状态")} value={banner} options={BANNERS}
            onChange={next => {
              setBanner(next);
              if (next !== "real") setBannerPreview(next);
            }} />
        </div>
        <p key={banner} role="status" className="dev-reveal">{BANNERS.find(b => b.value === banner)?.hint}</p>
      </section>
      {databaseStage && createPortal(<DatabaseUpgrade verifying={databaseStage === "verifying"} />, document.body)}
      {invite && createPortal(<QQGroupInvite onDismiss={() => setInvite(false)} />, document.body)}
      {confirm && (
        <SettingsDialog title={tr("清除升级和已读记录？")} icon={RotateCcw} confirm={tr("清除记录")} danger
          onConfirm={resetUpgradeRecord} onCancel={() => setConfirm(false)}>
          {tr("将清除上次运行的版本号和更新日志的已读标记。重启应用后，如果有当前版本的日志，会自动弹出本次更新。")}
        </SettingsDialog>
      )}
    </PageShell>
  );
}
