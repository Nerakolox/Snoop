import { tr, getLocale } from "../../i18n";
import { useLayoutEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { bucketWithThresholds, computePercentileThresholds, intensityVar } from "../../analytics";
import { inputKeyLabel } from "../../keyboardLayout";
import { formatSharePct } from "../../utils/format";
import { SnoopCatFace } from "../shared/SnoopCatFace";

const PAGE_SIZE = 6;

interface Props {
  counts: Record<string, number>;
  allCounts: number[];
  selected: string | null;
  preview: string | null;
  onPreview: (code: string | null) => void;
  onSelect: (code: string) => void;
  emptyMessage: string;
}

export default function TopKeysPanel({ counts, allCounts, selected, preview, onPreview, onSelect, emptyMessage }: Props) {
  const thresholds = useMemo(() => computePercentileThresholds(allCounts), [allCounts]);
  const ranked = useMemo(() => Object.entries(counts).sort((a, b) => b[1] - a[1]), [counts]);
  const total = allCounts.reduce((sum, count) => sum + count, 0);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(ranked.length / PAGE_SIZE);
  const selectedPage = Math.floor(ranked.findIndex(([code]) => code === selected) / PAGE_SIZE);
  useLayoutEffect(() => {
    if (selectedPage >= 0) setPage(selectedPage);
  }, [selected, selectedPage]);

  const current = Math.max(0, Math.min(page, pages - 1));
  const start = current * PAGE_SIZE;
  return (
    <section className="kb-panel kb-ranking" aria-label={tr("按键排行")}>
      <header className="kb-panel-title">
        <h2>{tr("按键排行")}</h2>
        {!!total && <span>{tr("共 {0} 个键", ranked.length)}</span>}
        {pages > 1 && (
          <div className="kb-pager">
            <button type="button" aria-label={tr("上一页按键")} disabled={!current}
              onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
            <span aria-live="polite">{current + 1} / {pages}</span>
            <button type="button" aria-label={tr("下一页按键")} disabled={current + 1 >= pages}
              onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
          </div>
        )}
      </header>
      {!total ? (
        <div className="kb-empty">
          <svg viewBox="-112 -100 224 200" width="44" aria-hidden><SnoopCatFace expression="sleeping" outlineWidth={7} /></svg>
          <span>{emptyMessage}</span>
        </div>
      ) : (
        <div key={current} className="kb-rank-list" onMouseLeave={() => onPreview(null)}>
          {ranked.slice(start, start + PAGE_SIZE).map(([code, count], index) => {
            const name = inputKeyLabel(code);
            const level = bucketWithThresholds(count, thresholds);
            const share = formatSharePct(count / total * 100);
            return (
              <button type="button" key={code} className="kb-rank-row" aria-pressed={selected === code}
                aria-label={tr("第 {0} 名，{1}，{2} 次，占比 {3}", start + index + 1, name, count, share)}
                data-preview={preview === code}
                onMouseEnter={() => onPreview(code)} onMouseLeave={() => onPreview(null)}
                onFocus={(e) => { if (e.target.matches(":focus-visible")) onPreview(code); }}
                onBlur={() => onPreview(null)} onClick={() => onSelect(code)}>
                <span>{start + index + 1}</span>
                <kbd>{code.startsWith("Numpad") ? name.replace(tr("小键盘 "), "Num ").replace("Enter", "↵") : name}</kbd>
                <span className="kb-track"><i style={{
                  background: intensityVar(level), transform: `scaleX(${count / ranked[0][1]})`,
                }} /></span>
                <b>{count.toLocaleString(getLocale())}</b>
                <span>{share}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
