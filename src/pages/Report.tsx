/**
 * 报告 —— 历史日报 / 周报 / 月报与年度手账的「刊物归档」。
 *
 * 页面本身是杂志式的目录：页头一期一号，列表是一条条「本期刊物」；
 * 在原位置展开完整正文。阅读、复制、全屏与保存共用这份排版。
 *
 * 全局 (kind, anchor) 决定列表显示哪种报、以及滚动定位到哪一期。三种报按日期倒序，
 * 展开、生成、导出、灯箱都围绕当前选中的那一份。年报走独立的封存和阅读流程。
 */

import { tr, isEnglish } from "../i18n";
import { parseAnchor } from "../data/ranges";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow, ArrowUpWideNarrow, Search, X, Feather,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import Pagination from "../components/shared/Pagination";
import PageShell from "../components/PageShell";
import { useToast } from "../components/shared/Toast";
import { formatDuration } from "../utils/format";
import { getReport, getReportList, interpretReport, regenerateReport } from "../report/client";
import { dateLabel, monthLabel, weekRangeLabel } from "../report/format";
import { useReportIcons } from "../report/icons";
import ReportReader from "../report/ReportReader";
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

type ReportSelection = { type: ReportKind; date: string };

export default function Report() {
  const { kind, anchor, annualArchive } = useContextState();
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [selected, setSelected] = useState<ReportSelection | null>(null);
  const [loaded, setLoaded] = useState<{ selection: ReportSelection; report: ReportView } | null>(null);
  const detail = loaded?.report ?? null;
  const selectedDetail = loaded?.selection === selected ? detail : null;
  const [updating, setUpdating] = useState<{ selection: ReportSelection; mode: "interpret" | "regenerate" } | null>(null);
  const returnTo = useRef<string | null>(null);
  const archiveScroll = useRef(0);
  // 导出成图对话框：挂当前详情那份报告，null 表示关闭。
  const [note, setNote] = useState("");
  const [exporting, setExporting] = useState<{ detail: ReportView; note: string } | null>(null);
  // 点「全屏」打开，展示当前这份完整报告。
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // 生成当前 anchor 对应的那份报告。
  const [pending, setPending] = useState<string | null>(null);
  const generateRequest = useRef<symbol | null>(null);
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

  // 报告正文与导出成图共用同一套预解析 app 图标。
  const reportIcons = useReportIcons(detail);
  const detachedExportIcons = useReportIcons(exporting?.detail === detail ? null : exporting?.detail ?? null);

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
    getReport(selected.date, selected.type).catch(() => null).then(report => {
      if (!alive) return;
      if (report) {
        setNote("");
        setLoaded({ selection: selected, report });
      } else {
        setFailed(selected);
        setLightboxOpen(false);
      }
    });
    return () => {
      alive = false;
    };
  }, [selected]);

  const archive = useMemo(() => reports.filter(r => r.report_type === kind), [reports, kind]);
  const term = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (annualArchive) return [];
    const matches = archive.filter(r =>
      (selected?.type === kind && selected.date === r.report_date) ||
      [r.report_date, rowTitle(kind, r.report_date), r.headline || metaSubline(r)]
        .some(value => value.toLowerCase().includes(term)));
    return ascending ? matches.reverse() : matches;
  }, [archive, kind, annualArchive, term, ascending, selected]);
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
    generateRequest.current = null;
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

  const issueIndex = selected ? issues.findIndex(r => r.report_date === selected.date) : -1;

  function openReport(date: string) {
    generateRequest.current = null;
    if (!selected) archiveScroll.current = listRef.current?.closest(".app-main")?.scrollTop ?? 0;
    setSelected({ type: kind, date });
  }

  function navigateIssue(direction: -1 | 1) {
    const next = issues[issueIndex + direction];
    if (issueIndex >= 0 && next) openReport(next.report_date);
  }

  // 保留目录和筛选。跨页翻阅、手动补期后定位到对应的行，而不是切换整页。
  useLayoutEffect(() => {
    if (!selected) return;
    const index = filtered.findIndex(r => r.report_date === selected.date);
    if (index < 0) return;
    const targetPage = Math.floor(index / PAGE_SIZE) + 1;
    if (activePage !== targetPage) setPage(targetPage);
  }, [selected, filtered, activePage]);

  // 关闭时恢复原滚动位置；如果跨页翻期则保证最后一行可见。
  function closeReader() {
    if (!selected) return;
    const index = filtered.findIndex(r => r.report_date === selected.date);
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE) + 1);
    returnTo.current = reportKey(selected.type, selected.date);
    setSelected(null);
  }

  useLayoutEffect(() => {
    if (selected || !returnTo.current) return;
    const key = returnTo.current;
    returnTo.current = null;
    const main = listRef.current?.closest(".app-main");
    if (main) main.scrollTop = archiveScroll.current;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-report-key="${key}"]`);
    const target = row ?? indexRef.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [selected]);

  async function updateIssue(mode: "interpret" | "regenerate") {
    if (!selected || updating) return;
    const interpret = mode === "interpret";
    setUpdating({ selection: selected, mode });
    try {
      const read = interpret ? interpretReport : regenerateReport;
      const report = await read(selected.date, selected.type);
      if (!report) {
        toast.show({ message: tr("未获得有效的 AI 解读，原报告已保留") });
        return;
      }
      setLoaded(current => current?.selection === selected ? { selection: selected, report } : current);
      setReports(rows => rows.map(row => row.report_date === selected.date && row.report_type === selected.type
        ? { ...row, status: report.status, headline: report.headline, narrative_source: report.narrative_source,
            active_ms: report.data.active_ms, foreground_ms: report.data.foreground_ms } : row));
      toast.show({ message: interpret ? tr("AI 解读已更新") : tr("已重新生成") });
    } catch (e) {
      console.error(e);
      toast.show({ message: interpret ? tr("AI 解读失败") : tr("重新生成失败") });
    } finally {
      setUpdating(null);
    }
  }

  // 手动生成某个周期。anchor 已按 kind 归一到周期起点；「记录太少」占位行也可点此生成。
  async function generateOne(type: ReportKind, date: string) {
    const request = Symbol();
    generateRequest.current = request;
    setPending(reportKey(type, date));
    try {
      const result = await regenerateReport(date, type);
      setReports(await getReportList());
      if (result.status === "too_little") {
        toast.show({ message: tr("记录仍然不足，暂时无法生成") });
        return;
      }
      toast.show({ message: tr("已生成") });
      if (generateRequest.current === request) {
        setQuery("");
        openReport(date);
      }
    } catch (e) {
      console.error(e);
      toast.show({ message: tr("生成失败：{0}", String(e)) });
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
            <h1>{annualArchive ? tr("年度手账") : tr("{0}归档", KIND_LABEL[kind])}</h1>
            {listState === "ready" && <span>{annualArchive ? tr("{0} 本", editions.length) : tr("{0} 期", published.length)}</span>}
            {!annualArchive && archive.length > 0 && (
              <div className="report-tools">
                <label>
                  <Search size={15} />
                  <input aria-label={tr("搜索日期或标题")} placeholder={tr("搜索日期或标题")} value={query} onChange={e => search(e.target.value)} />
                  {query && <button aria-label={tr("清空搜索")} onClick={() => search("")}><X size={14} /></button>}
                </label>
                <button onClick={() => { setPage(1); setAscending(!ascending); }} title={ascending ? tr("切换为最新在前") : tr("切换为最早在前")}>
                  <SortIcon size={16} />{ascending ? tr("最早在前") : tr("最新在前")}
                </button>
              </div>
            )}
          </div>
        }
      >
        <div className="report-list" ref={listRef}>
          {listState === "loading" && <div className="report-skeleton" role="status">{tr("正在整理归档…")}</div>}
          {listState === "error" && <div className="report-message" role="alert">{tr("无法读取归档")}
            <button onClick={() => { setListState("loading"); setAttempt(attempt + 1); }}>{tr("重试")}</button>
          </div>}
          {listState === "ready" && !term && (
            <div className={annualArchive ? "report-years" : "report-covers"}>
              {!annualArchive && !hasCurrent && (
                <section className="report-generate" key={currentKey}>
                  <div className="report-pages" aria-hidden="true">
                    <span>Snoop</span><i /><i /><i /><Feather size={36} />
                  </div>
                  <strong>{rowTitle(kind, anchor)} · {KIND_LABEL[kind]}</strong>
                  <p>{pending === currentKey ? tr("正在整理记录，撰写这一期…") : tr("本期尚未生成，生成后会自动归档。")}</p>
                  <button onClick={handleGenerate} disabled={generating}>
                    {pending === currentKey ? <RefreshCw className="is-spinning" size={15} /> : <Feather size={15} />}
                    {pending === currentKey ? tr("生成中…") : tr("生成{0}", KIND_LABEL[kind].toLowerCase())}
                  </button>
                </section>
              )}
              {editions.map(([year, record]) => (annualArchive || year === ANNUAL_YEAR) && (
                <AnnualEntry key={year} year={year} record={record} variant={annualArchive ? "archive" : "banner"} />
              ))}
            </div>
          )}
          {term && !annualArchive && !filtered.length && <div className="report-message" role="status">
            {tr("没有匹配的报告")}<button onClick={() => search("")}>{tr("查看全部")}</button>
          </div>}
          {!!filtered.length && <div className="report-index" key={kind} ref={indexRef} tabIndex={-1}>
            <div className="report-columns"><span>{term ? tr("找到 {0} 条记录", filtered.length) : tr("往期目录")}</span><span>{tr("活跃时长")}</span></div>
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
                    title={tr("手动生成这份报告")}
                  >
                    <span className="report-skip-row__date">{archiveDate(r.report_type, r.report_date)}</span>
                    <span className="report-skip-row__note">{tr("记录太少，这一期没有成刊")}</span>
                    <span className="report-skip-row__action">
                      {pending === key ? tr("生成中…") : tr("手动生成")} <RefreshCw className={pending === key ? "is-spinning" : ""} size={12} />
                    </span>
                  </button>
                );
              }
              if (selected && reportKey(selected.type, selected.date) === key) {
                return <ReportReader key={key} reportKey={key} kind={selected.type}
                  detail={selectedDetail} icons={reportIcons} failed={failed === selected}
                  note={note} onNote={setNote}
                  updating={updating?.selection === selected ? updating.mode : null}
                  busy={!!updating} overlayOpen={lightboxOpen || !!exporting}
                  onClose={closeReader} onNavigate={navigateIssue}
                  onRetry={() => openReport(selected.date)} onUpdate={updateIssue}
                  onExport={() => selectedDetail && setExporting({detail: selectedDetail, note})}
                  onFullscreen={() => setLightboxOpen(true)} />;
              }
              return (
                <button
                  key={key}
                  type="button"
                  data-report-key={key}
                  className={`report-row${key === currentKey ? " is-current" : ""}`}
                  onClick={() => openReport(r.report_date)}
                >
                  <span className="report-row-kind">
                    <b>{r.report_date.slice(kind === "month" ? 5 : 8, kind === "month" ? 7 : 10)}</b>
                    {isEnglish() ? (kind === "month" ? r.report_date.slice(0, 4) : shortMonth(r.report_date))
                      : kind === "month" ? tr("月") : r.report_date.slice(5, 7) + tr("月")}
                  </span>
                  <span className="report-row-main">
                    <span className="report-row-date">
                      {archiveDate(r.report_type, r.report_date)}
                      {key === currentKey && <em>{tr("本期")}</em>}</span>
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
            <Pagination label={tr("报告分页")} page={activePage} pageSize={PAGE_SIZE}
              total={filtered.length} onChange={changePage} />
          </div>}
        </div>
      </PageShell>
      {exporting && (
        <Suspense fallback={null}>
          <ExportDialog
            detail={exporting.detail}
            note={exporting.note}
            icons={exporting.detail === detail ? reportIcons : detachedExportIcons}
            onClose={() => setExporting(null)}
          />
        </Suspense>
      )}
      {lightboxOpen && detail && (
        <Lightbox
          detail={detail}
          note={note}
          icons={reportIcons}
          onClose={() => setLightboxOpen(false)}
          onExport={() => {
            setLightboxOpen(false);
            setExporting({ detail, note });
          }}
          onNavigate={navigateIssue}
        />
      )}
    </>
  );
}

const KIND_LABEL: Record<ReportMeta["report_type"], string> = {
  get day() { return tr("日报"); },
  get week() { return tr("周刊"); },
  get month() { return tr("月刊"); },
};

function shortMonth(date: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short" }).format(parseAnchor(date));
}

function archiveDate(type: string, date: string) {
  const title = rowTitle(type, date);
  if (type === "month") return title;
  const year = date.slice(0, 4);
  return isEnglish() ? title + ", " + year : tr("{0}年", year) + title;
}

function rowTitle(type: ReportMeta["report_type"], date: string): string {
  if (type === "week") return weekRangeLabel(date);
  if (type === "month") return monthLabel(date);
  return dateLabel(date);
}

/** 历史报告没有 AI 标题时，列表第二行给一个由数据得到的事实句。 */
function metaSubline(r: ReportMeta): string {
  const pct =
    r.foreground_ms > 0 ? Math.round((r.active_ms / r.foreground_ms) * 100) : 0;
  return tr("输入活跃占前台的 {0}%", pct);
}
