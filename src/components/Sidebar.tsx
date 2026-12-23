import { tr } from "../i18n";
import { startTransition, useEffect, useOptimistic, useState } from "react";
import { ANNUAL_YEAR, useAnnualNotice } from "../annual/notice";
import { SnoopCatFace } from "./shared/SnoopCatFace";
import LocaleText from "./shared/LocaleText";
import SidebarIcon from "./sidebar/SidebarIcon";
import SidebarLive from "./sidebar/SidebarLive";
import { useAiEnabled } from "../ai/master";
import { useFeatureGuide } from "./onboarding/FeatureGuideProvider";
import {
  fetchBrowserFusionAvailability,
  subscribeBrowserDataChanged,
} from "../data/browserFusion";

const LABELS = {
  get overview() { return tr("概览"); },
  get timeline() { return tr("时间线"); },
  get websites() { return tr("网站"); },
  get input() { return tr("输入"); },
  get patterns() { return tr("规律"); },
  get report() { return tr("报告"); },
  ai: "AI",
  get settings() { return tr("设置"); },
  get dev() { return tr("原始数据"); },
  get "popup-preview"() { return tr("弹窗预览"); },
  get "keymap-test"() { return tr("键盘映射测试"); },
};

export type NavKey = keyof typeof LABELS;

const MAIN_ITEMS: NavKey[] = ["overview", "timeline", "input", "patterns", "report"];
const MAIN_ITEMS_WITH_WEBSITES: NavKey[] = ["overview", "timeline", "websites", "input", "patterns", "report"];
const DEV_ITEMS: NavKey[] = ["dev", "popup-preview", "keymap-test"];

type Props = {
  active: NavKey;
  onSelect: (k: NavKey) => void;
};

export default function Sidebar({ active: page, onSelect }: Props) {
  const [active, setActive] = useOptimistic(page);
  const [devMode, setDevMode] = useState(() => localStorage.getItem("dev_mode") === "true");
  const [aiEnabled] = useAiEnabled();
  const { settingsBadge } = useFeatureGuide();
  const [websitesVisible, setWebsitesVisible] = useState(false);
  const { showNotice: showAnnualNotice } = useAnnualNotice();

  useEffect(() => {
    const handleDevModeChange = (e: CustomEvent<boolean>) => {
      setDevMode(e.detail);
    };
    window.addEventListener("dev-mode-change", handleDevModeChange as EventListener);
    return () => window.removeEventListener("dev-mode-change", handleDevModeChange as EventListener);
  }, []);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void fetchBrowserFusionAvailability().then((availability) => {
        if (!alive) return;
        setWebsitesVisible(
          availability.enabled || availability.hasSources || availability.hasRecords
        );
      });
    };
    refresh();
    const offBrowserData = subscribeBrowserDataChanged(refresh);
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      offBrowserData();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  function select(next: NavKey) {
    if (next === active) return;
    startTransition(() => {
      setActive(next);
      onSelect(next);
    });
  }

  function renderLabel(key: NavKey) {
    return (
      <span key={key} className="sidebar-label" data-selected={active === key || undefined}>
        <SidebarIcon name={key} />
        <LocaleText>{LABELS[key]}</LocaleText>
        {key === "settings" && settingsBadge && <span className="feature-badge" aria-label={tr("新功能")}>NEW</span>}
        {key === "report" && showAnnualNotice && (
          <span className="sidebar-annual-badge"><LocaleText>{tr("{0} 年报", ANNUAL_YEAR)}</LocaleText></span>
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
            data-tour={`sidebar-${key}`}
            aria-current={active === key ? "page" : undefined}
            onClick={() => select(key)}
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
      </div>

      <nav className="sidebar-nav" aria-label={tr("主导航")} data-tauri-drag-region>
        {renderItems(websitesVisible ? MAIN_ITEMS_WITH_WEBSITES : MAIN_ITEMS)}
      </nav>

      {devMode && (
        <nav className="sidebar-section" aria-label={tr("开发")} data-tauri-drag-region>
          <div className="sidebar-section-title" data-tauri-drag-region><LocaleText>{tr("开发")}</LocaleText></div>
          {renderItems(DEV_ITEMS)}
        </nav>
      )}

      <div className="sidebar-bottom" data-tauri-drag-region>
        <SidebarLive />
        <nav className="sidebar-utils" aria-label={tr("工具")} data-tauri-drag-region>
          {renderItems(aiEnabled ? ["ai", "settings"] : ["settings"])}
        </nav>
      </div>
    </aside>
  );
}
