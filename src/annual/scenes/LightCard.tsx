// too_little：记录太少的轻卡片（copy 里只有 light: {title, body}）

import { tr } from "../../i18n";
import { renderMarkup } from "../markup";
import windowArt from "../window.svg";
import type { AnnualView } from "../types";

interface Props { view: AnnualView }

export function LightCard({ view }: Props) {
  const ctx = { icons: {}, names: {} };
  const light = view.copy.light;

  return (
    <section className="scene" id="scene-0" data-rail={tr("启封")}>
      <div className="cover-wrap short-letter">
        <img src={windowArt} alt="" />
        <div className="portal-year">
          {String(view.year).slice(0, 2)}
          <span>{String(view.year).slice(-2)}</span>
        </div>
        <h1 className="light-title">{renderMarkup(light?.title ?? tr("{0} 还没攒够一页", view.year), ctx)}</h1>
        <p className="light-body">
          {renderMarkup(light?.body ?? tr("这一年的记录还很短，先把这些日子留在这里。"), ctx)}
        </p>
      </div>
    </section>
  );
}
