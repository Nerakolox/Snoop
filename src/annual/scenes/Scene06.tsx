// Scene 06: 入夜 —— 24h 折线波形 + 锚点注记
//
// SVG 全部用 JSX 声明（不用 innerHTML）：节点由 React 管理、身份稳定。
// 动画由 AnnualOverlay 按页面顺序统一创建——之前用 innerHTML 生成，开发环境
// StrictMode 二次挂载会把子节点整批换掉，父组件的时间线就指向了已脱离文档的
// 旧节点，描边、夜带、三处锚点的动画全部失效。

import { useMemo } from "react";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

const W = 1200;
const H = 320;
const PAD_X = 56;
const PAD_T = 64;
const PAD_B = 46;
const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 23];

const f = (n: number) => n.toFixed(1);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function Scene06({ view, icons }: Props) {
  const copy = view.copy.a06;
  const night = view.data.night;
  const ctx: MarkupContext = { icons, names: buildNames(view) };

  const chart = useMemo(() => {
    const arr = night.hourly_active_ms;
    const maxV = Math.max(...arr, 1);
    const pts = arr.map((v, i) => [
      PAD_X + (i / 23) * (W - PAD_X * 2),
      PAD_T + (1 - v / maxV) * (H - PAD_T - PAD_B),
    ]);

    let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 1; i < pts.length; i += 1) {
      const cx = f((pts[i - 1][0] + pts[i][0]) / 2);
      d += ` C ${cx} ${f(pts[i - 1][1])}, ${cx} ${f(pts[i][1])}, ${f(pts[i][0])} ${f(pts[i][1])}`;
    }
    const area = `${d} L ${f(pts[23][0])} ${H - PAD_B} L ${f(pts[0][0])} ${H - PAD_B} Z`;

    // 凌晨锚点落在 0–3 点里活跃最多的那个小时
    let lateHour = 0;
    for (let h = 1; h <= 3; h += 1) if (arr[h] > arr[lateHour]) lateHour = h;

    return {
      pts,
      d,
      area,
      nightW: pts[5][0] - pts[0][0],
      pLate: pts[lateHour],
      pQuiet: pts[night.quiet_hour],
      pPeak: pts[night.peak_hour],
    };
  }, [night]);

  const lateH = Math.round(night.late_night_active_ms / 3600000);
  const quietMin = Math.round(night.quiet_hour_active_ms / 60000);
  const weekendH = (night.weekend_avg_active_ms / 3600000).toFixed(1);
  const weekdayH = (night.weekday_avg_active_ms / 3600000).toFixed(1);
  const ratioStr = night.weekend_ratio != null && night.weekend_ratio > 0
    ? night.weekend_ratio.toFixed(1)
    : "—";

  const { pts, pLate, pQuiet, pPeak } = chart;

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
          className="horizon-svg"
          id="a6Svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            <linearGradient id="annual-g-horizon" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F3C88F" stopOpacity="0.34" />
              <stop offset="65%" stopColor="#8B7CF0" stopOpacity="0.09" />
              <stop offset="100%" stopColor="#171422" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* 00–05 点的凌晨夜带 */}
          <rect
            id="a6NightBand"
            x={f(pts[0][0])}
            y={PAD_T - 12}
            width={f(chart.nightW)}
            height={H - PAD_T - PAD_B + 12}
            fill="rgba(243,200,143,0.07)"
            rx="12"
            opacity="0"
          />
          {/* 曲线下的面积 */}
          <path id="a6Area" d={chart.area} fill="url(#annual-g-horizon)" opacity="0" />
          {/* 主曲线：描边动画 */}
          <path
            id="a6Stroke"
            d={chart.d}
            fill="none"
            stroke="#F3C88F"
            strokeWidth="3"
            strokeLinecap="round"
          />

          {/* 锚点 1：过了零点的夜晚 */}
          <g className="horizon-pin" opacity="0">
            <line
              x1={f(pLate[0])} y1={f(pLate[1])}
              x2={f(pLate[0])} y2={f(pLate[1] - 42)}
              stroke="rgba(243,200,143,0.55)" strokeDasharray="3 3"
            />
            <circle cx={f(pLate[0])} cy={f(pLate[1])} r="5" fill="#F3C88F" />
            <text
              x={f(pLate[0] + 10)} y={f(pLate[1] - 28)}
              fill="#F3C88F" fontSize="18" fontWeight="700" fontFamily="Georgia,serif"
            >
              {night.late_nights} 个过了零点的夜晚
            </text>
            <text
              x={f(pLate[0] + 10)} y={f(pLate[1] - 8)}
              fill="#A8A2B4" fontSize="12" fontFamily="ui-monospace,monospace"
            >
              凌晨累计 {lateH}h
            </text>
          </g>

          {/* 锚点 2：最安静的谷底 */}
          <g className="horizon-pin" opacity="0">
            <line
              x1={f(pQuiet[0])} y1={f(pQuiet[1])}
              x2={f(pQuiet[0])} y2={f(pQuiet[1] - 58)}
              stroke="rgba(183,172,255,0.45)" strokeDasharray="3 3"
            />
            <circle cx={f(pQuiet[0])} cy={f(pQuiet[1])} r="4.5" fill="#B7ACFF" />
            <text
              x={f(pQuiet[0])} y={f(pQuiet[1] - 78)} textAnchor="middle"
              fill="#D4CDFF" fontSize="16" fontWeight="600" fontFamily="Georgia,serif"
            >
              {hh(night.quiet_hour)}，全年只有 {quietMin} 分钟
            </text>
            <text
              x={f(pQuiet[0])} y={f(pQuiet[1] - 58)} textAnchor="middle"
              fill="#8E86A0" fontSize="12" fontFamily="ui-monospace,monospace"
            >
              最安静的谷底
            </text>
          </g>

          {/* 锚点 3：最清醒的峰值 */}
          <g className="horizon-pin" opacity="0">
            <circle cx={f(pPeak[0])} cy={f(pPeak[1])} r="14" fill="rgba(255,150,112,0.2)" />
            <circle cx={f(pPeak[0])} cy={f(pPeak[1])} r="6.5" fill="#FF9670" />
            <text
              x={f(pPeak[0] - 16)} y={f(pPeak[1] - 12)} textAnchor="end"
              fill="#FF9670" fontSize="19" fontWeight="700" fontFamily="Georgia,serif"
            >
              {hh(night.peak_hour)} 最清醒
            </text>
            <text
              x={f(pPeak[0] - 16)} y={f(pPeak[1] + 10)} textAnchor="end"
              fill="#C4BDD2" fontSize="12" fontFamily="ui-monospace,monospace"
            >
              周末 {weekendH}h vs 工作日 {weekdayH}h（{ratioStr}×）
            </text>
          </g>

          {TICK_HOURS.map((hr) => (
            <text
              key={hr}
              x={f(pts[hr][0])}
              y={H - 16}
              textAnchor="middle"
              fill="#827A94"
              fontSize="12"
              fontFamily="ui-monospace,monospace"
            >
              {hh(hr)}
            </text>
          ))}
        </svg>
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
