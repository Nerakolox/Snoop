import { tr } from "../../i18n";
import { memo, useMemo, type CSSProperties, type KeyboardEvent } from "react";
import { useSiteIcons, type BrowserWebsiteLane, type WebsiteTimelineBlock, type WebsiteTimelineGapBlock } from "../../data/browserFusion";
import type { TimeScale } from "../../hooks/useTimeScale";
import { formatDuration, formatDurationCompact } from "../../utils/format";
import SiteIcon from "../shared/SiteIcon";
import Tooltip from "../shared/Tooltip";
import { intervalText, type HoverTarget } from "./TimelineTooltip";

const MAX_DOMAIN_ROWS = 8;

type SubLaneBlock = {
  startedAt: number;
  endedAt: number;
  durationMs: number;
};

type SubLaneRow =
  | {
      key: string;
      kind: "domain";
      label: string;
      domain: string;
      durationMs: number;
      blocks: SubLaneBlock[];
      color: string;
    }
  | {
      key: string;
      kind: "other";
      label: string;
      otherCount: number;
      durationMs: number;
      blocks: SubLaneBlock[];
      color: string;
    }
  | {
      key: string;
      kind: "unattributed";
      label: string;
      durationMs: number;
      blocks: SubLaneBlock[];
    };

type WebsiteSubLanesProps = {
  websiteLane: BrowserWebsiteLane;
  browserName: string;
  bundleId: string;
  scale: TimeScale;
  dimmed?: boolean;
  selected?: boolean;
  onHover: (hovered: HoverTarget | null) => void;
};

// 避开暖色活跃强度区（15°–95°）与品牌紫区（265°–305°），用域名 FNV-1a 哈希稳定映射至安全 OKLCH 色相弧。
function domainHue(domain: string): number {
  let hash = 0x811c9dc5;
  const normalized = domain.trim().toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const offset = (hash >>> 0) % 191;
  return offset < 143 ? 115 + offset : 312 + (offset - 143);
}

function domainColor(domain: string): string {
  return `oklch(var(--site-l) var(--site-c) ${domainHue(domain)})`;
}

// 合并长尾域名的首尾相接区间，不跨越空隙，保持与原始归属总时长一致。
function mergeContiguousBlocks(blocks: ReadonlyArray<WebsiteTimelineBlock | WebsiteTimelineGapBlock>): SubLaneBlock[] {
  const sorted = blocks
    .filter((b) => b.endedAt > b.startedAt && b.durationMs > 0)
    .map((b) => ({ startedAt: b.startedAt, endedAt: b.endedAt, durationMs: b.durationMs }))
    .sort((a, b) => a.startedAt - b.startedAt || a.endedAt - b.endedAt);
  const merged: SubLaneBlock[] = [];
  for (const block of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && block.startedAt <= prev.endedAt) {
      prev.endedAt = Math.max(prev.endedAt, block.endedAt);
      prev.durationMs = prev.endedAt - prev.startedAt;
    } else {
      merged.push({ ...block });
    }
  }
  return merged;
}

function moveSubRowFocus(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  e.stopPropagation();
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
  const index = buttons.indexOf(e.target as HTMLButtonElement);
  const next = buttons[index + (e.key === "ArrowLeft" ? -1 : 1)];
  next?.focus({ preventScroll: true });
}

export default memo(function WebsiteSubLanes({
  websiteLane,
  browserName,
  bundleId,
  scale,
  dimmed,
  selected,
  onHover,
}: WebsiteSubLanesProps) {
  const rows = useMemo<SubLaneRow[]>(() => {
    const sortedDomains = [...websiteLane.domains]
      .filter((d) => d.durationMs > 0 && d.blocks.length > 0)
      .sort((a, b) => b.durationMs - a.durationMs || a.domain.localeCompare(b.domain));

    const result: SubLaneRow[] = sortedDomains.slice(0, MAX_DOMAIN_ROWS).map((item) => ({
      key: `domain:${item.domain}`,
      kind: "domain",
      label: item.domain,
      domain: item.domain,
      durationMs: item.durationMs,
      blocks: item.blocks
        .filter((b) => b.endedAt > b.startedAt && b.durationMs > 0)
        .map((b) => ({ startedAt: b.startedAt, endedAt: b.endedAt, durationMs: b.durationMs })),
      color: domainColor(item.domain),
    }));

    const rest = sortedDomains.slice(MAX_DOMAIN_ROWS);
    if (rest.length > 0) {
      const mergedBlocks = mergeContiguousBlocks(rest.flatMap((d) => d.blocks));
      const durationMs = rest.reduce((sum, d) => sum + d.durationMs, 0);
      if (mergedBlocks.length > 0 && durationMs > 0) {
        result.push({
          key: "other",
          kind: "other",
          label: tr("其他网站"),
          otherCount: rest.length,
          durationMs,
          blocks: mergedBlocks,
          color: "var(--neutral-3)",
        });
      }
    }

    if (websiteLane.unattributedMs > 0 && websiteLane.unattributedBlocks.length > 0) {
      const blocks = websiteLane.unattributedBlocks
        .filter((b) => b.endedAt > b.startedAt && b.durationMs > 0)
        .map((b) => ({ startedAt: b.startedAt, endedAt: b.endedAt, durationMs: b.durationMs }));
      if (blocks.length > 0) {
        result.push({
          key: "unattributed",
          kind: "unattributed",
          label: tr("无网站记录"),
          durationMs: websiteLane.unattributedMs,
          blocks,
        });
      }
    }

    return result;
  }, [websiteLane]);

  const domainNames = useMemo(
    () => rows
      .filter((row): row is Extract<SubLaneRow, { kind: "domain" }> => row.kind === "domain")
      .map((row) => row.domain),
    [rows]
  );
  const icons = useSiteIcons(domainNames);

  if (!rows.length) return null;

  return (
    <div
      className="swimlane-sublanes"
      role="group"
      aria-label={tr("{0} 的网站明细", browserName)}
      data-dim={dimmed || undefined}
      data-parent-selected={selected || undefined}
    >
      {rows.map((row, rowIndex) => {
        const visibleBlocks = row.blocks.filter((b) => scale.isVisible(b.startedAt, b.endedAt));
        const isUnattributed = row.kind === "unattributed";
        const isMuted = row.kind !== "domain";
        const labelTooltip =
          row.kind === "other"
            ? `${row.label} · ${tr("已合并其余 {0} 个网站", row.otherCount)} · ${formatDuration(row.durationMs)}`
            : `${row.label} · ${formatDuration(row.durationMs)}`;

        function preview(target: HTMLButtonElement, block: SubLaneBlock) {
          const rect = target.getBoundingClientRect();
          const track = target.parentElement!.getBoundingClientRect();
          onHover({
            app: browserName,
            bundleId,
            startMs: block.startedAt,
            endMs: block.endedAt,
            foregroundMs: block.durationMs,
            avgIntensity: 0,
            peakLevel: 0,
            exact: true,
            anchorX: (Math.max(rect.left, track.left) + Math.min(rect.right, track.right)) / 2,
            anchorY: rect.top,
            website: {
              domain: row.kind === "domain" ? row.domain : row.label,
              browserName,
              unattributed: isUnattributed || undefined,
              otherCount: row.kind === "other" ? row.otherCount : undefined,
              color: row.kind !== "unattributed" ? row.color : undefined,
            },
          });
        }

        return (
          <div
            key={row.key}
            className={`swimlane-subrow${isMuted ? " swimlane-subrow--muted" : ""}`}
            style={{ "--sub-delay": `${Math.min(rowIndex, 8) * 18}ms` } as CSSProperties}
            onKeyDown={moveSubRowFocus}
          >
            <Tooltip content={labelTooltip} delay={550}>
              <div className="swimlane-label swimlane-subrow-label">
                {row.kind === "domain" ? (
                  <SiteIcon
                    domain={row.domain}
                    size={15}
                    src={icons[row.domain.trim()] ?? null}
                    className="swimlane-subrow-icon"
                  />
                ) : (
                  <span aria-hidden className="swimlane-subrow-marker">
                    <span
                      className={`swimlane-subrow-dot${isUnattributed ? " swimlane-subrow-dot--unattributed" : ""}`}
                      style={row.kind !== "unattributed" ? { backgroundColor: row.color } : undefined}
                    />
                  </span>
                )}
                <span className="swimlane-subrow-name">{row.label}</span>
                {row.kind === "other" && (
                  <span className="swimlane-subrow-count">{row.otherCount}</span>
                )}
                <span className="swimlane-subrow-duration">{formatDurationCompact(row.durationMs)}</span>
              </div>
            </Tooltip>
            <div className="swimlane-track swimlane-subrow-track">
              {visibleBlocks.map((block, blockIndex) => {
                const style: CSSProperties = {
                  ...scale.blockStyle(block.startedAt, block.endedAt),
                  ...(row.kind !== "unattributed" ? { backgroundColor: row.color } : {}),
                };
                return (
                  <button
                    key={`${block.startedAt}-${block.endedAt}`}
                    type="button"
                    tabIndex={blockIndex === 0 ? 0 : -1}
                    className={`swimlane-site-block${isUnattributed ? " swimlane-site-block--unattributed" : ""}`}
                    data-start={block.startedAt}
                    data-end={block.endedAt}
                    style={style}
                    aria-label={tr(
                      "{0}，{1}，{2}",
                      row.label,
                      intervalText(block.startedAt, block.endedAt),
                      formatDuration(block.durationMs),
                    )}
                    onMouseEnter={(e) => preview(e.currentTarget, block)}
                    onMouseLeave={() => onHover(null)}
                    onFocus={(e) => {
                      if (e.currentTarget.matches(":focus-visible")) preview(e.currentTarget, block);
                    }}
                    onBlur={() => onHover(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      preview(e.currentTarget, block);
                    }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
});
