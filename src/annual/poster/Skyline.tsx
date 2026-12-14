import { useId } from "react";
import type { NightData } from "../types";
import type { PosterTheme } from "./Poster";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";

// 猫和纸飞机在预览、导出和选图缩略图里共用。
function PaperPlane() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d="M320 140q-17-38-44-17c-32 31-51-27-21-25 8 0 8 11 1 11-7 0-2 17 13 5q35-32 63 16Z" stroke="#49323a" strokeWidth="2" fill="#FBEED7" />
      <path d="M299 139q-2-48 50-59 38 10 40 52Z" stroke="#49323a" strokeWidth="2" fill="#FBEED7" />
      <path d="M357 93c-47 13-44-42-92-16l13 6-7 14c35-25 36 28 81 13" fill="#e55538" stroke="#683348" strokeWidth="2" />
      <path d="M281 73l6 13m1-15 5 13" stroke="#ffd483" strokeWidth="3" />
      <path d="M316 98q32 13 62-5l5 14q-30 16-74 9Z" fill="#e65b38" stroke="#683348" strokeWidth="2" />
      <g transform="translate(348 71) rotate(-10) scale(.51)"><SnoopCatFace /></g>
      <circle cx="348" cy="115" r="5" fill="#ffd166" stroke="#673542" strokeWidth="1.6" />
      <g stroke="#3c2d43" strokeWidth="2.5">
        <path d="M259 128l167-24-130 76-6-34Z" fill="#fff1c9" />
        <path d="M290 146l136-42-130 76Z" fill="#d39378" />
        <path d="M296 180l17-30 113-46Z" fill="#986075" />
        <path d="M313 150l113-46-67 66Z" fill="#fff5d8" />
      </g>
      <path d="M300 120q-1 27 15 24 13-2 12-25m42-6q4 20 16 14 9-4 2-19" stroke="#49323a" strokeWidth="2.5" fill="#FBEED7" />
      <path d="M310 143v-5m6 5-1-5m65-11-2-5m7 3-2-4" stroke="#bc8266" strokeWidth="1.3" />
      <path d="M262 153l-24 8m44-2-19 6m-4 2-7 2" stroke="#fff3c6" strokeWidth="2" />
    </g>
  );
}

interface Props {
  night: NightData;
  theme: PosterTheme;
  small?: boolean;
}

export function Skyline({ night, theme, small }: Props) {
  const id = useId().replace(/:/g, "");
  const dark = theme === "dusk";
  const sky = dark ? ["#211f41", "#514674", "#e68175", "#ffbf72"] : ["#ffefd0", "#ffd78e", "#ff9962", "#e26654"];
  const peak = Math.max(1, ...night.hourly_active_ms);
  return (
    <svg className="ap-skyline" viewBox={small ? "205 5 245 165" : "0 0 444 265"} aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          {[0, .55, .79, .95].map((t, i) => <stop key={t} offset={t} stopColor={sky[i]} />)}
        </linearGradient>
      </defs>
      <rect width="454" height="265" fill={`url(#${id})`} />
      <g fill="#fff3bf">
        <circle cx="347" cy="90" r="104" opacity=".1" />
        <circle cx="347" cy="90" r="88" opacity=".2" />
        <circle cx="347" cy="90" r="73" fill={dark ? "#ffdf97" : "#fffbe0"} />
        <path d="M199 31l41-18-37 21Zm58 30 20-12-17 14Zm133 91 42-19-40 22Z" opacity=".77" />
        {[[209,56],[262,45],[416,32],[237,81],[286,173],[402,169],[84,204],[199,186]].map(([x, y], i) =>
          <path key={i} transform={`translate(${x} ${y}) scale(${i % 2 ? .78 : 1})`} d="M0-10Q1-1 8 0 1 1 0 10-1 1-8 0-1-1 0-10" />)}
        {Array.from({ length: 40 }, (_, i) =>
          <circle key={i} cx={i * 183 % 444} cy={i * 73 % 227} r={i % 3 ? .72 : 1.36} opacity=".68" />)}
      </g>
      <g stroke="#fff1c6" opacity=".6" fill="none">
        <path d="M2 185h73m-55 6h20m130 13h75m-39-6h64m96-17h80m-96 6h55M398 84h50m-34 4h24" />
      </g>
      <PaperPlane />
      <path d="M0 209q35 1 65 16t79-14q33-17 78 8t97-7 55-10 70-14v55H0Z" fill={dark ? "#705174" : "#b85f58"} opacity=".55" />
      <path d="M0 244v-28h64v-7h25v8h12v14h23v-9h31v7h25v-4h34v-8h17v-7h19v13h19v-6h8v19h28v-35h12v12h36v-14h19v-7h12v36h22v-15h38v31Z"
        fill={dark ? "#554766" : "#7f4855"} opacity=".64" />
      {/* 横向按当地小时排列。屋顶距离同一基线的高度只由活跃时长决定。 */}
      {!small && night.hourly_active_ms.map((ms, i) => {
        const h = 60 * ms / peak;
        const hot = i === night.peak_hour && ms > 0;
        return <g key={i} transform={`translate(${8 + i * 18} 244)`}>
          <rect width="14" y={-h} height={h} fill={hot ? "#ffcc62" : "#30283e"} />
          <path d={`M0 ${-h}h14`} stroke={hot ? "#fff6c8" : "#452f48"} strokeWidth="1.5" />
          {Array.from({ length: Math.floor(h / 8) }, (_, row) =>
            <path key={row} d={`M3 ${-row * 8 - 5}h3m2 0h3`} stroke={hot ? "#ab4e39" : "#ffcb82"}
              strokeWidth="3" opacity={(i + row * 7) % 3 === 0 ? .28 : .94} />)}
        </g>;
      })}
      <path d="M0 244h444v21H0Z" fill="#30283e" />
      {!small && [0, 6, 12, 18, 23].map(i => (
        <text key={i} x={15 + i * 18} y="259" textAnchor="middle" fill="#ffe9c3" fontFamily="Georgia,serif" fontSize="13">
          {String(i).padStart(2, "0")}
        </text>
      ))}
    </svg>
  );
}
