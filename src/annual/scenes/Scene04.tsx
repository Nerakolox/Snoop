// Scene 04: 四季风景 —— 月度季节河流

import { tr, type Message } from "../../i18n";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

const MONTH_LABELS: Message[] = [
  "一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月",
];

export function Scene04({ view, icons }: Props) {
  const copy = view.copy.a04;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const maxMs = Math.max(...data.months.map(m => m.active_ms), 1);

  return (
    <section className="season-river-section" id="scene-4" data-rail={tr("四季风景")}>
      <div className="river-head">
        <div className="whisper-time">{tr("四季风景 · 每个月的主角")}</div>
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
            const label = tr(MONTH_LABELS[month.month - 1]);

            return (
              <div key={i} className={`river-stop ${side}${month.is_peak ? " peak" : ""}`}>
                <div className="river-node-col">
                  <div className="river-node" />
                </div>
                <div className="river-content">
                  {month.is_peak && <div className="river-peak-halo" />}
                  <div className="river-wm">{month.month}</div>
                  <div className="river-month">{label} {tr("· 活跃")} {hrs} {tr("小时")}{month.is_peak && tr(" · 全年最高")}</div>
                  {hero && (
                    <div className="river-hero-row">
                      <div className="app-icon-tile lg">
                        {icons[hero.bundle_id]
                          ? <img src={`data:image/png;base64,${icons[hero.bundle_id]}`} alt="" />
                          : <span className="ico-fallback" style={{ background: appTint(hero.bundle_id) }}>{appInitial(hero.name)}</span>}
                      </div>
                      <div>
                        <div className="river-name">{hero.name}</div>
                        <div className="river-hrs">{(hero.active_ms / 3600000).toFixed(1)} {tr("小时 ·")} {tr("{0} 天", hero.days)}</div>
                      </div>
                    </div>
                  )}
                  <div className="river-bar">
                    <i style={{ width: `${ratio * 100}%` }} />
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
