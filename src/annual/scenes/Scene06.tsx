// Scene 06: 入夜 —— 24h 折线波形 + 锚点注记
//
// SVG 全部用 JSX 声明（不用 innerHTML）：节点由 React 管理、身份稳定。
// 动画由 AnnualOverlay 按页面顺序统一创建——之前用 innerHTML 生成，开发环境
// StrictMode 二次挂载会把子节点整批换掉，父组件的时间线就指向了已脱离文档的
// 旧节点，描边、夜带、三处锚点的动画全部失效。

import { tr } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { formatDuration } from "../format";
import { buildNames, hourFromKey } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

const W = 1200;
const H = 320;
const PAD_X = 56;
const PAD_T = 64;
const PAD_B = 46;
const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 23];
const LABEL_INSET = 12;
const LABEL_GAP = 8;
const PEAK_HALO_RADIUS = 14;
const POINT_GAP = PEAK_HALO_RADIUS + LABEL_GAP;

type Point = [x: number, y: number];
type PinSide = "left" | "right" | "center";
type TextAnchor = "start" | "middle" | "end";

interface HorizonPin {
  point: Point;
  side: PinSide;
  labelOffset: number;
  title: string;
  detail: string;
  color: string;
  titleColor?: string;
  detailColor: string;
  titleSize: number;
  titleWeight: number;
  radius: number;
  haloRadius?: number;
}

interface LabelPosition {
  bounds: { x: number; y: number; width: number; height: number };
  offset: Point;
  anchor: TextAnchor;
  leaderEnd: Point;
}

const f = (n: number) => n.toFixed(1);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function layoutLabels(pins: HorizonPin[], labels: NodeListOf<SVGGElement>, points: Point[]): LabelPosition[] {
  const occupied = pins.map(({ point: [x, y], radius, haloRadius }) => {
    const markerRadius = haloRadius ?? radius;
    return { x: x - markerRadius, y: y - markerRadius, width: markerRadius * 2, height: markerRadius * 2 };
  });
  // 贝塞尔控制点都在相邻两点的矩形内，留出描边宽度，防止曲线穿过文字。
  points.slice(1).forEach(([x, y], index) => {
    const [previousX, previousY] = points[index];
    occupied.push({
      x: previousX - 2, y: Math.min(y, previousY) - 2,
      width: x - previousX + 4, height: Math.abs(y - previousY) + 4,
    });
  });

  return pins.map(({ point: [x, y], side, labelOffset }, index) => {
    const { y: textY, width, height } = labels[index].getBBox();
    const minX = LABEL_INSET;
    const maxX = W - LABEL_INSET - width;
    const minY = LABEL_INSET;
    const maxY = H - PAD_B - height;
    const left = { x: x - width - POINT_GAP, shift: width, anchor: "end" as const };
    const right = { x: x + POINT_GAP, shift: 0, anchor: "start" as const };
    const center = { x: x - width / 2, shift: width / 2, anchor: "middle" as const };
    const columns = side === "left" ? [left, right, center]
      : side === "right" ? [right, left, center] : [center, right, left];
    // 先尝试整组文字都放得下的一侧，有遮挡时再尝试相邻行。
    const fits = (column: { x: number }) => column.x >= minX && column.x <= maxX;
    const ordered = [...columns.filter(fits), ...columns.filter((column) => !fits(column))];
    const rowStep = height + LABEL_GAP;
    const rows = [y + labelOffset + textY, y + POINT_GAP, y - height - POINT_GAP,
      minY, minY + rowStep, minY + rowStep * 2, minY + rowStep * 3];
    const candidates = rows.flatMap((row) => {
      const top = clamp(row, minY, maxY);
      const blockers = occupied.filter((rect) => (
        top + height + LABEL_GAP > rect.y && rect.y + rect.height + LABEL_GAP > top
      ));
      // 优先靠近数据点，其次沿同一行挪到遮挡物旁边。
      const beside = blockers.flatMap((rect) => [
        { ...left, x: rect.x - LABEL_GAP - width },
        { ...right, x: rect.x + rect.width + LABEL_GAP },
      ]).filter(fits).sort((a, b) => Math.abs(a.x + a.shift - x) - Math.abs(b.x + b.shift - x));
      return [...ordered, ...beside].map((column) => ({
        ...column, x: clamp(column.x, minX, maxX), y: top, width, height, blockers,
      }));
    });
    const box = candidates.find((candidate) => candidate.blockers.every((rect) => (
      candidate.x <= rect.x - LABEL_GAP - width || candidate.x >= rect.x + rect.width + LABEL_GAP
    ))) ?? candidates[0];
    const bounds = { x: box.x, y: box.y, width, height };
    occupied.push(bounds);

    return {
      bounds,
      offset: [box.x + box.shift, box.y - textY],
      anchor: box.anchor,
      leaderEnd: [clamp(x, box.x, box.x + width), clamp(y, box.y, box.y + height)],
    };
  });
}

export function Scene06({ view, icons }: Props) {
  const copy = view.copy.a06;
  const night = view.data.night;
  const ctx: MarkupContext = { icons, names: buildNames(view) };
  const svgRef = useRef<SVGSVGElement>(null);
  const [labelPositions, setLabelPositions] = useState<LabelPosition[]>([]);

  const chart = useMemo(() => {
    const arr = night.hourly_active_ms;
    const maxV = Math.max(...arr, 1);
    const pts = arr.map((v, i): Point => [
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

  const pins = useMemo<HorizonPin[]>(() => {
    const lateH = Math.round(night.late_night_active_ms / 3600000);
    const quietMin = Math.round(night.quiet_hour_active_ms / 60000);
    const weekendH = (night.weekend_avg_active_ms / 3600000).toFixed(1);
    const weekdayH = (night.weekday_avg_active_ms / 3600000).toFixed(1);
    const ratioStr = night.weekend_ratio == null ? "" : tr("（{0}×）", night.weekend_ratio.toFixed(1));

    return [
      {
        point: chart.pLate, side: "right", labelOffset: -28,
        title: tr("{0} 个过了零点的夜晚", night.late_nights), detail: tr("凌晨累计 {0}h", lateH),
        color: "#F3C88F", detailColor: "#A8A2B4", titleSize: 18, titleWeight: 700, radius: 5,
      },
      {
        point: chart.pQuiet, side: "center", labelOffset: -78,
        title: tr("{0}，全年只有 {1} 分钟", hh(night.quiet_hour), quietMin), detail: tr("最安静的谷底"),
        color: "#B7ACFF", titleColor: "#D4CDFF", detailColor: "#b8afca", titleSize: 16, titleWeight: 600, radius: 4.5,
      },
      {
        point: chart.pPeak, side: "left", labelOffset: -12,
        title: tr("{0} 最清醒", hh(night.peak_hour)), detail: tr("周末 {0}h · 工作日 {1}h{2}", weekendH, weekdayH, ratioStr),
        color: "#FF9670", detailColor: "#C4BDD2", titleSize: 19, titleWeight: 700, radius: 6.5,
        haloRadius: PEAK_HALO_RADIUS,
      },
    ];
  }, [chart, night]);

  useLayoutEffect(() => {
    const labels = svgRef.current?.querySelectorAll<SVGGElement>(".horizon-pin-label");
    if (!labels?.length) return;
    const placeLabels = () => setLabelPositions(layoutLabels(pins, labels, chart.pts));
    placeLabels();
    // 包围盒以 viewBox 为单位，窗口缩放会等比缩放标注和图表。字体就绪后重新测量。
    let active = true;
    void document.fonts?.ready.then(() => {
      if (active) placeLabels();
    });
    return () => { active = false; };
  }, [chart.pts, pins]);

  const { pts } = chart;
  const [selected, setSelected] = useState<number | null>(null);
  const hour = selected ?? night.peak_hour;
  const [cursorX, cursorY] = pts[hour];
  const detail = tr("{0} · 累计活跃 {1}", hh(hour), formatDuration(night.hourly_active_ms[hour]));

  return (
    <section className="scene night-scene" id="scene-6" data-rail={tr("入夜")}>
      <div className="night-top">
        <div className="night-caption">
          <div className="whisper-time">{tr("入夜 · 24 小时活跃分布")}</div>
          <span>{selected == null ? tr("悬停曲线查看每小时累计时长") : detail}</span>
        </div>
        <h1 className="poetic-h1" id="a6Title" style={{ marginTop: 14 }}>
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
      </div>
      <div
        className="horizon-wrap" role="slider" tabIndex={0}
        aria-label={tr("各时段全年累计活跃时长")} aria-valuemin={0} aria-valuemax={23}
        aria-valuenow={hour} aria-valuetext={detail}
        onFocus={() => setSelected(hour)}
        onBlur={() => setSelected(null)}
        onKeyDown={(event) => {
          const next = hourFromKey(event.key, hour);
          if (next == null) return;
          event.preventDefault();
          setSelected(next);
        }}
        onPointerMove={(event) => {
          const matrix = svgRef.current?.getScreenCTM();
          if (!matrix) return;
          const x = (event.clientX - matrix.e) / matrix.a;
          setSelected(clamp(Math.round((x - PAD_X) * 23 / (W - 2 * PAD_X)), 0, 23));
        }}
        onPointerLeave={() => setSelected(null)}
      >
        <svg
          ref={svgRef}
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
            <mask id="annual-horizon-leader-mask" maskUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
              <rect width={W} height={H} fill="white" />
              {labelPositions.map(({ bounds }, index) => (
                <rect
                  key={pins[index].side}
                  x={bounds.x - 2} y={bounds.y - 2} width={bounds.width + 4} height={bounds.height + 4}
                  fill="black"
                />
              ))}
            </mask>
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
          {/* 留一条浅浅的底稿，描边走到之前也能看出整天的轮廓。 */}
          <path d={chart.d} fill="none" stroke="#F3C88F" strokeWidth="2" opacity="0.14" />
          {/* 主曲线：描边动画 */}
          <path
            id="a6Stroke"
            d={chart.d}
            fill="none"
            stroke="#F3C88F"
            strokeWidth="3"
            strokeLinecap="round"
          />

          {pins.map((pin, index) => {
            const [x, y] = pin.point;
            const label = labelPositions[index];
            return (
              <g key={pin.side} className="horizon-pin" opacity="0">
                {label && (
                  <line
                    x1={x} y1={y} x2={label.leaderEnd[0]} y2={label.leaderEnd[1]}
                    stroke={pin.color} strokeOpacity="0.45" strokeDasharray="3 3"
                    mask="url(#annual-horizon-leader-mask)"
                  />
                )}
                {pin.haloRadius && <circle cx={x} cy={y} r={pin.haloRadius} fill={pin.color} opacity="0.2" />}
                <circle cx={x} cy={y} r={pin.radius} fill={pin.color} />
                <g
                  className="horizon-pin-label"
                  transform={label ? `translate(${label.offset[0]} ${label.offset[1]})` : undefined}
                  textAnchor={label?.anchor ?? "start"}
                >
                  <text
                    fill={pin.titleColor ?? pin.color} fontSize={pin.titleSize}
                    fontWeight={pin.titleWeight} fontFamily="Georgia,serif"
                  >
                    {pin.title}
                  </text>
                  <text y="20" fill={pin.detailColor} fontSize="14" fontFamily="var(--annual-mono)">
                    {pin.detail}
                  </text>
                </g>
              </g>
            );
          })}

          {selected != null && (
            <g pointerEvents="none" aria-hidden="true">
              <line x1={cursorX} x2={cursorX} y1={cursorY} y2={H - PAD_B}
                stroke="#fff2cd" strokeOpacity=".55" strokeDasharray="3 4" />
              <circle cx={cursorX} cy={cursorY} r="6" fill="#171422" stroke="#ffdeb0" strokeWidth="3" />
            </g>
          )}
          {TICK_HOURS.map((hr) => (
            <text
              key={hr}
              x={f(pts[hr][0])}
              y={H - 16}
              textAnchor="middle"
              fill={hr === selected ? "#f3c88f" : "#ada4bf"}
              fontSize="14"
              fontFamily="ui-monospace,monospace"
            >
              {hh(hr)}
            </text>
          ))}
        </svg>
      </div>
      <div className="night-bottom">
        {night.latest && (
          <div className="last-night">
            {night.latest.app && (
              <div className="app-icon-tile">
                {icons[night.latest.app.bundle_id]
                  ? <img src={`data:image/png;base64,${icons[night.latest.app.bundle_id]}`} alt="" />
                  : <span className="ico-fallback" style={{ background: appTint(night.latest.app.bundle_id) }}>{appInitial(night.latest.app.name)}</span>}
              </div>
            )}
            <div>
              <div>{night.latest.date} {tr("· 最晚的一夜")}</div>
              <strong>{tr("次日")} {night.latest.end_time}</strong>
              {night.latest.app && <span>{night.latest.app.name}</span>}
            </div>
          </div>
        )}
        {copy?.aside && (
          <CatNote id="a6Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
