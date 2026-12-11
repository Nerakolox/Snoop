// 年报封面幕

import { type AnnualView, type AnnualIcons } from "../types";

interface CoverProps {
  view: AnnualView;
  icons: AnnualIcons;
  onSeal: () => void;
  onIgnore: () => void;
  /** 是否已封存：未封存只显示启封说明与按钮。 */
  sealed?: boolean;
  sealing?: boolean;
}

export function Cover({ view, onSeal, onIgnore, sealed, sealing }: CoverProps) {
  const isSealed = sealed ?? view.sealed_at_ms > 0;
  const yearStr = String(view.year);
  const yearHead = yearStr.slice(0, -2);
  const yearTail = yearStr.slice(-2);

  return (
    <section className="scene" id="scene-0" data-rail="启封">
      <div className="cover-wrap">
        <div className="clock-line">
          <span className="clock-dot"></span>
          <span>联网世界时间校验通过 · 2026-12-25 00:00+ (UTC+8)</span>
        </div>

        <div className="portal-year">
          {yearHead}<span>{yearTail}</span>
        </div>

        <div className="cover-sub">这一年亮起的屏幕，替你留了一本手账</div>

        {!isSealed && (
          <>
            <div className="seal-slip">
              <div className="seal-slip-hd">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <span>启封前的小笺 · 一经封存本年不再重做</span>
              </div>
              这本年度手账完全基于本机已记录的应用生成，不包含按键内容。开启后将永久封存于本地数据库、
              <strong>不提供重新生成</strong>；若打算分享，不妨先看一眼忽略名单。
            </div>

            <div className="cover-actions">
              <button className="btn-warm" onClick={onSeal} disabled={sealing}>
                {sealing ? "封存中…" : `封存并翻开我的 ${view.year}`}
              </button>
              <button className="btn-quiet" onClick={onIgnore}>
                查看忽略名单
              </button>
            </div>
          </>
        )}

        {isSealed && (
          <div className="scroll-cue">
            <span>向下轻滑</span>
            <div className="scroll-line"></div>
          </div>
        )}
      </div>
    </section>
  );
}
