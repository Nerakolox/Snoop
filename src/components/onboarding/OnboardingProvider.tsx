import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useStartupModal } from "../shared/startupModals";
import { markInviteShown, markTourCompleted, readFirstRunStage } from "./firstRun";
import OnboardingDialog from "./OnboardingDialog";
import QQGroupInvite from "./QQGroupInvite";
import { useContextActions, useContextState } from "../../store/context";

interface OnboardingApi {
  preview(): void;
}

const OnboardingContext = createContext<OnboardingApi | null>(null);

export default function OnboardingProvider({ children }: { children: ReactNode }) {
  const { page } = useContextState();
  const actions = useContextActions();
  const [stage, setStage] = useState(readFirstRunStage);
  const [preview, setPreview] = useState(false);
  const [sourcePage, setSourcePage] = useState(page);
  const showTour = useStartupModal("onboarding", stage === "tour");
  const showInvite = useStartupModal("qq", stage === "invite");

  useEffect(() => {
    if (showInvite) markInviteShown();
  }, [showInvite]);

  const showPreview = useCallback(() => {
    setSourcePage(page);
    if (page !== "overview") actions.navigate({ page: "overview" });
    setPreview(true);
  }, [actions, page]);

  function closeTour() {
    if (preview) {
      setPreview(false);
    } else {
      markTourCompleted();
      setStage("invite");
    }
    if (page !== sourcePage) actions.navigate({ page: sourcePage });
  }

  const api = useMemo<OnboardingApi>(() => ({ preview: showPreview }), [showPreview]);

  return (
    <OnboardingContext.Provider value={api}>
      {children}
      {(showTour || preview) && <OnboardingDialog preview={preview} onDismiss={closeTour} />}
      {showInvite && <QQGroupInvite onDismiss={() => setStage(null)} />}
    </OnboardingContext.Provider>
  );
}

export function useOnboarding(): OnboardingApi {
  const value = useContext(OnboardingContext);
  if (!value) throw new Error("useOnboarding 必须在 OnboardingProvider 内使用");
  return value;
}
