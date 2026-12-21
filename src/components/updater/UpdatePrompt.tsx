/**
 * 全局更新提示弹窗。
 *
 * 后端启动 3 秒后会静默检查并限速下载新版，过程中只通过 `updater://state`
 * 广播状态。设置页里已经有一条「检查更新」行，但用户不一定会去设置里看，
 * 所以这里在状态到达 `ready`（Windows，安装包已下好）或 `manual_download`
 * （macOS，只能引导去下载页）时主动弹一次。
 *
 * 刻意不做的事：
 * - 不自己轮询，也不重复请求 latest.json，状态完全以后端为准；
 * - 不在 downloading 阶段弹窗，后台下载本来就该无感；
 * - 「稍后」只关闭本次提示。Windows 下次启动会重新验包并请求安装。
 */

import { tr } from "../../i18n";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowRight, ExternalLink, RefreshCw } from "lucide-react";
import { loadAppVersion } from "../../changelog/appVersion";
import Modal, { ModalClose } from "../shared/Modal";
import { useStartupModal } from "../shared/startupModals";
import ReleaseArt from "../shared/ReleaseArt";
import { UPDATE_PREVIEW_EVENT, type UpdateState } from "../../updater/types";

type ActionableState = Extract<
  UpdateState,
  { status: "ready" | "manual_download" }
>;

function isActionable(state: UpdateState): state is ActionableState {
  return state.status === "ready" || state.status === "manual_download";
}

export default function UpdatePrompt() {
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  // 只记在内存里：这是「这次先别烦我」，不是永久忽略
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  // 订阅后端推送，并补读一次当前状态：关闭设置页不会漏掉已经就绪的更新
  useEffect(() => {
    let alive = true;
    let received = false;
    const unlisten = listen<UpdateState>("updater://state", (e) => {
      received = true;
      if (alive) setState(e.payload);
    });
    invoke<UpdateState>("get_update_state")
      .then((s) => {
        if (alive && !received) setState(s);
      })
      .catch(() => {
        // 开发环境 / 非 Tauri 环境没有这个命令，静默即可
      });
    return () => {
      alive = false;
      void unlisten.then((u) => u()).catch(() => {});
    };
  }, []);

  // 开发预览：Dev →「弹窗预览」会把假状态从这里塞进来。
  // 事件名刻意取得长，正常使用中不可能误触；不额外加环境判断，
  // 让开了 dev_mode 的打包版本也能预览。
  useEffect(() => {
    const onPreview = (e: Event) => {
      const detail = (e as CustomEvent<UpdateState>).detail;
      if (!detail || typeof detail !== "object") return;
      setDismissedVersion(null);
      setState(detail);
    };
    window.addEventListener(UPDATE_PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(UPDATE_PREVIEW_EVENT, onPreview);
  }, []);

  const actionable = isActionable(state) ? state : null;
  const visible = useStartupModal("update", !!actionable && dismissedVersion !== actionable.version);

  const dismiss = useCallback(() => {
    if (actionable) setDismissedVersion(actionable.version);
  }, [actionable]);

  if (!visible || !actionable) return null;
  return <UpdateDialog key={actionable.status + actionable.version} actionable={actionable} dismiss={dismiss} />;
}

function UpdateDialog({ actionable, dismiss }: { actionable: ActionableState; dismiss: () => void }) {
  const [current, setCurrent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isReady = actionable.status === "ready";
  useEffect(() => { void loadAppVersion().then(setCurrent); }, []);

  async function handlePrimary() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (actionable.status === "ready") {
        // Windows：拉起 pending installer，成功后进程由 NSIS 接管重启
        await invoke("install_pending_update");
      } else {
        await openUrl(actionable.url);
        dismiss();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal className="update-prompt modal-illustrated" titleId="update-prompt-title" descriptionId="update-prompt-desc"
      busy={busy} onDismiss={dismiss}>
      {close => <>
        <ModalClose onClick={close} disabled={busy} />
        <div className="update-prompt-body modal-scroll scroll-area">
          <ReleaseArt />
          <h2 id="update-prompt-title">{isReady ? tr("新版本已就绪") : tr("发现新版本")}</h2>
          <div className="update-prompt-version">
            {current && <><span>v{current}</span><ArrowRight size={14} aria-label={tr("升级到")} /></>}
            <strong>v{actionable.version}</strong>
          </div>
          <p id="update-prompt-desc">
            {isReady
              ? <>{tr("安装包已下载并通过校验。")}<br />{tr("现在重启 Snoop 安装更新，或选择「稍后」在下次启动时自动安装。")}</>
              : <>{tr("新版 Snoop 已发布。")}<br />{tr("请前往下载页获取 macOS 安装包。")}</>}
          </p>
          {error && <p role="alert" className="modal-error">{error}</p>}
        </div>
        <footer className="modal-actions">
          <button type="button" className="modal-btn" onClick={close} disabled={busy}>{tr("稍后")}</button>
          <button type="button" className="modal-btn" data-action="primary" onClick={handlePrimary}
            disabled={busy} aria-busy={busy}>
            {isReady || busy ? <RefreshCw size={15} className={busy ? "modal-spin" : ""} /> : <ExternalLink size={15} />}
            {isReady ? (busy ? tr("正在重启…") : tr("重启并安装")) : (busy ? tr("正在打开…") : tr("打开下载页"))}
          </button>
        </footer>
      </>}
    </Modal>
  );
}
