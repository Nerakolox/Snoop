import { getLocale, tr } from "../i18n";
import { useAccessibilityStatus } from "../accessibility/status";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  enable as enableAutostart, disable as disableAutostart, isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import {
  ArrowRight, ChevronRight, CircleX, Database, Info, Keyboard, Minimize2,
  PanelsTopLeft, Power, RefreshCw, ShieldCheck, SlidersHorizontal,
} from "lucide-react";
import PageShell from "../components/PageShell";
import SettingsDialog from "../components/SettingsDialog";
import LocaleText from "../components/shared/LocaleText";
import Tooltip from "../components/shared/Tooltip";
import { useToast } from "../components/shared/Toast";
import { useFeatureGuide } from "../components/onboarding/FeatureGuideProvider";
import { useOnboarding } from "../components/onboarding/OnboardingProvider";
import { setAiEnabled, useAiEnabled } from "../ai/master";
import { getAiConfig } from "../ai/client";
import { fillOf, useCategories } from "../categories/store";
import { useContextActions, useContextState } from "../store/context";
import Categories from "./settings/Categories";
import { Choices, moveSelection, Row, Switch } from "./settings/Controls";
import Appearance from "./settings/Appearance";
import ActivitySettings from "./settings/ActivitySettings";
import McpSettings from "./settings/McpSettings";
import BrowserSettings from "./settings/BrowserSettings";
import KeyboardSettings from "./settings/KeyboardSettings";
import AboutSettings from "./settings/AboutSettings";

const tabs = [
  { id: "general", get label() { return tr("通用"); }, icon: SlidersHorizontal },
  { id: "activity", get label() { return tr("采集与数据"); }, icon: Database },
  { id: "keyboard", get label() { return tr("键盘配列"); }, icon: Keyboard },
  { id: "about", get label() { return tr("关于"); }, icon: Info },
] as const;
type Tab = typeof tabs[number]["id"];

export interface AppSettings {
  collection_paused: boolean;
  ignore_list: string[];
  close_to_tray: boolean;
}

// 分类既能从设置打开，也能从概览等页面直接定位到某一类，仍由全局导航管理。
export default function Settings() {
  const { settingsSub, focusCategory } = useContextState();
  const { setSettingsSub } = useContextActions();
  const onBack = useCallback(() => setSettingsSub(null), [setSettingsSub]);

  return settingsSub === "categories"
    ? <Categories onBack={onBack} focusId={focusCategory} />
    : <SettingsMain initialTab={settingsSub === "browser" ? "activity" : "general"} />;
}

function SettingsMain({ initialTab }: { initialTab: Tab }) {
  const { returnToAbout } = useOnboarding();
  const { settingsSub } = useContextState();
  const startupSection = useRef<HTMLElement>(null);
  const { setSettingsSub } = useContextActions();
  const { browserBadge, visitBrowserSettings } = useFeatureGuide();
  const [tab, setTab] = useState<Tab>(returnToAbout ? "about" : initialTab);
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tab]));
  const header = useRef<HTMLDivElement>(null);
  const [pageTransition, setPageTransition] = useState(() => localStorage.getItem("page_transition_enabled") !== "false");
  const [settings, setSettings] = useState<AppSettings>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();

  useLayoutEffect(() => {
    if (settingsSub !== "admin") return;
    if (tab !== "general") {
      setTab("general");
      return;
    }
    startupSection.current?.scrollIntoView({ block: "center" });
    setSettingsSub(null);
  }, [settingsSub, tab, setSettingsSub]);

  useLayoutEffect(() => {
    if (initialTab !== "activity") return;
    setTab("activity");
    setVisited(current => current.has("activity") ? current : new Set(current).add("activity"));
    const main = header.current?.closest(".app-main");
    if (main) main.scrollTop = 0;
  }, [initialTab]);

  useEffect(() => {
    if (tab === "activity" && browserBadge) visitBrowserSettings();
  }, [tab, browserBadge, visitBrowserSettings]);

  useEffect(() => {
    let current = true;
    setFailed(false);
    invoke<AppSettings>("get_settings")
      .then(data => { if (current) setSettings(data); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);

  // 后端整份覆盖设置。读完之前及上次写入期间禁用对应控件，避免覆盖忽略名单。
  async function saveSettings(patch: Partial<AppSettings>) {
    if (!settings || saving) return false;
    const next = { ...settings, ...patch };
    setSettings(next);
    setSaving(true);
    try {
      setSettings(await invoke<AppSettings>("save_settings", { settings: next }));
      return true;
    } catch {
      setSettings(settings);
      toast.show({ message: tr("设置保存失败，已恢复原来的选项") });
      return false;
    } finally {
      setSaving(false);
    }
  }

  function changeMotion(value: boolean) {
    setPageTransition(value);
    localStorage.setItem("page_transition_enabled", String(value));
    window.dispatchEvent(new CustomEvent("page-transition-change", { detail: value }));
  }

  function select(next: Tab) {
    // 手动离开插件页后，历史回退和重看导览都不应重新触发这次定位。
    if (initialTab === "activity" && next !== "activity") setSettingsSub(null);
    if (!visited.has(next)) setVisited(new Set(visited).add(next));
    setTab(next);
    const main = header.current?.closest(".app-main");
    if (main) main.scrollTop = 0;
  }

  return (
    <PageShell className="settings-page" stickyHeader header={
      <div className="pref-header" ref={header} data-motion={pageTransition}>
        <h1><LocaleText>{tr("设置")}</LocaleText></h1>
        {settings && (
          <button className="pref-status" data-paused={settings.collection_paused} aria-description={tr("管理活动采集")}
            onClick={() => {
              select("activity");
              header.current?.querySelector<HTMLButtonElement>("#pref-tab-activity")?.focus({ preventScroll: true });
            }}>
            <i /><LocaleText>{settings.collection_paused ? tr("采集已暂停") : tr("采集已开启")}</LocaleText>
            <ChevronRight size={13} aria-hidden />
          </button>
        )}
        <div className="pref-segments pref-tabs" role="tablist" aria-label={tr("设置")} onKeyDown={moveSelection}>
          <i aria-hidden style={{ transform: `translateX(${tabs.findIndex(t => t.id === tab) * 100}%)` }} />
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} id={`pref-tab-${id}`} role="tab" aria-selected={tab === id}
              aria-controls={`pref-panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => select(id)}>
              <Icon size={16} /><LocaleText>{label}</LocaleText>
              {id === "activity" && browserBadge && tab !== id &&
                <span className="feature-badge" aria-label={tr("新功能")}>NEW</span>}
            </button>
          ))}
        </div>
      </div>
    }>
      {failed && (
        <div role="alert" className="pref-error">
          <LocaleText>{tr("无法读取窗口行为和采集设置")}</LocaleText>
          <button className="pref-link" onClick={() => setAttempt(n => n + 1)}><RefreshCw size={14} /><LocaleText>{tr("重试")}</LocaleText></button>
        </div>
      )}
      {/* 分区首次访问时再加载，之后保留输入草稿、导出进度和更新订阅。 */}
      <div className="pref-panels" data-motion={pageTransition}>
        <div id="pref-panel-general" role="tabpanel" aria-labelledby="pref-tab-general" hidden={tab !== "general"}>
          <Appearance motion={pageTransition} />
          <div className="pref-columns">
            <section className="pref-card pref-window" ref={startupSection}>
              <h2><LocaleText>{tr("启动与交互")}</LocaleText></h2>
              <Autostart />
              <Row title={tr("关闭窗口时")} icon={CircleX}
                description={settings && (settings.close_to_tray ? tr("在后台继续运行") : tr("退出 Snoop 并停止采集"))}>
                <Choices<"tray" | "quit"> label={tr("关闭窗口时")} disabled={!settings || saving}
                  value={settings?.close_to_tray === false ? "quit" : "tray"}
                  onChange={v => saveSettings({ close_to_tray: v === "tray" })}
                  options={[
                    { id: "tray", label: tr("缩到托盘"), icon: Minimize2 },
                    { id: "quit", label: tr("直接退出"), icon: Power },
                  ]} />
              </Row>
              <Row title={tr("页面切换动画")} icon={PanelsTopLeft} description={tr("系统开启「减少动态效果」时自动停用")}>
                <Switch label={tr("页面切换动画")} checked={pageTransition} onChange={changeMotion} />
              </Row>
            </section>
            <Integrations />
          </div>
        </div>
        <div id="pref-panel-activity" role="tabpanel" aria-labelledby="pref-tab-activity" hidden={tab !== "activity"}>
          {tab === "activity" && <BrowserSettings />}
          {tab === "activity" && <McpSettings />}
          {visited.has("activity") && <ActivitySettings settings={settings} saving={saving} save={saveSettings} />}
        </div>
        <div id="pref-panel-keyboard" role="tabpanel" aria-labelledby="pref-tab-keyboard" hidden={tab !== "keyboard"}>
          {visited.has("keyboard") && <KeyboardSettings />}
        </div>
        <div id="pref-panel-about" role="tabpanel" aria-labelledby="pref-tab-about" hidden={tab !== "about"}>
          {visited.has("about") && <AboutSettings />}
        </div>
      </div>
    </PageShell>
  );
}

type AutostartMode = "off" | "normal" | "admin";
type RestartTarget = "admin" | "normal";
interface AutostartStatus {
  mode: AutostartMode;
  elevated?: boolean;
}
const windows = document.body.dataset.platform === "windows";

async function autostartStatus(mode?: AutostartMode): Promise<AutostartStatus> {
  if (windows) return invoke<AutostartStatus>("windows_autostart", { mode });
  if (mode === "normal") await enableAutostart();
  if (mode === "off") await disableAutostart();
  return { mode: await isAutostartEnabled() ? "normal" : "off" };
}

function Autostart() {
  const lastWindow = useAccessibilityStatus()?.elevated_window;
  const [mode, setMode] = useState<AutostartMode>();
  const [elevated, setElevated] = useState<boolean>();
  const enabled = mode === "normal" || mode === "admin";
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [restartPrompt, setRestartPrompt] = useState<RestartTarget>();
  const [restarting, setRestarting] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let current = true;
    setFailed(false);
    autostartStatus().then(status => {
      if (!current) return;
      setMode(status.mode);
      setElevated(status.elevated);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);

  async function toggle(target: AutostartMode) {
    const previous = mode;
    setBusy(true);
    try {
      const status = await autostartStatus(target);
      setMode(status.mode);
      setElevated(status.elevated);
      setFailed(false);
      if (status.mode !== target) {
        toast.show({ message: tr("系统未应用自启设置") });
      } else if (windows && status.elevated !== undefined) {
        if (status.mode === "admin" && previous !== "admin" && !status.elevated) {
          setRestartPrompt("admin");
        } else if (status.mode !== "admin" && previous === "admin" && status.elevated) {
          setRestartPrompt("normal");
        }
      }
    } catch (error) {
      setAttempt(count => count + 1);
      if (error !== "cancelled") {
        toast.show({ message: error === "wrong-account"
          ? tr("请使用当前 Windows 账户授权，该账户需要管理员权限")
          : tr("自启设置失败，请检查系统权限") });
      }
    } finally {
      setBusy(false);
    }
  }

  async function restart(target: RestartTarget) {
    setRestarting(true);
    try {
      await invoke("windows_relaunch", { elevated: target === "admin" });
    } catch (error) {
      setRestartPrompt(undefined);
      if (error !== "cancelled") {
        toast.show({ message: tr("重启失败，请从托盘退出后手动重新打开 Snoop") });
      }
    } finally {
      setRestarting(false);
    }
  }

  const pendingRestart: RestartTarget | undefined = !windows || mode === undefined || elevated === undefined
    ? undefined
    : mode === "admin" && !elevated ? "admin"
    : mode !== "admin" && elevated ? "normal"
    : undefined;

  const adminDescription = pendingRestart === "admin"
    ? tr("已开启，重启 Snoop 后以管理员身份生效。")
    : pendingRestart === "normal"
    ? tr("当前正以管理员身份运行，重启 Snoop 后恢复普通权限。")
    : mode === "admin" && elevated
    ? tr("当前正以管理员身份运行，之后的启动也会保持该权限。")
    : tr("若 ACE 等游戏反作弊导致键鼠漏记，可尝试开启。开启后将保持以管理员身份运行。");

  return (
    <>
      <Row title={tr("开机自启")} icon={Power} description={failed ? tr("无法读取系统自启状态") : tr("登录后在后台启动，不打开主窗口")}>
        {failed ? <button className="pref-link" onClick={() => setAttempt(count => count + 1)}><LocaleText>{tr("重试")}</LocaleText></button> :
          <Switch label={tr("开机自启")} checked={enabled} onChange={value => toggle(value ? "normal" : "off")}
            disabled={busy || restarting || mode === undefined} />}
      </Row>
      {windows && (
        <Row title={tr("以管理员身份自启")} icon={ShieldCheck} description={<>
          {adminDescription}
          {lastWindow && <><br />{tr("最近检测到管理员窗口：{0}（{1}）", lastWindow.app_name,
            new Date(lastWindow.timestamp_ms).toLocaleString(getLocale()))}</>}
        </>}>
          {pendingRestart && !failed && (
            <button type="button" className="pref-link" disabled={busy || restarting}
              onClick={() => void restart(pendingRestart)}>
              <LocaleText>{restarting ? tr("正在重启…") : tr("立即重启")}</LocaleText>
            </button>
          )}
          <Switch label={tr("以管理员身份自启")} checked={mode === "admin"} onChange={value => toggle(value ? "admin" : "normal")}
            disabled={busy || restarting || failed || mode === undefined} />
        </Row>
      )}
      {restartPrompt && (
        <SettingsDialog
          title={restartPrompt === "admin" ? tr("立即以管理员身份重启？") : tr("立即以普通权限重启？")}
          icon={ShieldCheck}
          confirm={restarting ? tr("正在重启…") : tr("立即重启")}
          cancel={tr("稍后")}
          busy={restarting}
          onConfirm={() => void restart(restartPrompt)}
          onCancel={() => setRestartPrompt(undefined)}>
          {restartPrompt === "admin"
            ? tr("已开启以管理员身份自启。立即重启可使当前会话生效，之后的启动也会保持管理员权限。")
            : tr("已关闭以管理员身份自启。立即重启可恢复普通权限，之后的启动也会保持普通权限。")}
        </SettingsDialog>
      )}
    </>
  );
}

function Integrations() {
  const categories = useCategories()?.filter(c => !c.is_archived);
  const actions = useContextActions();
  const [enabled] = useAiEnabled();
  const [busy, setBusy] = useState(false);
  const [service, setService] = useState<{ tier?: string; error?: boolean }>();
  const toast = useToast();

  useEffect(() => {
    let current = true;
    getAiConfig().then(c => {
      if (current) setService(c.has_key && c.model.trim() ? { tier: c.tier } : {});
    }).catch(() => { if (current) setService({ error: true }); });
    return () => { current = false; };
  }, []);

  async function toggle(value: boolean) {
    setBusy(true);
    try {
      await setAiEnabled(value);
    } catch {
      toast.show({ message: tr("AI 设置保存失败，请重试") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pref-integrations">
      <button className="pref-card pref-categories" onClick={() => actions.setSettingsSub("categories")}>
        <span>
          <strong><LocaleText>{tr("应用分类")}</LocaleText></strong>
          <span className="pref-link"><LocaleText>{tr("管理分类")}</LocaleText><ChevronRight size={16} /></span>
        </span>
        <span>
          {!!categories?.length && (
            <span className="pref-swatches" aria-hidden>
              {categories.slice(0, 8).map(c => (
                <Tooltip key={c.id} content={tr("{0} · {1} 个应用", c.name, c.app_count)}>
                  <i style={{ backgroundColor: fillOf(c.id) }} />
                </Tooltip>
              ))}
            </span>
          )}
          <LocaleText>{categories?.length ? tr("{0} 个分类", categories.length) : tr("管理分类和应用归属")}</LocaleText>
        </span>
      </button>
      <section className="pref-card pref-ai">
        <div className="pref-heading">
          <h2><LocaleText>{tr("AI 功能")}</LocaleText></h2>
          <Switch label={tr("AI 功能")} checked={enabled} onChange={toggle} disabled={busy} />
        </div>
        <p><LocaleText>{tr("开启后，部分使用数据会发送给你配置的服务商。你可以在 AI 页选择发送范围，查看完整发送记录。")}</LocaleText></p>
        {enabled && (
          <div className="pref-heading">
            <span>{service && <LocaleText>{service.error ? tr("无法读取配置") : service.tier
              ? tr("已配置 · {0}", service.tier) : tr("未配置服务")}</LocaleText>}</span>
            <button className="pref-link" onClick={() => actions.navigate({ page: "ai" })}>
              <LocaleText>{tr("前往 AI 页")}</LocaleText><ArrowRight size={15} />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
