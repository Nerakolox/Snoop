// 旁白 / 注记组件（小猫 + Snoop 标签 + 文本）

import { tr } from "../../i18n";
import { CatMark } from "./CatMark";
import type { MarkupContext } from "../markup";
import { renderMarkup } from "../markup";

interface CatNoteProps {
  id?: string;
  ctx: MarkupContext;
  text: string;
  isAi?: boolean;
  className?: string;
}

export function CatNote({ id, ctx, text, isAi, className }: CatNoteProps) {
  return (
    <div className={`cat-note${className ? " " + className : ""}`} id={id}>
      <div className="cat-svg">
        <CatMark size={24} />
      </div>
      <div>
        <div className="cat-tag">
          <span>SNOOP</span>
          {isAi && <span className="mode-pill">{tr("AI 润色")}</span>}
        </div>
        <div className="cat-say">{renderMarkup(text, ctx)}</div>
      </div>
    </div>
  );
}
