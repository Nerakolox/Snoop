import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

export const SNOOP_BUNDLE_ID = "org.feedra.snoop";

const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getAppIconVersion(): number {
  return version;
}

export function useAppIconVersion(): number {
  return useSyncExternalStore(subscribe, getAppIconVersion);
}

/** undefined 表示尚未解析，null 表示没有图标。 */
export function cachedAppIcon(bundleId: string): string | null | undefined {
  return cache.get(bundleId);
}

export function loadAppIcon(bundleId: string): Promise<string | null> {
  const cached = cache.get(bundleId);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inflight.get(bundleId);
  if (pending) return pending;

  const requestedVersion = version;
  const request = invoke<string | null>("get_app_icon", { bundleId })
    .catch((error) => {
      console.warn(`Failed to get icon for ${bundleId}:`, error);
      return null;
    })
    .then((icon) => {
      const value = icon || null;
      if (requestedVersion === version) {
        cache.set(bundleId, value);
        inflight.delete(bundleId);
      }
      return value;
    });
  inflight.set(bundleId, request);
  return request;
}

/** 后端图标缓存重建后，清空并重新请求当前使用的图标。 */
export function resetAppIconCache(): void {
  version += 1;
  cache.clear();
  inflight.clear();
  listeners.forEach((listener) => listener());
}
