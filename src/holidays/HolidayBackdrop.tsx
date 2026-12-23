import type { CSSProperties } from "react";
import type { Holiday } from "./calendar";
import { PawPrint } from "../components/shared/SnoopCatFace";
import { Star } from "./HolidayHat";

export function lag(seconds: number) {
  return { "--lag": `${seconds}s` } as CSSProperties;
}

type Point = { x: number; y: number; scale: number };

export function Twinkle({ x, y, scale, color = "#fffae4" }: Point & { color?: string }) {
  return (
    <path transform={`translate(${x} ${y}) scale(${scale})`}
      d="M0-10Q1-1 8 0Q1 1 0 10Q-1 1-8 0Q-1-1 0-10" fill={color} />
  );
}

function Sky({ holiday }: { holiday: Holiday }) {
  return (
    <>
      {Array.from({ length: holiday === "year" ? 48 : 17 }, (_, i) => (
        <circle key={i} cx={7 + (i * 103) % 472} cy={8 + (i * i * 59 + i * 19) % 136}
          r={i % 3 * .5 + .62} fill="#fffbea" opacity={.42 + i % 4 * .14} />
      ))}
      <Twinkle x={24} y={45} scale={.74} />
      <Twinkle x={194} y={34} scale={.72} />
      <Twinkle x={449} y={72} scale={.83} />
      <Twinkle x={246} y={15} scale={.49} />
      <Twinkle x={416} y={31} scale={.5} />
      {holiday !== "home" && (
        <>
          <Twinkle x={410} y={-45} scale={.68} />
          <Twinkle x={368} y={-13} scale={.48} />
          <Twinkle x={450} y={-16} scale={.48} />
          <circle cx="392" cy="-29" r="1.6" fill="#fffbeb" />
          <circle cx="429" cy="-8" r="1.2" fill="#fffbea" />
        </>
      )}
    </>
  );
}

function Fir({ x, y, scale, color }: Point & { color: string }) {
  return (
    <path transform={`translate(${x} ${y}) scale(${scale})`}
      d="M0-71-16-36-9-38-23-15-14-17-28 0H28L14-17 23-15 9-38 16-36Z" fill={color} />
  );
}

const bulbs = [[91, 87], [111, 92], [132, 87], [81, 113], [101, 121], [122, 121], [144, 112],
  [66, 148], [87, 155], [111, 159], [135, 154], [157, 144]];
const branches = [[112, 71, "#285969"], [84, 54, "#307273"], [58, 38, "#3e8781"]] as const;

function SnowyHills() {
  return (
    <>
      <path d="M0 86 41 99 103 76 150 90 208 52 269 97 359 62 457 89 480 76V210H0Z" fill="var(--far)" />
      <path d="M171 76 208 52 241 77 214 69 204 74 195 68Z" fill="#f7ecff" opacity=".85" />
      <path d="M0 139Q79 85 157 125T318 111Q420 83 480 106V202H0Z" fill="var(--mid)" />
      {Array.from({ length: 22 }, (_, i) => (
        <Fir key={i} x={i * 24 - 12} y={174 - (i % 5) * 3} scale={(i * 17 % 9) * .045 + .28} color="var(--near)" />
      ))}
      <path d="M0 135Q60 169 150 157T307 167Q415 140 480 148V203H0Z" fill="#ded6ff" />
      <path d="M0 149Q79 156 155 179T319 176Q425 146 480 163V201H0Z" fill="#fbf5ff" />
      <Fir x={6} y={191} scale={1.56} color="#6560a5" />
      <Fir x={30} y={193} scale={.91} color="#8580bd" />
      <Fir x={463} y={190} scale={1.41} color="#7068a9" />
      <Fir x={432} y={197} scale={.83} color="#8980c1" />
      <ellipse cx="112" cy="189" rx="67" ry="6" fill="#b4a2db" opacity=".52" />
      <rect x="104" y="152" width="16" height="37" rx="2" fill="#936558" />
      {branches.map(([y, width, color]) => (
        <g key={y} transform={`translate(112 ${y}) scale(${width / 70})`}>
          <path d="M0-12Q-33 36-70 56Q-68 66-38 63Q-25 72 0 67Q22 74 36 64Q61 68 70 56Q39 42 0-12Z" fill={color} stroke="#38566f" strokeWidth="2.8" strokeLinejoin="round" />
          <path d="M-70 56Q-53 66-37 57Q-16 69-1 62Q22 70 36 58Q54 65 70 56Q62 69 36 65Q19 74-2 69Q-25 73-38 64Q-58 68-70 56Z" fill="#f5f5ff" />
        </g>
      ))}
      <path d="M88 85Q111 101 136 85M77 111Q112 135 146 110M60 145Q115 174 161 143" fill="none" stroke="#eec490" strokeWidth="2.2" strokeLinecap="round" />
      {bulbs.map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r="4.5" fill={["#f78a73", "#ffc65b", "#c9beff"][i % 3]} />
          <g className="sn-reveal sn-lit" style={lag(1.12 + i * .061)}>
            <circle cx={x} cy={y} r="17" fill="var(--sn-glow)" />
            <circle cx={x} cy={y} r="4" fill="#fff8bb" />
          </g>
        </g>
      ))}
      <path d="M104 182H120V190H104Z" fill="#936558" />
      <g transform="translate(48 159) rotate(-6) scale(.95)" stroke="#884459" strokeWidth="1.9">
        <rect y="6" width="37" height="26" rx="3" fill="#e65954" />
        <rect y="5" x="-2" width="41" height="9" rx="2" fill="#ff7960" />
        <rect x="15" y="5" width="7" height="27" fill="#ffda82" stroke="none" />
        <path d="M18 5C0 3 7-10 18 5C30-11 37 2 18 5" stroke="#e69448" fill="#ffda82" />
      </g>
      {Array.from({ length: 64 }, (_, i) => (
        <circle key={i} className="sn-flake" cx={i * 73 % 480} cy={(i * i * 13 + i * 29) % 173}
          r={1.1 + i % 4 * .53} fill="#fffefa" opacity=".78" style={lag((i % 8) * .13)} />
      ))}
    </>
  );
}

// 星星从键帽出发，沿同一条弧线逐点留下闪光，最后点亮树梢。
const trail = [[176, 174, .21], [184, 151, .27], [193, 135, .33], [203, 119, .42], [214, 99, .58],
  [200, 81, .65], [180, 55, .73], [156, 40, .82], [128, 30, .94]];

export function StarFlight() {
  return (
    <>
      {trail.map(([x, y, at], i) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <g className="sn-glint" style={{ "--at": `${at}s` } as CSSProperties}>
            <Twinkle x={0} y={0} scale={i % 2 ? .67 : .48} color="#fff7b2" />
            <circle cx={i % 2 ? 8 : -6} cy="5" r="1.8" fill="#ffda6c" />
          </g>
        </g>
      ))}
      {Array.from({ length: 8 }, (_, i) => (
        <g key={i} transform={`translate(112 40) rotate(${i * 45})`}>
          <path className="sn-ray" d="M0-20V-31" stroke="#fff5a2" strokeWidth="3.6" strokeLinecap="round" />
        </g>
      ))}
      <g className="sn-star">
        <g className="sn-starlight"><circle cx="112" cy="40" r="47" fill="var(--sn-glow)" /></g>
        <g transform="translate(112 40)"><Star /></g>
      </g>
    </>
  );
}

function Firework({ x, y, scale, color, delay, paw }: Point & { color: string; delay: number; paw?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`} style={lag(delay)}>
      {scale >= .5 && (
        <g className="sn-rocket">
          <path d="M0 1Q-3 14 1 32" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray="11 4 4 3 1 5" fill="none" />
          <circle r="3.6" fill="#fff9d7" />
        </g>
      )}
      <g transform={`scale(${scale})`}>
        <g className="sn-reveal sn-burst">
          <circle r="36" opacity=".57" fill="var(--sn-glow)" />
          {Array.from({ length: 16 }, (_, i) => (
            <g key={i} transform={`rotate(${22.5 * i})`}>
              <path className="sn-streak" d={`M0 -${paw ? 21 : 9}Q2 -24 0 -${33 + i % 2 * 7}`}
                stroke={color} strokeWidth="2.6" fill="none" strokeLinecap="round" />
              <circle cy={-40 - i % 2 * 6} r="1.9" fill="#fff3bd" />
              <g transform="translate(0 -38)">
                <g className="sn-ember" style={{
                  "--spark": `${(i * 13) % 5 * .04}s`,
                  "--ex": i % 2 ? "2px" : "-3px",
                } as CSSProperties}>
                  <circle cy="-3" r="1.7" fill={color} />
                  <circle cy="4" r="1.1" fill="#fffbee" />
                </g>
              </g>
            </g>
          ))}
          {paw ? (
            <g transform="translate(-18 -18) scale(1.5)" fill="#fff2ac"><PawPrint /></g>
          ) : <Twinkle x={0} y={0} scale={.8} />}
        </g>
        <g className="sn-pop"><circle r="68" opacity=".78" fill="var(--sn-glow)" /></g>
      </g>
    </g>
  );
}

// 用路径手写年份，逐个数字描边显示。
const digits = {
  0: "M0 10C0-4 20-4 20 10V22C20 36 0 36 0 22Z",
  2: "M1 5Q3 0 10 0C21 0 22 10 15 17L0 32H20",
  6: "M18 1C7-3 0 7 0 21C0 36 20 36 20 22C20 10 4 10 0 20",
  7: "M0 0H21L6 32",
};

function Year({ next }: { next: boolean }) {
  return (
    <g transform="translate(55 66)" fill="none" stroke={next ? "#ffed9e" : "#fcf0df"}
      strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
      {([2, 0, 2, next ? 7 : 6] as const).map((digit, i) => (
        <path key={i} className={next ? "sn-digit" : undefined} style={{ "--type": `${i * .098 + .57}s` } as CSSProperties}
          transform={`translate(${i * 30} 0)`} d={digits[digit]} />
      ))}
      {next ? <g stroke="none"><Twinkle x={124} y={0} scale={.71} /></g> : <path className="sn-caret" d="M122-3V36" strokeWidth="2.3" />}
    </g>
  );
}

function NewYear() {
  return (
    <>
      <g className="sn-meteor" opacity="0">
        <path d="M0 0 72-13 1 3Z" fill="#fff1ba" opacity=".72" />
        <circle r="16" fill="var(--sn-glow)" />
        <Twinkle x={0} y={0} scale={.88} />
        <circle cx="16" cy="1" r="1.5" fill="#fff5da" />
        <circle cx="31" cy="-9" r="1.1" fill="#fff5da" />
      </g>
      <path fill="var(--far)" d="M0 116Q81 98 145 122Q225 91 316 115L480 90V203H0Z" />
      {Array.from({ length: 28 }, (_, i) => {
        const height = 26 + (i * 49 % 43);
        return (
          <g key={i} transform={`translate(${18 * i - 1} ${183 - height})`}>
            <path d={`M0 0H16V${height}H0Z`} fill={i % 3 === 0 ? "var(--near)" : "var(--mid)"} />
            {Array.from({ length: Math.floor(height / 10) }, (_, row) => (
              <path key={row} d={`M3 ${row * 10 + 4}h3v4H3Zm7 0h3v4h-3Z`}
                fill={(row * 3 + i * 5) % 7 > 2 ? "#ffd999" : "#8078ae"} opacity=".84" />
            ))}
          </g>
        );
      })}
      <path fill="var(--near)" d="M0 172H34V158H55V173H119V155H145V162H179V141H203V174H248V161H380V151H417V170H480V200H0Z" />
      <path d="M0 181H480V201H0Z" fill="#685998" />
      {Array.from({ length: 22 }, (_, i) => (
        <path key={i} d={`M${i * 49 % 480} ${184 + i % 4 * 3}h${4 + i % 3 * 4}`}
          stroke={i % 3 === 1 ? "#ffd48c" : "#b899e9"} strokeWidth="2.2" strokeLinecap="round" />
      ))}
      <g className="sn-old"><Year next={false} /></g>
      <g className="sn-reveal sn-twenty"><Year next /></g>
      <Firework x={36} y={33} scale={.66} color="#ffc7a0" delay={.98} />
      <Firework x={217} y={48} scale={.95} color="#ffd572" delay={2.01} paw />
      <Firework x={442} y={55} scale={.79} color="#ffaab8" delay={1.48} />
      <Firework x={127} y={28} scale={.47} color="#d9ccff" delay={1.22} />
    </>
  );
}

function Lantern({ x, y, scale, top }: Point & { top: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d={`M0 ${(top - y) / scale}V-27M0 29V53`} stroke="#9b3435" strokeWidth="2.5" />
      <path d="M0 40V63M-4 46V63M4 46V63" stroke="#cf3630" strokeWidth="3" />
      <circle cy="42" r="4.5" fill="#ffbe4a" />
      <g className="sn-reveal sn-warm"><circle r="74" fill="var(--sn-glow)" /></g>
      <ellipse rx="33" ry="30" fill="#e34533" stroke="#973139" strokeWidth="2.5" />
      <ellipse rx="20" ry="30" fill="#f35531" stroke="#ffab4b" strokeWidth="2" />
      <ellipse rx="9" ry="30" fill="#ff7040" stroke="#ffab4b" strokeWidth="1.5" />
      <g className="sn-reveal sn-warm"><circle r="32" fill="var(--sn-glow)" /></g>
      <path d="M-14-29H14M-14 29H14" fill="none" stroke="#94293b" strokeWidth="8" strokeLinecap="round" />
      <path d="M-12-30H12M-12 28H12" stroke="#ffcd63" strokeWidth="3.3" strokeLinecap="round" />
    </g>
  );
}

const houses = [[114, 140, .7], [207, 153, .89], [442, 135, 1.06], [25, 151, 1.19], [129, 171, .97]];
const blossoms = [[16, 15, .76], [29, 34, .99], [93, 13, .8], [106, 5, .45], [156, 5, .6],
  [441, -33, .86], [460, -44, .63], [448, -52, .49], [422, -22, .51]];

function Home() {
  return (
    <>
      <circle cx="210" cy="99" r="38" fill="#fff0b4" />
      <path d="M0 125Q127 78 200 116T400 107L480 91V200H0Z" fill="var(--far)" />
      <path d="M0 127Q80 159 184 127T389 145L480 110V200H0Z" fill="var(--mid)" />
      {houses.map(([x, y, scale], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
          <path fill="var(--near)" d="M-47 0H47V68H-47Z" />
          <path d="M-61 2Q-36 6-7-17L0-24 7-17Q36 6 61 2L53 11H-53Z" fill="#753f58" stroke="#643548" strokeWidth="2.7" />
          <path d="M-61 0Q-29 3 0-21Q32 4 61 0" fill="none" stroke="#ffd099" strokeWidth="3" strokeLinecap="round" />
          {[-26, 0, 26].map((offset, j) => (
            <g key={offset} transform={`translate(${offset} 31)`}>
              <path d="M-9-12H9V13H-9Z" fill="#70394a" />
              <g className="sn-reveal sn-lit" style={lag(i * .2 + j * .07)}>
                <circle r="28" opacity=".88" fill="var(--sn-glow)" />
                <path d="M-9-12H9V13H-9Z" fill="#ffe697" />
              </g>
              <path d="M0-12V13M-9-4H9" stroke="#873545" strokeWidth="2.8" />
            </g>
          ))}
        </g>
      ))}
      <Lantern x={64} y={66} scale={1.04} top={24} />
      <Lantern x={135} y={46} scale={.65} top={10} />
      <Lantern x={439} y={26} scale={.8} top={-32} />
      <path fill="#864352" d="M-2 50Q30 20 65 22Q102 20 122 10L162 4L123 14Q107 24 68 28Q29 30-2 64Z M23 36L17 15L9 6L18 12L28 35ZM77 25L96 8L106 4L94 12L87 25Z M482-65Q462-42 438-35L411-16L437-30Q465-32 482-50Z M459-35L443-54L454-46L466-40Z" />
      {blossoms.map(([x, y, scale]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
          {[0, 72, 144, 216, 288].map(angle => (
            <ellipse key={angle} transform={`rotate(${angle})`} cy="-5" rx="4.1" ry="5.5" fill="#ed5e56" />
          ))}
          <circle r="3.4" fill="#ffce72" />
          <circle r="1.55" fill="#fff8c7" />
        </g>
      ))}
    </>
  );
}

export function HolidayBackdrop({ holiday }: { holiday: Holiday }) {
  return (
    <>
      <Sky holiday={holiday} />
      {holiday === "snow" ? <SnowyHills /> : holiday === "year" ? <NewYear /> : <Home />}
    </>
  );
}
