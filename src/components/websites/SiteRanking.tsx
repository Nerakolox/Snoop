import { tr } from "../../i18n";
import { memo, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { formatDurationCompact, formatSharePct } from "../../utils/format";
import DeltaBadge from "../DeltaBadge";
import SiteIcon from "../shared/SiteIcon";
import Tooltip from "../shared/Tooltip";
import type { Prior, Site } from "./model";
import "../overview/OverviewBreakdown.css";

const PAGE = 6;

interface Props {
  sites: Site[];
  totalMs: number;
  selected: string | null;
  prior: Prior | null;
  /** 对比还在读取，先占住那一列 */
  pending: boolean;
  threshold: number;
  icons: Record<string, string>;
  colorOf: (domain: string) => string;
  onPreview: (domain: string | null) => void;
  onSelect: (domain: string) => void;
}

export default memo(function SiteRanking({
  sites, totalMs, selected, prior, pending, threshold, icons, colorOf, onPreview, onSelect,
}: Props) {
  const [turned, setTurned] = useState(0);
  const [search, setSearch] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const query = search?.trim().toLowerCase() ?? "";
  const matches = query ? sites.filter((site) => site.domain.toLowerCase().includes(query)) : sites;
  const pages = Math.max(1, Math.ceil(matches.length / PAGE));
  const page = Math.min(turned, pages - 1);
  const longest = sites[0]?.totalMs ?? 1;

  // 从时间线、概览或猫咪那里选中的网站可能不在第一页
  const place = selected === null ? -1 : sites.findIndex((site) => site.domain === selected);
  const home = place < 0 ? 0 : Math.floor(place / PAGE);
  useEffect(() => { if (place >= 0 && !query) setTurned(home); }, [selected]);

  function closeSearch() {
    setSearch(null);
    setTurned(home);
    searchButton.current?.focus();
  }

  return (
    <section className="ov-panel ov-apps ws-ranking" aria-label={tr("网站排行")}>
      <div className="ov-breakdown-head">
        <h2>{tr("网站排行")}</h2>
        {search === null ? <span>{tr("{0} 个网站", sites.length)}</span> : (
          <div className="ws-search">
            <input type="search" autoFocus value={search} placeholder={tr("搜索域名…")} aria-label={tr("搜索域名…")}
              onChange={(e) => { setSearch(e.target.value); setTurned(0); }}
              onBlur={() => { if (!query) setSearch(null); }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
                else if (e.key === "Enter" && query && matches.length) onSelect(matches[0].domain);
              }} />
            <button type="button" aria-label={tr("清除搜索")} onPointerDown={(e) => e.preventDefault()} onClick={closeSearch}>
              <X size={13} aria-hidden />
            </button>
          </div>
        )}
        <div className="ws-ranking__tools">
          {search === null && sites.length > PAGE && (
            <Tooltip content={tr("搜索域名…")}>
              <button ref={searchButton} type="button" aria-label={tr("搜索域名…")} onClick={() => setSearch("")}>
                <Search size={14} aria-hidden />
              </button>
            </Tooltip>
          )}
          {pages > 1 && (
            <div className="ws-pager">
              <button type="button" aria-label={tr("上一页")} disabled={page === 0} onClick={() => setTurned(page - 1)}>
                <ChevronLeft size={15} aria-hidden />
              </button>
              <span>{page + 1} / {pages}</span>
              <button type="button" aria-label={tr("下一页")} disabled={page === pages - 1} onClick={() => setTurned(page + 1)}>
                <ChevronRight size={15} aria-hidden />
              </button>
            </div>
          )}
          {prior && <span className="ws-ranking__versus">{tr("较{0}", prior.label)}</span>}
        </div>
      </div>

      {!matches.length && (
        <p className="ov-breakdown-empty">{query ? tr("没有匹配「{0}」的网站", search!.trim()) : tr("该时段暂无网站记录")}</p>
      )}
      <div className="ov-apps__list" data-paged={pages > 1 || undefined} onPointerLeave={() => onPreview(null)}>
        {matches.slice(page * PAGE, (page + 1) * PAGE).map((site, i) => {
          const { domain, totalMs: ms } = site;
          const chosen = domain === selected;
          return (
            <div key={domain}
              className={`ov-apps__row${selected !== null && !chosen ? " is-dim" : ""}${chosen ? " is-selected" : ""}`}
              onPointerEnter={() => onPreview(domain)} onFocus={() => onPreview(domain)} onBlur={() => onPreview(null)}>
              <button type="button" className="ov-apps__main" aria-pressed={chosen} onClick={() => onSelect(domain)}>
                <Tooltip content={domain}>
                  <span className="ov-apps__identity">
                    <SiteIcon domain={domain} size={21} src={icons[domain] ?? null} />
                    <span className="ov-apps__name">{domain}</span>
                  </span>
                </Tooltip>
                <Tooltip content={tr("占网站时长 {0}", formatSharePct(ms / totalMs * 100))}>
                  <span className="ov-apps__track">
                    <span style={{ transform: `scaleX(${Math.max(.02, ms / longest)})`, background: colorOf(domain), animationDelay: `${i * 45}ms` }} />
                  </span>
                </Tooltip>
                <span className="ov-apps__time">{formatDurationCompact(ms)}</span>
                {pending && <span className="ov-apps__pending">…</span>}
                {prior && <DeltaBadge vsLabel="" baseThreshold={threshold}
                  current={Math.round(ms / 60_000)} previous={Math.round((prior.sites.get(domain) ?? 0) / 60_000)} />}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
});
