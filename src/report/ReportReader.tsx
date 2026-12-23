import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronUp, Copy, Download, ListFilter, Maximize2, PencilLine, RefreshCw, Sparkles, Check } from "lucide-react";
import { getAiConfig, getAiFeatures } from "../ai/client";
import { onAiEnabledChange } from "../ai/master";
import { useToast } from "../components/shared/Toast";
import { captureNodeAsPng } from "./export";
import { EXPORT_WIDTH } from "./format";
import sheetCss from "./sheet/sheet.css?inline";
import { fetchReportWebsites, subscribeBrowserDataChanged, type WebsiteReportSnapshot } from "../data/browserFusion";
import Modal, { ModalClose } from "../components/shared/Modal";
import Tooltip from "../components/shared/Tooltip";
import { tr } from "../i18n";
import type { ResolvedIconMap } from "./icons";
import ReportFacts from "./ReportFacts";
import ReportWebsites, { isPeriodicReportType, reportDateOf } from "./ReportWebsites";
import ReportSheet from "./sheet/ReportSheet";
import type { ReportKind, ReportView } from "./types";
import "./reader.css";

type Update = "interpret" | "regenerate";
interface ReaderProps {
  kind: ReportKind;
  reportKey: string;
  note: string;
  onNote: (note: string) => void;
  detail: ReportView | null;
  icons: ResolvedIconMap | null;
  failed: boolean;
  updating: Update | null;
  busy: boolean;
  overlayOpen: boolean;
  onClose: () => void;
  onNavigate: (direction: -1 | 1) => void;
  onRetry: () => void;
  onUpdate: (mode: Update) => void;
  onExport: () => void;
  onFullscreen: () => void;
}

// 只在总开关打开时展示 AI 入口。权限仍由后端统一校验，读报告本身不请求模型。
function useInterpretation(kind: ReportKind) {
  const [access, setAccess] = useState<"hidden" | "setup" | "ready">("hidden");
  useEffect(() => {
    let id = 0;
    async function check() {
      const current = ++id;
      const cfg = await getAiConfig().catch(() => null);
      if (current !== id) return;
      if (!cfg?.enabled) return setAccess("hidden");
      const features = await getAiFeatures().catch(() => []);
      if (current !== id) return;
      const feature = features.find(f => f.id === { day: "ai.daily-report", week: "ai.weekly-report", month: "ai.monthly-report" }[kind]);
      const ready = feature && cfg.has_key && cfg.model.trim() && (cfg.enabled_features[feature.id] ?? feature.default_enabled)
        && (cfg.tier === "T2" || cfg.tier === "T3");
      setAccess(ready ? "ready" : "setup");
    }
    void check();
    const off = onAiEnabledChange(check);
    return () => { id++; off(); };
  }, [kind]);
  return access;
}

export default function ReportReader({
  kind, detail, icons, failed, reportKey, note, onNote, updating, busy,
  overlayOpen, onClose, onNavigate, onRetry, onUpdate, onExport, onFullscreen,
}: ReaderProps) {
  const root = useRef<HTMLElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const [dialog, setDialog] = useState<Update | "facts" | null>(null);
  const [originalNote, setOriginalNote] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [motion] = useState(() => localStorage.getItem("page_transition_enabled") !== "false");
  const access = useInterpretation(kind);
  const ai = dialog === "interpret";
  const setup = ai && access !== "ready";
  const [chapter, setChapter] = useState("overview");
  const [websiteSnapshot, setWebsiteSnapshot] = useState<WebsiteReportSnapshot | null>(null);
  const hasWebsites = Boolean(websiteSnapshot && websiteSnapshot.attributedMs > 0);
  const toolbar = useRef<HTMLDivElement>(null);
  const behavior = motion && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant";

  useEffect(() => {
    if (!detail || !isPeriodicReportType(detail.report_type)) {
      setWebsiteSnapshot(null);
      return;
    }
    const reportType = detail.report_type;
    const reportDate = reportDateOf(detail);
    setWebsiteSnapshot((prev) =>
      prev && prev.reportDate === reportDate && prev.reportType === reportType ? prev : null
    );
    let alive = true;
    let requestId = 0;

    const load = () => {
      const id = ++requestId;
      void fetchReportWebsites(reportDate, reportType).then((snap) => {
        if (!alive || id !== requestId) return;
        setWebsiteSnapshot(snap && snap.attributedMs > 0 ? snap : null);
      });
    };

    load();
    const unsubscribe = subscribeBrowserDataChanged(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [detail]);

  function jumpTo(id: string) {
    const main = root.current?.closest(".app-main");
    const target = root.current?.querySelector(`[data-chapter="${id}"]`);
    if (!main || !target || !toolbar.current) return;
    const top = target.getBoundingClientRect().top - main.getBoundingClientRect().top - toolbar.current.offsetHeight;
    main.scrollBy({ top, behavior });
  }

  useLayoutEffect(() => {
    if (!detail || !preview.current) return;
    const frame = preview.current;
    const el = frame.querySelector<HTMLElement>(".rsheet")!;
    const main = frame.closest(".app-main");
    const fit = () => {
      const scale = Math.min(1, frame.clientWidth / EXPORT_WIDTH);
      el.style.setProperty("--preview-scale", String(scale));
      frame.style.height = `${Math.ceil(el.offsetHeight * scale)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    observer.observe(el);
    // 只在正文首次进入视口时画出分布和对比，导出不依赖动画完成。
    const reveal = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-drawn");
        reveal.unobserve(entry.target);
      }
    }, { root: main, threshold: .12 });
    el.querySelectorAll(".rs-categories, .rs-apps, .rs-compare").forEach(item => reveal.observe(item));
    return () => {
      observer.disconnect();
      reveal.disconnect();
    };
  }, [detail]);

  useLayoutEffect(() => {
    if (!detail || !root.current || !preview.current) return;
    const container = root.current;
    const frame = preview.current;
    const main = container.closest(".app-main");
    const track = () => {
      if (!main || !toolbar.current) return;
      const sections = Array.from(container.querySelectorAll<HTMLElement>("[data-chapter]"));
      const top = toolbar.current.getBoundingClientRect().bottom + 30;
      const visible = sections.filter(section => section.getBoundingClientRect().top <= top);
      const websitesEl = container.querySelector<HTMLElement>('[data-chapter="websites"]');
      const tail = websitesEl ?? frame;
      const end = tail.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom + 1;
      const lastChapter = websitesEl ? "websites" : "compare";
      setChapter(end ? lastChapter : visible[visible.length - 1]?.dataset.chapter ?? "overview");
    };
    track();
    main?.addEventListener("scroll", track, { passive: true });
    const observer = new ResizeObserver(track);
    observer.observe(frame);
    const websitesNode = container.querySelector<HTMLElement>('[data-chapter="websites"]');
    if (websitesNode) observer.observe(websitesNode);
    return () => {
      main?.removeEventListener("scroll", track);
      observer.disconnect();
    };
  }, [detail, hasWebsites]);

  // 退出全屏或保存预览时保留阅读位置。跨期后才定位到新一期标题。
  const opened = useRef<ReportView | null>(null);
  useLayoutEffect(() => {
    if (!root.current || overlayOpen || (!detail && !failed)) return;
    root.current.focus({ preventScroll: true });
    if (failed || opened.current !== detail) {
      opened.current = detail;
      root.current.scrollIntoView({ block: "start", behavior });
    }
  }, [detail, failed, overlayOpen, behavior]);

  function shortcut(event: React.KeyboardEvent) {
    if (dialog || overlayOpen || event.defaultPrevented || event.nativeEvent.isComposing || event.target instanceof HTMLInputElement) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (!event.repeat && !copying) onNavigate(event.key === "ArrowLeft" ? -1 : 1);
    } else return;
    event.preventDefault();
  }

  async function copyImage() {
    const el = preview.current?.querySelector<HTMLElement>(".rsheet");
    if (!el || copying) return;
    setCopying(true);
    try {
      // WKWebView 需要在原始点击内写入剪贴板，图片稍后再就绪。
      const png = async () => {
        const base64 = await captureNodeAsPng(el, EXPORT_WIDTH, el.offsetHeight, sheetCss);
        return new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: "image/png" });
      };
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
      toast.show({ message: tr("已复制到剪贴板") });
    } catch {
      toast.show({ message: tr("当前环境不支持复制图片，请改用「保存图片」") });
    } finally {
      setCopying(false);
    }
  }

  return (
    <section ref={root} className="report-reader" data-report-key={reportKey} data-motion={motion} tabIndex={-1} onKeyDown={shortcut}>
      <div className="reader-toolbar" ref={toolbar}>
        <button type="button" className="reader-back" onClick={onClose} aria-keyshortcuts="Escape"><ChevronUp size={16}/>{tr("收起")}</button>
        {detail && <>
          <nav aria-label={tr("报告目录")}>
            {[
              ["overview", tr("概览")],
              ["apps", tr("应用")],
              ["compare", tr("对比")],
              ...(hasWebsites ? [["websites", tr("网站")]] : []),
            ].map(([id, label]) => (
              <button type="button" key={id} aria-current={chapter === id ? "location" : undefined} onClick={() => jumpTo(id)}>{label}</button>
            ))}
          </nav>
          <div className="reader-tools">
            {access !== "hidden" && !!detail.data.active_ms && <button type="button" className="reader-ai" aria-busy={updating === "interpret"}
              disabled={busy || copying} onClick={() => setDialog("interpret")}>
              {updating === "interpret" ? <><RefreshCw size={15}/>{tr("解读中…")}</> : <><Sparkles size={15}/>{detail.ai_copy || detail.narrative_source === "ai" ? tr("重新解读") : tr("AI 解读")}</>}
            </button>}
            <Tooltip content={tr("全部数据")}><button type="button" className="reader-facts" onClick={() => setDialog("facts")} aria-label={tr("全部数据")}><ListFilter size={16}/><span>{tr("全部数据")}</span></button></Tooltip>
            <Tooltip content={tr("重新生成")}><button type="button" disabled={busy} onClick={() => setDialog("regenerate")} aria-busy={updating === "regenerate"} aria-label={tr("重新生成")}><RefreshCw size={15}/></button></Tooltip>
            <Tooltip content={tr("全屏")}><button type="button" onClick={onFullscreen} aria-label={tr("全屏")}><Maximize2 size={15}/></button></Tooltip>
          </div>
        </>}
      </div>
      {detail ? <>
        <div className="reader-paper" ref={preview}>
          <ReportSheet detail={detail} note={note} icons={icons} interactive/>
        </div>
        {websiteSnapshot && websiteSnapshot.attributedMs > 0 && (
          <ReportWebsites snapshot={websiteSnapshot} variant="reader" />
        )}
        <div className="reader-share">
          {originalNote != null ? <form onSubmit={e => { e.preventDefault(); setOriginalNote(null); }}>
            <input autoFocus maxLength={64} aria-label={tr("写一句话")} placeholder={tr("写一句话")} value={note}
              onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); onNote(originalNote); setOriginalNote(null); } }}
              onChange={e => onNote(e.target.value)}/>
            <button type="submit" aria-label={tr("完成")}><Check size={16}/></button>
          </form> : <button type="button" className="reader-note" onClick={() => setOriginalNote(note)}><PencilLine size={15}/>{note ? tr("编辑留言") : tr("写一句话")}</button>}
          <div className="reader-tools">
            <button type="button" className="reader-export" onClick={onExport}><Download size={16}/>{tr("保存图片")}</button>
            <button type="button" disabled={copying || !icons} className="reader-copy" onClick={copyImage}><Copy size={15}/>{tr("复制图片")}</button>
          </div>
        </div>
      </> : failed ? <div className="report-message" role="alert">{tr("无法读取这一期")}<button type="button" onClick={onRetry}>{tr("重试")}</button></div>
        : <div className="report-message" role="status">{tr("正在翻到这一期…")}</div>}
      {dialog === "facts" && detail && (
        <ReportFacts detail={detail} icons={icons} websites={websiteSnapshot} onClose={() => setDialog(null)}/>
      )}
      {(dialog === "regenerate" || ai) && <Modal className="reader-confirm" titleId="reader-confirm-title" onDismiss={() => setDialog(null)}>
        {dismiss => <>
          <header className="modal-head"><h2 className="modal-title" id="reader-confirm-title">{ai ? tr("AI 解读") : tr("重新生成")}</h2><ModalClose onClick={dismiss}/></header>
          <div className="reader-confirm-copy">
            {ai ? <>
              <p>{kind === "day" ? tr("让 AI 看看，活跃时长和切换应用的次数有没有一起变化。") : kind === "week" ? tr("让 AI 对照工作日和周末，找出这一周与平时不一样的地方。") : tr("让 AI 比较上下半月，看看时间从哪些活动转向了哪些活动。")}</p>
              <p>{setup ? tr("请先在 AI 页面配置服务，允许 T2 数据并启用这类报告。") : tr("将向已配置的模型发送本期统计和相关应用名。成功后只更新解读文字，原有统计不变。")}</p>
            </> : <p>{tr("这会按当前记录重算并覆盖本期报告和解读。如果清理过记录，旧数据将无法恢复。")}</p>}
          </div>
          <footer className="modal-actions">
            <button type="button" data-initial-focus className="modal-btn" onClick={dismiss}>{setup ? tr("关闭") : tr("取消")}</button>
            {!setup && <button type="button" className="modal-btn" data-action={ai ? "primary" : "danger"} disabled={busy}
              onClick={() => { setDialog(null); onUpdate(ai ? "interpret" : "regenerate"); }}>{ai ? tr("开始解读") : tr("重新生成")}</button>}
          </footer>
        </>}
      </Modal>}
    </section>
  );
}
