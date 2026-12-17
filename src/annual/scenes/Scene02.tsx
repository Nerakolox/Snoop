// Scene 02: 亮屏与双手 —— 前台时长 vs 活跃时长

import { tr } from "../../i18n";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene02({ view, icons }: Props) {
  const copy = view.copy.a02;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };

  const fgH = (data.totals.foreground_ms / 3600000).toFixed(1);
  const actH = (data.totals.active_ms / 3600000).toFixed(1);
  const activeRatio = data.totals.foreground_ms > 0
    ? data.totals.active_ms / data.totals.foreground_ms
    : 0;

  return (
    <section className="scene" id="scene-2" data-rail={tr("亮屏与双手")}>
      <div className="scene-wide">
        <div className="whisper-time">{tr("亮屏与双手 · 全年累计")}</div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="scale-duo">
          <div>
            <div className="scale-lbl">{tr("前台时长")}</div>
            <div className="scale-num">
              <span id="a2FgCounter">{fgH}</span>
              <span className="scale-unit">{tr("小时")}</span>
            </div>
          </div>
          <div id="a2HotCol">
            <div className="scale-lbl">{tr("活跃时长")}</div>
            <div className="scale-num warm">
              <span id="a2ActCounter">{actH}</span>
              <span className="scale-unit">{tr("小时")}</span>
            </div>
          </div>
        </div>
        <div>
          <div className="ribbon-track">
            <div
              className="ribbon-fill"
              id="a2CompressBar"
              style={{ transform: `scaleX(${activeRatio})` }}
            />
          </div>
          <div className="ribbon-legend">
            <span>{tr("活跃时间占比")}</span>
            <span>{(activeRatio * 100).toFixed(1)}%</span>
          </div>
        </div>
        {copy?.aside && (
          <CatNote id="a2Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
