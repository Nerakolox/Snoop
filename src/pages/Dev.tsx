import { tr, getLocale } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Braces, ChevronRight, Database, Keyboard, ListOrdered,
  RefreshCw, Search, X,
} from "lucide-react";
import {
  fetchAllAppRanking, fetchAllBuckets, fetchKeyDetailsOfBucket, fetchTodayKeyTotal,
  formatAnchor, type RawAppRank, type RawBucket, type RawKeyDetail,
} from "../data";
import AppIcon from "../components/AppIcon";
import PageShell from "../components/PageShell";
import Pagination from "../components/shared/Pagination";
import Tooltip from "../components/shared/Tooltip";
import AnalyticsCheck from "./dev/AnalyticsCheck";
import DevSwitch from "./dev/DevSwitch";
import "../styles/dev.css";

const VIEWS = [
  { value: "buckets", get label() { return tr("活动桶"); }, icon: Database },
  { value: "ranking", get label() { return tr("应用排行"); }, icon: ListOrdered },
  { value: "analytics", get label() { return tr("分析验证"); }, icon: Braces },
] as const;
type View = typeof VIEWS[number]["value"];
const PAGE_SIZE = 25;
const clock = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hourCycle: "h23" });

async function readData() {
  const [buckets, todayKeys, ranking] = await Promise.all([
    fetchAllBuckets(), fetchTodayKeyTotal(), fetchAllAppRanking(),
  ]);
  return { buckets, todayKeys, ranking: ranking.map((r, i) => ({ ...r, rank: i + 1 })), time: Date.now() };
}
type Snapshot = Awaited<ReturnType<typeof readData>>;

function AppName({ app }: { app: RawBucket | RawAppRank }) {
  const name = app.app_name || app.app_bundle_id || "—";
  return (
    <Tooltip content={app.app_bundle_id && name !== app.app_bundle_id
      ? <>{name}<br />{app.app_bundle_id}</> : name}>
      <span className="dev-app">
        <AppIcon bundleId={app.app_bundle_id} appName={name} size={18} neutralFallback />
        <span>{name}</span>
      </span>
    </Tooltip>
  );
}

function BucketDetails({ bucket: b }: { bucket: RawBucket }) {
  const [keys, setKeys] = useState<RawKeyDetail[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const row = useRef<HTMLTableRowElement>(null);

  useLayoutEffect(() => {
    row.current?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    let active = true;
    fetchKeyDetailsOfBucket(b.id).then(rows => {
      if (active) setKeys(rows);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [b.id, attempt]);

  return (
    <tr className="dev-details" ref={row}>
      <td colSpan={8}>
        <div className="dev-reveal">
          <div className="dev-meta">
            <code>#{b.id}</code><code>{b.app_bundle_id}</code>
            <span>{tr("时长")} {b.duration_ms} ms</span>
            <span>{tr("后退 / 前进")} {b.mouse_back} / {b.mouse_forward}</span>
            <span>{tr("长按")} {b.long_press_count ?? 0} {tr("次 ·")} {b.long_press_duration_ms ?? 0} ms</span>
          </div>
          <div className="dev-keys">
            {error ? (
              <span role="alert">{tr("按键明细加载失败")}
                <button className="dev-link" onClick={() => { setError(false); setAttempt(n => n + 1); }}>{tr("重试")}</button>
              </span>
            ) : !keys ? <span role="status">{tr("正在读取按键…")}</span>
              : !keys.length ? tr("无按键明细")
              : keys.map(k => <span key={k.key_code}><kbd>{k.key_code}</kbd> × {k.count}</span>)}
          </div>
        </div>
      </td>
    </tr>
  );
}

function BucketRow({ bucket: b }: { bucket: RawBucket }) {
  const [open, setOpen] = useState(false);
  const date = new Date(b.bucket_start);
  return (
    <>
      <tr className="dev-bucket" data-open={open} onClick={() => setOpen(!open)}>
        <td>
          <button type="button" aria-expanded={open} className="dev-time">
            <ChevronRight size={14} aria-hidden />
            <span>{formatAnchor(date)}</span> {clock.format(date)}
          </button>
        </td>
        <td><AppName app={b} /></td>
        <td>{b.key_total}</td><td>{b.mouse_left}</td><td>{b.mouse_right}</td>
        <td>{b.mouse_middle}</td><td>{b.mouse_move_dist}</td><td>{b.scroll_dist}</td>
      </tr>
      {open && <BucketDetails bucket={b} />}
    </>
  );
}

const tableHeaders = () => ({
  buckets: [
    [tr("开始时间 ↓"), "bucket_start"], [tr("应用"), "app_name"], [tr("按键"), "key_total"],
    [tr("左键"), "mouse_left"], [tr("右键"), "mouse_right"], [tr("中键"), "mouse_middle"],
    [tr("移动 (px)"), "mouse_move_dist"], [tr("滚动"), "scroll_dist"],
  ],
  ranking: [
    [tr("排名"), tr("按活动桶数量降序")], [tr("应用"), "app_name"], [tr("应用标识"), "app_bundle_id"],
    [tr("桶数 ↓"), "bucket_count"], [tr("前台时长 (s)"), "total_sec"],
  ],
});

function DataTable({ view, data, query, onClear }: {
  view: "buckets" | "ranking";
  data: Snapshot;
  query: string;
  onClear: () => void;
}) {
  const [page, setPage] = useState(1);
  const offset = (page - 1) * PAGE_SIZE;
  const rows = data[view].filter(r => !query || r.app_name.toLowerCase().includes(query)
    || r.app_bundle_id.toLowerCase().includes(query));
  if (!rows.length) return (
    <div className="dev-empty" role="status">
      {query ? <Search size={26} /> : <Database size={26} />}
      {query ? <>{tr("没有匹配的应用")}<button className="dev-link" onClick={onClear}>{tr("清除搜索")}</button></>
        : tr("暂无记录，采集到活动后可刷新查看")}
    </div>
  );

  return (
    <>
      <div key={page} className="dev-scroll scroll-area dev-reveal">
        <table className={`dev-table dev-${view}`} aria-label={view === "buckets" ? tr("活动桶") : tr("应用排行")}>
          <thead><tr>{tableHeaders()[view].map(([label, field]) => (
            <th scope="col" key={field}><Tooltip content={field}><span>{label}</span></Tooltip></th>
          ))}</tr></thead>
          <tbody>
            {rows.slice(offset, offset + PAGE_SIZE).map(row => "bucket_start" in row
              ? <BucketRow key={row.id} bucket={row} />
              : (
                <tr key={row.app_bundle_id}>
                  <td>{row.rank}</td><td><AppName app={row} /></td>
                  <td><code>{row.app_bundle_id}</code></td>
                  <td>{row.bucket_count}</td><td>{row.total_sec}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <Pagination label={tr("数据分页")} page={page} pageSize={PAGE_SIZE} total={rows.length} onChange={setPage} />
    </>
  );
}

export default function Dev() {
  const [view, setView] = useState<View>("buckets");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const request = useRef(0);

  async function refresh() {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const snapshot = await readData();
      if (id === request.current) setData(snapshot);
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    return () => { ++request.current; };
  }, []);

  function clear() {
    setQuery("");
    search.current?.focus();
  }

  const term = query.trim().toLowerCase();
  return (
    <PageShell className="dev-page" fill stickyHeader header={
      <div className="dev-header">
        <h1>{tr("原始数据")}</h1>
        <span className="dev-muted"><Keyboard size={16} />{tr("今日按键")} <b>{data?.todayKeys.toLocaleString(getLocale()) ?? "—"}</b></span>
        {view !== "analytics" && <div className="dev-actions">
          {data && <span className="dev-muted">{clock.format(data.time)} {tr("更新")}</span>}
          <button className="dev-btn" onClick={refresh} disabled={loading}>
            <RefreshCw size={14} className={loading ? "dev-spin" : ""} />{tr("刷新")}
          </button>
        </div>}
      </div>
    }>
      <section className="dev-panel dev-fill">
        <div className="dev-toolbar">
          <DevSwitch label={tr("数据视图")} options={VIEWS} value={view} onChange={setView} />
          {view !== "analytics" && data && <span className="dev-muted dev-scope">
            {view === "buckets" ? tr("最近 {0} 条", data.buckets.length.toLocaleString(getLocale())) : tr("全部 {0} 个应用", data.ranking.length)}
          </span>}
          {view !== "analytics" && (
            <div className="dev-search">
              <Search size={15} />
              <input ref={search} value={query} placeholder={tr("搜索应用名或标识")} aria-label={tr("搜索应用名或标识")}
                onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Escape") clear(); }} />
              {query && <button aria-label={tr("清除搜索")} onClick={clear}><X size={14} /></button>}
            </div>
          )}
        </div>
        {view !== "analytics" && <>
          {error && <div role="alert" className="dev-error">{tr("读取失败，")}{error}
            <button className="dev-link" onClick={refresh}>{tr("重试")}</button>
          </div>}
          {data ? <DataTable key={`${view}-${term}-${data.time}`} view={view} data={data} query={term} onClear={clear} />
            : loading && <div className="dev-skeleton" role="status" aria-label={tr("正在读取数据")} />}
        </>}
        <AnalyticsCheck hidden={view !== "analytics"} />
      </section>
    </PageShell>
  );
}
