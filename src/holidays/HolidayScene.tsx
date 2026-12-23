import { memo, useId, type CSSProperties } from "react";
import { PawPrint, SnoopCatOutline } from "../components/shared/SnoopCatFace";
import { holidayCodes, type Holiday } from "./calendar";
import { HolidayHat } from "./HolidayHat";
import { HolidayBackdrop, StarFlight, Twinkle, lag } from "./HolidayBackdrop";
import "./HolidayScene.css";

type Props = { holiday: Holiday };

// 脸部沿用 SnoopCatFace 比例，圣诞帽下面的右耳藏在帽檐内。
// 等待与触发后都用圆眼睛，通过瞳孔位置跟随星星、烟花或饺子。
function CatHead({ holiday }: Props) {
  const snow = holiday === "snow";
  const year = holiday === "year";
  return (
    <g className="sn-cathead">
      <g transform={`translate(333 114) rotate(${holiday === "home" ? 4 : -5}) scale(.76)`} strokeLinecap="round" strokeLinejoin="round">
        <SnoopCatOutline outline="var(--stroke)" outlineWidth={4.8} coveredEar={snow} />
        {[-36, 36].map(x => (
          <g key={x} transform={`translate(${x} 0)`}>
            <g className={year ? "sn-eye sn-ready" : "sn-eye"}>
              <circle cy="8" r="26" fill="#fff" />
              <g className="sn-pupil">
                <ellipse cx="-8" cy="10" rx="14" ry="15" fill="#342418" />
                <circle cx="-12" cy="4" r="4" fill="#fff" />
              </g>
            </g>
            {year && (
              <g className="sn-reveal">
                <circle cy="8" r="30" fill="#fff" />
                <g className="sn-gaze">
                  <ellipse cy="8" rx="15" ry="17" fill="#342418" />
                  <g className="sn-in-eyes"><Twinkle x={-2} y={4} scale={1.12} /></g>
                </g>
              </g>
            )}
          </g>
        ))}
        <path fill="#f7ab9b" d="M-9 29Q0 26 9 29Q12 30 9 33L3 39Q0 42-3 39L-9 33Q-12 30-9 29Z" />
        <path d="M-84 22l-21-6m21 18-19 5M84 22l21-6M84 34l19 5" stroke="var(--stroke)" strokeWidth="4" />
        <ellipse cx="-64" cy="35" rx="13" ry="6" fill="#f5a99d" />
        <ellipse cx="64" cy="35" rx="13" ry="6" fill="#f5a99d" />
        {year && <ellipse className="sn-ooh" cy="50" rx="6.2" ry="6.9" fill="#493136" />}
        <HolidayHat holiday={holiday} />
      </g>
    </g>
  );
}

function Paw() {
  return (
    <>
      <path d="M-16 1C-16-18 13-20 16-1L16 5Q15 10 8 10H-9Q-16 10-16 3Z" fill="#fff0d5" stroke="var(--stroke)" strokeWidth="2.8" strokeLinejoin="round" />
      <path d="M-5 4V9M5 4V9" stroke="#aa6955" strokeWidth="2.2" strokeLinecap="round" />
    </>
  );
}

function CatchStar() {
  return (
    <g transform="translate(283 175)">
      <g className="sn-bat">
        <path d="M-19 9Q-15-16-18-48C-23-69-16-81-3-82C10-84 20-74 17-55Q12-29 19 9Z" fill="#fbeed7" stroke="#54416c" strokeWidth="3.1" strokeLinejoin="round" />
        <path d="M-8-81L-7-75M3-82L4-76" stroke="#92535a" strokeLinecap="round" strokeWidth="2.1" />
        <g transform="translate(-14 -77) scale(1.1) rotate(14 12 12)" fill="#f19e8c">
          <PawPrint />
        </g>
      </g>
    </g>
  );
}

function PressEnter() {
  return (
    <>
      <ellipse cx="379" cy="223" rx="23" ry="3.8" fill="#392456" opacity=".27" />
      <g className="sn-little-key" stroke="#54416c" strokeWidth="2.2" strokeLinejoin="round">
        <path d="M360 208L358 218Q358 223 362 223H395Q400 223 399 218L397 208Z" fill="#aba1e3" />
        <rect x="360" y="203" width="37" height="16" rx="4.5" fill="#eee6ff" />
        <path d="M388 207V212H370L374 208M370 212L374 216" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      </g>
      <g className="sn-press">
        <g transform="translate(379 195)">
          <Paw />
        </g>
      </g>
      <g className="sn-impact" stroke="#ffe986" strokeWidth="2.8" strokeLinecap="round" fill="none">
        <path d="M354 198l-6-5M379 185v-7M401 196l6-5" />
      </g>
      <g className="sn-peek sn-peek-l">
        <g transform="translate(257 156) rotate(-6)">
          <Paw />
        </g>
      </g>
      <g className="sn-peek sn-peek-r">
        <g transform="translate(309 156) rotate(7)">
          <Paw />
        </g>
      </g>
    </>
  );
}

function Dumplings() {
  return (
    <>
      <g className="sn-dinner-paws">
        <g transform="translate(280 204) rotate(-19)">
          <Paw />
        </g>
        <g transform="translate(386 204) rotate(19)">
          <Paw />
        </g>
      </g>
      <g className="sn-dish">
        <ellipse cx="333" cy="233" rx="72" ry="6" fill="#85333b" opacity=".25" />
        <path d="M268 216Q277 236 332 235Q390 236 398 216" fill="#ffd399" stroke="#823946" strokeWidth="2.8" />
        <ellipse cx="333" cy="216" rx="65" ry="13.2" fill="#fff5dc" stroke="#823946" strokeWidth="2.8" />
        <ellipse cx="333" cy="215" rx="55" ry="9.5" fill="#ffdebb" stroke="#ea8860" strokeWidth="1.7" />
        {[[333, 204, 0], [303, 211, -10], [361, 211, 12], [332, 217, 2]].map(([x, y, angle]) => (
          <g key={x} transform={`translate(${x} ${y}) rotate(${angle})`}>
            <path d="M-21 0Q-24-5-17-8Q-16-14-10-13Q-7-19-2-16Q3-21 8-15Q14-17 16-10Q23-8 21-2C19 8-13 9-21 0Z" fill="#fff1c8" stroke="#a45336" strokeWidth="2.25" strokeLinejoin="round" />
            <path d="M-17-8L-13-6M-10-13L-7-8M-2-16L-1-11M8-15L6-10M16-10L12-7" stroke="#d38548" strokeLinecap="round" strokeWidth="2.2" fill="none" />
            <path d="M-15-2Q-10-7-4-6" stroke="#fffdf0" strokeWidth="3" fill="none" strokeLinecap="round" />
          </g>
        ))}
        <g stroke="#fff9df" strokeLinecap="round" strokeWidth="3.2" fill="none">
          <path className="sn-steam" d="M308 189c-8-7 5-10-1-17M332 180c-7-6 4-11 0-17M355 188q-6-4 0-10" />
        </g>
      </g>
    </>
  );
}

function Desk({ holiday }: Props) {
  const scarf = { snow: "#d64245", year: "#ffc765", home: "#e84235" };
  return (
    <>
      <path d="M0 197H480V258H0Z" fill="var(--desk)" />
      <path d="M0 197H480" stroke="var(--edge)" strokeWidth="3" />
      <ellipse cx="221" cy="221" rx="27" ry="4" fill="#452663" opacity=".22" />
      <ellipse cx="437" cy="215" rx="36" ry="4" fill="#452663" opacity=".18" />
      <path d="M273 198Q278 120 334 120Q386 122 395 198Z" fill="#fbeed7" stroke="var(--stroke)" strokeWidth="3.3" />
      <path d="M283 152Q334 179 384 151L385 169Q335 194 281 168Z" fill={scarf[holiday]} stroke="var(--stroke)" strokeWidth="3" />
      <CatHead holiday={holiday} />
      <g transform="translate(-4 -5)">
        <g stroke="var(--stroke)" strokeWidth="2.6" strokeLinejoin="round">
          <path fill="#fceccf" d="M411 202h62v17h-62q-9-9 0-17Z" />
          <path strokeWidth="4.5" stroke="#695abc" fill="none" d="M476 202h-65q-9 8 0 17h65" />
          <path fill="#fceccf" d="M411 186h55l4 8-4 8h-55Z" />
          <path strokeWidth="5" stroke="#ed8b78" fill="none" d="M410 186h55q8 9 0 16h-55" />
          <path fill="#75a69f" d="M438 164Q409 157 414 140Q434 140 438 164Q430 134 444 129Q457 146 442 164Q451 141 468 147Q466 162 438 164Z" />
          <path fill="#fff8e9" d="M422 163h34l-4 21h-25Z" />
        </g>
      </g>
      {holiday !== "year" && (
        <g className="sn-waiting"><g transform="translate(378 205)"><Paw /></g></g>
      )}
      {holiday === "home" && <Dumplings />}
      {holiday === "snow" && <CatchStar />}
      <g className="sn-laptop" stroke="#594985" strokeWidth="2.6" strokeLinejoin="round">
        <ellipse cx="307" cy="223" rx="83" ry="5" fill="#452663" opacity=".21" stroke="none" />
        <path fill="#a694df" d="M247 216H379q6 0 6 4t-6 4H247Z" />
        <g>
          <path fill="#c1b5f6" d="M225 157q-1-7 7-7h103q8 0 10 7l16 66H242Z" />
          <path fill="none" stroke="#f5ebff" d="M230 155h104q5 0 6 5l14 57" />
          <g transform="translate(271 168) rotate(4) scale(1.4)" fill="#fff8ec" stroke="none">
            <PawPrint />
          </g>
        </g>
      </g>
      {holiday === "home" && <g className="sn-grip"><g transform="translate(295 156)"><Paw /></g></g>}
      {holiday === "year" && <PressEnter />}
      <path d="M209 194Q188 188 190 203Q191 213 209 209" stroke="var(--stroke)" strokeWidth="8" fill="none" />
      <path d="M209 194Q188 188 190 203Q191 213 209 209" stroke="#ffc97b" strokeWidth="3.6" fill="none" />
      <path d="M203 190Q203 187 207 187H235Q239 187 239 191L236 216Q235 221 229 221H213Q207 221 207 216Z" fill="#ffd693" stroke="var(--stroke)" strokeWidth="2.7" />
      <path d="M210 193l2 15" stroke="#fff7da" strokeWidth="3.2" strokeLinecap="round" />
      <path className="sn-steam" stroke="#fff9e9" opacity=".89" fill="none" strokeLinecap="round" strokeWidth="3" d="M217 179c9-11-8-15 1-25M228 177c6-7-3-10 0-15" />
    </>
  );
}

const keySymbols = {
  snow: "M-12-5V4H12V-5",
  year: "M10-8V4H-9M-3-2L-10 4-3 10",
  home: "M-12-1 0-11 12-1M-9-3V10H-3V3H3V10H9V-3",
};

function Keycap({ holiday }: Props) {
  const label = holidayCodes[holiday];
  return (
    <>
      <ellipse cx="111" cy="242" rx="81" ry="5" fill="#492945" opacity=".24" />
      <g className="sn-key">
        <rect className="sn-focus" x="31" y="187" width="161" height="62" rx="17"
          fill="none" stroke="var(--stroke)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <path d="M44 206Q46 197 54 197H169Q178 197 179 206L184 232Q185 242 176 242H47Q37 242 39 232Z" fill="var(--keyside)" stroke="var(--stroke)" strokeWidth="2.6" />
        <rect x="45" y="194" width="133" height="39" rx="9" fill="var(--cap)" stroke="var(--stroke)" strokeWidth="2.8" />
        <path d="M51 204Q51 199 56 199H165" stroke="#fffcdd" strokeWidth="2.7" fill="none" strokeLinecap="round" opacity=".57" />
        <path transform="translate(72 214)" d={keySymbols[holiday]} stroke="var(--keyink)" strokeLinejoin="round"
          strokeLinecap="round" fill="none" strokeWidth="2.7" />
        <text x="128" y="221" fontFamily="Segoe UI,Arial,sans-serif" fontWeight="650" fontSize="22"
          textAnchor="middle" fill="var(--keyink)">{label}</text>
      </g>
      <g className="sn-ready">
        <Twinkle x={27} y={207} scale={.95} />
        <Twinkle x={19} y={221} scale={.45} />
        <Twinkle x={180} y={181} scale={.64} />
      </g>
    </>
  );
}

// 数据刷新时保留 SVG，播放进度由外层 sn-open / sn-rest 控制。
export default memo(function HolidayScene({ holiday }: Props) {
  const id = useId();
  return (
    <svg className="sn-art" viewBox="0 0 480 258" aria-hidden="true"
      style={{ "--sn-glow": `url(#glow-${id})` } as CSSProperties}>
      <defs>
        <radialGradient id={`glow-${id}`}>
          <stop stopColor="#fffacb" stopOpacity=".92" />
          <stop offset=".42" stopColor="#ffcf68" stopOpacity=".44" />
          <stop offset="1" stopColor="#ffb433" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`hills-${id}`}><path d="M0-150H480V198H0Z" /></clipPath>
      </defs>
      <g clipPath={`url(#hills-${id})`}>
        <HolidayBackdrop holiday={holiday} />
      </g>
      <Desk holiday={holiday} />
      <Keycap holiday={holiday} />
      {holiday === "snow" && <StarFlight />}
      {[[235, 72, .8], [420, 110, .7], [261, 38, .62], [395, 19, .75], [183, 89, .62]].map(([x, y, scale], i) => (
        <g key={x} style={lag(.3 + i * .15)} className="sn-reveal sn-sparkle">
          <Twinkle x={x} y={y} scale={scale} />
        </g>
      ))}
    </svg>
  );
});
