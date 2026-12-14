import { useCallback, useEffect, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import windowArt from "./window.svg";
import { checkAnnualUnlockStatus, getAnnualReport, previewAnnualReport, sealAnnualReport } from "./client";
import { preloadAnnualIcons } from "./icons";
import { AnnualOverlay } from "./AnnualOverlay";
import type { AnnualContent, AnnualView } from "./types";
import "./annual-entry.css";

const YEAR = 2026;
const PREVIEW = import.meta.env.DEV;

type Phase =
  | { kind: "checking" | "offline" | "ready" | "sealed" | "preview" }
  | { kind: "locked"; deadline: number };

const TAGS = {
  checking: "校验中",
  locked: "尚未启封",
  offline: "需要联网校验",
  ready: "待封存",
  sealed: "已封存",
  preview: "开发预览",
};

const ACTIONS = {
  checking: "校验中…",
  offline: "重新校验",
  ready: "翻开年度手账",
  sealed: "翻开年度手账",
  preview: "预览年度手账",
};

function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${days > 0 ? `${days} 天 ` : ""}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

async function loadContent(view: AnnualView): Promise<AnnualContent> {
  return { view, icons: await preloadAnnualIcons(view) };
}

export function AnnualEntry() {
  const [phase, setPhase] = useState<Phase>({ kind: PREVIEW ? "preview" : "checking" });
  const [attempt, setAttempt] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [opened, setOpened] = useState<{ content: AnnualContent | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const retryUnlock = useCallback(() => {
    setError("");
    setPhase({ kind: "checking" });
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (PREVIEW) return;
    let alive = true;
    checkAnnualUnlockStatus(YEAR)
      .then((status) => {
        if (!alive) return;
        if (status.sealed) setPhase({ kind: "sealed" });
        else if (status.unlocked) setPhase({ kind: "ready" });
        else if (status.offline || status.network_now_ms === null) setPhase({ kind: "offline" });
        else {
          const wait = Math.max(0, status.unlock_at_ms - status.network_now_ms);
          setRemaining(wait);
          setPhase({ kind: "locked", deadline: performance.now() + wait });
        }
      })
      .catch((err) => {
        if (!alive) return;
        setError(String(err));
        setPhase({ kind: "offline" });
      });
    return () => { alive = false; };
  }, [attempt]);

  useEffect(() => {
    if (phase.kind !== "locked") return;
    const id = window.setInterval(() => {
      const wait = Math.max(0, phase.deadline - performance.now());
      setRemaining(wait);
      if (wait === 0) retryUnlock();
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase, retryUnlock]);

  const open = async () => {
    if (loading) return;
    if (phase.kind === "offline") {
      retryUnlock();
      return;
    }
    if (phase.kind === "ready") {
      setOpened({ content: null });
      return;
    }
    if (phase.kind !== "preview" && phase.kind !== "sealed") return;

    setLoading(true);
    setError("");
    try {
      const view = PREVIEW ? await previewAnnualReport(YEAR) : await getAnnualReport(YEAR);
      if (!view) throw new Error("无法读取已封存的年度手账");
      setOpened({ content: await loadContent(view) });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const seal = async () => {
    const view = await sealAnnualReport(YEAR);
    setPhase({ kind: "sealed" });
    const content = await loadContent(view);
    setOpened((current) => current === opened ? { content } : current);
  };

  const close = useCallback(() => setOpened(null), []);

  return (
    <>
      <div className={`annual-entry annual-entry--${phase.kind}`}>
        <img src={windowArt} className="annual-entry__art" alt="" />
        <div className="annual-entry__main">
          <span className="annual-entry__eyebrow">ANNUAL EDITION</span>
          <p className="annual-entry__title">
            {YEAR} 年度手账
            <span className="annual-entry__tag">{TAGS[phase.kind]}</span>
          </p>
          <p className="annual-entry__hint">
            {phase.kind === "checking" && "正在核对启封时间…"}
            {phase.kind === "locked" && "12 月 25 日零点启封（北京时间）"}
            {phase.kind === "offline" && "联网世界时间校验失败，请检查网络后再试"}
            {phase.kind === "ready" && "首次翻开时会生成并封存年度手账"}
            {phase.kind === "sealed" && "这一年的屏幕与双手，已经装订成册"}
            {phase.kind === "preview" && "使用本机记录预览，不会封存"}
          </p>
          {error && <p className="annual-entry__error" role="alert">{error}</p>}
        </div>
        {phase.kind === "locked" ? (
          <div className="annual-entry__countdown">
            <span>距离启封</span>
            <strong role="timer">{formatCountdown(remaining)}</strong>
          </div>
        ) : (
          <button
            type="button"
            className="annual-entry__btn"
            onClick={open}
            aria-busy={loading || phase.kind === "checking"}
            disabled={loading || phase.kind === "checking"}
          >
            {loading ? "翻开中…" : ACTIONS[phase.kind]}
            {phase.kind === "offline" ? <RefreshCw size={14} /> : <ArrowRight size={15} />}
          </button>
        )}
      </div>

      {opened && (
        <AnnualOverlay
          year={YEAR}
          content={opened.content}
          preview={PREVIEW}
          onClose={close}
          onSeal={PREVIEW ? undefined : seal}
        />
      )}
    </>
  );
}
