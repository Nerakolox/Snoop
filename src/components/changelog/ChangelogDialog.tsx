import { tr } from "../../i18n";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowRight, ArrowUpRight, Check, CirclePlus, CloudOff, ListFilter, NotebookText, RefreshCw, Search,
  SearchX, SlidersHorizontal, Sparkles, TriangleAlert, Wrench, X,
} from "lucide-react";
import { loadChangelog, useChangelog, type ChangelogSnapshot } from "../../changelog/source";
import { compareVersions } from "../../changelog/version";
import type { ChangeKind, Release } from "../../changelog/types";
import type { ReleaseHighlight } from "../onboarding/FeatureGuideProvider";
import Modal, { ModalClose } from "../shared/Modal";
import ReleaseArt from "../shared/ReleaseArt";

const KINDS = {
  feat: { get label() { return tr("新增"); }, icon: CirclePlus },
  improve: { get label() { return tr("改进"); }, icon: SlidersHorizontal },
  breaking: { get label() { return tr("不兼容"); }, icon: TriangleAlert },
  fix: { get label() { return tr("修复"); }, icon: Wrench },
  other: { get label() { return tr("其他"); }, icon: NotebookText },
};
const ORDER = Object.keys(KINDS) as ChangeKind[];

function formatDate(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? tr("{0} 年 {1} 月 {2} 日", match[1], Number(match[2]), Number(match[3])) : iso;
}

/** 版本号、日期或主题命中时保留整版。正文命中时只列相关改动。 */
function searchRelease(release: Release, query: string) {
  const { version, date, tagline, notes } = release;
  if (!query || [`v${version}`, date, tagline].some(s => s?.toLowerCase().includes(query))) return release;
  const matches = notes.filter(n => [n.text, n.detail, KINDS[n.kind].label].some(s => s?.toLowerCase().includes(query)));
  return matches.length ? { ...release, notes: matches } : null;
}

function highlight(text: string, query: string) {
  if (!query) return text;
  const lower = text.toLowerCase();
  const parts = [];
  let start = 0;
  for (let i = lower.indexOf(query); i >= 0; i = lower.indexOf(query, start)) {
    parts.push(text.slice(start, i), <mark key={i}>{text.slice(i, i + query.length)}</mark>);
    start = i + query.length;
  }
  return <>{parts}{text.slice(start)}</>;
}

function VersionList({ releases, selected, appVersion, onSelect }: {
  releases: Release[];
  selected: string;
  appVersion: string;
  onSelect: (version: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const index = releases.findIndex(r => r.version === selected);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, index]);

  return (
    <div className="changelog-versions scroll-area" role="tablist" aria-label={tr("版本")} aria-orientation="vertical"
      ref={list} onKeyDown={event => {
        const last = releases.length - 1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? last :
          event.key === "ArrowUp" ? Math.max(0, index - 1) : event.key === "ArrowDown" ? Math.min(last, index + 1) : -1;
        if (next < 0) return;
        event.preventDefault();
        onSelect(releases[next].version);
        list.current?.querySelectorAll("button")[next].focus();
      }}>
      <div className="changelog-track">
        <i aria-hidden style={{ transform: `translateY(${index * 100}%)` }} />
        {releases.map(({ version, date }) => (
          <button type="button" role="tab" key={version} aria-selected={selected === version}
            aria-controls="changelog-release" tabIndex={selected === version ? 0 : -1}
            onClick={() => onSelect(version)}>
            <span>v{version}</span>
            {appVersion && compareVersions(appVersion, version) === 0 && <small>{tr("当前")}</small>}
            <time dateTime={date}>{date}</time>
          </button>
        ))}
      </div>
    </div>
  );
}

function ReleaseNotes({ release, query, single, compact, kind, onFilter, children }: {
  release: Release;
  query: string;
  single: boolean;
  compact: boolean;
  kind: ChangeKind | null;
  onFilter: (kind: ChangeKind | null) => void;
  children?: ReactNode;
}) {
  const [linkError, setLinkError] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const groups = ORDER.map(key => ({ key, notes: release.notes.filter(n => n.kind === key) }))
    .filter(group => group.notes.length);
  const active = groups.find(g => g.key === kind);
  const notes = active?.notes ?? groups.flatMap(g => g.notes);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    setLinkError(false);
  }, [release.version, kind, query]);

  return (
    <section className="changelog-reader" id="changelog-release" role={single ? "region" : "tabpanel"}
      aria-label={`Snoop ${release.version}`}>
      <div className="changelog-intro">
        <div key={release.version}>
          {single && <div className="changelog-edition">
            <h2 id="changelog-title">{tr("本次更新")}</h2><time dateTime={release.date}>{formatDate(release.date)}</time>
          </div>}
          <h3>Snoop {highlight(release.version, query)}</h3>
          {release.tagline && <p>{highlight(release.tagline, query)}</p>}
        </div>
        <ReleaseArt book />
      </div>
      <div role="group" aria-label={tr("筛选改动")} className="changelog-filters scroll-area">
        <button type="button" aria-pressed={!active} onClick={() => onFilter(null)}>
          {tr("全部")} <span>{release.notes.length}</span>
        </button>
        {groups.map(g => (
          <button type="button" key={g.key} aria-pressed={active?.key === g.key} onClick={() => onFilter(g.key)}>
            {KINDS[g.key].label} <span>{g.notes.length}</span>
          </button>
        ))}
      </div>
      <div className="changelog-body modal-scroll scroll-area" ref={body} tabIndex={0} aria-label={tr("改动详情")}>
        {(!active || active.key === "feat") && children}
        <ul className="changelog-notes" key={release.version + (active?.key ?? "all")}>
          {notes.map(({ kind, text, detail }, i) => {
            const { icon: Icon, label } = KINDS[kind];
            return (
              <li key={i}>
                <span className="changelog-symbol" title={label}><Icon size={16} aria-label={label} /></span>
                <div>
                  <strong>{highlight(text, query)}</strong>
                  {detail && (!compact || query) && <p>{highlight(detail, query)}</p>}
                </div>
              </li>
            );
          })}
        </ul>
        {!!release.links?.length && <div className="changelog-links">
          {release.links.map(link => (
            <button type="button" key={link.url} onClick={async () => {
              setLinkError(false);
              try { await openUrl(link.url); } catch { setLinkError(true); }
            }}>
              {link.label}<ArrowUpRight size={14} />
            </button>
          ))}
          {linkError && <span role="alert">{tr("链接打开失败，请重试。")}</span>}
        </div>}
      </div>
    </section>
  );
}

function SourceStatus({ snapshot }: { snapshot: ChangelogSnapshot }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { data, source } = snapshot;
  async function retry() {
    setBusy(true);
    const next = await loadChangelog(true);
    setFailed(next.source !== "remote");
    setBusy(false);
  }
  return (
    <div className="changelog-source" role="status">
      {source === "remote" ? <>
        <Check size={15} />{data.updated_at ? tr("更新于 {0}", formatDate(data.updated_at)) : tr("已同步")}
      </> : <>
        <CloudOff size={15} />
        {failed && !busy ? tr("同步失败，已保留本地内容") : source === "cache" ? tr("正在显示上次同步的内容") : tr("正在显示随应用附带的日志")}
        <button type="button" onClick={retry} disabled={busy}>
          <RefreshCw size={13} className={busy ? "modal-spin" : ""} />{busy ? tr("同步中…") : tr("重试")}
        </button>
      </>}
    </div>
  );
}

export default function ChangelogDialog({ appVersion, onlyVersion = null, releaseHighlight, onClose }: {
  appVersion: string;
  onlyVersion?: string | null;
  releaseHighlight: ReleaseHighlight | null;
  onClose: () => void;
}) {
  const snapshot = useChangelog();
  const afterClose = useRef<(() => void) | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<ChangeKind | null>(null);
  const [compact, setCompact] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const entries = useMemo(() => {
    const all = snapshot?.data.releases ?? [];
    if (onlyVersion) return all.filter(r => compareVersions(r.version, onlyVersion) === 0);
    return all.map(r => searchRelease(r, query)).filter(r => r !== null);
  }, [onlyVersion, snapshot, query]);
  const release = entries.find(r => r.version === selected) ?? entries[0];

  function clearSearch() {
    setSearch("");
    setKind(null);
    input.current?.focus();
  }

  function dismiss() {
    onClose();
    // 等弹窗退场后再切换页面，避免动画中途移除入口和焦点。
    afterClose.current?.();
  }

  return (
    <Modal className={`changelog-dialog${onlyVersion ? " is-single" : ""}`}
      titleId="changelog-title" onDismiss={dismiss} onKeyDown={e => {
        if (!onlyVersion && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          input.current?.select();
        } else if (e.key === "Escape" && search) {
          e.preventDefault();
          clearSearch();
        }
      }}>
      {close => <>
        {onlyVersion && release ? <ModalClose onClick={close} /> : (
          <header className="modal-head">
            <h2 id="changelog-title" className="modal-title">{onlyVersion ? tr("本次更新") : tr("更新日志")}</h2>
            {!onlyVersion && <>
              <span role="status">{query ? tr("匹配 {0} 个版本", entries.length) : tr("共 {0} 个版本", entries.length)}</span>
              <div className="changelog-search">
                <Search size={15} />
                <input value={search} ref={input} aria-label={tr("搜索版本或更新内容")} placeholder={tr("搜索版本或更新内容")}
                  onChange={e => { setSearch(e.target.value); setKind(null); }} />
                {search && <button type="button" aria-label={tr("清空搜索")} onClick={clearSearch}><X size={14} /></button>}
              </div>
            </>}
            <ModalClose onClick={close} />
          </header>
        )}
        <div className="changelog-content">
          {release ? <>
            {!onlyVersion && <VersionList releases={entries} selected={release.version}
              appVersion={appVersion} onSelect={version => { setSelected(version); setKind(null); }} />}
            <ReleaseNotes release={release} query={query} single={!!onlyVersion} compact={compact}
              kind={kind} onFilter={setKind}>
              {onlyVersion && releaseHighlight && (
                <aside className="changelog-feature" aria-labelledby="changelog-feature-title">
                  <div>
                    <h4 id="changelog-feature-title"><Sparkles size={16} aria-hidden />{releaseHighlight.title}</h4>
                    <p id="changelog-feature-copy">{releaseHighlight.body}</p>
                  </div>
                  <button type="button" aria-describedby="changelog-feature-copy" onClick={() => {
                    afterClose.current = releaseHighlight.onAction;
                    close();
                  }}>
                    {releaseHighlight.action}<ArrowRight size={15} aria-hidden />
                  </button>
                </aside>
              )}
            </ReleaseNotes>
          </> : (
            <div className="changelog-empty">
              <SearchX size={28} />
              <strong>{query ? tr("没有匹配的更新记录") : tr("暂无更新记录")}</strong>
              {query && <button type="button" className="modal-btn" onClick={clearSearch}>{tr("查看全部版本")}</button>}
            </div>
          )}
        </div>
        <footer className="changelog-foot">
          {snapshot && <SourceStatus snapshot={snapshot} />}
          {onlyVersion ? <button type="button" className="modal-btn" data-action="primary" onClick={close}>{tr("知道了")}</button>
            : !query && release && <button type="button" className="changelog-compact"
              aria-pressed={compact} onClick={() => setCompact(!compact)}>
              <ListFilter size={15} />{tr("仅看标题")}
            </button>}
        </footer>
      </>}
    </Modal>
  );
}
