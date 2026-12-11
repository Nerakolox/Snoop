// 旁白 / 注记组件（边线 + Snoop 标签 + 文本）

import type { ReactNode } from "react";
import type { MarkupContext } from "../markup";
import { renderMarkup } from "../markup";

interface CatNoteProps {
  id?: string;
  ctx: MarkupContext;
  text: string;
  isAi?: boolean;
  className?: string;
  children?: ReactNode;
}

export function CatNote({ id, ctx, text, isAi, className }: CatNoteProps) {
  return (
    <div className={`cat-note${className ? " " + className : ""}`} id={id}>
      <div className="cat-svg">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
          <circle cx="12" cy="7" r="4"/>
        </svg>
      </div>
      <div>
        <div className="cat-tag">
          <span>SNOOP</span>
          {isAi && <span className="mode-pill">AI 润色</span>}
        </div>
        <div className="cat-say">{renderMarkup(text, ctx)}</div>
      </div>
    </div>
  );
}
