import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStartupModal } from "../shared/startupModals";
import { markInviteShown, markTourCompleted, readFirstRunStage } from "./firstRun";
import OnboardingDialog from "./OnboardingDialog";
import QQGroupInvite from "./QQGroupInvite";
import { useContextActions, useContextState } from "../../store/context";

interface OnboardingApi {
  preview(): void;
  replay(): void;
  returnToAbout: boolean;
}

const OnboardingContext = createContext<OnboardingApi | null>(null);

export default function OnboardingProvider({ children }: { children: ReactNode }) {
  const { page } = useContextState();
  const actions = useContextActions();
  const [stage, setStage] = useState(readFirstRunStage);
  const [manual, setManual] = useState<"preview" | "replay" | null>(null);
  const [returnToAbout, setReturnToAbout] = useState(false);
  const redirected = useRef(false);
  const showTour = useStartupModal("onboarding", stage === "tour" && !manual);
  const showInvite = useStartupModal("qq", stage === "invite" && !manual);
  const active = showTour || !!manual;

  // 启动延迟期间也可能已切换页面。借用一次历史栈，关闭时恢复原页面和筛选。
  useLayoutEffect(() => {
    if (!active || page === "overview" || redirected.current) return;
    redirected.current = true;
    actions.navigate({ page: "overview" });
  }, [active, actions, page]);

  useEffect(() => {
    if (showInvite) markInviteShown();
  }, [showInvite]);

  useEffect(() => {
    if (returnToAbout) setReturnToAbout(false);
  }, [returnToAbout]);

  function closeTour(completed: boolean) {
    if (manual) {
      setManual(null);
    } else {
      // 选择跳过的用户直接进入应用，避免紧接着弹出邀请。
      markTourCompleted(completed);
      setStage(completed ? "invite" : null);
    }
    if (redirected.current && page === "overview") {
      setReturnToAbout(manual === "replay");
      actions.back();
    }
    redirected.current = false;
  }

  const api = useMemo<OnboardingApi>(() => ({
    preview: () => setManual("preview"),
    replay: () => setManual("replay"),
    returnToAbout,
  }), [returnToAbout]);

  return (
    <OnboardingContext.Provider value={api}>
      {children}
      {active && <OnboardingDialog mode={manual ?? "first"} onDismiss={closeTour} />}
      {showInvite && <QQGroupInvite onDismiss={() => setStage(null)} />}
    </OnboardingContext.Provider>
  );
}

export function useOnboarding(): OnboardingApi {
  const value = useContext(OnboardingContext);
  if (!value) throw new Error("useOnboarding 必须在 OnboardingProvider 内使用");
  return value;
}
