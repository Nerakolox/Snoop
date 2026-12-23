import { memo, useState, type CSSProperties } from "react";
import { Globe } from "lucide-react";
import { useSiteIcons } from "../../data/browserFusion";

export interface SiteIconProps {
  domain: string;
  size?: number;
  className?: string;
  /** 可由父列表批量通过 `useSiteIcons` 预取后传入，避免重复订阅。 */
  src?: string | null;
}

function domainHue(domain: string): number {
  let hash = 2166136261;
  for (let i = 0; i < domain.length; i += 1) {
    hash ^= domain.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 360;
}

function domainInitial(domain: string): string {
  const clean = domain.replace(/^www\./i, "").trim();
  const match = clean.match(/[a-z0-9\u4e00-\u9fff]/i);
  return (match ? match[0] : clean.charAt(0) || "").toUpperCase();
}

export default memo(function SiteIcon({
  domain,
  size = 18,
  className = "",
  src,
}: SiteIconProps) {
  const normalized = domain.trim();
  const fetched = useSiteIcons(src === undefined && normalized ? [normalized] : []);
  const url = src !== undefined ? src : fetched[normalized] ?? null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const boxStyle: CSSProperties = {
    width: size,
    height: size,
    borderRadius: Math.max(4, Math.round(size * 0.24)),
    flexShrink: 0,
  };

  if (url && failedUrl !== url) {
    return (
      <img
        src={url}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        className={`site-icon ${className}`.trim()}
        style={{
          ...boxStyle,
          objectFit: "contain",
          display: "block",
        }}
        onError={() => setFailedUrl(url)}
      />
    );
  }

  const initial = domainInitial(normalized);
  if (!initial) {
    return (
      <span
        aria-hidden="true"
        className={`site-icon site-icon--globe ${className}`.trim()}
        style={{
          ...boxStyle,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--color-surface-2)",
          color: "var(--color-text-3)",
        }}
      >
        <Globe size={Math.max(11, Math.round(size * 0.68))} />
      </span>
    );
  }

  const hue = domainHue(normalized);
  return (
    <span
      aria-hidden="true"
      className={`site-icon site-icon--fallback ${className}`.trim()}
      style={{
        ...boxStyle,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: `color-mix(in srgb, oklch(0.66 0.12 ${hue}) 16%, var(--color-surface-2))`,
        color: `oklch(0.50 0.14 ${hue})`,
        fontSize: Math.max(10, Math.round(size * 0.56)),
        fontWeight: 650,
        lineHeight: 1,
        userSelect: "none",
      }}
    >
      {initial}
    </span>
  );
});
