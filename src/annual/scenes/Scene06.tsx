// Scene 06: 入夜 —— 24h 折线波形 + 锚点注记

import { useEffect, useRef } from "react";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene06({ view, icons }: Props) {
  const copy = view.copy.a06;
  const night = view.data.night;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    renderHorizonSvg(svg, night.hourly_active_ms, {
      peakHour: night.peak_hour,
      quietHour: night.quiet_hour,
      quietHourActiveMs: night.quiet_hour_active_ms,
      lateNights: night.late_nights,
      lateNightMs: night.late_night_active_ms,
      weekendRatio: night.weekend_ratio ?? 0,
      weekendAvgMs: night.weekend_avg_active_ms,
      weekdayAvgMs: night.weekday_avg_active_ms,
    });
  }, [night]);

  return (
    <section className="scene night-scene" id="scene-6" data-rail="入夜">
      <div className="night-top">
        <div className="whisper-time">天黑以后，房间里最后亮着的那束光</div>
        <h1 className="poetic-h1" id="a6Title" style={{ marginTop: 14 }}>
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
      </div>
      <div className="horizon-wrap">
        <svg
          ref={svgRef}
          className="horizon-svg"
          id="a6Svg"
          viewBox="0 0 1200 320"
          preserveAspectRatio="xMidYMid meet"
        />
      </div>
      {night.latest && (
        <div className="night-bottom">
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
            {night.latest.app && (
              <div className="app-icon-tile">
                {icons[night.latest.app.bundle_id]
                  ? <img src={`data:image/png;base64,${icons[night.latest.app.bundle_id]}`} alt="" />
                  : <span className="ico-fallback" style={{ background: appTint(night.latest.app.bundle_id) }}>{appInitial(night.latest.app.name)}</span>}
              </div>
            )}
            <div>
              <div style={{ fontFamily: "var(--annual-mono)", fontSize: 12, color: "#9A92A8" }}>
                {night.latest.date} 最晚留到
              </div>
              <div style={{ fontFamily: "var(--annual-serif)", fontSize: 22, color: "#F3C88F", fontWeight: 700 }}>
                {night.latest.end_time}
              </div>
            </div>
          </div>
          {copy?.aside && (
            <CatNote id="a6Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
          )}
        </div>
      )}
    </section>
  );
}

interface HorizonParams {
  peakHour: number;
  quietHour: number;
  quietHourActiveMs: number;
  lateNights: number;
  lateNightMs: number;
  weekendRatio: number;
  weekendAvgMs: number;
  weekdayAvgMs: number;
}

function renderHorizonSvg(svg: SVGSVGElement, arr: number[], p: HorizonParams) {
  const W = 1200, H = 320, padX = 56, padT = 64, padB = 46;
  const maxV = Math.max(...arr, 1);
  const pts = arr.map((v, i) => [
    padX + (i / 23) * (W - padX * 2),
    padT + (1 - v / maxV) * (H - padT - padB),
  ]);

  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const cx = ((pts[i - 1][0] + pts[i][0]) / 2).toFixed(1);
    d += ` C ${cx} ${pts[i - 1][1].toFixed(1)}, ${cx} ${pts[i][1].toFixed(1)}, ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)}`;
  }
  const area = `${d} L ${pts[23][0].toFixed(1)} ${H - padB} L ${pts[0][0].toFixed(1)} ${H - padB} Z`;
  const nightW = pts[5][0] - pts[0][0];

  const ticks = [0, 3, 6, 9, 12, 15, 18, 21, 23]
    .map(hr => `<text x="${pts[hr][0].toFixed(1)}" y="${H - 16}" text-anchor="middle" fill="#827A94" font-size="12" font-family="ui-monospace,monospace">${String(hr).padStart(2, "0")}:00</text>`)
    .join("");

  // 三个锚点：凌晨段、最安静小时、峰值小时
  const pNight = pts[2];
  const pQuiet = pts[p.quietHour];
  const pPeak = pts[p.peakHour];

  const lateH = (p.lateNightMs / 3600000).toFixed(0);
  const quietMin = Math.round(p.quietHourActiveMs / 60000);
  const weekendH = (p.weekendAvgMs / 3600000).toFixed(1);
  const weekdayH = (p.weekdayAvgMs / 3600000).toFixed(1);
  const ratioStr = p.weekendRatio > 0 ? p.weekendRatio.toFixed(1) : "—";

  svg.innerHTML = `
    <defs>
      <linearGradient id="g-horizon" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#F3C88F" stop-opacity="0.34"/>
        <stop offset="65%" stop-color="#8B7CF0" stop-opacity="0.09"/>
        <stop offset="100%" stop-color="#171422" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect id="a6NightBand" x="${pts[0][0].toFixed(1)}" y="${padT - 12}" width="${nightW.toFixed(1)}" height="${H - padT - padB + 12}" fill="rgba(243,200,143,0.07)" rx="12" opacity="0"/>
    <path id="a6Area" opacity="0" d="${area}" fill="url(#g-horizon)"/>
    <path id="a6Stroke" d="${d}" fill="none" stroke="#F3C88F" stroke-width="3" stroke-linecap="round"/>
    <g class="horizon-pin" opacity="0" style="transform:translateY(8px)">
      <line x1="${pNight[0].toFixed(1)}" y1="${pNight[1].toFixed(1)}" x2="${pNight[0].toFixed(1)}" y2="${(pNight[1] - 42).toFixed(1)}" stroke="rgba(243,200,143,0.55)" stroke-dasharray="3 3"/>
      <circle cx="${pNight[0].toFixed(1)}" cy="${pNight[1].toFixed(1)}" r="5" fill="#F3C88F"/>
      <text x="${(pNight[0] + 10).toFixed(1)}" y="${(pNight[1] - 28).toFixed(1)}" fill="#F3C88F" font-size="18" font-weight="700" font-family="Georgia,serif">${p.lateNights} 个过了零点的夜晚</text>
      <text x="${(pNight[0] + 10).toFixed(1)}" y="${(pNight[1] - 8).toFixed(1)}" fill="#A8A2B4" font-size="12" font-family="ui-monospace,monospace">凌晨累计 ${lateH}h</text>
    </g>
    <g class="horizon-pin" opacity="0" style="transform:translateY(8px)">
      <line x1="${pQuiet[0].toFixed(1)}" y1="${pQuiet[1].toFixed(1)}" x2="${pQuiet[0].toFixed(1)}" y2="${(pQuiet[1] - 58).toFixed(1)}" stroke="rgba(183,172,255,0.45)" stroke-dasharray="3 3"/>
      <circle cx="${pQuiet[0].toFixed(1)}" cy="${pQuiet[1].toFixed(1)}" r="4.5" fill="#B7ACFF"/>
      <text x="${pQuiet[0].toFixed(1)}" y="${(pQuiet[1] - 78).toFixed(1)}" text-anchor="middle" fill="#D4CDFF" font-size="16" font-weight="600" font-family="Georgia,serif">${String(p.quietHour).padStart(2, "0")}:00，全年只有 ${quietMin} 分钟</text>
      <text x="${pQuiet[0].toFixed(1)}" y="${(pQuiet[1] - 58).toFixed(1)}" text-anchor="middle" fill="#8E86A0" font-size="12" font-family="ui-monospace,monospace">最安静的谷底</text>
    </g>
    <g class="horizon-pin" opacity="0" style="transform:translateY(8px)">
      <circle cx="${pPeak[0].toFixed(1)}" cy="${pPeak[1].toFixed(1)}" r="6.5" fill="#FF9670"/>
      <circle cx="${pPeak[0].toFixed(1)}" cy="${pPeak[1].toFixed(1)}" r="14" fill="rgba(255,150,112,0.2)"/>
      <text x="${(pPeak[0] - 16).toFixed(1)}" y="${(pPeak[1] - 12).toFixed(1)}" text-anchor="end" fill="#FF9670" font-size="19" font-weight="700" font-family="Georgia,serif">${String(p.peakHour).padStart(2, "0")}:00 最清醒</text>
      <text x="${(pPeak[0] - 16).toFixed(1)}" y="${(pPeak[1] + 10).toFixed(1)}" text-anchor="end" fill="#C4BDD2" font-size="12" font-family="ui-monospace,monospace">周末 ${weekendH}h vs 工作日 ${weekdayH}h（${ratioStr}×）</text>
    </g>
    ${ticks}
  `;
}
