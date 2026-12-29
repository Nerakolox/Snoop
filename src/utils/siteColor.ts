import { useEffect, useMemo, useReducer } from "react";

/**
 * 网站颜色取自网站图标，换日期、换筛选、名次变化时都不变。
 * 只取色相，明度和彩度由页面的 --site-l / --site-c 决定，深浅主题各自可读。
 * 黑白图标（如 GitHub）用墨色，没有图标时沿用字母图标的色相。
 */

/** 与 SiteIcon 的字母图标同色相。 */
export function domainHue(domain: string): number {
  let hash = 2166136261;
  for (let i = 0; i < domain.length; i += 1) {
    hash ^= domain.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 360;
}

const INK = -1;
const iconHues = new Map<string, number>();
const pending = new Map<string, Promise<void>>();

function toLinear(value: number) {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** 像素的主色相（OKLCH）。几乎没有彩色像素时返回 INK。 */
export function dominantHue(pixels: ArrayLike<number>): number {
  const bins = new Array<number>(36).fill(0);
  let opaque = 0;
  let colored = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    opaque += 1;
    const r = toLinear(pixels[i]), g = toLinear(pixels[i + 1]), b = toLinear(pixels[i + 2]);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const chroma = Math.hypot(A, B);
    if (chroma < 0.05) continue;
    colored += 1;
    bins[Math.floor(((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 / 10)] += chroma;
  }
  if (!opaque || colored / opaque < 0.08) return INK;
  // 与相邻色相合并，避免渐变图标被拆散后输给次要颜色
  const weight = bins.map((n, i) => n + (bins[(i + 35) % 36] + bins[(i + 1) % 36]) / 2);
  return weight.indexOf(Math.max(...weight)) * 10 + 5;
}

function readIcon(url: string): Promise<void> {
  const running = pending.get(url);
  if (running) return running;
  const task = new Promise<void>((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 24;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(image, 0, 0, 24, 24);
        iconHues.set(url, dominantHue(ctx.getImageData(0, 0, 24, 24).data));
      } catch {
        // 读不出像素时留给字母图标的色相
      }
      resolve();
    };
    image.onerror = () => resolve();
    image.src = url;
  });
  pending.set(url, task);
  return task;
}

export function siteColor(domain: string, icon: string | null | undefined): string {
  const hue = icon ? iconHues.get(icon) : undefined;
  return hue === INK
    ? "oklch(var(--site-ink-l) 0.02 285)"
    : `oklch(var(--site-l) var(--site-c) ${hue ?? domainHue(domain)})`;
}

export function useSiteColors(icons: Record<string, string>): (domain: string) => string {
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const unread = [...new Set(Object.values(icons))].filter((url) => !pending.has(url));
    if (!unread.length) return;
    let active = true;
    void Promise.all(unread.map(readIcon)).then(() => { if (active) refresh(); });
    return () => { active = false; };
  }, [icons]);
  return useMemo(() => {
    void version;
    return (domain: string) => siteColor(domain, icons[domain]);
  }, [icons, version]);
}
