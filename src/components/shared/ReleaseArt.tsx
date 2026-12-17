import { ArrowUp, Sparkle } from "lucide-react";
import { SnoopCatFace } from "./SnoopCatFace";
import "./release-art.css";

/** 更新包和日志共用一只探头的 Snoop。猫脸从盒盖后面升起，前爪最后搭上边缘。 */
export default function ReleaseArt({ book = false }: { book?: boolean }) {
  return (
    <svg className="release-art" viewBox="0 0 220 132" aria-hidden="true" focusable="false">
      <ellipse cx="110" cy="120" rx="73" ry="6" fill="currentColor" opacity=".12" />
      <g className="release-stars">
        <Sparkle x="33" y="38" width="17" height="17" stroke="none" fill="#f4b75e" />
        <Sparkle x="165" y="20" width="22" height="22" stroke="none" fill="#a99bfa" />
        <Sparkle x="187" y="45" width="10" height="10" stroke="none" fill="#f5bc67" />
        <circle cx="61" cy="22" r="2.8" fill="#ae9ffb" />
        <circle cx="22" cy="75" r="2" fill="#c4bafa" />
        <circle cx="203" cy="80" r="3" fill="#c4bafa" />
      </g>
      {!book && <path d="M48 74 70 52H150L172 74Z" fill="#6252b9" />}
      <g transform="translate(110 50)">
        <g className="release-cat">
          <g transform="scale(.51)">
            <SnoopCatFace gaze="left" outline="#593e39" outlineWidth={4.5} />
          </g>
        </g>
      </g>
      {book ? (
        <g strokeLinejoin="round">
          <path d="M110 77Q83 62 40 71L45 119Q83 113 110 124Q137 113 175 119L180 71Q137 62 110 77" fill="#6552cf" />
          <path d="M110 73Q88 58 46 64L50 112Q89 108 110 120Q131 108 170 112L174 64Q132 58 110 73" fill="#fbfaff" stroke="#b8aeed" strokeWidth="2" />
          <path d="M110 73V118" stroke="#d7d0f6" strokeWidth="3" />
          <path d="M63 81Q78 79 94 85M64 91Q79 89 87 92M126 85Q142 79 157 81M126 95Q137 91 151 91" fill="none" stroke="#d7d0f6" strokeWidth="4" strokeLinecap="round" />
          <path d="M142 96 143 121 150 116 156 119 155 95Z" fill="#8e7af3" />
        </g>
      ) : (
        <g>
          <path d="M48 70H172L163 115Q162 120 156 120H64Q58 120 57 115Z" fill="#6853ce" />
          <rect x="68" y="70" width="84" height="50" rx="5" fill="#8976eb" />
          <path d="M68 70H152V76H68Z" fill="#7663db" />
          <path d="M48 70 30 89 51 94 68 70ZM172 70 190 89 169 94 152 70Z" fill="#b9acff" stroke="#b9acff" strokeLinejoin="round" strokeWidth="3" />
          <ArrowUp x="93" y="78" width="34" height="34" stroke="white" className="release-arrow" />
        </g>
      )}
      <g className="release-paws">
        {[78, 142].map(x => (
          <g key={x} transform={`translate(${x} ${book ? 64 : 69})`}>
            <rect x="-10" y="-7" width="20" height="15" rx="7.5" fill="#fbeed7" stroke="#593e39" strokeWidth="2" />
            <path d="M-3 7V4M3 7V4" stroke="#ae816b" strokeWidth="1.6" strokeLinecap="round" />
          </g>
        ))}
      </g>
    </svg>
  );
}
