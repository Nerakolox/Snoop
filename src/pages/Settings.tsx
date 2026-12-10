import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { enable as enableAutostart, disable as disableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import {
  Sun, Moon, Monitor, Power, Minimize2,
  Download, Trash2, RefreshCw, Plus, X, ExternalLink, Code, Tags, ChevronRight,
  Users,
} from "lucide-react";
import Categories from "./settings/Categories";
import { resetAppIconCache } from "../components/AppIcon";
import { useChangelogDialog } from "../components/changelog/ChangelogProvider";
import PageShell from "../components/PageShell";
import KLELayoutPicker, { getSavedLayout, saveLayout } from "../components/KLELayoutPicker";
import { useAiEnabled } from "../ai/master";
import { getAiConfig } from "../ai/client";
import { loadAppVersion } from "../changelog/appVersion";
import { useContextActions, useContextState } from "../store/context";
import { fetchUnmappedKeys, clearUnmappedKeys } from "../data/client";
import { invalidateRangeData } from "../data/useRangeData";
import type { UnmappedKey } from "../data/types";
import type { UpdateState } from "../updater/types";

type ThemeMode = "system" | "light" | "dark";
type CloseMode = "tray" | "quit";

interface AppSettings {
  collection_paused: boolean;
  ignore_list: string[];
  close_to_tray: boolean;
}

interface DbInfo {
  path: string;
  size_bytes: number;
}

function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(2)} MB`;
}

/** 从 bundle id / exe 路径提取可读名称：取最后一段去掉扩展名，首字母大写。 */
function appDisplayName(id: string): string {
  const seg = id.replace(/\\/g, "/").split("/").pop() ?? id;
  const name = seg.replace(/\.[^.]+$/, "");
  return name.length > 0 ? name.charAt(0).toUpperCase() + name.slice(1) : id;
}

function SettingRow({
  label, desc, children,
}: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-row-left">
        <span className="setting-row-label">{label}</span>
        {desc && <span className="setting-row-desc">{desc}</span>}
      </div>
      <div className="setting-row-right">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      className={`setting-toggle${checked ? " is-on" : ""}`}
      onClick={() => onChange(!checked)}
      role="switch"
      aria-checked={checked}
    >
      <span className="setting-toggle-thumb" />
    </button>
  );
}

function SegmentedControl<T extends string>({
  options, value, onChange,
}: { options: { value: T; label: string; icon?: React.ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="setting-segmented">
      {options.map((o) => (
        <button
          key={o.value}
          className={`setting-seg-btn${value === o.value ? " is-active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <span className="setting-seg-icon">{o.icon}</span>}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 设置页的二级页现在住在全局 context（`ContextState.settingsSub`）而不是本地 state：
 * 各数据页的分类 chip 与就地改分类下拉都要能直接跳进「分类」页并定位到某个分类，
 * 本地 state 从外面够不着。它是一次性深链目标，NAVIGATE 时 patch 没带就会被归零。
 */
export default function Settings() {
  const { settingsSub, focusCategory } = useContextState();
  const { setSettingsSub } = useContextActions();
  const onBack = useCallback(() => setSettingsSub(null), [setSettingsSub]);

  return settingsSub === "categories"
    ? <Categories onBack={onBack} focusId={focusCategory} />
    : <SettingsMain />;
}

function SettingsMain() {
  const [settings, setSettings] = useState<AppSettings>({
    collection_paused: false,
    ignore_list: [],
    close_to_tray: true,
  });
  const [theme, setTheme] = useState<ThemeMode>(() =>
    (localStorage.getItem("theme") as ThemeMode) ?? "system"
  );
  const [devMode, setDevMode] = useState(() =>
    localStorage.getItem("dev_mode") === "true"
  );
  const [pageTransition, setPageTransition] = useState(() =>
    localStorage.getItem("page_transition_enabled") !== "false"
  );
  const [showDevConfirm, setShowDevConfirm] = useState(false);
  const [dbInfo, setDbInfo] = useState<DbInfo | null>(null);
  const [newApp, setNewApp] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestRect, setSuggestRect] = useState<DOMRect | null>(null);
  const ignoreComboRef = useRef<HTMLDivElement>(null);
  const ignoreInputRef = useRef<HTMLInputElement>(null);
  const [recentApps, setRecentApps] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearMsg, setClearMsg] = useState("");
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartMsg, setAutostartMsg] = useState("");
  const [iconRefreshState, setIconRefreshState] = useState<
    | { status: "idle" }
    | { status: "running"; done: number; total: number }
    | { status: "done"; count: number }
  >({ status: "idle" });
  const [version, setVersion] = useState<string>("");
  const [updateState, setUpdateState] = useState<UpdateState>({ status: "idle" });
  const [layoutId, setLayoutId] = useState<string>(() => getSavedLayout());
  const [renderMode, setRenderMode] = useState<"2d" | "3d">(
    () => (localStorage.getItem("kb_render_mode") as "2d" | "3d") ?? "2d"
  );
  const [invertDragX, setInvertDragX] = useState(
    () => localStorage.getItem("kb3d_invert_drag_x") === "true"
  );
  const [invertDragY, setInvertDragY] = useState(
    () => localStorage.getItem("kb3d_invert_drag_y") === "true"
  );
  const [aiEnabled, setAiEnabled] = useAiEnabled();
  const actions = useContextActions();
  const { open: openChangelog, hasUnseen } = useChangelogDialog();
  // AI 配置状态：只用于在开关开启时显示「已配置 · T2 / 未配置服务」一行状态。
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; tier: string } | null>(null);
  const [unmapped, setUnmapped] = useState<UnmappedKey[]>([]);

  function handleLayoutChange(id: string) {
    setLayoutId(id);
    saveLayout(id);
    window.dispatchEvent(new CustomEvent("kle-layout-change", { detail: id }));
  }

  function saveRenderMode(v: "2d" | "3d") {
    setRenderMode(v);
    localStorage.setItem("kb_render_mode", v);
    window.dispatchEvent(new CustomEvent("kb-render-mode-change", { detail: v }));
  }

  function saveInvertDragX(v: boolean) {
    setInvertDragX(v);
    localStorage.setItem("kb3d_invert_drag_x", String(v));
    window.dispatchEvent(new CustomEvent("kb3d-invert-drag-x-change", { detail: v }));
  }

  function saveInvertDragY(v: boolean) {
    setInvertDragY(v);
    localStorage.setItem("kb3d_invert_drag_y", String(v));
    window.dispatchEvent(new CustomEvent("kb3d-invert-drag-y-change", { detail: v }));
  }

  useEffect(() => {
    invoke<AppSettings>("get_settings").then(setSettings).catch(console.error);
    invoke<DbInfo>("get_db_info").then(setDbInfo).catch(console.error);
    invoke<string[]>("get_recent_apps").then(setRecentApps).catch(console.error);
    loadAppVersion().then(setVersion);
    fetchUnmappedKeys().then(setUnmapped).catch(console.error);
    invoke<UpdateState>("get_update_state").then(setUpdateState).catch(console.error);
    // 以系统实际注册状态为准显示开关初始值，避免本地布尔和真实注册项漂移
    isAutostartEnabled().then(setAutostart).catch(console.error);
    // 读 AI 配置，供开关开启时显示「已配置 · T2 / 未配置服务」状态
    getAiConfig()
      .then((c) => setAiStatus({ configured: c.has_key && !!c.model.trim(), tier: c.tier }))
      .catch(console.error);

    // 订阅后端 updater 状态推送(后台静默检查/下载完成后前端立刻切到 ready)
    const unlistenPromise = listen<UpdateState>("updater://state", (e) => {
      setUpdateState(e.payload);
    });

    // 监听系统主题变化（仅当用户选择"跟随系统"时生效）
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemThemeChange = () => {
      const savedTheme = localStorage.getItem("theme") as ThemeMode;
      if (savedTheme === "system") {
        applyTheme("system");
      }
    };
    mediaQuery.addEventListener("change", handleSystemThemeChange);
    return () => {
      mediaQuery.removeEventListener("change", handleSystemThemeChange);
      unlistenPromise.then((u) => u()).catch(() => {});
    };
  }, []);

  // 弹层用 fixed + portal 渲染以逃出 .settings-group 的 overflow:hidden，
  // 但 fixed 坐标不会跟随滚动，所以这里在打开期间持续监听 scroll/resize，
  // 用 input 的实时 getBoundingClientRect 刷新定位。
  // 输入框一旦滚进顶栏（top < 顶栏高度）就关闭弹层，避免 fixed 弹层盖住顶栏操作区。
  useEffect(() => {
    if (!showSuggestions) {
      setSuggestRect(null);
      return;
    }
    const update = () => {
      const el = ignoreInputRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.top < 50) {
        setShowSuggestions(false);
        return;
      }
      setSuggestRect(r);
    };
    update();
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [showSuggestions]);

  function applyTheme(t: ThemeMode) {
    setTheme(t);
    localStorage.setItem("theme", t);
    const root = document.documentElement;

    if (t === "system") {
      // 跟随系统：读取系统 prefers-color-scheme 并设置对应的 data-theme
      const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.setAttribute("data-theme", isDark ? "dark" : "light");
    } else {
      // 手动选择：直接设置 data-theme
      root.setAttribute("data-theme", t);
    }
  }

  function saveSettings(patch: Partial<AppSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    invoke("save_settings", { settings: next }).catch(console.error);
  }

  async function toggleAutostart(v: boolean) {
    if (autostartBusy) return;
    setAutostartBusy(true);
    setAutostartMsg("");
    // 乐观更新，失败再回滚，避免开关点击后没反馈
    setAutostart(v);
    try {
      if (v) await enableAutostart();
      else await disableAutostart();
      // 以插件回读为准，防止系统层拒写导致状态漂移
      const actual = await isAutostartEnabled();
      setAutostart(actual);
      setAutostartMsg(actual === v ? (v ? "已开启" : "已关闭") : "状态与预期不符");
    } catch (e) {
      console.error(e);
      setAutostart(!v);
      setAutostartMsg("操作失败");
    } finally {
      setAutostartBusy(false);
      window.setTimeout(() => setAutostartMsg(""), 2000);
    }
  }

  function savePageTransition(v: boolean) {
    setPageTransition(v);
    localStorage.setItem("page_transition_enabled", String(v));
    window.dispatchEvent(new CustomEvent("page-transition-change", { detail: v }));
  }

  function toggleDevMode(v: boolean) {
    if (v && !devMode) {
      // 开启开发模式：显示确认弹窗
      setShowDevConfirm(true);
    } else {
      // 关闭开发模式：直接关
      setDevMode(false);
      localStorage.setItem("dev_mode", "false");
      window.dispatchEvent(new CustomEvent("dev-mode-change", { detail: false }));
    }
  }

  function confirmDevMode() {
    setDevMode(true);
    localStorage.setItem("dev_mode", "true");
    setShowDevConfirm(false);
    window.dispatchEvent(new CustomEvent("dev-mode-change", { detail: true }));
  }

  function cancelDevMode() {
    setShowDevConfirm(false);
  }

  function addIgnore(app: string) {
    const trimmed = app.trim();
    if (!trimmed || settings.ignore_list.includes(trimmed)) return;
    saveSettings({ ignore_list: [...settings.ignore_list, trimmed] });
    setNewApp("");
    setShowSuggestions(false);
  }

  function removeIgnore(app: string) {
    saveSettings({ ignore_list: settings.ignore_list.filter((a) => a !== app) });
  }

  async function handleExport() {
    try {
      const rows = await invoke<any[]>("export_data", { startMs: null, endMs: null });
      const json = JSON.stringify(rows, null, 2);
      const path = await save({ defaultPath: "snoop-export.json", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (path) {
        await writeTextFile(path, json);
      }
    } catch (e) {
      console.error(e);
    }
  }

  async function handleClear() {
    if (!confirmClear) { setConfirmClear(true); return; }
    try {
      const n = await invoke<number>("clear_data", { range: { start_ms: null, end_ms: null } });
      invalidateRangeData();
      setClearMsg(`已清除 ${n} 条记录`);
      setConfirmClear(false);
      invoke<DbInfo>("get_db_info").then(setDbInfo);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleClearUnmapped() {
    try {
      await clearUnmappedKeys();
      setUnmapped([]);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleCheckUpdate() {
    // ready(Windows) / manual_download(Mac) 都直接触发对应动作,不再请求 latest.json
    if (updateState.status === "ready") {
      try {
        await invoke("install_pending_update");
      } catch (e) {
        console.error(e);
      }
      return;
    }
    if (updateState.status === "manual_download") {
      try {
        await openUrl(updateState.url);
      } catch (e) {
        console.error(e);
      }
      return;
    }
    if (updateState.status === "checking" || updateState.status === "downloading") return;
    try {
      await invoke("check_update");
    } catch (e) {
      console.error(e);
    }
  }

  async function handleRefreshIcons() {
    if (iconRefreshState.status === "running") return;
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
    } catch (e) {
      console.error(e);
      setIconRefreshState({ status: "idle" });
    }
  }

  return (
    <PageShell className="settings-page">

      <div className="settings-group">
        <div className="settings-group-title">通用</div>

        <SettingRow label="外观" desc="深浅色模式">
          <SegmentedControl<ThemeMode>
            value={theme}
            onChange={applyTheme}
            options={[
              { value: "system", label: "跟随系统", icon: <Monitor size={13} /> },
              { value: "light", label: "浅色", icon: <Sun size={13} /> },
              { value: "dark", label: "深色", icon: <Moon size={13} /> },
            ]}
          />
        </SettingRow>

        <SettingRow label="开机自启" desc="开机时自动在后台启动 Snoop，不弹出主窗口">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {autostartMsg && (
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-3)" }}>
                {autostartMsg}
              </span>
            )}
            <Toggle checked={autostart} onChange={toggleAutostart} />
          </div>
        </SettingRow>

        <SettingRow label="关闭按钮行为" desc="点击窗口关闭按钮时的动作">
          <SegmentedControl<CloseMode>
            value={settings.close_to_tray ? "tray" : "quit"}
            onChange={(v) => saveSettings({ close_to_tray: v === "tray" })}
            options={[
              { value: "tray", label: "缩到托盘", icon: <Minimize2 size={13} /> },
              { value: "quit", label: "直接退出", icon: <Power size={13} /> },
            ]}
          />
        </SettingRow>

        <SettingRow label="页面切换动画" desc="切换页面时的淡入过渡；系统开启减少动态效果时自动禁用">
          <Toggle checked={pageTransition} onChange={savePageTransition} />
        </SettingRow>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">采集</div>

        <SettingRow label="采集开关" desc="暂停后停止记录键鼠和 App 活动">
          <Toggle
            checked={!settings.collection_paused}
            onChange={(v) => saveSettings({ collection_paused: !v })}
          />
        </SettingRow>

        <SettingRow label="忽略名单" desc="列表内的 App 不被记录">
          {settings.ignore_list.length > 0 && (
            <span className="setting-ignore-count">{settings.ignore_list.length} 个</span>
          )}
        </SettingRow>
        <div className="setting-ignore-body">
          {settings.ignore_list.length > 0 && (
            <div className="setting-ignore-list">
              {settings.ignore_list.map((app) => (
                <span key={app} className="setting-ignore-tag" title={app}>
                  {appDisplayName(app)}
                  <button
                    className="setting-ignore-remove"
                    onClick={() => removeIgnore(app)}
                    aria-label={`移除 ${app}`}
                    title={`移除 ${app}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="setting-ignore-add" ref={ignoreComboRef}>
            <input
              ref={ignoreInputRef}
              type="text"
              className="setting-ignore-input"
              placeholder="App 名或 bundle id"
              value={newApp}
              onChange={(e) => { setNewApp(e.target.value); setShowSuggestions(true); }}
              onFocus={() => setShowSuggestions(true)}
              onBlur={(e) => {
                if (!ignoreComboRef.current?.contains(e.relatedTarget as Node)) {
                  setShowSuggestions(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") { addIgnore(newApp); }
                else if (e.key === "Escape") { setShowSuggestions(false); }
              }}
              autoComplete="off"
            />
            {showSuggestions && suggestRect && (() => {
              const q = newApp.trim().toLowerCase();
              const suggestions = recentApps
                .filter((a) => !settings.ignore_list.includes(a))
                .filter((a) => !q || appDisplayName(a).toLowerCase().includes(q) || a.toLowerCase().includes(q))
                .slice(0, 8);
              if (suggestions.length === 0) return null;
              return createPortal(
                <ul
                  className="setting-ignore-suggestions"
                  role="listbox"
                  style={{ top: suggestRect.bottom + 4, left: suggestRect.left, width: Math.max(suggestRect.width, 260) }}
                >
                  {suggestions.map((a) => (
                    <li
                      key={a}
                      className="setting-ignore-suggestion-item"
                      role="option"
                      tabIndex={-1}
                      title={a}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        addIgnore(a);
                      }}
                    >
                      <span className="setting-ignore-suggestion-name">{appDisplayName(a)}</span>
                      <span className="setting-ignore-suggestion-id">{a}</span>
                    </li>
                  ))}
                </ul>,
                document.body,
              );
            })()}
            <button className="setting-ignore-btn" onClick={() => addIgnore(newApp)}>
              <Plus size={13} />
            </button>
          </div>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">键盘配列</div>

        <SettingRow label="配列" desc="影响「输入」页热力图的键位排布">
          <KLELayoutPicker value={layoutId} onChange={handleLayoutChange} />
        </SettingRow>

        <SettingRow label="渲染模式" desc="切换「输入」页键盘热力图的展示方式">
          <SegmentedControl<"2d" | "3d">
            value={renderMode}
            onChange={saveRenderMode}
            options={[
              { value: "2d", label: "平面" },
              { value: "3d", label: "3D" },
            ]}
          />
        </SettingRow>

        {renderMode === "3d" && (
          <>
            <SettingRow label="翻转上下拖拽" desc="拖动键盘时，上下方向改为反转">
              <Toggle checked={invertDragX} onChange={saveInvertDragX} />
            </SettingRow>
            <SettingRow label="翻转左右拖拽" desc="拖动键盘时，左右方向改为反转">
              <Toggle checked={invertDragY} onChange={saveInvertDragY} />
            </SettingRow>
          </>
        )}
      </div>

      <div className="settings-group">
        <div className="settings-group-title">分类</div>

        <SettingRow
          label="应用分类"
          desc="管理分类本身（新建 / 改名 / 改色 / 归档 / 排序），以及每个 App 归到哪一类"
        >
          <button className="setting-btn" onClick={() => actions.setSettingsSub("categories")}>
            <Tags size={13} />
            管理分类
          </button>
        </SettingRow>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">AI 功能</div>

        <SettingRow
          label="AI 功能"
          desc="启用后侧栏会出现「AI」页。AI 功能需要将部分使用数据发送到你配置的服务商，具体范围由你在 AI 页选择，可随时查看完整发送记录。"
        >
          <div className="setting-row-actions">
            {aiEnabled && (
              <>
                {aiStatus && (
                  <span className="setting-hint">
                    {aiStatus.configured ? `已配置 · ${aiStatus.tier}` : "未配置服务"}
                  </span>
                )}
                <button className="setting-btn" onClick={() => actions.navigate({ page: "ai" })}>
                  前往 AI 页
                </button>
              </>
            )}
            <Toggle checked={aiEnabled} onChange={setAiEnabled} />
          </div>
        </SettingRow>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">数据</div>

        {dbInfo && (
          <SettingRow label="存储信息">
            <div className="setting-db-info">
              <span className="setting-db-path">{dbInfo.path}</span>
              <span className="setting-db-size">{formatBytes(dbInfo.size_bytes)}</span>
            </div>
          </SettingRow>
        )}

        <SettingRow label="导出数据" desc="导出全部记录为 JSON">
          <button className="setting-btn" onClick={handleExport}>
            <Download size={13} />
            导出
          </button>
        </SettingRow>

        <SettingRow label="清除数据" desc="删除全部采集记录，不可恢复">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {clearMsg && <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-3)" }}>{clearMsg}</span>}
            {confirmClear && (
              <span style={{ fontSize: "var(--text-xs)", color: "var(--intensity-4)" }}>确认清除全部数据？</span>
            )}
            <button
              className={`setting-btn setting-btn-danger${confirmClear ? " is-confirm" : ""}`}
              onClick={handleClear}
            >
              <Trash2 size={13} />
              {confirmClear ? "确认清除" : "清除数据"}
            </button>
            {confirmClear && (
              <button className="setting-btn" onClick={() => setConfirmClear(false)}>取消</button>
            )}
          </div>
        </SettingRow>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">未识别按键</div>

        <SettingRow
          label="未识别按键"
          desc="采集层翻译不到标准键位的按键（媒体键、Fn、厂商专用键等），不计入「输入」页配列，只在此累计"
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {unmapped.length > 0 && (
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-3)", fontVariantNumeric: "tabular-nums" }}>
                共 {unmapped.reduce((s, u) => s + u.count, 0)} 次
              </span>
            )}
            {unmapped.length > 0 && (
              <button className="setting-btn" onClick={handleClearUnmapped}>
                <Trash2 size={13} />
                清除
              </button>
            )}
          </div>
        </SettingRow>

        {unmapped.length === 0 ? (
          <p className="setting-unmapped-empty">暂无未识别按键</p>
        ) : (
          <div className="setting-ignore-list">
            {unmapped.map((u) => (
              <span key={u.raw_value} className="setting-ignore-tag" title={u.raw_value}>
                {u.raw_value} · {u.count}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="settings-group">
        <div className="settings-group-title">开发者</div>

        <SettingRow label="开发模式" desc="显示原始数据、弹窗预览、键盘映射测试等调试功能">
          <Toggle checked={devMode} onChange={toggleDevMode} />
        </SettingRow>

        {devMode && (
          <SettingRow
            label="刷新 App 图标"
            desc="清空图标缓存并重新提取所有 App 的图标"
          >
            <div className="setting-row-actions">
              {iconRefreshState.status === "done" && (
                <span className="setting-hint">已刷新 {iconRefreshState.count} 个图标</span>
              )}
              <button
                className="setting-btn"
                onClick={handleRefreshIcons}
                disabled={iconRefreshState.status === "running"}
              >
                <RefreshCw
                  size={13}
                  className={iconRefreshState.status === "running" ? "is-spin" : ""}
                />
                {iconRefreshState.status === "running"
                  ? `正在刷新… ${iconRefreshState.done}/${iconRefreshState.total}`
                  : "刷新"}
              </button>
            </div>
          </SettingRow>
        )}
      </div>

      <div className="settings-group">
        <div className="settings-group-title">关于</div>

        <SettingRow label="版本" desc="查看每个版本改了什么">
          <button
            type="button"
            className="setting-version-btn"
            onClick={openChangelog}
            aria-label="打开更新日志"
          >
            {hasUnseen && <span className="setting-version-dot" aria-hidden />}
            <span className="setting-version-text">
              {version ? `v${version}` : ""}
            </span>
            <ChevronRight size={13} strokeWidth={2} />
          </button>
        </SettingRow>

        <SettingRow label="开源仓库">
          <button
            className="setting-btn"
            onClick={() => openUrl("https://github.com/Nerakolox/Snoop")}
          >
            <ExternalLink size={13} />
            GitHub
          </button>
        </SettingRow>

        <SettingRow label="社群" desc="Snoop的猫(Bug)窝 · 反馈与交流">
          <button
            className="setting-btn"
            onClick={() => openUrl("https://qm.qq.com/q/PmKmgf3aQC")}
            aria-label="加入 QQ 群"
          >
            <Users size={13} />
            QQ 群
          </button>
        </SettingRow>

        <SettingRow
          label="检查更新"
          desc={
            updateState.status === "ready"
              ? `新版本 v${updateState.version} 已下载，重启即可安装`
              : updateState.status === "manual_download"
              ? `发现新版本 v${updateState.version}，点击打开下载页手动更新`
              : updateState.status === "downloading"
              ? `正在后台下载 v${updateState.version}…`
              : updateState.status === "checking"
              ? "正在检查更新…"
              : updateState.status === "error"
              ? `检查失败：${updateState.message}`
              : updateState.status === "up_to_date"
              ? "当前已是最新版本"
              : "从云端获取最新版本"
          }
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {updateState.status === "downloading" && updateState.total > 0 && (
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-3)", fontVariantNumeric: "tabular-nums" }}>
                {Math.floor((updateState.done / updateState.total) * 100)}%
              </span>
            )}
            <button
              className={`setting-btn${updateState.status === "ready" || updateState.status === "manual_download" ? " setting-btn-primary" : ""}`}
              onClick={handleCheckUpdate}
              disabled={updateState.status === "checking" || updateState.status === "downloading"}
            >
              {updateState.status === "manual_download" ? (
                <ExternalLink size={13} />
              ) : (
                <RefreshCw
                  size={13}
                  className={updateState.status === "checking" || updateState.status === "downloading" ? "is-spin" : ""}
                />
              )}
              {updateState.status === "ready"
                ? "重启安装"
                : updateState.status === "manual_download"
                ? "打开下载页"
                : updateState.status === "downloading"
                ? "下载中…"
                : updateState.status === "checking"
                ? "检查中…"
                : "检查更新"}
            </button>
          </div>
        </SettingRow>
      </div>

      {showDevConfirm && createPortal(
        <div className="dev-confirm-overlay" onClick={cancelDevMode}>
          <div className="dev-confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dev-confirm-header">
              <Code size={20} />
              <h3>开启开发者模式</h3>
            </div>
            <p className="dev-confirm-desc">
              这是面向开发者的调试功能，包含原始数据表格、键盘映射测试等技术信息。
              这些功能可能显示未加工的底层数据，仅供开发和调试使用。
            </p>
            <div className="dev-confirm-actions">
              <button className="setting-btn" onClick={cancelDevMode}>取消</button>
              <button className="setting-btn setting-btn-primary" onClick={confirmDevMode}>
                确认开启
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </PageShell>
  );
}
