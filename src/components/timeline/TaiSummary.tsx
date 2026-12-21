import { tr, getLocale } from "../../i18n";
import { useMemo } from "react";
import type { RawBucket } from "../../data/types";
import AppIcon from "../AppIcon";
import { formatDuration, formatTime } from "../../utils/format";

export type TaiPeriod = "hour" | "day";
export type TaiBucket = RawBucket & { imported_period: TaiPeriod };

type TaiApp = {
  app_bundle_id: string;
  app_name: string;
  duration_ms: number;
};

type TaiGroup = {
  key: string;
  start_ms: number;
  total_ms: number;
  apps: TaiApp[];
};

type TaiSection = {
  period: TaiPeriod;
  groups: TaiGroup[];
  total_ms: number;
};

type Props = {
  buckets: TaiBucket[];
  appId: string | null;
  onClearFilter: () => void;
};

function groupKey(bucket: TaiBucket) {
  const date = new Date(bucket.bucket_start);
  const prefix = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  return bucket.imported_period === "hour" ? `${prefix}-${date.getHours()}` : prefix;
}

function groupLabel(group: TaiGroup, period: TaiPeriod) {
  if (period === "hour") return formatTime(group.start_ms);
  return new Intl.DateTimeFormat(getLocale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(group.start_ms));
}

function buildSections(buckets: TaiBucket[], appId: string | null): TaiSection[] {
  const sections: TaiSection[] = [];
  for (const period of ["hour", "day"] as const) {
    const groups = new Map<string, { start_ms: number; apps: Map<string, TaiApp> }>();
    for (const bucket of buckets) {
      if (bucket.imported_period !== period || (appId !== null && bucket.app_bundle_id !== appId)) continue;
      const key = groupKey(bucket);
      const group = groups.get(key) ?? { start_ms: bucket.bucket_start, apps: new Map() };
      group.start_ms = Math.min(group.start_ms, bucket.bucket_start);
      const app = group.apps.get(bucket.app_bundle_id);
      if (app) {
        app.duration_ms += bucket.duration_ms;
      } else {
        group.apps.set(bucket.app_bundle_id, {
          app_bundle_id: bucket.app_bundle_id,
          app_name: bucket.app_name,
          duration_ms: bucket.duration_ms,
        });
      }
      groups.set(key, group);
    }

    const normalized = Array.from(groups, ([key, group]) => {
      const apps = Array.from(group.apps.values()).sort((a, b) => b.duration_ms - a.duration_ms);
      return {
        key,
        start_ms: group.start_ms,
        total_ms: apps.reduce((sum, app) => sum + app.duration_ms, 0),
        apps,
      };
    }).sort((a, b) => a.start_ms - b.start_ms);
    if (normalized.length) {
      sections.push({
        period,
        groups: normalized,
        total_ms: normalized.reduce((sum, group) => sum + group.total_ms, 0),
      });
    }
  }
  return sections;
}

export default function TaiSummary({
  buckets,
  appId,
  onClearFilter,
}: Props) {
  const sections = useMemo(() => buildSections(buckets, appId), [buckets, appId]);
  const total = sections.reduce((sum, section) => sum + section.total_ms, 0);
  const appCount = new Set(sections.flatMap((section) => section.groups.flatMap((group) => group.apps.map((app) => app.app_bundle_id)))).size;
  return (
    <div className="tai-summary" role="region" aria-label={tr("Tai 汇总")}>
      {sections.length ? (
        <>
          <div className="tai-summary__intro">
            <div className="tai-summary__source" aria-label={tr("来源")}>Tai</div>
            <div className="tai-summary__intro-copy">
              <strong>{tr("Tai 汇总")}</strong>
              <span>{tr("这是 Tai 的累计时长汇总，不表示具体起止时刻。")}</span>
            </div>
            <div className="tai-summary__total">
              <span>{tr("累计时长")}</span>
              <strong>{formatDuration(total)}</strong>
              <small>{tr("共 {0} 个应用", appCount)}</small>
            </div>
          </div>
          <div className="tai-summary__scroll">
            {sections.map((section) => (
              <section className="tai-summary__section" key={section.period}>
                <div className="tai-summary__section-heading">
                  <h2>{tr(section.period === "hour" ? "按小时汇总" : "按日汇总")}</h2>
                  <span>{formatDuration(section.total_ms)}</span>
                </div>
                <div className="tai-summary__groups">
                  {section.groups.map((group) => (
                    <div className="tai-summary__group" key={`${section.period}-${group.key}`}>
                      <div className="tai-summary__group-heading">
                        <strong>{groupLabel(group, section.period)}</strong>
                        <span>{formatDuration(group.total_ms)}</span>
                      </div>
                      <div className="tai-summary__rows">
                        {group.apps.map((app) => (
                          <div className="tai-summary__row" key={app.app_bundle_id}>
                            <div className="tai-summary__app">
                              <AppIcon bundleId={app.app_bundle_id} appName={app.app_name} size={26} />
                              <div className="tai-summary__app-copy">
                                <strong title={app.app_name}>{app.app_name}</strong>
                                <span>Tai</span>
                              </div>
                            </div>
                            <strong className="tai-summary__duration">{formatDuration(app.duration_ms)}</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </>
      ) : (
        <div className="tai-summary__empty" role="status">
          <div className="tai-summary__empty-mark">Tai</div>
          <strong>{appId ? tr("没有符合筛选条件的 Tai 汇总") : tr("暂无 Tai 汇总数据")}</strong>
          <span>{appId ? tr("清除应用筛选后，可以查看这天的其他 Tai 汇总") : tr("这是 Tai 的累计时长汇总，不表示具体起止时刻。")}</span>
          {appId && <button type="button" onClick={onClearFilter}>{tr("清除应用筛选")}</button>}
        </div>
      )}
    </div>
  );
}
