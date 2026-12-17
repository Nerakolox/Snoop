import { tr } from "../../i18n";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface Props {
  label: string;
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}

function pageNumbers(current: number, total: number) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, "end", total];
  if (current >= total - 3) return [1, "start", total - 4, total - 3, total - 2, total - 1, total];
  return [1, "start", current - 1, current, current + 1, "end", total];
}

export default function Pagination({ label, page, pageSize, total, onChange }: Props) {
  const pageCount = Math.ceil(total / pageSize);
  if (pageCount <= 1) return null;
  const offset = (page - 1) * pageSize;
  return (
    <nav className="list-pagination" aria-label={label}>
      <span role="status">{offset + 1}–{Math.min(offset + pageSize, total)} {tr("/ 共")} {total} {tr("条")}</span>
      <button type="button" aria-label={tr("上一页")} disabled={page === 1} onClick={() => onChange(page - 1)}>
        <ChevronLeft size={16} />
      </button>
      {pageNumbers(page, pageCount).map(n => typeof n === "number" ? (
        <button type="button" key={n} aria-label={tr("第 {0} 页", n)} aria-current={page === n ? "page" : undefined}
          onClick={() => onChange(n)}>{n}</button>
      ) : <span key={n} aria-hidden="true">…</span>)}
      <button type="button" aria-label={tr("下一页")} disabled={page === pageCount} onClick={() => onChange(page + 1)}>
        <ChevronRight size={16} />
      </button>
    </nav>
  );
}
