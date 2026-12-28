import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { newerStatus, type AccessibilityStatus } from "./types";

type Receive = (status: AccessibilityStatus) => void;

// Settings and the banner share the real stream. Previews never enter this store.
export function watchStatus(
  receive: Receive,
  subscribe: (receive: Receive) => Promise<() => void>,
  query: () => Promise<AccessibilityStatus>,
  linux: boolean,
) {
  let disposed = false;
  let ready = false;
  let timer: number | undefined;
  let unlisten: (() => void) | undefined;
  const accept: Receive = status => { if (!disposed) receive(status); };

  let request = 0;
  let retryMs = 1_000;
  const pollMs = 15_000;
  function refresh() {
    if (!ready || disposed) return;
    const id = ++request;
    window.clearTimeout(timer);
    if (document.hidden) {
      retryMs = 1_000;
      return;
    }
    if (linux || !unlisten) timer = window.setTimeout(refresh, pollMs);
    void query().then(status => {
      if (id === request) retryMs = 1_000;
      accept(status);
    }, () => {
      // A late rejection must not re-arm a timer after hide, success or teardown.
      if (disposed || document.hidden || id !== request) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, retryMs);
      retryMs = Math.min(retryMs * 2, pollMs);
    });
  }

  // On subscription failure, fall back to visible-only polling.
  void subscribe(accept).catch(() => undefined).then(stop => {
    if (disposed) return stop?.();
    unlisten = stop;
    ready = true;
    refresh();
  });
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    unlisten?.();
  };
}

let current: AccessibilityStatus | null = null;
const consumers = new Set<() => void>();
let disconnect: (() => void) | undefined;

function subscribe(onChange: () => void) {
  consumers.add(onChange);
  if (consumers.size === 1) {
    disconnect = watchStatus(
      status => {
        const next = newerStatus(current, status);
        if (current === next) return;
        current = next;
        consumers.forEach(notify => notify());
      },
      receive => listen<AccessibilityStatus>("accessibility-permission", ({ payload }) => receive(payload)),
      () => invoke<AccessibilityStatus>("get_accessibility_status"),
      document.body.dataset.platform === "linux",
    );
  }
  return () => {
    consumers.delete(onChange);
    if (!consumers.size) disconnect?.();
  };
}

export function useAccessibilityStatus() {
  return useSyncExternalStore(subscribe, () => current);
}
