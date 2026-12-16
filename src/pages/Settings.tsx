import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  enable as enableAutostart, disable as disableAutostart, isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import {
  ArrowRight, ChevronRight, CircleX, Database, Info, Keyboard, Minimize2,
  PanelsTopLeft, Power, RefreshCw, SlidersHorizontal,
} from "lucide-react";
import PageShell from "../components/PageShell";
import Tooltip from "../components/shared/Tooltip";
import { useToast } from "../components/shared/Toast";
import { setAiEnabled, useAiEnabled } from "../ai/master";
import { getAiConfig } from "../ai/client";
import { fillOf, useCategories } from "../categories/store";
import { useContextActions, useContextState } from "../store/context";
import Categories from "./settings/Categories";
import { Choices, moveSelection, Row, Switch } from "./settings/Controls";
import Appearance from "./settings/Appearance";
import ActivitySettings from "./settings/ActivitySettings";
import KeyboardSettings from "./settings/KeyboardSettings";
import AboutSettings from "./settings/AboutSettings";

const tabs = [
  { id: "general", label: "通用", icon: SlidersHorizontal },
  { id: "activity", label: "采集与数据", icon: Database },
  { id: "keyboard", label: "键盘配列", icon: Keyboard },
  { id: "about", label: "关于", icon: Info },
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
    : <SettingsMain />;
}

function SettingsMain() {
  const [tab, setTab] = useState<Tab>("general");
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(["general"]));
  const header = useRef<HTMLDivElement>(null);
  const [pageTransition, setPageTransition] = useState(() => localStorage.getItem("page_transition_enabled") !== "false");
  const [settings, setSettings] = useState<AppSettings>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();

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
      await invoke("save_settings", { settings: next });
      return true;
    } catch {
      setSettings(settings);
      toast.show({ message: "设置保存失败，已恢复原来的选项" });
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
    if (!visited.has(next)) setVisited(new Set(visited).add(next));
    setTab(next);
    const main = header.current?.closest(".app-main");
    if (main) main.scrollTop = 0;
  }

  return (
    <PageShell className="settings-page" stickyHeader header={
      <div className="pref-header" ref={header} data-motion={pageTransition}>
        <h1>设置</h1>
        {settings && (
          <button className="pref-status" data-paused={settings.collection_paused} aria-description="管理活动采集"
            onClick={() => {
              select("activity");
              header.current?.querySelector<HTMLButtonElement>("#pref-tab-activity")?.focus({ preventScroll: true });
            }}>
            <i />{settings.collection_paused ? "采集已暂停" : "采集已开启"}<ChevronRight size={13} aria-hidden />
          </button>
        )}
        <div className="pref-segments pref-tabs" role="tablist" aria-label="设置" onKeyDown={moveSelection}>
          <i aria-hidden style={{ transform: `translateX(${tabs.findIndex(t => t.id === tab) * 100}%)` }} />
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} id={`pref-tab-${id}`} role="tab" aria-selected={tab === id}
              aria-controls={`pref-panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => select(id)}>
              <Icon size={16} />{label}
            </button>
          ))}
        </div>
      </div>
    }>
      {failed && (
        <div role="alert" className="pref-error">
          无法读取窗口行为和采集设置
          <button className="pref-link" onClick={() => setAttempt(n => n + 1)}><RefreshCw size={14} />重试</button>
        </div>
      )}
      {/* 分区首次访问时再加载，之后保留输入草稿、导出进度和更新订阅。 */}
      <div className="pref-panels" data-motion={pageTransition}>
        <div id="pref-panel-general" role="tabpanel" aria-labelledby="pref-tab-general" hidden={tab !== "general"}>
          <Appearance motion={pageTransition} />
          <div className="pref-columns">
            <section className="pref-card pref-window">
              <h2>启动与交互</h2>
              <Autostart />
              <Row title="关闭窗口时" icon={CircleX}
                description={settings && (settings.close_to_tray ? "在后台继续运行" : "退出 Snoop 并停止采集")}>
                <Choices<"tray" | "quit"> label="关闭窗口时" disabled={!settings || saving}
                  value={settings?.close_to_tray === false ? "quit" : "tray"}
                  onChange={v => saveSettings({ close_to_tray: v === "tray" })}
                  options={[
                    { id: "tray", label: "缩到托盘", icon: Minimize2 },
                    { id: "quit", label: "直接退出", icon: Power },
                  ]} />
              </Row>
              <Row title="页面切换动画" icon={PanelsTopLeft} description="系统开启「减少动态效果」时自动停用">
                <Switch label="页面切换动画" checked={pageTransition} onChange={changeMotion} />
              </Row>
            </section>
            <Integrations />
          </div>
        </div>
        <div id="pref-panel-activity" role="tabpanel" aria-labelledby="pref-tab-activity" hidden={tab !== "activity"}>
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

function Autostart() {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();

  useEffect(() => {
    let current = true;
    setFailed(false);
    isAutostartEnabled().then(v => { if (current) setEnabled(v); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);

  async function toggle(value: boolean) {
    setEnabled(value);
    setBusy(true);
    try {
      if (value) await enableAutostart();
      else await disableAutostart();
      const actual = await isAutostartEnabled();
      setEnabled(actual);
      setFailed(false);
      if (actual !== value) toast.show({ message: "系统未应用自启设置" });
    } catch {
      setEnabled(enabled);
      toast.show({ message: "自启设置失败，请检查系统权限" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Row title="开机自启" icon={Power} description={failed ? "无法读取系统自启状态" : "登录后在后台启动，不打开主窗口"}>
      {failed ? <button className="pref-link" onClick={() => setAttempt(n => n + 1)}>重试</button> :
        <Switch label="开机自启" checked={!!enabled} onChange={toggle} disabled={busy || enabled === undefined} />}
    </Row>
  );
}

function Integrations() {
  const categories = useCategories()?.filter(c => !c.is_archived);
  const actions = useContextActions();
  const [enabled] = useAiEnabled();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const toast = useToast();

  useEffect(() => {
    let current = true;
    getAiConfig().then(c => {
      if (current) setStatus(c.has_key && c.model.trim() ? `已配置 · ${c.tier}` : "未配置服务");
    }).catch(() => { if (current) setStatus("无法读取配置"); });
    return () => { current = false; };
  }, []);

  async function toggle(value: boolean) {
    setBusy(true);
    try {
      await setAiEnabled(value);
    } catch {
      toast.show({ message: "AI 设置保存失败，请重试" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pref-integrations">
      <button className="pref-card pref-categories" onClick={() => actions.setSettingsSub("categories")}>
        <span>
          <strong>应用分类</strong>
          <span className="pref-link">管理分类<ChevronRight size={16} /></span>
        </span>
        <span>
          {!!categories?.length && (
            <span className="pref-swatches" aria-hidden>
              {categories.slice(0, 8).map(c => (
                <Tooltip key={c.id} content={`${c.name} · ${c.app_count} 个应用`}>
                  <i style={{ backgroundColor: fillOf(c.id) }} />
                </Tooltip>
              ))}
            </span>
          )}
          {categories?.length ? `${categories.length} 个分类` : "管理分类和应用归属"}
        </span>
      </button>
      <section className="pref-card pref-ai">
        <div className="pref-heading">
          <h2>AI 功能</h2>
          <Switch label="AI 功能" checked={enabled} onChange={toggle} disabled={busy} />
        </div>
        <p>开启后，部分使用数据会发送给你配置的服务商。你可以在 AI 页选择发送范围，查看完整发送记录。</p>
        {enabled && (
          <div className="pref-heading">
            <span>{status}</span>
            <button className="pref-link" onClick={() => actions.navigate({ page: "ai" })}>
              前往 AI 页<ArrowRight size={15} />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
