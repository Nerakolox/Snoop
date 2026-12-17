import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { scheduleModal } from "../shared/Modal";
import OnboardingDialog from "./OnboardingDialog";
import { useContextActions, useContextState } from "../../store/context";

export const ONBOARDING_COMPLETED_KEY = "snoop.onboarding.completed";
const AUTO_SHOW_DELAY_MS = 900;

interface OnboardingApi {
  preview(): void;
}

const OnboardingContext = createContext<OnboardingApi | null>(null);

function hasCompletedOnboarding() {
  try {
    return localStorage.getItem(ONBOARDING_COMPLETED_KEY) === "true";
  } catch {
    return false;
  }
}

function markCompleted() {
  try {
    localStorage.setItem(ONBOARDING_COMPLETED_KEY, "true");
  } catch {}
}

export default function OnboardingProvider({ children }: { children: ReactNode }) {
  const { page } = useContextState();
  const actions = useContextActions();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [sourcePage, setSourcePage] = useState(page);
  const cancelAuto = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (hasCompletedOnboarding()) return;
    cancelAuto.current = scheduleModal(AUTO_SHOW_DELAY_MS, () => {
      setPreview(false);
      setOpen(true);
    });
    return () => cancelAuto.current?.();
  }, []);

  const showPreview = useCallback(() => {
    cancelAuto.current?.();
    cancelAuto.current = null;
    setSourcePage(page);
    if (page !== "overview") actions.navigate({ page: "overview" });
    setPreview(true);
    setOpen(true);
  }, [actions, page]);

  const close = useCallback((complete: boolean) => {
    if (complete) markCompleted();
    setOpen(false);
    setPreview(false);
    if (page !== sourcePage) actions.navigate({ page: sourcePage });
  }, [actions, page, sourcePage]);

  const api = useMemo<OnboardingApi>(() => ({ preview: showPreview }), [showPreview]);

  return (
    <OnboardingContext.Provider value={api}>
      {children}
      {open && (
        <OnboardingDialog
          preview={preview}
          onComplete={() => close(!preview)}
          onDismiss={() => close(!preview)}
        />
      )}
    </OnboardingContext.Provider>
  );
}

export function useOnboarding(): OnboardingApi {
  const value = useContext(OnboardingContext);
  if (!value) throw new Error("useOnboarding 必须在 OnboardingProvider 内使用");
  return value;
}
