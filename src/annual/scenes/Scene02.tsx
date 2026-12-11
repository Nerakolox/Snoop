// Scene 02: 亮屏与双手 —— 前台时长 vs 活跃时长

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
    <section className="scene" id="scene-2" data-rail="亮屏与双手">
      <div className="scene-wide">
        <div className="whisper-time">光亮着的时间，与你真正触碰的时间</div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        <div className="scale-duo">
          <div>
            <div className="scale-lbl">屏幕安静亮起</div>
            <div className="scale-num">
              <span id="a2FgCounter">{fgH}</span>
              <span className="scale-unit">小时</span>
            </div>
          </div>
          <div id="a2HotCol">
            <div className="scale-lbl">真正有你双手温度的时刻</div>
            <div className="scale-num warm">
              <span id="a2ActCounter">{actH}</span>
              <span className="scale-unit">小时</span>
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
            <span>{fgH}h 前台亮起</span>
            <span>其中 {actH}h 有你在</span>
          </div>
        </div>
        {copy?.aside && (
          <CatNote id="a2Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
