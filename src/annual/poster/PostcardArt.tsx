import { useId } from "react";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import type { Story } from "./stories";
import type { PosterTheme } from "./Poster";

// 预览、缩略图和独立导出的 SVG 可以同时存在。每张画单独命名渐变。
export function PostcardArt({ id, theme, small }: { id: Story["id"]; theme: PosterTheme; small?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const dark = theme === "dusk";
  const sky = dark
    ? ["#201e3b", "#51446b", "#ec9076"]
    : id === "switch" ? ["#e2f1ea", "#9ccdc7", "#fff0b6"] : ["#fff1cf", "#fcc582", "#e27a4d"];
  return (
    <svg className="pc-art" viewBox={small ? "22 175 400 269" : "0 0 444 444"} aria-hidden="true">
      <defs>
        <linearGradient id={uid} x2="0" y2="1">
          <stop stopColor={sky[0]} /><stop offset=".55" stopColor={sky[1]} /><stop offset=".89" stopColor={sky[2]} />
        </linearGradient>
        <linearGradient id={uid + "desk"} x2="0" y2="1">
          <stop stopColor="#f2ad6f" /><stop offset="1" stopColor="#b7654f" />
        </linearGradient>
      </defs>
      <path fill={`url(#${uid})`} d="M0 0h444v444H0z" />
      <g fill={dark ? "#ffe8b1" : "#fff9d8"}>
        {dark ? (
          <>
            <circle cx="368" cy="81" r="53" opacity=".06" />
            <circle cx="368" cy="81" r="42" opacity=".1" />
            <path d="M380 51a32 32 0 1 0 18 44 32 32 0 0 1-18-44" />
          </>
        ) : <circle cx="368" cy="81" r="37" />}
        {[[296,39,1],[395,157,.6],[355,184,1.3],[34,191,1],[279,212,.6],[58,245,.8],[121,183,.62],[419,240,1.1],[78,280,.5]].map(([x,y,s],i) =>
          <path key={i} transform={`translate(${x} ${y}) scale(${s})`} d="M0-10Q1-1 8 0 1 1 0 10-1 1-8 0-1-1 0-10" />)}
        {Array.from({ length: 38 }, (_, i) =>
          <circle key={i} cx={i * 193 % 444} cy={i * 47 % 295} r={i % 3 === 0 ? 1.6 : .85} opacity=".56" />)}
        <path d="M346 110h90m-120 5h66M1 209h89m-57 5h75m178-25h45m-23 5h67" stroke="currentColor" opacity=".45" />
      </g>
      {id === "switch" ? <Windows /> : id === "keys" ? <Keys /> : <NightDesk desk={uid + "desk"} />}
    </svg>
  );
}

function NightDesk({ desk }: { desk: string }) {
  return (
    <>
      {/* 屋顶、远窗和留着灯的近窗 */}
      <path fill="#825c76" d="M0 265h31v-16h15v16h24v37h40v-80h12v-9h18v9h19v32h87v19h20v-40h35v27h21v-42h35v62h42v-22h45v160H0z" />
      <g fill="#4c405f">
        {[[0,296,61],[68,270,42],[107,317,57],[263,290,58],[327,255,49],[380,304,35],[407,220,52]].map(([x,y,w],i) =>
          <g key={i} transform={`translate(${x} ${y})`}>
            <path d={`M0 0h${w}v180H0zM9 1v-9h16v9`} />
            <path d="M13-6v-30m-6 13h18" stroke="#4c405f" strokeWidth="2.3" />
            {Array.from({ length: 10 }, (_, n) =>
              <rect key={n} x={8 + n % 2 * 15} y={10 + Math.floor(n / 2) * 17} width="7" height="9" fill={(i + n * 3) % 5 < 2 ? "#ffcf80" : "#b68085"} opacity={n % 4 ? ".9" : ".48"} />)}
          </g>)}
      </g>
      <path d="M0 335h29v-27h24v27h58v-18h74v25h102v-14h39v19h47v-18h44v-20h27v80H0z" fill="#302941" />
      <path d="M0 368h444v76H0z" fill={`url(#${desk})`} />
      <path d="M0 369h444M21 406h89m-67 6h54m40 27h64m-23-40h65m144 25h48" fill="none" stroke="#ffda93" strokeWidth="2" />
      <ellipse cx="255" cy="397" rx="184" ry="27" fill="#702c45" opacity=".38" />
      <g stroke="#49323a" strokeWidth="3" strokeLinecap="round" fill="#FBEED7">
        <path d="M130 382Q41 392 60 345q8-14 3-25c-4-15 17-21 22-6 8 23-8 36-6 46q2 10 51 1Z" />
        <path d="M120 386q-19 0-17-18 4-57 46-77l65-2q39 21 57 97Z" />
        <path d="M131 311q56 24 106-5l7 17q-59 33-122 1Z" fill="#dc6145" />
        <circle cx="181" cy="341" r="8" fill="#f8bd5e" strokeWidth="2" />
        <g transform="translate(184 261) rotate(6) scale(.9)"><SnoopCatFace gaze="downRight" /></g>
        <path d="M139 349q-3 40 23 40h59c15 0 14-22-2-23l-41-1" />
        <path d="M214 388v-7m-10 7v-6" stroke="#bc8266" strokeWidth="2" />
      </g>
      <g stroke="#33263b" strokeWidth="3" strokeLinejoin="round">
        <path d="M147 390h223v12H161q-11 0-14-12" fill="#e2a884" />
        <path d="M249 391l22-95q1-7 8-7h111q9 0 7 10l-22 93q-1 6-7 6H245Z" fill="#a893af" />
        <path d="m258 387 22-92h110l-21 92Z" fill="#dac6c6" stroke="none" />
      </g>
      <path d="M320 322q2 17 16 18-13 2-16 17-2-15-16-17 14-2 16-18" fill="#fff2ca" />
      <path d="M0 429h136l-20 15H0z" fill="#e7d3ac" />
      <path d="M23 421h58m-31-6h66" stroke="#823e43" strokeWidth="3" />
      <g fill="#f4a251" stroke="#492d3e" strokeWidth="2.5">
        <path d="M63 365q22-6 20 11t-21 11" fill="none" strokeWidth="5" />
        <path d="M22 359h46l-4 36q-16 9-38 0Z" />
        <ellipse cx="45" cy="359" rx="23" ry="5" fill="#753f38" stroke="#ffe09f" />
      </g>
      <path d="M43 347q-10-10 0-21t0-22m10 39q-5-8 1-14" fill="none" stroke="#ffdfb4" strokeWidth="2" strokeLinecap="round" />
      <path d="M68 203l19 7m-9-24 14 15m5-22 5 15" stroke="#ffc776" strokeWidth="3" strokeLinecap="round" />
    </>
  );
}

function Windows() {
  return (
    <g stroke="#383044" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
      <path d="M0 255q28-27 57 5 7-15 34-4t44 29H0m274-48q25-46 64-31 49-80 106-28v96Z" stroke="none" fill="#fff6d9" />
      {([[30,254,-9,"#e16b45"],[174,178,9,"#efb75b"],[81,208,-2,"#fff7da"]] as const).map(([x,y,r,color], i) =>
        <g key={i} transform={`translate(${x} ${y}) rotate(${r} 134 113)`}>
          <rect x="5" y="7" width="269" height="224" rx="10" fill="#383044" />
          <rect width="269" height="224" rx="10" fill={color} />
          <path d="M0 28h269m-22-19 11 11m0-11-11 11" />
          <circle cx="16" cy="14" r="4" fill="#383044" />
          <circle cx="31" cy="14" r="4" fill="none" />
          {i === 2 && <rect x="10" y="38" width="249" height="173" rx="3" fill="#cb6656" />}
        </g>)}
      <g transform="translate(206 337) rotate(-8) scale(.94)"><SnoopCatFace gaze="right" /></g>
      <path d="M70 391h268v62H70z" fill="#ffcb77" />
      {[132,244].map((x) => <g key={x} transform={`translate(${x} 401)`}>
        <rect x="-16" y="-24" width="44" height="40" rx="19" fill="#FBEED7" />
        <path d="M-2 15v-8m15 8v-8" stroke="#bc8266" strokeWidth="2" />
      </g>)}
      <path d="M305 308l102 56-44 13 24 43-29 16-25-46-32 32Z" fill="#fff6d4" strokeWidth="5" />
      <path d="M316 286l9-27m10 37 25-17m-64 5-11-20M71 317l-23-9m24 24-15 2" fill="none" strokeWidth="4" />
      <path d="M377 218l44 24-23 7 10 17-13 8-9-18-13 12ZM14 354l39 21-17 6 11 16-11 6-10-18-12 12Z" fill="#fff8db" />
    </g>
  );
}

function Keys() {
  return (
    <>
      <g fill="#FBEED7" stroke="#49323a" strokeWidth="3">
        <path d="M122 346q-104-11-85-88 15-49 61-35c19 6 12 32-6 27q-23-8-29 16-10 42 59 52Z" />
        <path d="M110 353q3-97 115-64 76-27 111 64Z" />
      </g>
      <g stroke="#402e39" strokeWidth="3" strokeLinejoin="round">
        {[0,1].map(row => <g key={row} transform={`translate(${row ? -37 : 8} ${row ? 404 : 332})`}>
          {Array.from({length: row ? 6 : 5}, (_,i) =>
            <g key={i} transform={`translate(${i*87} ${!row && i === 2 ? 14 : 0})`}>
              <path d="M11 4h61l12 52v15H0V55z" fill="#bf775d" />
              <path d="M4 55h76" />
              <rect x="8" y="2" width="68" height="44" rx="9" fill={i===2 && !row ? "#e9603d" : "#fff2cf"} />
              <path d="M14 39h56" stroke="#ffda96" strokeWidth="2" />
            </g>)}
        </g>)}
        <path d="M141 290c-25 11-43 64-10 69q27 4 37-49m122-19q10 72 38 68c35-5 7-60-27-75" fill="#FBEED7" />
        <path d="M128 357v-10m10 10 2-8m177 6-3-9m14 12-2-10" stroke="#bc8266" strokeWidth="2" />
        <path d="M215 369h17m-9-8v16" stroke="#ffdfab" strokeWidth="4" />
      </g>
      <g transform="translate(222 262) rotate(-9) scale(.99)"><SnoopCatFace expression="sleeping" /></g>
      <path d="m332 257 16-2-14 19 17-2m0-51 22-4-16 26 22-3m-7-55 28-5-21 34 29-4" fill="none" stroke="var(--pc-head)" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" />
    </>
  );
}
