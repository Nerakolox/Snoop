import { tr } from "../../i18n";
import { ArrowRight, ShieldCheck } from "lucide-react";
import type { AiConfig, TestResult } from "../../ai/types";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import { ceiling, tiers } from "./access";

interface Props {
  config: AiConfig;
  open: () => void;
  testing: boolean;
  hiddenEyes: boolean;
  result?: TestResult;
}

// 远景随栏宽延展，电台和猫保持比例。显示密钥时，猫会用爪子遮住眼睛。
export default function PrivacyScene({ config, open, testing, hiddenEyes, result }: Props) {
  const tier = ceiling(config);
  const titles = tier === "T2" && config.window_titles_enabled;
  return (
    <button className="ai-card ai-scene" data-testing={testing} data-private={hiddenEyes}
      data-signal={result?.ok} onClick={open} aria-label={tr("管理隐私边界")}>
      <span><ShieldCheck size={16} />{tr("隐私边界")}</span>
      <strong>{tier} · {tiers[tier].name}</strong>
      <span>{titles ? tr("已单独允许窗口标题") : tier === "T1" ? tr("应用名称替换为代号") :
        tier === "T0" ? tr("活动数据留在本机") : tr("窗口标题不外发")}</span>
      <span>{tr("管理隐私")}<ArrowRight size={15} /></span>
      <svg className="ai-landscape" aria-hidden viewBox="0 0 400 170" preserveAspectRatio="none">
        <circle cx="254" cy="111" r="40" fill="#fff2c0" opacity=".42" />
        <circle cx="254" cy="111" r="33" fill="#fff6cb" />
        <g fill="var(--ai-cloud)">
          <path d="M139 115Q145 108 156 108C164 93 183 93 187 106Q203 103 212 115Z" />
          <path d="M335 45Q345 37 352 38C362 23 377 30 380 37Q396 37 401 45Z" />
          <path d="M207 63Q215 56 222 57C229 45 243 49 247 57Q258 56 265 63Z" />
        </g>
        <path fill="var(--ai-ridge)" d="M0 166L101 150L163 133L205 106L229 116L282 82L335 104L400 70V170H0Z" />
        <path fill="var(--ai-hills)" d="M0 165Q93 173 177 139T308 121Q358 92 400 93V170H0Z" />
        <g fill="var(--ai-pines)">
          <path d="M0 168Q66 177 156 155Q218 140 294 148Q369 125 400 124V170H0Z" />
          {[[170, 134, .45], [185, 124, .72], [200, 133, .6], [213, 112, .9], [380, 100, .95], [395, 87, 1.3]].map(([x, y, s]) =>
            <path key={x} transform={`translate(${x} ${y}) scale(${s})`} d="M0 0L-8 21L-5 19L-13 33L-7 31L-17 47H17L7 31L13 33L5 19L8 21Z" />)}
        </g>
      </svg>
      <svg className="ai-station" aria-hidden viewBox="0 0 232 176">
        <g fill="#fffce7" className="ai-twinkle">
          <path d="M28 18Q29 28 38 29Q29 30 28 40Q27 30 18 29Q27 28 28 18M200 44Q201 51 208 52Q201 53 200 60Q199 53 192 52Q199 51 200 44M75 62L78 68L84 70L78 72L75 78L73 72L66 70L73 68Z"/>
          <circle cx="49" cy="57" r="2"/><circle cx="88" cy="19" r="2.2"/><circle cx="177" cy="17" r="2"/><circle cx="215" cy="81" r="2" />
        </g>
        <g stroke="#493668" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path fill="#ffefd5" d="M128 149Q161 167 193 154C230 142 210 115 199 129Q194 134 202 138Q193 148 151 128Z"/>
          <path fill="#fbeed7" d="M82 157Q81 125 106 103L157 106Q180 121 179 157Z" />
          <path fill="#ffac68" d="M88 111Q130 135 168 110L166 123Q127 145 90 122Z" />
          <path fill="#f7b882" d="M17 156H240V178H9Z" />
          <path fill="#a091e0" d="M11 165H240V179H6Z"/>
          <g className="ai-head">
            <path d="M71 85C63 8 174 3 185 71" strokeWidth="11" fill="none" />
            <path d="M71 84C63 8 174 3 185 71" strokeWidth="6" stroke="#9081ef" fill="none" />
            <path d="M82 45Q95 26 122 25" stroke="#ddd7ff" strokeWidth="3" fill="none" />
            <g transform="translate(127 82) rotate(-6) scale(.575)">
              <SnoopCatFace gaze="left" outline="#493359" outlineWidth={4.8}
                expression={hiddenEyes ? "sleeping" : testing || result?.ok === false ? "surprised" : "awake"} />
              <ellipse cx="60" cy="34" rx="12" ry="6" fill="#f6ae99" stroke="none" />
              <path d="M-76 26l-17-3m14 16-15 4m170-17 18-4M78 39l15 4" strokeWidth="4" />
            </g>
            <g transform="rotate(-6 128 82)">
              {[64, 174].map(x => <g key={x}>
                <rect x={x} y="69" width="18" height="34" rx="8" fill="#ffbf72" />
                <rect x={x - 2} y="73" width="19" height="26" rx="8" fill="#9480f1" />
                <path d={`M${x + 3} 81v9`} stroke="#ddd7ff" />
              </g>)}
              <path d="M183 98Q180 117 148 115" fill="none" />
              <rect x="137" y="111" width="16" height="8" rx="4" fill="#8572dd" />
            </g>
          </g>
          {[0, 1].map(i => <g key={i} className={i ? "ai-paw right" : "ai-paw"}>
            <g transform={`translate(${i ? 147 : 100} 151)`}>
              <path fill="#fff1d8" d="M-13 3C-19-18 13-19 13 2Q10 9-10 6Z" />
              <path d="M-5 5L-5 0M3 6V1" strokeWidth="1.8" />
            </g>
          </g>)}
          <g className="ai-radio">
            <path d="M50 114L24 68" strokeWidth="4" />
            <circle cx="24" cy="68" r="5" fill="#ffab65" />
            <g fill="none" stroke="var(--ai-radio-ink)" strokeWidth="3.6">
              {[9, 16, 23].map(r => <path key={r} className="ai-transmit"
                d={`M${24-r} 68Q${24-r} ${68-r} 24 ${68-r}`} />)}
            </g>
            <rect x="13" y="105" width="87" height="55" rx="10" fill="#9380eb" />
            <rect x="6" y="105" width="85" height="55" rx="10" fill="#b6aafd" />
            <path d="M15 110H76" stroke="#e3dcff" />
            <rect x="15" y="117" width="65" height="17" rx="4" fill="#423468" />
            <g stroke="#ffdb95" strokeWidth="3">
              {[3, 6, 10, 4, 8, 4, 6, 10, 4, 3].map((h, i) =>
                <path key={i} className="ai-level" d={`M${21+i*5.8} ${125.5-h/2}v${h}`} />)}
            </g>
            <circle cx="71" cy="146" r="7" fill="#ffcf85" />
            <path d="M71 140V144M18 142V150M25 142V150M32 142V150M39 142V150" />
          </g>
        </g>
      </svg>
    </button>
  );
}
