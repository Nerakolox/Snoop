// 报告页列表顶部的年度特刊横幅：倒计时 / 离线提示 / 打开年报

import { useEffect, useMemo, useState } from "react";
import { checkAnnualUnlockStatus, getAnnualReport } from "./client";
import { preloadAnnualIcons } from "./icons";
import { AnnualOverlay } from "./AnnualOverlay";
import type { AnnualView, AnnualIcons } from "./types";
import "./annual-entry.css";

type Phase =
  | { kind: "checking" }
  | { kind: "locked"; reason: string }
  | { kind: "offline"; reason: string }
  | { kind: "ready" };

function currentYear(): number {
  return new Date().getFullYear();
}

/** 解锁时刻：该年 12 月 25 日 00:00（UTC+8）。 */
function unlockAt(year: number): number {
  return Date.UTC(year, 11, 24, 16, 0, 0);
}

function formatCountdown(ms: number): string {
  if (ms <= 0) return "00:00:00";
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${days > 0 ? `${days} 天 ` : ""}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

interface Props {
  /** 「查看忽略名单」：关闭浮层后跳到设置页 */
  onOpenSettings: () => void;
}

export function AnnualEntry({ onOpenSettings }: Props) {
  const year = useMemo(currentYear, []);
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [now, setNow] = useState(() => Date.now());
  const [view, setView] = useState<AnnualView | null>(null);
  const [icons, setIcons] = useState<AnnualIcons>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    checkAnnualUnlockStatus(year)
      .then((status) => {
        if (!alive) return;
        if (status.status === "unlocked") setPhase({ kind: "ready" });
        else if (status.status === "locked") setPhase({ kind: "locked", reason: status.reason });
        else setPhase({ kind: "offline", reason: status.reason });
      })
      .catch((e) => {
        if (alive) setPhase({ kind: "offline", reason: String(e) });
      });
    return () => {
      alive = false;
    };
  }, [year]);

  // 倒计时
  useEffect(() => {
    if (phase.kind !== "locked") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [phase.kind]);

  const open = async () => {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const report = await getAnnualReport(year);
      const iconMap = await preloadAnnualIcons(report);
      setIcons(iconMap);
      setView(report);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  if (view) {
    return (
      <AnnualOverlay
        view={view}
        icons={icons}
        onClose={() => setView(null)}
        onSeal={async () => {
          setView((v) =>
            v ? { ...v, sealed_at_ms: Date.now() } : v
          );
        }}
      />
    );
  }

  const deadline = unlockAt(year);

  return (
    <div className={`annual-entry annual-entry--${phase.kind}`}>
      <div className="annual-entry__main">
        <span className="annual-entry__eyebrow">ANNUAL EDITION · {year}</span>
        <p className="annual-entry__title">
          {year} 年度手账
          <span className="annual-entry__tag">
            {phase.kind === "locked"
              ? "尚未启封"
              : phase.kind === "offline"
                ? "需要联网校验"
                : "已启封"}
          </span>
        </p>
        <p className="annual-entry__hint">
          {phase.kind === "checking" && "正在核对启封时间…"}
          {phase.kind === "locked" &&
            `距离 ${year} 年 12 月 25 日 00:00 (UTC+8) 还有 ${formatCountdown(deadline - now)}`}
          {phase.kind === "offline" && "联网世界时间校验失败，请检查网络后再试"}
          {phase.kind === "ready" && "这一年的屏幕与双手，已经装订成册"}
        </p>
        {error && <p className="annual-entry__error">{error}</p>}
      </div>
      <button
        type="button"
        className="annual-entry__btn"
        onClick={open}
        disabled={loading || phase.kind === "checking" || phase.kind === "locked" || phase.kind === "offline"}
        title={
          phase.kind === "locked"
            ? "还没到启封日"
            : phase.kind === "offline"
              ? "需要联网校验后才能启封"
              : undefined
        }
      >
        {loading ? "翻开中…" : phase.kind === "ready" ? "翻开年度手账" : "等待启封"}
      </button>
      <button
        type="button"
        className="annual-entry__settings"
        onClick={onOpenSettings}
        title="忽略名单在设置页"
      >
        忽略名单
      </button>
    </div>
  );
}
