// Scene 05: 热烈的一天 —— 峰值日 24h 柱图

import { tr } from "../../i18n";
import { useState } from "react";
import { formatDuration } from "../format";
import type { AnnualView, AnnualIcons } from "../types";
import { renderMarkup, type MarkupContext } from "../markup";
import { CatNote } from "./CatNote";
import { buildNames, hourFromKey } from "./shared";
import { appInitial, appTint } from "../icons";

interface Props { view: AnnualView; icons: AnnualIcons }

export function Scene05({ view, icons }: Props) {
  const copy = view.copy.a05;
  const data = view.data;
  const peak = data.peak_day;
  const ctx: MarkupContext = { icons, names: buildNames(view) };

  const [hour, setHour] = useState<number | null>(null);
  if (!peak) return null;

  const md = peak.date.split("-");
  const dateLabel = `${parseInt(md[1])}.${md[2]}`;
  const hourly = peak.hourly_active_ms;
  const maxMs = Math.max(...hourly, 1);

  const peakHour = hourly.indexOf(Math.max(...hourly));

  const selected = hour ?? peakHour;
  const reading = tr("{0}:00 · 活跃 {1}", String(selected).padStart(2, "0"), formatDuration(hourly[selected]));

  return (
    <section className="scene" id="scene-5" data-rail={tr("热烈的一天")}>
      <div className="watermark-date" id="a5Watermark">{dateLabel}</div>
      <div className="scene-wide">
        <div className="whisper-time">
          {peak.date} {tr("· 全年最热烈的一天")}
        </div>
        <h1 className="poetic-h1" id="a5Title">
          {copy?.title ? renderMarkup(copy.title, ctx) : null}
        </h1>
        {copy?.lead && (
          <p className="poetic-lead" id="a5Lead">
            {renderMarkup(copy.lead, ctx)}
          </p>
        )}
        <div>
          <div className="cal-meta">
            <span id="a5ChartHead">{tr("24 小时活跃分布")}</span>
            <span style={{ fontFamily: "var(--annual-mono)", color: "var(--annual-warm-4)" }} id="a5PeakTag">
              {selected === peakHour && tr("峰值 ")}{reading}
            </span>
          </div>
          <div
            className="hourly-bars" id="a5Bars" tabIndex={0} role="slider"
            aria-label={tr("按小时查看活跃时长")} aria-valuemin={0} aria-valuemax={23}
            aria-valuenow={selected} aria-valuetext={reading}
            onPointerLeave={() => setHour(null)} onBlur={() => setHour(null)}
            onKeyDown={(event) => {
              const target = hourFromKey(event.key, selected);
              if (target == null) return;
              event.preventDefault();
              setHour(target);
            }}
          >
            {hourly.map((ms, i) => {
              const ratio = ms / maxMs;
              const hot = i === peakHour;
              return (
                <div key={i} className={`h-col${selected === i ? " selected" : ""}`} onPointerEnter={() => setHour(i)} onClick={() => setHour(i)}>
                  <div
                    className={`h-bar${hot ? " hot" : ""}`}
                    style={{ height: `${Math.max(ratio * 100, 2)}%` }}
                  />
                  {(i % 3 === 0 || i === 23) && (
                    <div className="h-lbl">{String(i).padStart(2, "0")}</div>
                  )}
                </div>
              );
            })}
          </div>
          {(peak.top_app || peak.next_day) && (
            <div className="nextday-whisper" id="a5Contrast">
              {peak.top_app && <span className="nextday-app">
                <span className="app-icon-tile sm">
                  {icons[peak.top_app.bundle_id]
                    ? <img src={`data:image/png;base64,${icons[peak.top_app.bundle_id]}`} alt="" />
                    : <span className="ico-fallback" style={{ background: appTint(peak.top_app.bundle_id) }}>{appInitial(peak.top_app.name)}</span>}
                </span>
                <span>
                  {peak.top_app.name} · <span className="nextday-app-hours">{formatDuration(peak.top_app.active_ms)}</span>
                </span>
              </span>}
              {peak.next_day && (
                <span>{tr("次日活跃 ·")} {formatDuration(peak.next_day.active_ms)}</span>
              )}
            </div>
          )}
        </div>
        {copy?.aside && (
          <CatNote id="a5Aside" ctx={ctx} text={copy.aside} isAi={view.narrative_source === "ai"} />
        )}
      </div>
    </section>
  );
}
