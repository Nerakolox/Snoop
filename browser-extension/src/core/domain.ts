import { parse } from "tldts";

/** Only `domain` is a history key. `host` is for live UI and ignore matching. */
export function normalizeSiteFromUrl(rawUrl: string | undefined): { domain: string; host: string } | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    // URL handles IDNA, case, ports, and non-canonical IP literals before PSL lookup.
    const host = url.hostname.replace(/\.$/, "");
    // History must always round-trip through the strict backup schema, even
    // when URL or the public suffix parser accepts underscores in a hostname.
    if (host.length > 253 || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    const site = parse(host, { allowPrivateDomains: true, validateHostname: true });
    if (!site.domain || site.isIp || site.hostname !== host || (!site.isIcann && !site.isPrivate)) {
      return null; // Includes localhost, internal names and bare public/private suffixes.
    }
    return { host, domain: site.domain };
  } catch {
    return null;
  }
}

export function normalizeDomainFromUrl(rawUrl: string | undefined): string | null {
  return normalizeSiteFromUrl(rawUrl)?.domain ?? null;
}

/** Normalize an ignore rule without widening an exact hostname to its registrable domain. */
export function normalizeDomainInput(rawDomain: string): string | null {
  if (typeof rawDomain !== "string") return null;
  const value = rawDomain.trim();
  const wildcard = value.startsWith("*.");
  const input = wildcard ? value.slice(2) : value;
  if (!input || /[\s\\]/.test(input) || (wildcard && /[/:?#]/.test(input))) return null;
  const url = input.includes("://") ? input : `https://${input}`;
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url)) return null;
  const site = normalizeSiteFromUrl(url);
  if (!site) return null;
  return wildcard ? `*.${site.host}` : site.host;
}

export function domainMatchesIgnored(host: string, ignoredDomains: readonly string[]): boolean {
  if (!ignoredDomains.length) return false;
  const normalized = normalizeDomainInput(host);
  if (!normalized || normalized.startsWith("*.")) return false;
  return ignoredDomains.some((entry) => {
    const rule = normalizeDomainInput(entry);
    if (!rule?.startsWith("*.")) return normalized === rule;
    const suffix = rule.slice(2);
    return normalized === suffix || normalized.endsWith(`.${suffix}`);
  });
}

export function sortAndNormalizeIgnoredDomains(domains: readonly string[]): string[] {
  const rules = domains.map(normalizeDomainInput).filter((rule): rule is string => rule !== null);
  return [...new Set(rules)].sort();
}
