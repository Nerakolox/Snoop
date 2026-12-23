import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { fetchBrowserSyncStatus, useBrowserFusionStatus } from "../../data/browserFusion";
import { tr } from "../../i18n";
import { useContextActions, useContextState } from "../../store/context";
import { useStartupModal } from "../shared/startupModals";
import { advanceGuide, readGuide, saveGuide, type FeatureStatus, type GuideStage } from "./featureGuide";
import FeatureTip from "./FeatureTip";

export interface ReleaseHighlight {
  title: string;
  body: string;
  action: string;
  onAction(): void;
}

interface FeatureGuideApi {
  releaseHighlight: ReleaseHighlight | null;
  previewReleaseHighlight: ReleaseHighlight;
  settingsBadge: boolean;
  browserBadge: boolean;
  visitBrowserSettings(): void;
  previewWebsiteTip(): void;
}

const FeatureGuideContext = createContext<FeatureGuideApi | null>(null);

function useFeatureProgress(id: string, status: FeatureStatus, inSettings: boolean, preview: boolean) {
  const [initial] = useState(() => readGuide(id));
  const [stage, setStage] = useState<GuideStage | undefined>(initial.stage);
  const wasAvailable = useRef(false);
  useEffect(() => {
    const options = { announce: initial.announce, wasAvailable: wasAvailable.current, inSettings };
    if (status === "available") wasAvailable.current = true;
    setStage(previous => advanceGuide(previous, status, options));
  }, [status, inSettings, initial]);

  const showTip = useStartupModal("feature",
    !preview && (stage === "pending" || stage === "showing") && status === "active");
  useEffect(() => {
    if (showTip && stage === "pending") setStage("showing");
  }, [showTip, stage]);
  useEffect(() => {
    if (stage) saveGuide(id, stage);
  }, [id, stage]);

  const discover = useCallback(() => {
    setStage(value => value === "new" || value === "settings" ? "discovered" : value);
  }, []);
  const dismiss = useCallback(() => setStage("done"), []);
  return {
    announce: initial.announce && stage === "new" && status === "available",
    settingsBadge: stage === "new" && status === "available",
    browserBadge: (stage === "new" || stage === "settings") && status === "available",
    discover, showTip, dismiss,
  };
}

function useWebsiteStatus(visited: boolean): FeatureStatus {
  const status = useBrowserFusionStatus();
  if (visited) return "used";
  if (!status?.enabled) return "unavailable";
  if (status.hasSources) return "active";
  if (status.hasRecords) return "used";
  return "available";
}

// 网站库存在不代表插件可以连接。只在需要展示入口时读取完整状态。
function useCanConnect(requested: boolean) {
  const [listening, setListening] = useState(false);
  useEffect(() => {
    if (!requested) return;
    let current = true;
    void fetchBrowserSyncStatus().then(value => {
      if (current) setListening(!!value?.listening);
    }, () => { if (current) setListening(false); });
    return () => { current = false; };
  }, [requested]);
  return requested && listening;
}

export function FeatureGuideProvider({ children }: { children: ReactNode }) {
  const { page } = useContextState();
  const actions = useContextActions();
  const [preview, setPreview] = useState(false);
  const websiteStatus = useWebsiteStatus(page === "websites");
  const websites = useFeatureProgress("website-stats", websiteStatus, page === "settings", preview);
  const canConnect = useCanConnect(websites.browserBadge);
  const previewWebsiteTip = useCallback(() => setPreview(true), []);
  const closePreview = useCallback(() => setPreview(false), []);
  const highlight = {
    title: tr("网站统计"),
    body: tr("连接浏览器插件，看看时间都花在哪些网站上。"),
    action: tr("去连接插件"),
  };

  function connect() {
    actions.navigate({ page: "settings", settingsSub: "browser" });
  }

  function openWebsites() {
    websites.dismiss();
    actions.navigate({ page: "websites" });
  }

  return (
    <FeatureGuideContext.Provider value={{
      releaseHighlight: canConnect && websites.announce ? { ...highlight, onAction: connect } : null,
      previewReleaseHighlight: { ...highlight, onAction: previewWebsiteTip },
      settingsBadge: canConnect && websites.settingsBadge,
      browserBadge: canConnect,
      visitBrowserSettings: websites.discover,
      previewWebsiteTip,
    }}>
      {children}
      {(websites.showTip || preview) && (
        <FeatureTip
          preview={preview}
          target='[data-tour="sidebar-websites"]'
          title={tr("浏览器已连接")}
          body={tr("在插件里确认同步后，就能在「网站」查看各网站的停留时长和排行。")}
          action={tr("去看看")}
          onAction={preview ? closePreview : openWebsites}
          onDismiss={preview ? closePreview : websites.dismiss}
        />
      )}
    </FeatureGuideContext.Provider>
  );
}

export function useFeatureGuide() {
  const value = useContext(FeatureGuideContext);
  if (!value) throw new Error("useFeatureGuide 必须在 FeatureGuideProvider 内使用");
  return value;
}
