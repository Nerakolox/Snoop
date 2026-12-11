// Scene 01: 初见 —— 日历热力格 + 文案

import { useMemo } from "react";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, splitLines, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene01({ view, icons }: Props) {
  const copy = view.copy.a01;
  const data = view.data;
  const ctx: MarkupContext = { icons, names: buildNames(view) };

  const calCells = useMemo(() => {
    const dailyMap: Record<string, number> = {};
    data.daily.forEach(d => { dailyMap[d.date] = d.active_ms; });
    const maxMs = Math.max(...Object.values(dailyMap), 1);
    return data.daily.map(d => {
      const ratio = d.active_ms / maxMs;
      const level = ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : ratio > 0.05 ? 1 : 0;
      return { date: d.date, level };
    });
  }, [data.daily]);

  return (
    <section className="scene" id="scene-1" data-rail="初见">
      <div className="scene-wide">
        <div className="whisper-time">
          {data.first ? `${data.first.date} · ${data.first.time}` : ""}
        </div>
        <h1 className="poetic-h1">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        {copy?.lead && (
          <p className="poetic-lead" id="a1Lead">
            {splitLines(copy.lead).map((line, i) => (
              <span key={i} className="scrub-phrase" style={{ display: "block" }}>
                {renderMarkup(line, ctx)}
              </span>
            ))}
          </p>
        )}
        <div>
          <div className="cal-meta">
            <span>从 {data.first?.date ?? ""} 到 {data.last_date ?? ""}，每一颗暖点都是你坐在屏幕前的一天</span>
            <span style={{ fontFamily: "var(--annual-mono)", color: "var(--annual-warm-4)" }}>
              轻触任意一天回看
            </span>
          </div>
          <div className="cal-grid" id="calGrid">
            {calCells.map((cell, i) => (
              <div
                key={i}
                className={`cal-cell${cell.level > 0 ? ` l${cell.level}` : ""}`}
                title={cell.date}
              />
            ))}
          </div>
        </div>
        {copy?.aside && (
          <CatNote id="a1Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
