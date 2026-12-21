import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { onIconEvent, readFavicon } from "../core/favicon";
import { SnoopCatFace } from "./SnoopCatFace";
import "../ui-styles/scene.css";

export function Brand() {
  return <span className="web-brand">
    <svg width="22" height="20" viewBox="-110 -100 220 200" aria-hidden><g transform="rotate(-6)"><SnoopCatFace gaze="right" outlineWidth={8} /></g></svg>
    Snoop
  </span>;
}

// A timeline can render dozens of instances of one site in a single frame. Share
// only the in-flight read, never a persistent copy that can outlive a refresh or reset.
const iconReads = new Map<string, ReturnType<typeof readFavicon>>();
function sharedIcon(domain: string) {
  const pending = iconReads.get(domain);
  if (pending) return pending;
  const read = readFavicon(domain).finally(() => iconReads.delete(domain));
  iconReads.set(domain, read);
  return read;
}

// Older or imported records may not have an extension cache entry. Chromium's
// local fallback takes only the registered domain, never a remote favicon URL.
function LocalIcon({ domain }: { domain: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let version = 0;
    async function load(refresh = false) {
      const request = ++version;
      const icon = await (refresh ? readFavicon(domain) : sharedIcon(domain));
      if (request !== version) return;
      const local = new URL(chrome.runtime.getURL("/_favicon/"));
      local.searchParams.set("pageUrl", `https://${domain}/`);
      local.searchParams.set("size", "32");
      setSrc(icon ?? local.href);
    }
    const unsubscribe = onIconEvent(event => {
      if ("domain" in event && event.domain === domain) void load(true);
    });
    void load();
    return () => { version++; unsubscribe(); };
  }, [domain]);
  return src ? <img alt="" src={src} decoding="async" onError={() => setSrc(undefined)} /> : <Globe size={16} />;
}

export function SiteMark({ domain }: { domain: string }) {
  return <span className="web-mark" aria-hidden><LocalIcon key={domain} domain={domain} /></span>;
}

// 仅保留桌面版 CatNote 的矢量插画，插件独立打包，不依赖桌面端的统计和文案。
function Paw() {
  return (
    <g fill="currentColor" transform="rotate(-14 12 12)">
      <ellipse cx="4" cy="10" rx="2.2" ry="3.2" transform="rotate(-26 4 10)" />
      <ellipse cx="9" cy="6" rx="2.25" ry="3.35" />
      <ellipse cx="15" cy="6" rx="2.25" ry="3.35" />
      <ellipse cx="20" cy="10" rx="2.2" ry="3.2" transform="rotate(26 20 10)" />
      <path d="M5 18C5 15 9 10 12 10S19 15 19 18C19 23 14 20 12 20S5 23 5 18Z" />
    </g>
  );
}

// 远景铺满卡片，桌面保持等比，改变窗口宽度不会拉伸猫咪。
export function NotebookScene({ asleep }: { asleep: boolean }) {
  return (
    <div className="web-scene" aria-hidden>
      <svg viewBox="0 0 360 112" preserveAspectRatio="none" className="web-hills">
        <g className="web-scene__clouds" fill="var(--cloud)">
          <path d="M-8 34Q-3 28 9 28C15 12 38 15 43 29Q65 28 67 34Z" />
          <path d="M125 53Q128 47 143 47C150 31 168 35 172 45Q191 45 194 53Z" />
          <path d="M294 29Q296 25 310 25C314 14 329 13 336 22Q346 18 355 26L370 29Z" />
        </g>
        <path d="M0 65Q38 43 69 54C115 69 138 25 186 41S281 86 360 41V112H0Z" fill="var(--ridge-far)" />
        <path d="M0 51C31 36 68 92 129 59S220 79 274 55Q323 33 360 52V112H0Z" fill="var(--ridge)" />
        <path d="M0 73Q62 85 102 69C175 45 214 99 284 76Q332 56 360 66V112H0Z" fill="var(--ridge-near)" />
        <path d="M0 62Q56 68 104 90C172 117 230 23 360 88V112H0Z" fill="var(--meadow)" />
        <g fill="var(--trees)">
          {[[-2, 23, 1.2], [17, 44, 0.83], [29, 60, 0.54], [56, 66, 0.7], [134, 56, 0.78], [342, 53, 0.7], [358, 31, 1.1]].map(([x,y,s]) =>
            <path key={x} transform={`translate(${x} ${y}) scale(${s})`} d="M0 0L-7 20L-4 19L-11 34L-7 33L-14 48L-2 47V61H2V47L14 48L7 33L11 34L4 19L7 20Z" />)}
          <path d="M0 81Q42 78 77 94H360V112H0Z" />
        </g>
        <path fill="var(--desk)" d="M0 96H360V112H0Z" />
        <path stroke="var(--edge)" strokeWidth="2" d="M0 96H360" />
      </svg>
      <span className="web-scene__sun" />
      <svg viewBox="0 0 228 112" preserveAspectRatio="xMaxYMax meet" className="web-desk">
        <g fill="var(--star)" className="web-scene__stars">
          <path d="M42 10Q43 18 49 18Q43 19 42 27Q41 19 35 18Q41 18 42 10M185 5Q186 12 191 12Q186 13 185 20Q184 13 179 12Q184 12 185 5M198 25l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" />
          <circle cx="60" cy="7" r="1.7" /><circle cx="18" cy="37" r="1.8" />
        </g>
        <ellipse fill="#31255d" opacity=".24" cx="114" cy="100" rx="103" ry="4" />
        <g className="web-scene__cat">
          <path fill="#fbeed7" d="M85 90Q86 40 121 40Q159 38 161 91Z" stroke="#5e4160" strokeWidth="2.2" />
          <g className="web-scene__cat-head">
            <g transform="translate(119 43) rotate(7) scale(.44)">
              <SnoopCatFace expression={asleep ? "sleeping" : "awake"} outline="#5e4160" outlineWidth={5.2} />
              <path fill="#f5a99d" d="M-75 31a12 6 0 1 0 24 0a12 6 0 1 0-24 0m126 0a12 6 0 1 0 24 0a12 6 0 1 0-24 0" />
              <path stroke="#5e4160" strokeWidth="4" strokeLinecap="round" d="M-84 22l-21-6m21 18-19 5M84 22l21-6M84 34l19 5" />
            </g>
          </g>
        </g>
        <g stroke="#64528e" strokeWidth="1.8" strokeLinejoin="round">
          <path fill="#f3e9fd" d="M148 93q0-8 9-8t9 8v4h-18Z" />
          <path fill="#8274c6" d="M65 93H149q3 0 3 3t-3 3H65Z" />
          <path fill="#baadf2" d="M45 55q-1-4 4-4h67q5 0 6 5l10 42H56Z" />
          <path fill="none" stroke="#efeaff" d="M47 54h68q3 0 4 4l8 36" />
        </g>
        <g transform="translate(77 64) rotate(4) scale(.85)" color="#fffaf3"><Paw /></g>
        <g stroke="#684c66" strokeWidth="1.8">
          <path fill="#ffcf96" d="M27 80C9 73 11 95 27 92L27 88C16 91 16 78 27 84Z" />
          <path fill="#ffe6ad" d="M22 78q0-2 2-2h18q2 0 2 2l-2 17q-1 4-5 4h-8q-5 0-5-4Z" />
          <path d="M26 81l1 9" stroke="#fff" strokeLinecap="round" />
        </g>
        <path className="web-scene__steam" stroke="#fff8e9" fill="none" strokeLinecap="round" strokeWidth="2.4" d="M32 70c6-7-6-9 1-16M39 69c4-4-2-6 0-9" />
        <g stroke="#554779" strokeWidth="1.8" strokeLinejoin="round">
          <path fill="#fceccf" d="M171 87h43v12h-43q-6-7 0-12" />
          <path strokeWidth="3.5" stroke="#695abc" fill="none" d="M218 87h-45q-8 6 0 12h45" />
          <path fill="#fceccf" d="M172 76h32l3 5-3 6h-32Z" />
          <path strokeWidth="3.5" stroke="#ed8b78" fill="none" d="M170 76h37q5 5 0 10h-37" />
          <path fill="#75a69f" d="M189 61Q170 57 173 44Q186 45 189 61Q184 41 193 36Q203 48 191 61Q197 46 209 48Q207 60 189 61Z" />
          <path fill="#fff8e9" d="M179 59h23l-3 15h-17Z" />
        </g>
      </svg>
    </div>
  );
}
