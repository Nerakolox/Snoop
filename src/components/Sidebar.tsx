import { useEffect, useState } from "react";
import { ANNUAL_YEAR, useAnnualNotice } from "../annual/notice";
import { loadAppVersion } from "../changelog/appVersion";
import { SnoopCatFace } from "./shared/SnoopCatFace";
import SidebarIcon from "./sidebar/SidebarIcon";
import SidebarLive from "./sidebar/SidebarLive";
import { useAiEnabled } from "../ai/master";

const LABELS = {
  overview: "概览",
  timeline: "时间线",
  input: "输入",
  patterns: "规律",
  report: "报告",
  ai: "AI",
  settings: "设置",
  dev: "原始数据",
  "popup-preview": "弹窗预览",
  "keymap-test": "键盘映射测试",
};

export type NavKey = keyof typeof LABELS;

const MAIN_ITEMS: NavKey[] = ["overview", "timeline", "input", "patterns", "report"];
const DEV_ITEMS: NavKey[] = ["dev", "popup-preview", "keymap-test"];

type Props = {
  active: NavKey;
  onSelect: (k: NavKey) => void;
};

export default function Sidebar({ active, onSelect }: Props) {
  const [version, setVersion] = useState("");
  const [devMode, setDevMode] = useState(() => localStorage.getItem("dev_mode") === "true");
  const [aiEnabled] = useAiEnabled();
  const { showNotice: showAnnualNotice } = useAnnualNotice();

  useEffect(() => {
    void loadAppVersion().then(setVersion);
  }, []);

  useEffect(() => {
    const handleDevModeChange = (e: CustomEvent<boolean>) => {
      setDevMode(e.detail);
    };
    window.addEventListener("dev-mode-change", handleDevModeChange as EventListener);
    return () => window.removeEventListener("dev-mode-change", handleDevModeChange as EventListener);
  }, []);

  function renderLabel(key: NavKey) {
    return (
      <span key={key} className="sidebar-label" data-selected={active === key || undefined}>
        <SidebarIcon name={key} />
        <span>{LABELS[key]}</span>
        {key === "report" && showAnnualNotice && (
          <span className="sidebar-annual-badge">{ANNUAL_YEAR} 年报</span>
        )}
      </span>
    );
  }

  function renderItems(items: NavKey[]) {
    const index = items.indexOf(active);
    // 从组底算位移，开关 AI 入口时「设置」保持原位。
    const rowsUp = items.length - 1 - index;
    return (
      <div className="sidebar-list" data-tauri-drag-region>
        {items.map((key) => (
          <button
            key={key}
            type="button"
            className="sidebar-item"
            aria-current={active === key ? "page" : undefined}
            onClick={() => onSelect(key)}
          >
            {renderLabel(key)}
          </button>
        ))}
        {index >= 0 && (
          <div
            className="sidebar-indicator"
            aria-hidden
            style={{ transform: `translateY(calc(${-rowsUp} * var(--sidebar-step)))` }}
          >
            {/* 反向平移让文字停在原位，仅白底覆盖的部分显示紫色。 */}
            <div
              className="sidebar-ink"
              style={{ transform: `translateY(calc(${rowsUp} * var(--sidebar-step)))` }}
            >
              {items.map(renderLabel)}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <aside className="sidebar" data-tauri-drag-region>
      <div className="sidebar-header" data-tauri-drag-region>
        <h1 className="sidebar-brand" data-tauri-drag-region>
          <span className="sidebar-logo" aria-hidden>
            <svg width="19" height="17" viewBox="-110 -100 220 200">
              <g transform="rotate(-6)">
                <SnoopCatFace gaze="right" outlineWidth={8} />
              </g>
            </svg>
          </span>
          Snoop
        </h1>
        {version && <span className="sidebar-version" data-tauri-drag-region>v{version}</span>}
      </div>

      <nav className="sidebar-nav" aria-label="主导航" data-tauri-drag-region>
        {renderItems(MAIN_ITEMS)}
      </nav>

      {devMode && (
        <nav className="sidebar-section" aria-label="开发" data-tauri-drag-region>
          <div className="sidebar-section-title" data-tauri-drag-region>开发</div>
          {renderItems(DEV_ITEMS)}
        </nav>
      )}

      <div className="sidebar-bottom" data-tauri-drag-region>
        <SidebarLive />
        <nav className="sidebar-utils" aria-label="工具" data-tauri-drag-region>
          {renderItems(aiEnabled ? ["ai", "settings"] : ["settings"])}
        </nav>
      </div>
    </aside>
  );
}
