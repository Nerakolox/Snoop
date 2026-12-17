import { tr, useLocale } from "./i18n";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import Sidebar, { NavKey } from "./components/Sidebar";
import TopBar from "./components/TopBar";
import AccessibilityBanner from "./components/AccessibilityBanner";
import PageShell from "./components/PageShell";
import Overview from "./pages/Overview";
import Timeline from "./pages/Timeline";
import Keyboard from "./pages/Keyboard";
import Insights from "./pages/Insights";
import { useContextState, useContextActions } from "./store/context";
import { TopBarToolsProvider } from "./components/topbar/TopBarToolsContext";
import { ChangelogProvider } from "./components/changelog/ChangelogProvider";
import UpdatePrompt from "./components/updater/UpdatePrompt";
import { useAiEnabled } from "./ai/master";
import { loadCategories } from "./categories/store";
import { installOverlayScrollbars } from "./components/shared/overlayScrollbars";

const Report = lazy(() => import("./pages/Report"));
const Settings = lazy(() => import("./pages/Settings"));
const Ai = lazy(() => import("./pages/Ai"));
const Dev = lazy(() => import("./pages/Dev"));
const PopupPreview = lazy(() => import("./pages/PopupPreview"));
const KeymapTest = lazy(() => import("./pages/KeymapTest"));

// 两段动画：先淡出旧页（旧内容往上飞），换页并等新页 layout 完成，
// 再淡入新页（新内容从下方浮上）
const FADE_OUT_MS = 160;
const FADE_IN_MS = 280;

function renderPage(key: NavKey) {
  switch (key) {
    case "overview":
      return <Overview />;
    case "timeline":
      return <Timeline />;
    case "input":
      return <Keyboard />;
    case "patterns":
      return <Insights />;
    case "report":
      return <Report />;
    case "ai":
      return <Ai />;
    case "settings":
      return <Settings />;
    case "dev":
      return <Dev />;
    case "popup-preview":
      return <PopupPreview />;
    case "keymap-test":
      return <KeymapTest />;
  }
}

type Phase = "idle" | "leaving" | "entering-start" | "entering";

function PageLayer({ page, phase, onReady }: { page: NavKey; phase: Phase; onReady: () => void }) {
  useLayoutEffect(() => {
    if (phase === "entering-start") onReady();
  }, [phase, onReady]);

  let className = "page-layer";
  if (phase === "leaving") className += " is-leaving";
  else if (phase === "entering-start") className += " is-entering-start";
  else if (phase === "entering") className += " is-entering";

  const duration = phase === "leaving" ? FADE_OUT_MS : FADE_IN_MS;
  const style = { "--page-fade-dur": `${duration}ms` } as React.CSSProperties;
  return <div className={className} style={style}>{renderPage(page)}</div>;
}

export default function App() {
  const locale = useLocale();
  const { page } = useContextState();
  const actions = useContextActions();
  const [aiEnabled] = useAiEnabled();
  const [displayed, setDisplayed] = useState<NavKey>(page);
  const [phase, setPhase] = useState<Phase>("idle");
  const [transitionEnabled, setTransitionEnabled] = useState(
    () => localStorage.getItem("page_transition_enabled") !== "false"
  );
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  useLayoutEffect(installOverlayScrollbars, []);

  useEffect(() => {
    void emit("ui-locale", locale).catch(console.error);
  }, [locale]);

  // 分类表启动即拉一次：CategoryPicker 等地方是同步读 labelOf 的，
  // 快照没建立就会先闪一下分类 id 再变成名字。
  useEffect(() => {
    void loadCategories();
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      setTransitionEnabled((e as CustomEvent<boolean>).detail);
    };
    window.addEventListener("page-transition-change", handler);
    return () => window.removeEventListener("page-transition-change", handler);
  }, []);

  // 总开关关闭时若还停在「AI」页，跳回概览（覆盖「停在 AI 页时关掉开关」的防御路径）。
  useEffect(() => {
    if (page === "ai" && !aiEnabled) {
      actions.navigate({ page: "overview" });
    }
  }, [page, aiEnabled, actions]);

  useEffect(() => {
    const unlistenPromise = listen<string>("menu-navigate", (event) => {
      const target = event.payload as NavKey;
      actions.navigate({ page: target });
    });
    return () => {
      unlistenPromise.then((un) => un()).catch(() => {});
    };
  }, [actions]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  function clearTimers() {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }

  const startFadeIn = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        setPhase("entering");
        timerRef.current = window.setTimeout(() => {
          setPhase("idle");
          timerRef.current = null;
        }, FADE_IN_MS);
      });
    });
  }, []);

  useEffect(() => {
    if (page === displayed) {
      if (phase === "leaving") {
        clearTimers();
        setPhase("idle");
      }
      return;
    }

    if (!transitionEnabled) {
      clearTimers();
      setDisplayed(page);
      setPhase("idle");
      return;
    }

    clearTimers();
    setPhase("leaving");
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setDisplayed(page);
      // Suspense 完成并提交新页面后，由 PageLayer 启动淡入。
      setPhase("entering-start");
    }, FADE_OUT_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  function handleSelect(next: NavKey) {
    if (next === page) return;
    actions.navigate({ page: next });
  }

  return (
    <ChangelogProvider>
      <div className="app-shell">
        <Sidebar active={page} onSelect={handleSelect} />
        <TopBarToolsProvider>
          <div className="app-right">
            <TopBar />
            <AccessibilityBanner />
            <main className="app-main">
              <Suspense
                key={displayed === "settings" ? displayed : `${displayed}-${locale}`}
                fallback={<PageShell><div role="status">{tr("正在加载页面…")}</div></PageShell>}
              >
                <PageLayer page={displayed} phase={phase} onReady={startFadeIn} />
              </Suspense>
            </main>
          </div>
        </TopBarToolsProvider>
      </div>
      <UpdatePrompt />
    </ChangelogProvider>
  );
}
