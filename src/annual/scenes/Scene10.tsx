// Scene 10: 藏书票 —— 双纸色海报、导出 PNG、复制到剪贴板

import { useRef, useState } from "react";
import type { AnnualView, AnnualIcons } from "../types";
import { Poster, type PosterTheme } from "../poster/Poster";
import { captureNodeAsPng } from "../../report/export";
import { saveReportPng } from "../../report/client";
import posterCss from "../poster/poster.css?inline";
import "./share.css";

interface Props { view: AnnualView; icons: AnnualIcons }

const PREVIEW_FONT = 10;              // 44.4em × 10px = 444px
const EXPORT_WIDTH = 1080;
const EXPORT_FONT = EXPORT_WIDTH / 44.4; // ≈ 24.3243px

export function Scene10({ view, icons }: Props) {
  const [theme, setTheme] = useState<PosterTheme>("warm");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  const toastTimer = useRef<number | null>(null);
  const flash = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2600);
  };

  const capture = async (): Promise<string | null> => {
    const node = exportRef.current;
    if (!node) return null;
    const height = Math.max(node.offsetHeight, Math.round(EXPORT_WIDTH * 1.5));
    return captureNodeAsPng(node, EXPORT_WIDTH, height, posterCss);
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const b64 = await capture();
      if (!b64) {
        flash("海报还没准备好，稍后再试");
        return;
      }
      const path = await saveReportPng(b64, `Snoop-${view.year}-年度手账.png`);
      flash(path ? "已保存到本地" : "已取消保存");
    } catch (e) {
      flash(`保存失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const b64 = await capture();
      if (!b64) {
        flash("海报还没准备好，稍后再试");
        return;
      }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      flash("已复制到剪贴板");
    } catch {
      // WebView2 某些版本不支持图片剪贴板，退回保存
      flash("当前环境不支持复制图片，请改用「保存为 PNG」");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="scene" id="scene-10" data-rail="分享">
      <div className="share-layout">
        <div className="share-preview" style={{ fontSize: `${PREVIEW_FONT}px` }}>
          <Poster view={view} icons={icons} theme={theme} fontSize={PREVIEW_FONT} />
        </div>

        <div className="poster-side">
          <div className="wax-seal">
            <span>●</span> 2026 年度手账 · 已落印
          </div>
          <h2 className="share-heading">把这一年带走</h2>
          <p className="share-desc">
            两种纸色任选，导出或复制后即可分享。二维码指向 Snoop 官网。
          </p>

          <div className="paper-picker">
            <span className="paper-picker-lbl">纸色</span>
            <button
              className={`paper-opt${theme === "warm" ? " active" : ""}`}
              onClick={() => setTheme("warm")}
            >
              <span className="paper-swatch" style={{ background: "#FFFFFF" }} />
              暖纸
            </button>
            <button
              className={`paper-opt${theme === "dusk" ? " active" : ""}`}
              onClick={() => setTheme("dusk")}
            >
              <span className="paper-swatch" style={{ background: "#1D1927" }} />
              入夜
            </button>
          </div>

          <div className="share-actions">
            <button className="btn-warm" onClick={handleSave} disabled={busy}>
              {busy ? "处理中…" : "保存为 PNG"}
            </button>
            <button className="btn-quiet" onClick={handleCopy} disabled={busy}>
              复制图片
            </button>
          </div>

          <div className="copy-toast" role="status">{toast}</div>
        </div>
      </div>

      {/* 导出用海报：1080 宽，屏幕外渲染 */}
      <div className="share-export-host" aria-hidden="true">
        <Poster
          ref={exportRef}
          view={view}
          icons={icons}
          theme={theme}
          fontSize={EXPORT_FONT}
        />
      </div>
    </section>
  );
}
