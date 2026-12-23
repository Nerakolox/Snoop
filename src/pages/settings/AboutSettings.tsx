import { tr } from "../../i18n";
import { memo, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, ChevronRight, Code, ExternalLink, Play, RefreshCw, Users } from "lucide-react";
import icon from "../../assets/snoop-icon.png";
import { resetAppIconCache } from "../../components/AppIcon";
import { useChangelogDialog } from "../../components/changelog/ChangelogProvider";
import { useOnboarding } from "../../components/onboarding/OnboardingProvider";
import { QQ_GROUP_URL } from "../../components/onboarding/QQGroupInvite";
import SettingsDialog from "../../components/SettingsDialog";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import { useToast } from "../../components/shared/Toast";
import { loadAppVersion } from "../../changelog/appVersion";
import type { UpdateState } from "../../updater/types";
import { Row, Switch } from "./Controls";

const UpdateFlight = memo(function UpdateFlight() {
  return (
    <svg className="pref-flight" viewBox="0 0 400 164" preserveAspectRatio="xMaxYMid meet" aria-hidden>
      <g fill="var(--cloud)">
        <path d="M4 86Q12 76 31 77C42 54 70 57 78 77Q98 76 109 86Z" />
        <path d="M127 47Q135 38 146 40C151 24 177 23 181 40Q194 38 209 47Z" />
        <path d="M298 124Q305 111 324 110C337 84 370 88 376 109Q391 109 400 124Z" />
      </g>
      <g fill="#fffad7">
        <path d="M111 19Q111 30 120 31Q111 32 111 42Q111 32 102 31Q111 30 111 19M351 70Q352 77 358 78Q351 79 351 86Q351 79 344 78Q351 77 351 70" />
        <circle cx="202" cy="24" r="2"/><circle cx="330" cy="30" r="2.5"/><circle cx="147" cy="118" r="2"/>
      </g>
      <path d="M8 154C153 157 90 70 71 111S151 136 199 104" stroke="var(--trail)" strokeWidth="2"
        strokeDasharray="5 7" strokeLinecap="round" fill="none"/>
      <g className="pref-plane" stroke="#483970" strokeWidth="2.35" strokeLinejoin="round">
        <path fill="#e7e1ff" d="M175 63L362 40L220 102Z" />
        <path fill="#8b76df" d="M205 78L362 40L218 130Z" />
        <g transform="translate(253 62) rotate(-11) scale(.4)">
          <SnoopCatFace gaze="right" outline="#483970" outlineWidth={5.8} />
          <path d="M-84 24l-21-6m22 18-21 4M83 24l19-5M84 36l19 5" strokeWidth="4" />
        </g>
        <path fill="#b4a9f7" d="M197 100L362 40L218 130Z" />
        <path fill="#fdf8ff" d="M197 100L362 40L272 123Z" />
        <path fill="#ffa664" d="M272 123L362 40L290 128Z" />
        <path d="M159 94l24-6m-14 18 14-4" stroke="#9583e9" strokeLinecap="round" />
      </g>
    </svg>
  );
});

function updateDescription(state: UpdateState) {
  switch (state.status) {
    case "ready": return tr("v{0} 已下载，下次启动时自动安装", state.version);
    case "manual_download": return tr("发现新版本 v{0}，请前往下载页更新", state.version);
    case "downloading": return tr("正在后台下载 v{0}", state.version);
    case "checking": return tr("正在检查更新…");
    case "error": return tr("检查失败，{0}", state.message);
    case "up_to_date": return tr("当前已是最新版本");
    case "idle": return tr("检查是否有新版本可用");
  }
}

// 一次只播放一个完整周期。请求结束时停止续播，让已经起飞的飞机自然落回原位。
function useUpdateMotion(active: boolean) {
  const card = useRef<HTMLElement>(null);
  const [reduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));

  useEffect(() => {
    const element = card.current;
    const stop = () => {
      for (const animation of element?.getAnimations({ subtree: true }) ?? []) {
        if (animation.id === "update") animation.cancel();
      }
    };
    reduced.addEventListener("change", stop);
    return () => {
      reduced.removeEventListener("change", stop);
      stop();
    };
  }, [reduced]);

  useEffect(() => {
    if (!active || reduced.matches) return;
    const animations: Animation[] = [];
    function loop(selector: string, frames: Keyframe[], duration: number) {
      const element = card.current?.querySelector(selector);
      if (!element) return;
      // 连续点击时接着当前周期播放，避免从头跳起。
      const animation = element.getAnimations().find(a => a.id === "update") ??
        element.animate(frames, { id: "update", duration });
      animation.onfinish = () => animation.play();
      animations.push(animation);
    }
    loop(".pref-plane", [
      { translate: "0 0", rotate: "0deg", easing: "cubic-bezier(.32, 0, .28, 1)" },
      { translate: "13px -8px", rotate: "-4deg", offset: .44, easing: "ease-in-out" },
      { translate: "0 0", rotate: "0deg" },
    ], 1360);
    loop(".pref-update-spin", [
      { transform: "rotate(0deg)", easing: "cubic-bezier(.36, 0, .28, 1)" },
      { transform: "rotate(360deg)" },
    ], 900);
    return () => {
      for (const animation of animations) animation.onfinish = null;
    };
  }, [active, reduced]);
  return card;
}

export default function AboutSettings() {
  const [version, setVersion] = useState("");
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const { open, hasUnseen } = useChangelogDialog();
  const { replay, returnToAbout } = useOnboarding();
  const toast = useToast();
  const { status } = state;
  const actionable = status === "ready" || status === "manual_download";
  const checking = pending || (busy && !actionable);
  const card = useUpdateMotion(checking);
  const progress = status === "downloading" && state.total > 0
    ? Math.min(100, Math.floor(state.done / state.total * 100)) : undefined;

  useEffect(() => {
    let current = true;
    let received = false;
    let latest: UpdateState = { status: "idle" };
    let timer: number | undefined;
    function receive(next: UpdateState) {
      const pending = next.status === "checking" || next.status === "downloading";
      setPending(pending);
      // 短暂的检查和下载不闪现文案或进度条。进度推送只更新数值，不重置计时。
      if (latest.status !== next.status) {
        window.clearTimeout(timer);
        timer = pending ? window.setTimeout(() => {
          timer = undefined;
          setState(latest);
        }, 300) : undefined;
      }
      latest = next;
      if (timer === undefined) setState(next);
    }
    loadAppVersion().then(v => { if (current) setVersion(v); });
    const unlisten = listen<UpdateState>("updater://state", e => {
      received = true;
      if (current) receive(e.payload);
    });
    invoke<UpdateState>("get_update_state").then(data => {
      if (current && !received) receive(data);
    }).catch(console.error);
    return () => {
      current = false;
      window.clearTimeout(timer);
      void unlisten.then(stop => stop()).catch(() => {});
    };
  }, []);

  async function check() {
    setBusy(true);
    try {
      if (state.status === "ready") await invoke("install_pending_update");
      else if (state.status === "manual_download") await openUrl(state.url);
      else await invoke("check_update");
    } catch {
      toast.show({ message: tr("更新操作失败，请稍后重试") });
    } finally {
      setBusy(false);
    }
  }

  function external(url: string) {
    void openUrl(url).catch(() => toast.show({ message: tr("无法打开链接，请检查默认浏览器") }));
  }

  return (
    <>
      <section ref={card} className="pref-card pref-about">
        <div className="pref-brand">
          <img src={icon} width={68} height={68} alt="" />
          <div>
            <h2>Snoop</h2>
            <button className="pref-link" onClick={() => open()}>
              {version && <span>v{version}</span>}{tr("更新日志")}{hasUnseen && <i aria-label={tr("有未读更新")} />}
              <ChevronRight size={15} />
            </button>
          </div>
          <UpdateFlight />
        </div>
        <Row title={tr("新手引导")} description={tr("了解活动记录、应用筛选和时间线")}>
          <button type="button" className="pref-button" onClick={replay} autoFocus={returnToAbout}>
            <Play size={15} aria-hidden />{tr("重新查看新手引导")}
          </button>
        </Row>
        <Row title={tr("软件更新")} description={<span role="status">{updateDescription(state)}</span>}>
          <button className="pref-button" onClick={check} disabled={pending || busy} aria-busy={checking}
            data-action={actionable ? "primary" : undefined}>
            {status === "manual_download" ? <ExternalLink size={15} /> :
              <RefreshCw size={15} className="pref-update-spin" />}
            {status === "ready" ? tr("重启安装") : status === "manual_download" ? tr("打开下载页") :
              status === "downloading" ? progress !== undefined ? tr("下载中 {0}%", progress) : tr("下载中…") :
              status === "checking" ? tr("检查中…") : tr("检查更新")}
          </button>
        </Row>
        {progress !== undefined && <progress aria-label={tr("下载进度")} max="100" value={progress} />}
      </section>
      <div className="pref-columns">
        <section className="pref-card pref-community">
          <h2>{tr("开源与交流")}</h2>
          <Row title="GitHub" icon={Code} description={tr("查看源代码或提交问题")}>
            <button className="pref-button" onClick={() => external("https://github.com/Nerakolox/Snoop")}>
              {tr("开源仓库")}<ArrowUpRight size={15} />
            </button>
          </Row>
          <Row title={tr("QQ 群")} icon={Users} description={tr("Snoop 的猫(Bug)窝 · 反馈与交流")}>
            <button className="pref-button" onClick={() => external(QQ_GROUP_URL)}>
              {tr("加入 QQ 群")}<ArrowUpRight size={15} />
            </button>
          </Row>
        </section>
        <DeveloperSettings />
      </div>
    </>
  );
}

function DeveloperSettings() {
  const [devMode, setDevMode] = useState(() => localStorage.getItem("dev_mode") === "true");
  const [confirm, setConfirm] = useState(false);
  const [iconRefreshState, setIconRefreshState] = useState<
    | { status: "idle" }
    | { status: "running"; done: number; total: number }
    | { status: "done"; count: number }
  >({ status: "idle" });
  const toast = useToast();
  const refreshing = iconRefreshState.status === "running";

  function change(value: boolean) {
    setConfirm(false);
    setDevMode(value);
    localStorage.setItem("dev_mode", String(value));
    window.dispatchEvent(new CustomEvent("dev-mode-change", { detail: value }));
  }

  async function handleRefreshIcons() {
    if (iconRefreshState.status === "running") return;
    setIconRefreshState({ status: "running", done: 0, total: 0 });
    try {
      await invoke("clear_icon_cache");
      resetAppIconCache();
      const bundleIds = await invoke<string[]>("list_all_bundle_ids");
      const total = bundleIds.length;
      if (total === 0) {
        setIconRefreshState({ status: "done", count: 0 });
        return;
      }
      setIconRefreshState({ status: "running", done: 0, total });

      let done = 0;
      let extracted = 0;
      const CONCURRENCY = 4;
      let cursor = 0;

      async function worker() {
        while (cursor < bundleIds.length) {
          const idx = cursor++;
          const bid = bundleIds[idx];
          try {
            const res = await invoke<string | null>("get_app_icon", { bundleId: bid });
            if (res) extracted++;
          } catch (e) {
            console.warn("refresh icon failed:", bid, e);
          }
          done++;
          setIconRefreshState({ status: "running", done, total });
        }
      }

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker())
      );

      // 后端已重建，让前端组件重新拉一遍以更新 UI
      resetAppIconCache();
      setIconRefreshState({ status: "done", count: extracted });
    } catch {
      toast.show({ message: tr("刷新图标失败，请重试") });
      setIconRefreshState({ status: "idle" });
    }
  }

  return (
    <section className="pref-card pref-developer">
      <h2>{tr("开发者")}</h2>
      <Row title={tr("开发模式")} description={tr("在侧栏显示原始数据、弹窗预览和键盘映射测试。")}>
        <Switch label={tr("开发模式")} checked={devMode} onChange={v => v ? setConfirm(true) : change(false)} />
      </Row>
      {devMode && (
        <div className="pref-reveal">
          <Row title={tr("刷新应用图标")} description={iconRefreshState.status === "done" ?
            tr("已刷新 {0} 个图标", iconRefreshState.count) : tr("清空缓存并重新提取图标")}>
            <button className="pref-button" onClick={handleRefreshIcons} disabled={refreshing}>
              <RefreshCw size={15} className={refreshing ? "is-spin" : undefined} />
              {refreshing ? iconRefreshState.total ? `${iconRefreshState.done} / ${iconRefreshState.total}` : tr("刷新中…") : tr("刷新")}
            </button>
          </Row>
        </div>
      )}
      {confirm && (
        <SettingsDialog title={tr("开启开发者模式？")} icon={Code} confirm={tr("确认开启")}
          onCancel={() => setConfirm(false)} onConfirm={() => change(true)}>
          {tr("原始数据表格和键盘映射测试等调试工具可能显示未加工的底层数据，仅供开发和调试使用。")}
        </SettingsDialog>
      )}
    </section>
  );
}
