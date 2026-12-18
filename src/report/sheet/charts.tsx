import { useState } from "react";
import { tr } from "../../i18n";
import { formatDurationCompact as duration } from "../../utils/format";
import type { ReportView } from "../types";
import { timeSamples } from "./copy";

function Landscape() {
  return <svg className="rs-distance" viewBox="0 0 1080 350" aria-hidden="true">
    <g fill="#fff4c0">
      <circle cx="766" cy="197" r="167" opacity=".14"/>
      <circle cx="766" cy="197" r="130" opacity=".34"/>
      <circle cx="766" cy="197" r="97" fill="#fff8d6"/>
    </g>
    <g fill="#fff7e2" opacity=".84">
      <path d="M0 57Q53 52 71 79Q102 78 113 91Q139 87 150 96H0ZM0 104H209L156 109H0Z"/>
      <path d="M454 60Q473 54 501 54Q524 34 555 50Q581 47 599 59ZM484 67H636L596 70H484Z"/>
      <path d="M865 110Q889 102 911 104Q942 78 979 95Q995 75 1016 76Q1028 40 1080 47V110ZM943 117H1080V124Z"/>
      <path d="M124 143H347L315 140H164ZM557 140H758L728 144H620ZM811 172H1064L982 176H850Z"/>
    </g>
    <path fill="var(--far)" d="M0 180L50 142L89 173L135 148L166 169L256 123L336 175L424 146L514 189L594 161L636 187L688 172L772 224L831 193L934 128L970 148L1060 95L1080 101V350H0Z"/>
    <path fill="var(--middle)" d="M0 154Q85 157 181 223C308 138 373 202 451 220S552 145 653 211Q745 267 825 224Q892 185 996 162L1080 132V350H0Z"/>
    <g fill="var(--distant-city)">
      <path d="M0 242V207H39V178H66V213H91V196H105V209H118V193H154V224H200V215H236V242H260V203H287V188H308V209H336V221H354V185H378V217H404V240H434V222H462V251H488V227H510V196H550V208H571V187H586V184H606V212H641V232H691V237H741V208H773V226H802V198H831V216H863V192H897V208H926V161H951V199H964V181H995V206H1020V147H1062V186H1080V350H0Z"/>
      <path d="M46 181H58L51 151ZM276 209L268 154L265 209ZM935 169L939 134L942 169Z"/>
    </g>
    {Array.from({length: 36}, (_, i) => <rect key={i} x={i * 31 % 1080} y={247 + i * 17 % 31} width={8} height={4} fill="#ffe0aa" opacity=".6"/>)}
    <path d="M0 244L30 227L54 244V254H80V236H120V265H166V254H191V263H245V280H306V250H337V265H399V237H437V248H469V282H512V242H562V267H619V233H680V262H705V246H758V277H837V254H857V249H887V231H912V246H928V261H986V245H1008V239H1044V211H1080V350H0Z" fill="var(--near)"/>
    <g stroke="var(--near)" strokeWidth="3" fill="none" strokeLinecap="round">
      <path d="M228 84Q241 83 246 94Q249 83 261 80M270 73Q277 72 281 80Q284 71 291 69M206 103Q212 102 216 108Q218 101 226 100"/>
    </g>
  </svg>;
}

export function Skyline({ detail, interactive }: { detail: ReportView; interactive: boolean }) {
  const samples = timeSamples(detail);
  const [cursor, setCursor] = useState<number | null>(null);
  const max = Math.max(0, ...samples.map(s => s.ms));
  // 周/月的日峰值并列时，和归档 max_day 一样取最后一天；小时则取最早。
  const peak = detail.report_type === "day" ? samples.findIndex(s => s.ms === max) : samples.map(s => s.ms).lastIndexOf(max);
  const index = cursor != null && samples[cursor] ? cursor : peak;
  const sample = samples[index];
  const step = 1000 / (samples.length || 1);
  const width = Math.min(step * .82, 86);
  const height = (ms: number) => max ? 164 * ms / max : 0;
  const label = sample ? `${sample.label} · ${duration(sample.ms)}` : "";
  const explore = !interactive || !max ? {} : {
    role: "slider", tabIndex: 0, "aria-label": tr("活跃时长"),
    "aria-valuemin": 0, "aria-valuemax": samples.length - 1, "aria-valuenow": index, "aria-valuetext": label,
    onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
      const bounds = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - bounds.left) / bounds.width * 1080 - 40;
      setCursor(Math.max(0, Math.min(samples.length - 1, Math.floor(x / step))));
    },
    onPointerLeave() { setCursor(null); }, onBlur() { setCursor(null); },
    onKeyDown(e: React.KeyboardEvent) {
      const end = samples.length - 1;
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, ArrowDown: index - 1, Home: 0, End: end }[e.key];
      if (next == null) return;
      e.preventDefault();
      setCursor(Math.min(end, Math.max(0, next)));
    },
  };
  const n = Math.floor(width / 10);
  return <div className="rs-city" {...explore}>
    <Landscape/>
    <svg className="rs-towers" viewBox="0 0 1080 350" aria-hidden="true">
      {max > 0 && <text x="64" y="43" fontSize="19" fill="#58536d">
        {detail.report_type === "day" ? tr("每小时活跃时长") : tr("每日活跃时长")}
      </text>}
      {max > 0 && samples.map((s, i) => {
        const h = height(s.ms);
        const hot = i === index;
        const x = 40 + step * (i + .5);
        return <g key={i} transform={`translate(${x} 296)`}>
          <g className="rs-building" style={{animationDelay: `${i * 13}ms`}}>
            <rect x={-width / 2} width={width} y={-h} height={h} fill={hot ? "#ffb052" : "var(--tower)"}/>
            <rect x={width / 5} width={width * .3} y={-h} height={h} fill="#240f45" opacity=".17"/>
            {s.ms > 0 && <path d={`M${-width / 2} ${-h}h${width}`} stroke={hot ? "#fff5bb" : "var(--roof)"} strokeWidth={3}/>}
            {Array.from({length: Math.floor(h / 13)}, (_, r) => Array.from({ length: n }, (_, c) =>
              <rect key={`${r}-${c}`} x={(c - (n - 1) / 2) * 9 - 2.3} y={-r * 13 - 10} width="4.6" height="6" rx=".8"
                fill={hot ? "#843958" : (r * 3 + i + c) % 4 ? "#ffdd93" : "#fff5db"} opacity={(r * 7 + c * 17 + i) % 5 > 1 ? .9 : .23}/>
            ))}
          </g>
        </g>;
      })}
      <rect y="296" width="1080" height="54" fill="#fff"/>
      {max > 0 && samples.map((s, i) => s.tick && <text key={i} x={40 + step * (i + .5)} y="332" fill="#696779" textAnchor="middle" fontSize="20">{s.tick}</text>)}
    </svg>
    {max > 0 && <span className="rs-reading" style={{ left: Math.max(167, Math.min(913, 40 + step * (index + .5))), bottom: height(sample.ms) + 69 }}>{label}</span>}
  </div>;
}
