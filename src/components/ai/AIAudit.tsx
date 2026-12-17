import { tr, getLocale } from "../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import {
  Activity, ArrowUpRight, CheckCircle2, ChevronDown, CircleX, Download, Inbox, RefreshCw, Search, ShieldMinus, Trash2, X,
} from "lucide-react";
import { clearAiAudit, exportAiAudit, getAiAuditRequest, listAiAuditSummaries } from "../../ai/client";
import type { AuditRecord, FeatureDecl } from "../../ai/types";
import Pagination from "../shared/Pagination";
import Tooltip from "../shared/Tooltip";

const PAGE_SIZE = 10;
const filters = {
  all: { get label() { return tr("全部"); }, icon: Activity },
  success: { get label() { return tr("成功"); }, icon: CheckCircle2 },
  failed: { get label() { return tr("失败"); }, icon: CircleX },
  local: { get label() { return tr("未发送"); }, icon: ShieldMinus },
};
type Filter = keyof typeof filters;
const state = (r: AuditRecord) => !r.sent ? "local" : r.success ? "success" : "failed";
const reasons: Record<string, string> = {
  get ai_disabled() { return tr("AI 总开关已关闭"); },
  get feature_disabled() { return tr("该功能已关闭"); },
  get tier_insufficient() { return tr("当时的数据层级未允许此功能"); },
  get not_configured() { return tr("模型或密钥尚未配置"); },
  get code_map_unavailable() { return tr("无法创建应用代号"); },
  get network() { return tr("网络连接失败"); },
  get auth() { return tr("密钥验证失败"); },
  get rate_limit() { return tr("请求过于频繁"); },
  get insufficient_balance() { return tr("服务余额不足"); },
  get model_not_found() { return tr("找不到指定模型"); },
  get timeout() { return tr("请求超时"); },
  get other() { return tr("服务返回异常"); },
};

function dateTime(ms: number) {
  const d = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return tr("{0} 月 {1} 日  {2}:{3}", d.getMonth()+1, d.getDate(), pad(d.getHours()), pad(d.getMinutes()));
}

function formatRequest(raw: string | null) {
  if (!raw) return "";
  try { return JSON.stringify(JSON.parse(raw), null, 2); }
  catch { return raw; }
}

type OpenSettings = (to: "service" | "privacy") => void;

function AuditDetail({ row, open }: { row: AuditRecord; open: OpenSettings }) {
  const detail = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<string | null | undefined>(row.request_json ?? (row.sent ? undefined : null));
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (request !== undefined) return;
    let current = true;
    setFailed(false);
    getAiAuditRequest(row.id).then(raw => {
      if (current) setRequest(raw);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [row.id, request, retry]);
  useEffect(() => {
    if (request === undefined && !failed) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    detail.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
  }, [request, failed]);
  const error = row.error_kind;
  const target = error === "tier_insufficient" ? "privacy" :
    error && ["not_configured", "feature_disabled", "auth", "model_not_found"].includes(error) ? "service" : null;
  return (
    <div className="ai-detail" ref={detail}>
      {error && <div className="ai-cause">
        <span>{reasons[error] ?? (row.sent ? tr("请求失败") : tr("未发送"))} · {error}</span>
        {target && <button className="ai-text-link" onClick={() => open(target)}>
          {target === "privacy" ? tr("查看隐私边界") : tr("查看服务与功能")}<ArrowUpRight size={14} />
        </button>}
      </div>}
      {row.prompt_tokens != null && <p>{tr("输入")} {row.prompt_tokens} {tr("· 输出")} {row.completion_tokens ?? "—"} Token</p>}
      {failed ? <div className="ai-cause" role="alert">{tr("原文读取失败")}
        <button className="ai-text-link" onClick={() => setRetry(n => n + 1)}>{tr("重试")}</button>
      </div> : request === undefined ? <p role="status">{tr("正在读取请求原文…")}</p> :
        request ? <><b>{tr("请求原文")}</b><pre tabIndex={0}>{formatRequest(request)}</pre></> :
          !error && <p>{tr("没有请求原文")}</p>}
    </div>
  );
}

interface Props { features: FeatureDecl[]; active: boolean; revision: number; open: OpenSettings }

export default function AIAudit({ features, active, revision, open }: Props) {
  const [rows, setRows] = useState<AuditRecord[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const table = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState<"loading" | "error" | "ready">("loading");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!active) {
      setConfirm(false);
      setExpanded(undefined);
      return;
    }
    let current = true;
    setQuery("loading");
    listAiAuditSummaries().then(list => {
      if (!current) return;
      setRows(list);
      setQuery("ready");
    }).catch(() => { if (current) setQuery("error"); });
    return () => { current = false; };
  }, [active, revision, refresh]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);

  function changePage(next: number) {
    setExpanded(undefined);
    setPage(next);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    table.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
  }

  function updateFilter(next: Filter, value = search) {
    setFilter(next);
    setSearch(value);
    setExpanded(undefined);
    setPage(1);
  }

  async function exportAll() {
    setBusy(true);
    try {
      const path = await save({ defaultPath: "snoop-ai-audit.json", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (path) {
        const data = await exportAiAudit();
        await writeTextFile(path, JSON.stringify(data, null, 2));
        setMessage(tr("已导出全部 {0} 条记录", data.length));
      }
    } catch {
      setMessage(tr("导出失败，请重试"));
    } finally {
      setBusy(false);
    }
  }

  async function clearAll() {
    setBusy(true);
    try {
      const n = await clearAiAudit();
      setRows([]);
      updateFilter("all", "");
      setMessage(tr("已清除 {0} 条记录", n));
      setRefresh(v => v + 1);
    } catch {
      setMessage(tr("清空失败，请重试"));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  const labels = useMemo(() => {
    const names = new Map(features.map(f => [f.id, f.label]));
    names.set("ai.test-connection", tr("测试连接"));
    return names;
  }, [features]);
  const term = search.trim().toLowerCase();
  const { counts, filtered } = useMemo(() => {
    const counts = { all: 0, success: 0, failed: 0, local: 0 };
    const filtered = rows.filter(row => {
      if (term && ![labels.get(row.feature_id), row.feature_id, row.error_kind, reasons[row.error_kind ?? ""], row.tier]
        .some(value => value?.toLowerCase().includes(term))) return false;
      const status = state(row);
      counts.all++;
      counts[status]++;
      return filter === "all" || status === filter;
    });
    return { counts, filtered };
  }, [rows, labels, term, filter]);
  if (!active) return null;
  const activePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)));
  const offset = (activePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(offset, offset + PAGE_SIZE);
  const disabled = busy || query !== "ready" || !rows.length;

  return (
    <section className="ai-card ai-audit">
      <div className="ai-title">
        <h2>{tr("调用明细")}</h2>
        <span>{tr("保留 30 天，每页")} {PAGE_SIZE} {tr("条")}</span>
        <div className="ai-actions">
          <div className="ai-search">
            <Search size={15} />
            <input aria-label={tr("搜索功能、层级或错误")} value={search} placeholder={tr("搜索功能、层级或错误")}
              onChange={e => updateFilter(filter, e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") updateFilter(filter, ""); }} />
            {search && <button aria-label={tr("清除搜索")} onClick={() => updateFilter(filter, "")}><X size={14} /></button>}
          </div>
          <Tooltip content={tr("刷新记录")}><button aria-label={tr("刷新记录")} disabled={busy || query === "loading"}
            onClick={() => setRefresh(v => v + 1)}><RefreshCw size={15} className={query === "loading" ? "ai-spin" : ""} /></button></Tooltip>
          <Tooltip content={tr("导出全部记录，包含原始请求")}><button disabled={disabled} onClick={exportAll}>
            <Download size={14} />{tr("导出全部")}
          </button></Tooltip>
          <button disabled={disabled} className="ai-clear" onClick={() => setConfirm(true)}>
            <Trash2 size={14} />{tr("清空")}
          </button>
        </div>
      </div>
      {message && <div className="ai-feedback" role="status">{message}</div>}
      {confirm && <div className="ai-alert" role="alert">
        {tr("将永久删除全部调用记录，包括筛选之外的记录。")}
        <button disabled={disabled} onClick={clearAll}>{tr("确认清空")}</button>
        <button disabled={busy} onClick={() => setConfirm(false)}>{tr("取消")}</button>
      </div>}
      <div className="ai-counts" role="group" aria-label={tr("按调用结果筛选")}>
        {(Object.keys(filters) as Filter[]).map(key => {
          const { icon: Icon, label } = filters[key];
          return <button key={key} aria-pressed={filter === key} data-state={key}
            onClick={() => updateFilter(key)}>
            <Icon size={17} />{label}<b>{counts[key]}</b>
          </button>;
        })}
      </div>
      {query === "error" && <div className="ai-message" role="alert">{tr("读取失败")}
        <button onClick={() => setRefresh(v => v + 1)}>{tr("重试")}</button></div>}
      {query === "loading" && <div className="ai-message" role="status">{tr("正在读取记录…")}</div>}
      {query === "ready" && (!visible.length ?
        <div className="ai-empty">
          <Inbox size={32} /><b>{term ? tr("没有匹配的记录") : filter === "all" ? tr("暂无调用记录") : tr("没有“{0}”记录", filters[filter].label)}</b>
          {filter === "all" && !term ? tr("测试连接或使用 AI 功能后，可以在这里查看请求详情。") :
            <button className="ai-text-link" onClick={() => updateFilter("all", "")}>{tr("查看全部记录")}</button>}
        </div> :
        <>
          <div className="ai-columns" ref={table}><span>{tr("功能")}</span><span>{tr("状态")}</span><span>{tr("层级")}</span><span>{tr("调用时间")}</span>
            <span>Token</span><span>{tr("耗时")}</span></div>
          <div className="ai-results" key={filter + activePage}>{visible.map(r => {
            const selected = expanded === r.id;
            const status = state(r);
            const { icon: Icon, label } = filters[status];
            return (
              <div key={r.id} className="ai-entry">
                <button className="ai-columns" aria-expanded={selected} onClick={() => setExpanded(selected ? undefined : r.id)}>
                  <b>{labels.get(r.feature_id) ?? r.feature_id}</b>
                  <span data-state={status}><Icon size={14} />{label}</span>
                  <span>{r.tier}</span>
                  <span>{dateTime(r.created_at_ms)}</span>
                  <span>{r.total_tokens?.toLocaleString(getLocale()) ?? "—"}</span>
                  <span>{r.duration_ms != null ? `${r.duration_ms} ms` : "—"}</span>
                  <ChevronDown size={15} />
                </button>
                {selected && <AuditDetail row={r} open={open} />}
              </div>
            );
          })}</div>
          <Pagination label={tr("调用记录分页")} page={activePage} pageSize={PAGE_SIZE}
            total={filtered.length} onChange={changePage} />
        </>)}
    </section>
  );
}
