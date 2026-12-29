import { SnoopCatFace } from "../shared/SnoopCatFace";

export default function SleepingCat() {
  return (
    <div className="ws-empty__art" aria-hidden>
      <svg viewBox="-138 -108 276 212" className="ws-empty__cat">
        <ellipse cx="0" cy="84" rx="76" ry="8.5" className="ws-empty__shadow" />
        <g transform="translate(0 2) scale(0.92)">
          <SnoopCatFace
            expression="sleeping"
            outline="var(--ws-cat-outline)"
            outlineWidth={4.5}
          />
          <path
            fill="#f5a99d"
            opacity="0.65"
            d="M-75 31a12 6 0 1 0 24 0a12 6 0 1 0-24 0m126 0a12 6 0 1 0 24 0a12 6 0 1 0-24 0"
          />
          <path
            stroke="var(--ws-cat-outline)"
            strokeWidth="4"
            strokeLinecap="round"
            d="M-84 22l-20-6m20 18-18 5M84 22l20-6M84 34l18 5"
          />
        </g>
        <g fill="var(--ws-ink)" className="ws-empty__zzz">
          <text x="86" y="-42" fontSize="18" fontWeight="650" opacity="0.68">
            z
          </text>
          <text x="104" y="-60" fontSize="14" fontWeight="650" opacity="0.46">
            z
          </text>
          <text x="118" y="-75" fontSize="11" fontWeight="650" opacity="0.28">
            z
          </text>
        </g>
      </svg>
    </div>
  );
}
