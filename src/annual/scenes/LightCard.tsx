// too_little：记录太少的轻卡片（copy 里只有 light: {title, body}）

import type { AnnualView } from "../types";

interface Props { view: AnnualView }

export function LightCard({ view }: Props) {
  const light = view.copy.light;

  return (
    <section className="scene" id="scene-0" data-rail="启封">
      <div className="cover-wrap">
        <div className="portal-year">
          {String(view.year).slice(0, 2)}
          <span>{String(view.year).slice(-2)}</span>
        </div>
        <h1 className="light-title">{light?.title ?? `${view.year} 还没攒够一页`}</h1>
        <p className="light-body">
          {light?.body ?? "记录还太少，等日子多一点，再回来翻这一页。"}
        </p>
      </div>
    </section>
  );
}
