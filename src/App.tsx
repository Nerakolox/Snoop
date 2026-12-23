import { tr, useLocale } from "./i18n";
import { Fragment, lazy, startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import Sidebar, { NavKey } from "./components/Sidebar";
import TopBar from "./components/TopBar";
import AccessibilityBanner from "./components/AccessibilityBanner";
import PageShell from "./components/PageShell";
import Overview from "./pages/Overview";
import Timeline from "./pages/Timeline";
import Keyboard from "./pages/Keyboard";
import Insights from "./pages/Insights";
import { useContextState, useContextActions, useToday } from "./store/context";
import { holidayForDate } from "./holidays/calendar";
import { TopBarToolsProvider } from "./components/topbar/TopBarToolsContext";
import { ChangelogProvider } from "./components/changelog/ChangelogProvider";
import OnboardingProvider from "./components/onboarding/OnboardingProvider";
import { FeatureGuideProvider } from "./components/onboarding/FeatureGuideProvider";
import UpdatePrompt from "./components/updater/UpdatePrompt";
import { useAiEnabled } from "./ai/master";
import { loadCategories } from "./categories/store";
import { installOverlayScrollbars } from "./components/shared/overlayScrollbars";

const Websites = lazy(() => import("./pages/Websites"));
const Report = lazy(() => import("./pages/Report"));
const Settings = lazy(() => import("./pages/Settings"));
const Ai = lazy(() => import("./pages/Ai"));
const Dev = lazy(() => import("./pages/Dev"));
const PopupPreview = lazy(() => import("./pages/PopupPreview"));
const KeymapTest = lazy(() => import("./pages/KeymapTest"));
const PAGE_ENTER_MS = 150;

function renderPage(key: Exclude<NavKey, "input">) {
  switch (key) {
    case "overview":
      return <Overview />;
    case "timeline":
      return <Timeline />;
    case "websites":
      return <Websites />;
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

function PageLayer({ page, motion }: { page: NavKey; motion: boolean }) {
  const locale = useLocale();
  const layer = useRef<HTMLDivElement>(null);
  const previousPage = useRef(page);
  const lastSwitch = useRef(-Infinity);

  useLayoutEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    if (!motion || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const now = performance.now();
    const rapid = now - lastSwitch.current < PAGE_ENTER_MS;
    lastSwitch.current = now;
    if (rapid) return;
    const animation = layer.current?.animate(
      [{ opacity: 0.55, transform: "translateY(3px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: PAGE_ENTER_MS, easing: "cubic-bezier(0.22, 0.61, 0.36, 1)" }
    );
    return () => animation?.cancel();
  }, [page, motion]);

  const key = page === "settings" ? page : `${page}-${locale}`;
  return (
    <div ref={layer} className="page-layer">
      <Keyboard key={locale} active={page === "input"} />
      {page !== "input" && <Fragment key={key}>{renderPage(page)}</Fragment>}
    </div>
  );
}

export default function App() {
  const locale = useLocale();
  const holiday = holidayForDate(useToday());
  const { page } = useContextState();
  const actions = useContextActions();
  const [aiEnabled] = useAiEnabled();
  const [transitionEnabled, setTransitionEnabled] = useState(
    () => localStorage.getItem("page_transition_enabled") !== "false"
  );

  useLayoutEffect(installOverlayScrollbars, []);

  useEffect(() => {
    void emit("ui-locale", locale).catch(console.error);
  }, [locale]);

  useEffect(() => {
    void emit("ui-holiday", holiday).catch(console.error);
  }, [holiday]);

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
      startTransition(() => actions.navigate({ page: target }));
    });
    return () => {
      unlistenPromise.then((un) => un()).catch(() => {});
    };
  }, [actions]);

  function handleSelect(next: NavKey) {
    actions.navigate({ page: next });
  }

  return (
    <FeatureGuideProvider>
      <ChangelogProvider>
        <OnboardingProvider>
          <div className="app-shell">
            <Sidebar active={page} onSelect={handleSelect} />
            <TopBarToolsProvider>
              <div className="app-right">
                <TopBar />
                <AccessibilityBanner />
                <main className="app-main">
                  <Suspense
                    fallback={<PageShell><div role="status">{tr("正在加载页面…")}</div></PageShell>}
                  >
                    <PageLayer page={page} motion={transitionEnabled} />
                  </Suspense>
                </main>
              </div>
            </TopBarToolsProvider>
          </div>
        </OnboardingProvider>
        <UpdatePrompt />
      </ChangelogProvider>
    </FeatureGuideProvider>
  );
}
