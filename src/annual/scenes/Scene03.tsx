// Scene 03: 陪伴与偏爱 —— 忠实 app + 主角 app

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
  const totalMs = data.totals.active_ms || 1;

  return (
    <section className="scene" id="scene-3" data-rail="陪伴与偏爱">
      <div className="scene-wide">
        <div className="whisper-time">有些窗口像客厅，有些房间才住着你的心事</div>
        <h1 className="poetic-h1" id="a3Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="constellation">
          <div>
            <div className="sub-kicker">几乎每天都在的老熟人</div>
            <div id="a3Loyalty">
              {loyalty.map((app, i) => (
                <div key={i} className="loyalty-item">
                  <div className="app-icon-tile sm">
                    {icons[app.bundle_id]
                      ? <img src={`data:image/png;base64,${icons[app.bundle_id]}`} alt="" />
                      : <span className="ico-fallback" style={{ background: appTint(app.bundle_id) }}>{appInitial(app.name)}</span>}
                  </div>
                  <div className="loyalty-info">
                    <div className="loyalty-name">{app.name}</div>
                    <div className="loyalty-sub">{app.category_name}</div>
                  </div>
                  <div className="loyalty-days">{app.days}天</div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="sub-kicker">剥离日常底色后，真正留住你的主角</div>
            <div id="a3Heroes">
              {heroes.map((app, i) => {
                const ratio = app.active_ms / totalMs;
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
                        <span className="hero-name">{app.name}</span>
                        <span className="hero-hrs">{hrs}h</span>
                      </div>
                      <div className="hero-line-track">
                        <div className="hero-line-fill" style={{ transform: `scaleX(${Math.min(ratio * 4, 1)})` }} />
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
