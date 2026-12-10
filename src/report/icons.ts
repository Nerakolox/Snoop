import { useEffect, useMemo, useState } from "react";
import {
  SNOOP_BUNDLE_ID,
  cachedAppIcon,
  getAppIconVersion,
  loadAppIcon,
  useAppIconVersion,
} from "../data/appIcons";
import type { ReportView } from "./types";

/** 已解析的 app 图标：bundleId → base64（无图标为 null）。 */
export type ResolvedIconMap = Map<string, string | null>;

/** 收集报告里出现过的所有 app bundleId（top / 新增 / 消失），用于预解析图标。 */
export function collectBundleIds(detail: ReportView): string[] {
  const ids = new Set<string>();
  const push = (list: { bundle_id: string }[]) => list.forEach((x) => ids.add(x.bundle_id));
  if (detail.report_type === "week") {
    push(detail.data.top_apps);
    push(detail.data.new_apps);
    push(detail.data.gone_apps);
  } else {
    push(detail.data.top_apps);
    push(detail.data.new_apps);
  }
  return [...ids];
}

/** 预解析一份报告的所有 app 图标。未就绪返回 null。 */
export function useReportIcons(detail: ReportView | null): ResolvedIconMap | null {
  const version = useAppIconVersion();
  const ids = useMemo(
    () => detail ? collectBundleIds(detail).filter((id) => id !== SNOOP_BUNDLE_ID) : null,
    [detail],
  );
  const cached = useMemo(() => {
    if (!ids || getAppIconVersion() !== version) return null;
    const icons: ResolvedIconMap = new Map();
    for (const id of ids) {
      const icon = cachedAppIcon(id);
      if (icon === undefined) return null;
      icons.set(id, icon);
    }
    return icons;
  }, [ids, version]);
  const [resolved, setResolved] = useState<{
    detail: ReportView;
    version: number;
    icons: ResolvedIconMap;
  } | null>(null);

  useEffect(() => {
    if (!detail || !ids || cached) return;
    let cancelled = false;
    void Promise.all(ids.map((id) => loadAppIcon(id))).then((results) => {
      if (cancelled || getAppIconVersion() !== version) return;
      const icons: ResolvedIconMap = new Map(ids.map((id, index) => [id, results[index]]));
      setResolved({ detail, version, icons });
    });
    return () => { cancelled = true; };
  }, [cached, detail, ids, version]);

  return cached ?? (resolved?.detail === detail && resolved.version === version ? resolved.icons : null);
}
