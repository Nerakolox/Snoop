import { SnoopCatFace } from "../../components/shared/SnoopCatFace";

const motifs = {
  switch: (
    <>
      <rect x="31" y="36" width="69" height="47" rx="4" fill="#c47851" />
      <rect x="42" y="50" width="69" height="47" rx="4" fill="#eeb47d" />
      <rect x="54" y="64" width="69" height="47" rx="4" fill="#fff2d9" />
      <path d="M54 76h69M61 70h1m5 0h1m5 0h1" />
      <path d="m79 84 2 24 6-7 8 13 6-4-8-13 8-2Z" fill="currentColor" />
    </>
  ),
  focus: (
    <>
      <path d="M50 36h54q0 27-24 36v5q24 10 24 37H50q0-27 24-37v-5Q50 63 50 36Z" fill="#fff7df" />
      <path d="M58 51h38q-5 10-19 15-14-5-19-15M54 111q22-25 46 0" fill="#ce7541" stroke="none" />
      <path d="M77 71v21" stroke="#ce7541" strokeDasharray="1 4" />
      <path d="M46 32h62v6H46zm0 80h62v6H46z" fill="#b67558" />
      <path d="M40 60h-6m8-9-5-3m76 38h6m-7 10 5 3" />
    </>
  ),
  silent: (
    <>
      <path d="M87 29a41 41 0 1 0 34 51A38 38 0 0 1 87 29Z" fill="#fff0b7" />
      <path d="M93 110q26-17 26 2c0 5-7 5-7 0q0-5-16 5Z" fill="#FBEED7" />
      <path d="M57 116q-3-20 12-31h20q16 12 13 31Z" fill="#FBEED7" />
      <path d="M66 92q13 5 27-1" stroke="#dd6446" strokeWidth="4" />
      <path d="M71 104v6q-4 0-4 6m15-12v6q-4 0-4 6" strokeWidth="1.8" />
      <g transform="translate(79 74) rotate(-10) scale(.24)">
        <SnoopCatFace outlineWidth={9} />
      </g>
      <path d="M106 39v16m-8-8h16m3 14v7m-4-3h8" />
    </>
  ),
  idle: (
    <>
      <ellipse cx="74" cy="107" rx="46" ry="8" fill="#ebb37c" />
      <path d="M98 64q25-7 21 11t-25 14" strokeWidth="6" />
      <path d="M43 61h60l-6 34q-3 16-24 16T49 95Z" fill="#fff6de" />
      <ellipse cx="73" cy="61" rx="30" ry="6" fill="#935940" />
      <path d="M64 48c6-7-10-10 1-20m12 20c9-8-8-12 3-22" stroke="#af6846" />
      <path d="M65 79h16v14H65z" fill="#d2703b" stroke="none" />
      <path d="M73 78V66" stroke="#b16d42" />
    </>
  ),
};

export type MemoryKind = keyof typeof motifs;

export function MemoryStamp({ kind, date }: { kind: MemoryKind; date: string }) {
  return (
    <svg className={`memory-stamp stamp-${kind}`} aria-hidden="true" viewBox="0 0 188 200">
      <rect x="11" y="11" width="136" height="172" fill="#fffaf0" stroke="#fffaf0" strokeWidth="10" strokeDasharray="7 5" />
      <g transform="translate(3 5)">
        <path d="M15 12h122v159H15Z" fill="currentColor" opacity=".14" />
        <path d="M19 16h114v151H19Z" stroke="currentColor" fill="none" opacity=".44" />
        <circle cx="76" cy="75" r="46" fill="currentColor" opacity=".13" />
        <g stroke="#49323a" fill="none" color="#49323a" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          {motifs[kind]}
        </g>
        <path d="M29 134h94" stroke="currentColor" opacity=".6" />
        <text textAnchor="middle" x="76" y="154" fill="currentColor" fontFamily="var(--annual-mono)" fontSize="13" letterSpacing="1">{date}</text>
      </g>
      <g stroke="#694737" strokeWidth="1.5" fill="none" opacity=".55" transform="translate(7 -16) rotate(-14 145 148)">
        <circle cx="139" cy="144" r="28" />
        <circle cx="139" cy="144" r="23" strokeDasharray="2 2" />
        {[139, 145, 151].map((y) => <path key={y} d={`M107 ${y}q9-5 19 0t19 0 19 0 19 0`} />)}
      </g>
    </svg>
  );
}
