// 共享工具：从 AnnualView 收集 bundle_id → 应用名的映射

import type { AnnualView } from "../types";

export function buildNames(view: AnnualView): Record<string, string> {
  const names: Record<string, string> = {};
  const add = (a: { bundle_id: string; name: string } | null | undefined) => {
    if (a) names[a.bundle_id] = a.name;
  };
  add(view.data.first?.app);
  view.data.base_apps.forEach(add);
  view.data.hero_apps.forEach(add);
  view.data.months.forEach(m => { add(m.heroes[0]); if (m.heroes[1]) add(m.heroes[1]); });
  add(view.data.peak_day?.top_app);
  add(view.data.night.latest?.app);
  add(view.data.fragments.longest_focus?.app);
  add(view.data.fragments.silent_companion);
  return names;
}

/** 两张小时图保持一致的键盘操作。 */
export function hourFromKey(key: string, hour: number): number | undefined {
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown": return Math.max(0, hour - 1);
    case "ArrowRight":
    case "ArrowUp": return Math.min(23, hour + 1);
    case "Home": return 0;
    case "End": return 23;
  }
}
