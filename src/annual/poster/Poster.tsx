// 年报藏书票海报：预览（444 宽）与导出（1080 宽）共用同一个组件，
// 只靠外层 font-size 换比例（1em = 宽 / 44.4）。
import { forwardRef, useMemo } from "react";
import qrcode from "qrcode-generator";
import type { AnnualView, AnnualIcons } from "../types";
import { parseMarkup } from "../markup";
import { appInitial, appTint } from "../icons";
import { formatSealDate } from "../format";
import "./poster.css";

const SNOOP_URL = "https://snoop.duskbit.dev/";

export type PosterTheme = "warm" | "dusk";

interface Props {
  view: AnnualView;
  icons: AnnualIcons;
  theme?: PosterTheme;
  /** 外层字号：预览 10px（444 宽），导出 1080 / 44.4 ≈ 24.3243px。 */
  fontSize: number;
}

/** 去掉 {{n:…}} / {{em:…}} / {{app:…}} 标记，只留纯文本（海报不支持行内图标）。 */
function stripMarkup(text: string): string {
  return parseMarkup(text).map((t) => t.content).join("");
}

export const Poster = forwardRef<HTMLDivElement, Props>(function Poster(
  { view, icons, theme = "warm", fontSize },
  ref
) {
  const copy09 = view.copy.a09;
  const copy10 = view.copy.a10;
  const data = view.data;

  const qrRects = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(SNOOP_URL);
    qr.make();
    const n = qr.getModuleCount();
    const cell = 100 / n;
    const rects: string[] = [];
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (qr.isDark(r, c)) {
          rects.push(
            `<rect x="${(c * cell).toFixed(2)}" y="${(r * cell).toFixed(2)}" width="${(cell + 0.12).toFixed(2)}" height="${(cell + 0.12).toFixed(2)}" rx="${(cell * 0.18).toFixed(2)}" fill="#2A2730"/>`
          );
        }
      }
    }
    return rects.join("");
  }, []);

  const activeH = Math.round(data.totals.active_ms / 3600000);
  const recordDays = data.recorded_days;
  const missingDays = data.missing_days;
  const peakHour = data.night.peak_hour;
  const ratio = data.night.weekend_ratio;

  const apps = [
    ...data.hero_apps.slice(0, 2).map((a) => ({ app: a, sub: `${Math.round(a.active_ms / 3600000)}h` })),
    ...data.base_apps.slice(0, 2).map((a) => ({ app: a, sub: `${a.days}天` })),
  ];

  const chips = (copy09?.tags ?? []).slice(0, 3);
  const title = copy09 ? stripMarkup(copy09.title) : `${view.year} 年度手账`;
  const quote = copy10 ? stripMarkup(copy10.quote) : "";

  return (
    <div
      ref={ref}
      className={`annual-poster${theme === "dusk" ? " is-dusk" : ""}`}
      style={{ fontSize: `${fontSize}px` }}
    >
      <div className="ap-masthead">
        <span className="ap-brand">
          Snoop<span className="ap-brand-dot" />
          <span className="ap-brand-sub">{view.year} 年度手账</span>
        </span>
        <span className="ap-seal-pill">
          {view.sealed_at_ms > 0
            ? `已封存 · ${formatSealDate(view.sealed_at_ms)}`
            : "未封存"}
        </span>
      </div>

      <div className="ap-identity">
        <div className="ap-dates">
          {data.window.start_date} → {data.last_date ?? data.window.end_date}
        </div>
        <h2 className="ap-title">{title}</h2>
        <div className="ap-chips">
          {chips.map((chip, i) => (
            <span key={i} className="ap-chip">{chip}</span>
          ))}
        </div>
      </div>

      <div className="ap-data-band">
        <div className="ap-hero-stat">
          <div className="ap-stat-k">有效操作</div>
          <div className="ap-hero-num">
            {activeH}
            <span className="ap-hero-unit">小时</span>
          </div>
          <div className="ap-hero-sub">
            {missingDays === 0 ? "零缺勤" : `缺勤 ${missingDays} 天`} · 记录 {recordDays} 天
          </div>
        </div>
        <div className="ap-sub-stack">
          <div>
            <div className="ap-stat-k">最清醒的时刻</div>
            <div className="ap-sub-v">{String(peakHour).padStart(2, "0")}:00</div>
          </div>
          <div>
            <div className="ap-stat-k">周末活跃倍率</div>
            <div className="ap-sub-v">{ratio != null ? `${ratio.toFixed(1)}×` : "—"}</div>
          </div>
        </div>
      </div>

      <div className="ap-apps-row">
        {apps.map(({ app, sub }, i) => (
          <div className="ap-app-cell" key={i}>
            <div className="ap-app-icon">
              {icons[app.bundle_id] ? (
                <img src={`data:image/png;base64,${icons[app.bundle_id]}`} alt="" />
              ) : (
                <span className="ap-app-fallback" style={{ background: appTint(app.bundle_id) }}>
                  {appInitial(app.name)}
                </span>
              )}
            </div>
            <div className="ap-app-nm">{app.name}</div>
            <div className="ap-app-hr">{sub}</div>
          </div>
        ))}
      </div>

      {quote && <p className="ap-quote">「{quote}」</p>}

      <div className="ap-colophon">
        <div className="ap-colo-left">
          <div className="ap-colo-tagline">把这一年，夹进书里</div>
          <div className="ap-colo-url">snoop.duskbit.dev</div>
          <div className="ap-colo-seal">
            封存于 {view.sealed_at_ms > 0 ? formatSealDate(view.sealed_at_ms) : "—"}
          </div>
        </div>
        <div className="ap-qr-wrap">
          <div className="ap-qr-box">
            <svg
              viewBox="0 0 100 100"
              shapeRendering="geometricPrecision"
              dangerouslySetInnerHTML={{ __html: qrRects }}
            />
          </div>
          <div className="ap-qr-cap">扫码了解 Snoop</div>
        </div>
      </div>
    </div>
  );
});
