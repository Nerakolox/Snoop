// 年报图标与应用名预加载

import { loadAppIcon } from "../data/appIcons";
import type { AnnualView, AnnualIcons, AppRef } from "./types";

/** 收集年报里出现的所有应用（bundle_id → AppRef），用于解析 {{app:…}} 的名字 */
export function collectApps(view: AnnualView): Record<string, AppRef> {
  const map: Record<string, AppRef> = {};

  const add = (app: AppRef | null | undefined) => {
    if (app?.bundle_id) map[app.bundle_id] = app;
  };

  add(view.data.first?.app);
  view.data.base_apps.forEach(add);
  view.data.hero_apps.forEach(add);
  view.data.months.forEach((m) => m.heroes.forEach(add));
  add(view.data.peak_day?.top_app);
  add(view.data.night.latest?.app);
  add(view.data.fragments.longest_focus?.app);
  add(view.data.fragments.silent_companion);

  return map;
}

function collectBundleIds(view: AnnualView): string[] {
  const ids = new Set<string>(Object.keys(collectApps(view)));

  // 从文案里提取 {{app:...}}，bundle_id 里可能有冒号，一直取到 }} 为止
  const copyStr = JSON.stringify(view.copy ?? {});
  const appMatches = copyStr.matchAll(/\{\{app:(.+?)\}\}/g);
  for (const match of appMatches) {
    ids.add(match[1]);
  }

  return Array.from(ids);
}

export async function preloadAnnualIcons(view: AnnualView): Promise<AnnualIcons> {
  const bundleIds = collectBundleIds(view);
  const results = await Promise.all(
    bundleIds.map(async (id) => {
      const icon = await loadAppIcon(id);
      return [id, icon] as const;
    })
  );

  return Object.fromEntries(results);
}

/** bundle_id 找不到名字时，从路径里猜一个可读的名字 */
export function fallbackAppName(bundleId: string): string {
  const file = bundleId.split(/[/\\]/).pop() ?? bundleId;
  return file.replace(/\.(exe|app|bin)$/i, "") || bundleId;
}

export function appInitial(name: string): string {
  return name.trim()[0]?.toUpperCase() ?? "?";
}

/** 取 bundle_id 的稳定色相，用于没有图标时的衬线首字母底色 */
export function appTint(bundleId: string): string {
  let hash = 0;
  for (let i = 0; i < bundleId.length; i += 1) {
    hash = (hash * 31 + bundleId.charCodeAt(i)) % 360;
  }
  return `hsl(${hash}, 42%, 90%)`;
}
