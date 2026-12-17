// Scene 03: 陪伴与偏爱 —— 忠实 app + 主角 app

import { tr } from "../../i18n";
import { categoryName } from "../../categories/localize";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene03({ view, icons }: Props) {
  const copy = view.copy.a03;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };

  const loyalty = data.base_apps.slice(0, 5);
  const heroes = data.hero_apps.slice(0, 4);
  const maxActiveMs = Math.max(1, ...heroes.map((app) => app.active_ms));

  return (
    <section className="scene" id="scene-3" data-rail={tr("陪伴与偏爱")}>
      <div className="scene-wide">
        <div className="whisper-time">{tr("陪伴与偏爱 · 共使用过")} {tr("{0} 个应用", data.totals.distinct_apps)}</div>
        <h1 className="poetic-h1" id="a3Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="constellation">
          <div>
            <div className="sub-kicker">{tr("常伴左右 · 记录天数")}</div>
            <div id="a3Loyalty">
              {!loyalty.length && <p className="apps-empty">{tr("这一年，没有应用在七成以上的记录日里常驻。")}</p>}
              {loyalty.map((app, i) => (
                <div key={i} className="loyalty-item">
                  <div className="app-icon-tile sm">
                    {icons[app.bundle_id]
                      ? <img src={`data:image/png;base64,${icons[app.bundle_id]}`} alt="" />
                      : <span className="ico-fallback" style={{ background: appTint(app.bundle_id) }}>{appInitial(app.name)}</span>}
                  </div>
                  <div className="loyalty-info">
                    <div className="loyalty-name" title={app.name}>{app.name}</div>
                    <div className="loyalty-sub">{categoryName({ id: app.category_id, name: app.category_name })}</div>
                  </div>
                  <div className="loyalty-days">{tr("{0} 天", app.days)}</div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="sub-kicker">{tr("年度主角 · 活跃时长")}</div>
            <div id="a3Heroes">
              {!heroes.length && <p className="apps-empty">{tr("还没有可展示的应用记录。")}</p>}
              {heroes.map((app, i) => {
                const ratio = app.active_ms / maxActiveMs;
                const hrs = (app.active_ms / 3600000).toFixed(1);
                return (
                  <div key={i} className="hero-item">
                    <div className="app-icon-tile">
                      {icons[app.bundle_id]
                        ? <img src={`data:image/png;base64,${icons[app.bundle_id]}`} alt="" />
                        : <span className="ico-fallback" style={{ background: appTint(app.bundle_id) }}>{appInitial(app.name)}</span>}
                    </div>
                    <div className="hero-body">
                      <div className="hero-top">
                        <span className="hero-name" title={app.name}>{app.name}</span>
                        <span className="hero-hrs">{hrs}h</span>
                      </div>
                      <div className="hero-line-track">
                        <div className="hero-line-fill" style={{ transform: `scaleX(${ratio})` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {copy?.aside && (
          <CatNote id="a3Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
