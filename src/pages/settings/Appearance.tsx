import { tr, languageNames, locales, setLanguage, useLanguage, useLocale, type Language } from "../../i18n";
import { memo, useId, useRef, useState } from "react";
import { Check, ChevronDown, Languages, Monitor, Moon, Sun } from "lucide-react";
import LocaleText from "../../components/shared/LocaleText";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import { moveSelection } from "./Controls";

const themes = [
  { id: "system", get label() { return tr("跟随系统"); }, icon: Monitor },
  { id: "light", get label() { return tr("浅色"); }, icon: Sun },
  { id: "dark", get label() { return tr("深色"); }, icon: Moon },
] as const;
type Theme = typeof themes[number]["id"];

function LanguagePicker() {
  const language = useLanguage();
  const locale = useLocale();
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [active, setActive] = useState<Language | null>(null);
  const system = tr("跟随系统") + (language === "system" ? ` · ${languageNames[locale]}` : "");
  const names = { system, ...languageNames };
  const choices: Language[] = ["system", ...locales];
  const open = active !== null;

  function choose(next: Language) {
    setActive(null);
    if (next !== language) setLanguage(next);
  }

  return (
    <div className="pref-language">
      <LocaleText>{tr("界面语言")}</LocaleText>
      <div className="pref-language-field">
        <button ref={trigger} type="button" role="combobox" aria-label={tr("界面语言")}
          aria-controls={listId} aria-expanded={open} aria-activedescendant={open ? `${listId}-${active}` : undefined}
          onBlur={() => setActive(null)}
          onClick={event => {
            if (open && event.detail === 0) return choose(active);
            event.currentTarget.focus({ preventScroll: true });
            setActive(open ? null : language);
          }}
          onKeyDown={event => {
            const index = choices.indexOf(active ?? language);
            const count = choices.length;
            switch (event.key) {
              case "ArrowDown": setActive(open ? choices[(index + 1) % count] : language); break;
              case "ArrowUp": setActive(open ? choices[(index + count - 1) % count] : language); break;
              case "Home": setActive(choices[0]); break;
              case "End": setActive(choices[count - 1]); break;
              case "Escape": setActive(null); break;
              default: return;
            }
            event.preventDefault();
          }}>
          <Languages size={16} aria-hidden />
          <LocaleText>{names[language]}</LocaleText>
          <ChevronDown size={14} aria-hidden />
        </button>
        <div id={listId} role="listbox" aria-label={tr("界面语言")} inert={!open}
          onMouseDown={event => event.preventDefault()}>
          {choices.map(id => (
            <div key={id} id={`${listId}-${id}`} role="option" aria-selected={language === id}
              lang={id === "system" ? undefined : id} data-active={active === id}
              onClick={() => {
                trigger.current?.blur();
                choose(id);
              }}>
              {names[id]}
              {language === id && <Check size={14} aria-hidden />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Appearance({ motion }: { motion: boolean }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem("theme");
    return saved === "dark" || saved === "light" ? saved : "system";
  });

  function apply(mode: Theme, button: HTMLButtonElement) {
    if (mode === theme) return;
    setTheme(mode);
    localStorage.setItem("theme", mode);
    const root = document.documentElement;
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const next = mode === "system" ? (systemDark ? "dark" : "light") : mode;
    if (next === root.dataset.theme) return;

    const update = () => {
      // 快速切换时，上一轮异步的截图回调不能覆盖最新选择。
      if (localStorage.getItem("theme") === mode) root.dataset.theme = next;
    };
    if (!motion || document.body.dataset.platform === "linux" || !document.startViewTransition
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      update();
      return;
    }
    const { left, top, width, height } = button.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const transition = document.startViewTransition(update);
    void transition.ready.then(() => {
      root.animate({ clipPath: [0, radius].map(r => `circle(${r}px at ${x}px ${y}px)`) }, {
        duration: 440, easing: "cubic-bezier(.22,.68,.28,1)", pseudoElement: "::view-transition-new(root)",
      });
    }).catch(() => { /* 连续切换会跳过上一次过渡。 */ });
  }

  return (
    <section className="pref-card pref-appearance">
      <div className="pref-heading pref-appearance-heading">
        <h2><LocaleText>{tr("外观")}</LocaleText></h2>
        <LanguagePicker />
      </div>
      <div className="pref-themes" role="radiogroup" aria-label={tr("外观")} onKeyDown={moveSelection}>
        {themes.map(({ id, label, icon: Icon }) => (
          <button type="button" key={id} role="radio" data-mode={id} aria-checked={theme === id}
            tabIndex={theme === id ? 0 : -1} onClick={e => apply(id, e.currentTarget)}>
            <ThemeScene mode={id} />
            <span className="pref-theme-label">
              <Icon size={16} /><LocaleText>{label}</LocaleText>
              <i><Check size={12} /></i>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

// 山脉随选项宽度铺开，猫、日月和近景单独等比缩放。
const ThemeScene = memo(function ThemeScene({ mode }: { mode: Theme }) {
  const day = mode === "light";
  const night = mode === "dark";
  // 睡猫把下巴枕在前爪上，先画爪子再画头。坐姿时爪子画在最前面。
  const pawY = night ? 98 : day ? 111 : 104;
  const paws = (night ? [58, 82] : [77, 123]).map(x => (
    <g key={x} transform={`translate(${x} ${pawY})`}>
      <path d="M-12 0C-12-18 12-17 12 0C12 7-12 7-12 0Z" />
      <path d="M-4 4V0M4 4V0" strokeWidth="1.6" />
    </g>
  ));
  return (
    <span className="pref-scene" aria-hidden>
      <svg viewBox="0 0 280 130" preserveAspectRatio="none">
        {!night && (
          <g className="pref-clouds" fill="#fff" opacity=".76">
            <path d="M-8 44Q-2 36 13 37C19 21 40 24 44 37Q56 36 62 44Z" />
            <path d="M74 29Q78 23 87 24C93 12 108 16 109 24Q122 22 127 29Z" />
            {day && <path d="M185 47Q191 40 201 41C206 30 223 29 228 40Q243 39 247 47Z" />}
          </g>
        )}
        {!day && (
          <g className="pref-stars" fill="#fff7c9">
            {[[198,12,4],[204,50,3],[253,26,4],[236,59,4],[157,11,2],[268,52,2],
              ...(night ? [[32,47,5],[82,19,4],[110,23,2],[56,11,2],[11,27,2],[73,58,3],[177,68,4]] : [])]
              .map(([x,y,s]) => <path key={x} transform={`translate(${x} ${y}) scale(${s})`}
                d="M0-1.3Q.13-.12 1 0Q.1.1 0 1.3Q-.12.12-1 0Q-.1-.12 0-1.3" />)}
            <circle cx="187" cy={night ? 43 : 49} r="1.6" /><circle cx="245" cy="12" r="1.2" />
            <circle cx="133" cy={night ? 12 : 23} r="1.3" /><circle cx="218" cy="20" r="1" />
          </g>
        )}
        <path fill="var(--far)" d="M0 75Q30 54 52 69Q91 91 119 67T198 70Q220 89 280 51V130H0Z" />
        <path fill="var(--mid)" d="M0 62Q38 64 77 86C120 108 159 44 218 81Q246 95 280 71V130H0Z" />
        <path fill="var(--near)" d="M0 78Q53 105 116 86C159 75 190 102 225 86Q256 72 280 77V130H0Z" />
        <g fill="var(--pine)">
          {[[2,43,1.14],[19,62,.88],[34,80,.55],[55,81,.7],[229,77,.7],[249,61,.88],[259,73,.65],[277,39,1.25]]
            .map(([x,y,s]) => <path key={x} transform={`translate(${x} ${y}) scale(${s})`}
              d="M0 0L-8 22L-4 20L-12 35L-7 33L-15 48H15L7 33L12 35L4 20L8 22Z" />)}
          <path d="M0 87Q46 95 84 104T177 106Q241 94 280 87V130H0Z" />
        </g>
        <path fill="var(--ground)" d="M0 106Q85 92 143 101T280 99V130H0Z" />
      </svg>
      {!night && <span className="pref-sun" />}
      {!day && <span className="pref-moon" />}
      <svg className="pref-cat" viewBox="0 0 200 130" preserveAspectRatio="xMidYMax meet">
        <ellipse fill="#261852" opacity=".22" cx="101" cy="116" rx="82" ry="6" />
        <g stroke="#503756" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" fill="#fbeed7">
          {night ? (
            <>
              <rect x="28" y="89" width="149" height="29" rx="14" fill="#938bea" />
              <path d="M34 104Q97 115 171 104" stroke="#cdc4ff" fill="none" />
              <path d="M78 99C82 68 96 51 124 51C146 51 164 67 164 84Q164 100 136 100Z" />
              <path d="M121 91C120 76 129 69 141 72" fill="none" />
              <path d="M164 84C164 100 144 106 112 104C98 103 99 87 112 88Q145 90 149 78" />
              {paws}
            </>
          ) : (
            <>
              <path className="pref-tail" d="M126 100Q155 110 162 87C165 76 181 81 176 94Q165 122 125 113Z" />
              <path d="M63 113Q64 60 100 61Q137 63 138 113Z" />
              {day && <path d="M67 78Q103 96 132 77L134 87Q104 104 65 88Z" fill="#f39769" />}
            </>
          )}
          <g className="pref-head">
            <g transform={night ? "translate(73 59) rotate(-13) scale(.41)" :
              day ? "translate(103 55) rotate(-8) scale(.47)" : "translate(100 64) rotate(5) scale(.49)"}>
              <SnoopCatFace expression={night ? "sleeping" : "awake"} gaze={day ? "left" : "right"}
                outline="#503756" outlineWidth={5} />
              <path d="M-82 21l-20-5m20 18-20 5M82 21l20-5M82 34l20 5" strokeWidth={4} />
              <g fill="#f9af9f" stroke="none">
                <ellipse cx="-59" cy="35" rx="12" ry="6" /><ellipse cx="59" cy="35" rx="12" ry="6" />
              </g>
            </g>
          </g>
          {mode === "system" && (
            <g>
              <path d="M23 103H177L183 115V118Q183 121 178 121H22Q17 121 17 118V115Z" fill="#9683d8" />
              <path d="M24 101H176L183 114H17Z" fill="#dfd6fd" />
              <path d="M28 106H172M25 110H175" stroke="#9683d8" strokeDasharray="5 3" />
            </g>
          )}
          {!night && paws}
          {day && (
            <g className="pref-butterfly" fill="#ffb254" stroke="#995361" strokeWidth="1.6">
              <path d="M34 61C38 45 14 40 26 59C14 61 29 73 34 61ZM34 61C37 43 53 49 43 61C50 70 35 73 34 61Z" />
              <path d="M33 65l2-8" />
            </g>
          )}
          {night && (
            <path className="pref-sleep" d="M115 32l7-2-5 9 8-2m0-18 10-3-7 13 11-3"
              stroke="#fff6d4" strokeWidth="2.6" fill="none" />
          )}
        </g>
      </svg>
    </span>
  );
});
