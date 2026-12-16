/**
 * 报告 —— 历史日报 / 周报 / 月报与年度手账的「刊物归档」。
 *
 * 页面本身是杂志式的目录：页头一期一号，列表是一条条「本期刊物」；
 * 点开某一份，原位展开完整杂志跨页（`ReportSheet`），同一份版式也就是导出的海报。
 *
 * 全局 (kind, anchor) 决定列表显示哪种报、以及滚动定位到哪一期。三种报按日期倒序，
 * 展开、生成、导出、灯箱都围绕当前选中的那一份。年报走独立的封存和阅读流程。
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow, ArrowUpWideNarrow, Search, X, Feather,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Maximize2,
  RefreshCw,
} from "lucide-react";
import PageShell from "../components/PageShell";
import { useToast } from "../components/shared/Toast";
import { formatDuration } from "../utils/format";
import { getReport, getReportList, regenerateReport } from "../report/client";
import { dateLabel, monthLabel, weekRangeLabel } from "../report/format";
import { useReportIcons } from "../report/icons";
import ReportSheet from "../report/sheet/ReportSheet";
import Lightbox from "../report/Lightbox";
import type { ReportKind, ReportMeta, ReportView } from "../report/types";
import { useContextState } from "../store/context";
import { AnnualEntry } from "../annual/AnnualEntry";
import { ANNUAL_YEAR } from "../annual/notice";

const PAGE_SIZE = 10;
const ExportDialog = lazy(() => import("../report/ExportDialog"));

function scrollBehavior(): ScrollBehavior {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

function reportKey(type: string, date: string): string {
  return `${type}:${date}`;
}

type ReportSelection = { type: ReportMeta["report_type"]; date: string };

export default function Report() {
  const { kind, anchor, annualArchive } = useContextState();
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [selected, setSelected] = useState<ReportSelection | null>(null);
  const [loaded, setLoaded] = useState<{ selection: ReportSelection; report: ReportView } | null>(null);
  const detail = loaded?.report ?? null;
  const selectedDetail = loaded?.selection === selected ? detail : null;
  const [regenerating, setRegenerating] = useState(false);
  // 导出成图对话框：挂当前详情那份报告，null 表示关闭。
  const [exporting, setExporting] = useState<ReportView | null>(null);
  // 海报灯箱：点「全屏」打开，展示当前详情那份完整海报。
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // 生成当前 anchor 对应的那份报告。
  const [pending, setPending] = useState<string | null>(null);
  const generating = pending !== null;
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const indexRef = useRef<HTMLDivElement>(null);
  const [ascending, setAscending] = useState(false);
  const [listState, setListState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<ReportSelection | null>(null);
  const toast = useToast();
  const listRef = useRef<HTMLDivElement>(null);

  // 详情卡与导出成图共用同一套预解析 app 图标。
  const reportIcons = useReportIcons(detail);
  const detachedExportIcons = useReportIcons(exporting === detail ? null : exporting);

  useEffect(() => {
    let alive = true;
    getReportList()
      .then((r) => {
        if (alive) { setReports(r); setListState("ready"); }
      })
      .catch(() => { if (alive) setListState("error"); });
    return () => {
      alive = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (!selected) {
      setLoaded(null);
      return;
    }
    let alive = true;
    getReport(selected.date, selected.type as ReportKind)
      .then((d) => {
        if (!alive) return;
        if (d) setLoaded({ selection: selected, report: d });
        else setFailed(selected);
      })
      .catch(() => { if (alive) setFailed(selected); });
    return () => {
      alive = false;
    };
  }, [selected]);

  const archive = useMemo(() => reports.filter(r => r.report_type === kind), [reports, kind]);
  const term = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (annualArchive) return [];
    const matches = archive.filter(r =>
      [r.report_date, rowTitle(kind, r.report_date), r.headline || metaSubline(r)]
        .some(value => value.toLowerCase().includes(term)));
    return ascending ? matches.reverse() : matches;
  }, [archive, kind, annualArchive, term, ascending]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const offset = (activePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(offset, offset + PAGE_SIZE);

  function changePage(next: number) {
    setSelected(null);
    setPage(next);
    indexRef.current?.focus({ preventScroll: true });
    indexRef.current?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  }

  function search(value: string) {
    setSelected(null);
    setQuery(value);
    setPage(1);
  }

  const issues = filtered.filter(r => r.status === "ok");
  const published = archive.filter(r => r.status === "ok");
  const peak = published.reduce((max, r) => Math.max(max, r.active_ms), 1);
  const SortIcon = ascending ? ArrowUpWideNarrow : ArrowDownWideNarrow;

  // 年报按年份去重。即使本期还未封存，推荐期结束后也要能从「年」找到它。
  const editions = useMemo(() => {
    const byYear = new Map<number, ReportMeta | undefined>([[ANNUAL_YEAR, undefined]]);
    for (const report of reports) {
      if (report.report_type !== "year") continue;
      const year = Number(report.report_date.slice(0, 4));
      if (Number.isInteger(year) && year > 0) byYear.set(year, report);
    }
    return [...byYear].sort(([a], [b]) => b - a);
  }, [reports]);

  // 当前全局 (kind, anchor) 对应的那份报告。anchor 恒已按 kind 归一化（当天/周一/月首）。
  const currentKey = reportKey(kind, anchor);
  // 该周期报告是否已存在（含「记录太少」）：决定列表位显示空状态还是「生成这份报告」。
  const hasCurrent = reports.some((r) => reportKey(r.report_type, r.report_date) === currentKey);

  // 首次进入展示封面。日期切换后定位到目标期，没有归档则回到生成入口。
  const previousKey = useRef(currentKey);
  useEffect(() => {
    search("");
    setLightboxOpen(false);
  }, [currentKey, annualArchive]);

  useEffect(() => {
    if (previousKey.current === currentKey || annualArchive || term || selected || listState !== "ready") return;
    const index = filtered.findIndex(r => r.report_date === anchor);
    const targetPage = index < 0 ? 1 : Math.floor(index / PAGE_SIZE) + 1;
    if (activePage !== targetPage) {
      setPage(targetPage);
      return;
    }
    previousKey.current = currentKey;
    const target = listRef.current?.querySelector(`[data-report-key="${currentKey}"]`)
      ?? listRef.current?.querySelector(".report-generate");
    target?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  }, [currentKey, annualArchive, term, selected, listState, filtered, activePage, anchor]);

  useEffect(() => {
    if (!selected) return;
    // 全屏跨页、补生成和排序后，收起时仍停在所读期次。
    const index = filtered.findIndex(r => r.report_date === selected.date && r.report_type === selected.type);
    if (index < 0) return;
    const targetPage = Math.floor(index / PAGE_SIZE) + 1;
    if (targetPage !== activePage) {
      setPage(targetPage);
      return;
    }
    if (lightboxOpen) return;
    const key = reportKey(selected.type, selected.date);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-report-key="${key}"]`);
    el?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    el?.querySelector("button")?.focus({ preventScroll: true });
  }, [selected, selectedDetail, lightboxOpen, failed, filtered, activePage]);

  function openReport(type: ReportMeta["report_type"], date: string) {
    setSelected({ type, date });
  }

  // 灯箱左右方向键：在「当前报型」的列表里切换相邻报告，加载其详情。到边界时静默不动。
  function navigateLightbox(dir: -1 | 1) {
    if (!selected) return;
    const idx = issues.findIndex(
      (r) => reportKey(r.report_type, r.report_date) === reportKey(selected.type, selected.date),
    );
    if (idx === -1) return;
    const next = issues[idx + dir];
    if (!next) return;
    openReport(next.report_type, next.report_date);
  }

  async function handleRegenerate() {
    if (!selected) return;
    setRegenerating(true);
    try {
      const v = await regenerateReport(selected.date, selected.type as ReportKind);
      setLoaded((current) => current?.selection === selected ? { selection: selected, report: v } : current);
      setReports(await getReportList());
      toast.show({ message: "已重新生成" });
    } catch (e) {
      console.error(e);
      toast.show({ message: "重新生成失败" });
    } finally {
      setRegenerating(false);
    }
  }

  // 手动生成某个周期。anchor 已按 kind 归一到周期起点；「记录太少」占位行也可点此生成。
  async function generateOne(type: ReportKind, date: string) {
    setPending(reportKey(type, date));
    try {
      const result = await regenerateReport(date, type);
      setReports(await getReportList());
      if (result.status === "too_little") {
        toast.show({ message: "记录仍然不足，暂时无法生成" });
        return;
      }
      toast.show({ message: "已生成" });
      setQuery("");
      setSelected({ type, date });
    } catch (e) {
      console.error(e);
      toast.show({ message: `生成失败：${String(e)}` });
    } finally {
      setPending(null);
    }
  }

  function handleGenerate() {
    return generateOne(kind, anchor);
  }

  return (
    <>
      <PageShell
        className="report-page"
        header={
          <div className="report-header">
            <h1>{annualArchive ? "年度手账" : KIND_LABEL[kind] + "归档"}</h1>
            {listState === "ready" && <span>{annualArchive ? editions.length + " 本" : published.length + " 期"}</span>}
            {!annualArchive && archive.length > 0 && (
              <div className="report-tools">
                <label>
                  <Search size={15} />
                  <input aria-label="搜索日期或标题" placeholder="搜索日期或标题" value={query} onChange={e => search(e.target.value)} />
                  {query && <button aria-label="清空搜索" onClick={() => search("")}><X size={14} /></button>}
                </label>
                <button onClick={() => { setPage(1); setAscending(!ascending); }} title={ascending ? "切换为最新在前" : "切换为最早在前"}>
                  <SortIcon size={16} />{ascending ? "最早在前" : "最新在前"}
                </button>
              </div>
            )}
          </div>
        }
      >
        <div className="report-list" ref={listRef}>
          {listState === "loading" && <div className="report-skeleton" role="status">正在整理归档…</div>}
          {listState === "error" && <div className="report-message" role="alert">无法读取归档
            <button onClick={() => { setListState("loading"); setAttempt(attempt + 1); }}>重试</button>
          </div>}
          {listState === "ready" && !term && (
            <div className={annualArchive ? "report-years" : "report-covers"}>
              {!annualArchive && !hasCurrent && (
                <section className="report-generate" key={currentKey}>
                  <div className="report-pages" aria-hidden="true">
                    <span>Snoop</span><i /><i /><i /><Feather size={36} />
                  </div>
                  <strong>{rowTitle(kind, anchor)} · {KIND_LABEL[kind]}</strong>
                  <p>{pending === currentKey ? "正在整理记录，撰写这一期…" : "本期尚未生成，生成后会自动归档。"}</p>
                  <button onClick={handleGenerate} disabled={generating}>
                    {pending === currentKey ? <RefreshCw className="is-spinning" size={15} /> : <Feather size={15} />}
                    {pending === currentKey ? "生成中…" : "生成" + KIND_LABEL[kind]}
                  </button>
                </section>
              )}
              {editions.map(([year, record]) => (annualArchive || year === ANNUAL_YEAR) && (
                <AnnualEntry key={year} year={year} record={record} variant={annualArchive ? "archive" : "banner"} />
              ))}
            </div>
          )}
          {term && !annualArchive && !filtered.length && <div className="report-message" role="status">
            没有匹配的报告<button onClick={() => search("")}>查看全部</button>
          </div>}
          {!!filtered.length && <div className="report-index" key={kind} ref={indexRef} tabIndex={-1}>
            <div className="report-columns"><span>{term ? `找到 ${filtered.length} 条记录` : "往期目录"}</span><span>活跃时长</span></div>
            {visible.map((r) => {
              const key = reportKey(r.report_type, r.report_date);
              if (r.status === "too_little") {
                return (
                  <button
                    key={key}
                    type="button"
                    data-report-key={key}
                    className="report-skip-row"
                    onClick={() => generateOne(r.report_type as ReportKind, r.report_date)}
                    disabled={generating}
                    title="手动生成这份报告"
                  >
                    <span className="report-skip-row__date">{kind !== "month" && r.report_date.slice(0, 4) + "年"}{rowTitle(r.report_type, r.report_date)}</span>
                    <span className="report-skip-row__note">记录太少，这一期没有成刊</span>
                    <span className="report-skip-row__action">
                      {pending === key ? "生成中…" : "手动生成"} <RefreshCw className={pending === key ? "is-spinning" : ""} size={12} />
                    </span>
                  </button>
                );
              }
              if (selected && reportKey(selected.type, selected.date) === key) {
                if (!selectedDetail) {
                  return (
                    <div key={key} data-report-key={key} className="report-message">
                      <button onClick={() => setSelected(null)}>收起</button>
                      {failed === selected ? <>无法读取这一期<button onClick={() => openReport(r.report_type, r.report_date)}>重试</button></> : "正在翻到这一期…"}
                    </div>
                  );
                }
                return (
                  <div key={key} data-report-key={key} className="report-detail">
                    <div className="report-detail__bar">
                      <div className="report-detail__label">
                        <span>{KIND_LABEL[r.report_type]}</span>
                        <b>{rowTitle(r.report_type, r.report_date)}</b>
                      </div>
                      <div className="report-detail__actions">
                        <button type="button" onClick={() => setSelected(null)}>
                          <ChevronUp size={15} />
                          收起
                        </button>
                        <button
                          type="button"
                          onClick={handleRegenerate}
                          disabled={regenerating}
                        >
                          <RefreshCw size={15} className={regenerating ? "is-spinning" : undefined} />
                          {regenerating ? "重生成中…" : "重新生成"}
                        </button>
                        <button type="button" onClick={() => setExporting(selectedDetail)}>
                          <Download size={15} />
                          导出成图
                        </button>
                        <button type="button" onClick={() => setLightboxOpen(true)}>
                          <Maximize2 size={15} />
                          全屏
                        </button>
                      </div>
                    </div>
                    <div className="report-detail__paper">
                      <ReportSheet detail={selectedDetail} icons={reportIcons} />
                    </div>
                  </div>
                );
              }
              return (
                <button
                  key={key}
                  type="button"
                  data-report-key={key}
                  className={`report-row${key === currentKey ? " is-current" : ""}`}
                  onClick={() => openReport(r.report_type, r.report_date)}
                >
                  <span className="report-row-kind">
                    <b>{r.report_date.slice(kind === "month" ? 5 : 8, kind === "month" ? 7 : 10)}</b>
                    {kind === "month" ? "月" : r.report_date.slice(5, 7) + "月"}
                  </span>
                  <span className="report-row-main">
                    <span className="report-row-date">
                      {kind !== "month" && r.report_date.slice(0, 4) + "年"}{rowTitle(r.report_type, r.report_date)}
                      {key === currentKey && <em>本期</em>}</span>
                    <span className="report-row-headline" title={r.headline?.trim() || metaSubline(r)}>
                      {r.headline?.trim() || metaSubline(r)}
                    </span>
                  </span>
                  <span className="report-meter" aria-hidden="true"><i style={{ transform: `scaleX(${r.active_ms / peak})` }} /></span>
                  <span className="report-row-total">{formatDuration(r.active_ms)}</span>
                  <ChevronRight size={16} className="report-row-arrow" />
                </button>
              );
            })}
            {pageCount > 1 && (
              <nav className="report-pagination" aria-label="报告分页">
                <span role="status">{offset + 1}–{offset + visible.length} / 共 {filtered.length} 条</span>
                <button aria-label="上一页" disabled={activePage === 1} onClick={() => changePage(activePage - 1)}>
                  <ChevronLeft size={16} />
                </button>
                {pageNumbers(activePage, pageCount).map(n => typeof n === "number" ? (
                  <button key={n} aria-label={`第 ${n} 页`} aria-current={activePage === n ? "page" : undefined}
                    onClick={() => changePage(n)}>{n}</button>
                ) : <span key={n} aria-hidden="true">…</span>)}
                <button aria-label="下一页" disabled={activePage === pageCount} onClick={() => changePage(activePage + 1)}>
                  <ChevronRight size={16} />
                </button>
              </nav>
            )}
          </div>}
        </div>
      </PageShell>
      {exporting && (
        <Suspense fallback={null}>
          <ExportDialog
            detail={exporting}
            icons={exporting === detail ? reportIcons : detachedExportIcons}
            onClose={() => setExporting(null)}
          />
        </Suspense>
      )}
      {lightboxOpen && detail && (
        <Lightbox
          detail={detail}
          icons={reportIcons}
          onClose={() => setLightboxOpen(false)}
          onExport={() => {
            setLightboxOpen(false);
            setExporting(detail);
          }}
          onNavigate={navigateLightbox}
        />
      )}
    </>
  );
}

function pageNumbers(current: number, total: number) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, "end", total];
  if (current >= total - 3) return [1, "start", total - 4, total - 3, total - 2, total - 1, total];
  return [1, "start", current - 1, current, current + 1, "end", total];
}

const KIND_LABEL: Record<ReportMeta["report_type"], string> = {
  day: "日报",
  week: "周刊",
  month: "月刊",
};

function rowTitle(type: ReportMeta["report_type"], date: string): string {
  if (type === "week") return weekRangeLabel(date);
  if (type === "month") return monthLabel(date);
  return dateLabel(date);
}

/** 历史报告没有 AI 标题时，列表第二行给一个由数据得到的事实句。 */
function metaSubline(r: ReportMeta): string {
  const pct =
    r.foreground_ms > 0 ? Math.round((r.active_ms / r.foreground_ms) * 100) : 0;
  return `输入活跃占前台的 ${pct}%`;
}
