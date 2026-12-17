import { tr, isEnglish } from "../../i18n";
import { memo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatIntensity, type AppStat } from "../../analytics";
import { formatDurationCompact } from "../../utils/format";
import AppIcon from "../AppIcon";
import DeltaBadge from "../DeltaBadge";
import CategoryPicker from "../shared/CategoryPicker";
import Tooltip from "../shared/Tooltip";

interface Props {
  apps: AppStat[];
  appId: string | null;
  previous: Map<string, number>;
  compare: string;
  threshold: number;
  distribution: Map<string, number[]>;
  day: number | null;
  onPreview: (id: string | null) => void;
  onOpen: (app: AppStat) => void;
}

const SIZE = 6;

function AppRanking({ apps, appId, previous, compare, threshold, distribution, day, onPreview, onOpen }: Props) {
  const [index, setIndex] = useState(0);
  const count = Math.ceil(apps.length / SIZE);
  const page = Math.max(0, Math.min(index, count - 1));
  const visible = apps.slice(page * SIZE, (page + 1) * SIZE);
  const max = Math.max(1, ...visible.flatMap((app) => distribution.get(app.app_bundle_id) ?? []));
  return (
    <section className="ins-panel ins-ranking" data-compare={!!compare}>
      <div className="ins-title">
        <h2>{tr("应用排行")}</h2>
        <span>{appId && tr("全部应用 · ")}{tr("共 {0} 款", apps.length)}</span>
        {count > 1 && (
          <div className="ins-pager">
            <button type="button" aria-label={tr("上一页应用")} disabled={!page}
              onClick={() => setIndex(page - 1)}><ChevronLeft size={16} /></button>
            <span aria-live="polite">{page + 1} / {count}</span>
            <button type="button" aria-label={tr("下一页应用")} disabled={page + 1 >= count}
              onClick={() => setIndex(page + 1)}><ChevronRight size={16} /></button>
          </div>
        )}
      </div>
      {apps.length ? (
        <div className="ins-ranking-list"
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) onPreview(null); }}>
          <div className="ins-labels" aria-hidden>
            <span>{tr("应用")}</span><span className="ins-history-label">{tr("每日分布")}</span><span>{isEnglish() ? tr("时长") : tr("前台时长")}</span>
            {compare && <span>{isEnglish() ? tr("环比") : compare === tr("前一个月") ? tr("月环比") : tr("较{0}", compare)}</span>}
          </div>
          {visible.map((app, i) => {
            const id = app.app_bundle_id;
            const name = app.app_name || id;
            const values = distribution.get(id) ?? [];
            const prior = previous.get(id) ?? 0;
            return (
              <div key={id} className="ins-row" data-selected={appId === id} data-first={app === apps[0] || undefined}
                data-dim={day != null && !values[day]} style={{ animationDelay: `${i * 32}ms` }}
                onPointerEnter={() => onPreview(id)} onPointerLeave={() => onPreview(null)}
                onFocus={() => onPreview(id)}>
                <button type="button" className="ins-app-row drillable"
                  onClick={() => onOpen(app)} aria-description={tr("强度 {0}，查看应用概览", formatIntensity(app.intensity))}>
                  <Tooltip content={tr("{0} · 查看应用概览", name)}>
                    <span className="ins-app-name">
                      <AppIcon bundleId={id} appName={name} size={21} /><span>{name}</span>
                    </span>
                  </Tooltip>
                  <Tooltip content={tr("每日前台时长 · 活跃强度 {0}", formatIntensity(app.intensity))}>
                    <span className="ins-distribution" aria-hidden>
                      {values.map((ms, j) => (
                        <i key={j} data-current={day === j} data-level={ms ? app.intensity : undefined}
                          style={{ transform: `scaleY(${Math.max(.1, ms / max)})` }} />
                      ))}
                    </span>
                  </Tooltip>
                  <Tooltip content={compare && `${compare} · ${formatDurationCompact(prior)}`}>
                    <span className="ins-time">{formatDurationCompact(app.duration_ms)}</span>
                  </Tooltip>
                  {compare && <DeltaBadge current={Math.round(app.duration_ms / 60000)} previous={Math.round(prior / 60000)}
                    vsLabel="" baseThreshold={threshold} />}
                </button>
                <CategoryPicker appId={id} appName={name} />
              </div>
            );
          })}
        </div>
      ) : <div className="ins-message">{tr("这段时间没有应用记录")}</div>}
    </section>
  );
}

export default memo(AppRanking);
