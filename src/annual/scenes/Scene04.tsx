// Scene 04: 四季风景 —— 月度季节河流

import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

const MONTH_LABELS: Record<number, string> = {
  7: "七月", 8: "八月", 9: "九月", 10: "十月", 11: "十一月", 12: "十二月",
  1: "一月", 2: "二月", 3: "三月", 4: "四月", 5: "五月", 6: "六月",
};

export function Scene04({ view, icons }: Props) {
  const copy = view.copy.a04;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const maxMs = Math.max(...data.months.map(m => m.active_ms), 1);

  return (
    <section className="season-river-section" id="scene-4" data-rail="四季风景">
      <div className="river-head">
        <div className="whisper-time">盛夏 · 深秋 · 初冬 · 沿着时间一直往下走</div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
      </div>
      <div className="river-body" id="riverBody">
        <div className="river-spine-bg" />
        <div className="river-spine-fill" id="riverSpineFill" />
        <div className="river-items" id="a4River">
          {data.months.map((month, i) => {
            const side = i % 2 === 0 ? "left" : "right";
            const hero = month.heroes[0];
            const second = month.heroes[1];
            const ratio = month.active_ms / maxMs;
            const hrs = (month.active_ms / 3600000).toFixed(0);
            const label = MONTH_LABELS[month.month] ?? `${month.month}月`;

            return (
              <div key={i} className={`river-stop ${side}${month.is_peak ? " peak" : ""}`}>
                {side === "left" && (
                  <div className="river-content" style={{ gridColumn: 1 }}>
                    {month.is_peak && <div className="river-peak-halo" />}
                    <div className="river-wm">{month.month}</div>
                    <div className="river-month">{label.toUpperCase()} · {hrs}H</div>
                    {hero && (
                      <div className="river-hero-row">
                        <div className="app-icon-tile lg">
                          {icons[hero.bundle_id]
                            ? <img src={`data:image/png;base64,${icons[hero.bundle_id]}`} alt="" />
                            : <span className="ico-fallback" style={{ background: appTint(hero.bundle_id) }}>{appInitial(hero.name)}</span>}
                        </div>
                        <div>
                          <div className="river-name">{hero.name}</div>
                          <div className="river-hrs">{(hero.active_ms / 3600000).toFixed(0)}h</div>
                        </div>
                      </div>
                    )}
                    <div className="river-bar">
                      <i style={{ transform: `scaleX(${ratio})`, transformOrigin: "right center" }} />
                    </div>
                    {second && (
                      <div className="river-second">
                        <div className="app-icon-tile sm">
                          {icons[second.bundle_id]
                            ? <img src={`data:image/png;base64,${icons[second.bundle_id]}`} alt="" />
                            : <span className="ico-fallback" style={{ background: appTint(second.bundle_id), fontSize: 10 }}>{appInitial(second.name)}</span>}
                        </div>
                        <span>{second.name}</span>
                      </div>
                    )}
                  </div>
                )}
                <div className="river-node-col" style={{ gridColumn: 2 }}>
                  <div className="river-node" />
                </div>
                {side === "right" && (
                  <div className="river-content" style={{ gridColumn: 3 }}>
                    {month.is_peak && <div className="river-peak-halo" />}
                    <div className="river-wm">{month.month}</div>
                    <div className="river-month">{label.toUpperCase()} · {hrs}H</div>
                    {hero && (
                      <div className="river-hero-row">
                        <div className="app-icon-tile lg">
                          {icons[hero.bundle_id]
                            ? <img src={`data:image/png;base64,${icons[hero.bundle_id]}`} alt="" />
                            : <span className="ico-fallback" style={{ background: appTint(hero.bundle_id) }}>{appInitial(hero.name)}</span>}
                        </div>
                        <div>
                          <div className="river-name">{hero.name}</div>
                          <div className="river-hrs">{(hero.active_ms / 3600000).toFixed(0)}h</div>
                        </div>
                      </div>
                    )}
                    <div className="river-bar">
                      <i style={{ transform: `scaleX(${ratio})` }} />
                    </div>
                    {second && (
                      <div className="river-second">
                        <div className="app-icon-tile sm">
                          {icons[second.bundle_id]
                            ? <img src={`data:image/png;base64,${icons[second.bundle_id]}`} alt="" />
                            : <span className="ico-fallback" style={{ background: appTint(second.bundle_id), fontSize: 10 }}>{appInitial(second.name)}</span>}
                        </div>
                        <span>{second.name}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="river-foot">
        {copy?.aside && (
          <CatNote id="a4Cat" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
