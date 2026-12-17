import { isChinese, tr } from "../i18n";
import { startTransition, useCallback, useEffect, useState } from "react";
import { ArrowRight, ChevronRight, X } from "lucide-react";
import windowArt from "./window.svg";
import { getAnnualReport, previewAnnualReport, sealAnnualReport } from "./client";
import { preloadAnnualIcons } from "./icons";
import { ANNUAL_YEAR, dismissAnnualNotice, useAnnualNotice } from "./notice";
import type { AnnualOverlay } from "./AnnualOverlay";
import type { AnnualContent } from "./types";
import type { ReportMeta } from "../report/types";
import "./annual-tokens.css";
import "./annual-entry.css";

const PREVIEW = import.meta.env.DEV;

type OpenReport =
  | { kind: "unsealed" | "loading" }
  | { kind: "opened"; content: AnnualContent };

interface AnnualEntryProps {
  variant: "invitation" | "banner" | "archive";
  year?: number;
  record?: ReportMeta;
}

export function AnnualEntry({ variant, year = ANNUAL_YEAR, record }: AnnualEntryProps) {
  const { featured, showNotice } = useAnnualNotice();
  const invitation = variant === "invitation";
  const [Overlay, setOverlay] = useState<typeof AnnualOverlay | null>(null);
  const [sealedHere, setSealedHere] = useState<ReportMeta["status"] | null>(null);
  const [opened, setOpened] = useState<OpenReport | null>(null);
  const [error, setError] = useState("");
  const loading = opened?.kind === "loading";
  const content = opened?.kind === "opened" ? opened.content : null;
  const view = content?.view;
  const status = sealedHere ?? record?.status;

  // 入口只读本机。没有已封存的手账时，先停在封面等用户确认。
  useEffect(() => {
    if (opened?.kind !== "loading") return;
    let active = true;
    // 点击后并行加载阅读器和数据。模块先到就先画封面，不等全库预览或 Suspense 回退。
    const reader = import("./AnnualOverlay").then(({ AnnualOverlay }) => {
      if (active) setOverlay(() => AnnualOverlay);
    });
    const request = PREVIEW ? previewAnnualReport(year) : getAnnualReport(year);
    Promise.all([request, reader]).then(([result]) => {
      if (!active) return;
      if (!result) {
        setOpened((current) => current === opened ? { kind: "unsealed" } : current);
        return;
      }
      if (!PREVIEW) setSealedHere(result.status);
      startTransition(() => setOpened((current) => current === opened
        ? { kind: "opened", content: { view: result, icons: {} } } : current));
    }).catch((err) => {
      if (!active) return;
      setError(String(err));
      setOpened(null);
    });
    return () => { active = false; };
  }, [opened, year]);

  useEffect(() => {
    if (year === ANNUAL_YEAR && opened && !loading) dismissAnnualNotice();
  }, [year, opened, loading]);

  // 图标未就绪时沿用首字母占位，不阻塞翻阅，也不为短笺请求图标。
  useEffect(() => {
    if (view?.status !== "ok") return;
    void preloadAnnualIcons(view).then((icons) => {
      if (!Object.values(icons).some(Boolean)) return;
      startTransition(() => setOpened((current) => {
        if (current?.kind !== "opened" || current.content.view !== view) return current;
        return { kind: "opened", content: { view, icons } };
      }));
    });
  }, [view]);

  const open = () => {
    if (opened) return;
    setError("");
    setOpened({ kind: "loading" });
  };

  const seal = async () => {
    const result = await sealAnnualReport(year);
    setSealedHere(result.status);
    setOpened((current) => current === opened
      ? { kind: "opened", content: { view: result, icons: {} } } : current);
  };

  const close = useCallback(() => setOpened(null), []);

  // 跨过活动截止日或标记已读，不打断正在翻阅的手账。
  const visible = invitation ? showNotice : variant === "archive" || featured;
  if (!visible && !opened) return null;

  const tag = PREVIEW ? tr("开发预览") : status ? tr("已封存") : tr("待封存");
  const headline = !isChinese() && record?.narrative_source === "template" ? null : record?.headline?.trim();
  const hint = PREVIEW ? tr("使用本机记录预览，不会封存")
    : status === "too_little" ? tr("这一年的记录已收进一枚短笺")
    : status ? headline || tr("这一年的屏幕与双手，已经装订成册")
    : tr("先看看封面，确认封存后才会生成手账");
  const action = loading ? tr("翻开中…") : invitation ? tr("翻开看看") : PREVIEW ? tr("预览年度手账") : tr("翻开年度手账");

  return (
    <>
      {variant === "archive" ? (
        <button type="button" className="report-row" onClick={open} aria-busy={loading} disabled={loading}>
          <span className="report-row-kind">{tr("年报")}</span>
          <span className="report-row-main">
            <span className="report-row-date">{year} {tr("年度手账")}</span>
            <span className="report-row-headline">{hint}</span>
          </span>
          <span className="report-row-total">{loading ? tr("翻开中…") : tag}</span>
          <ChevronRight size={16} className="report-row-arrow" />
        </button>
      ) : (
        <div className={invitation ? "annual-entry annual-entry--invitation" : "annual-entry"}>
          <img src={windowArt} className="annual-entry__art" alt="" />
          <div className="annual-entry__main">
            {!invitation && <span className="annual-entry__eyebrow">ANNUAL EDITION</span>}
            <p className="annual-entry__title">
              {invitation ? tr("你的 {0} 年度手账来了", year) : tr("{0} 年度手账", year)}
              {!invitation && <span className="annual-entry__tag">{tag}</span>}
            </p>
            <p className="annual-entry__hint">
              {invitation ? tr("这一年，哪个应用陪你最久？你又敲了多少次键盘？") : hint}
            </p>
          </div>
          <button type="button" className="annual-entry__btn" onClick={open} aria-busy={loading} disabled={loading}>
            {action} <ArrowRight size={15} />
          </button>
          {invitation && (
            <button
              type="button"
              className="annual-entry__dismiss"
              aria-label={tr("关闭年报提醒")}
              title={tr("不再提醒，仍可在「报告 → 年」中查看")}
              onClick={dismissAnnualNotice}
            >
              <X size={15} />
            </button>
          )}
        </div>
      )}
      {error && <p className="annual-entry__error" role="alert">{error}</p>}

      {opened && Overlay && (
        <Overlay
          year={year}
          content={content}
          loading={loading}
          preview={PREVIEW}
          onClose={close}
          onSeal={opened.kind === "unsealed" ? seal : undefined}
        />
      )}
    </>
  );
}
