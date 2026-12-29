import { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

/** reset 变化（换日期、换筛选）时回到第一页；后台刷新不动页码。 */
export function usePages<T>(rows: T[], size: number, reset: string) {
  const [state, setState] = useState({ reset, page: 0 });
  if (state.reset !== reset) setState({ reset, page: 0 });
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = state.reset === reset ? Math.min(state.page, pages - 1) : 0;
  return { page, pages, rows: rows.slice(page * size, (page + 1) * size), go: (next: number) => setState({ reset, page: next }) };
}

export function Pager({ page, pages, go }: { page: number; pages: number; go: (page: number) => void }) {
  if (pages < 2) return null;
  return <div className="pager" role="group" aria-label="翻页">
    <button type="button" className="web-icon" aria-label="上一页" aria-disabled={!page} onClick={() => { if (page) go(page - 1); }}><ChevronLeft size={16} aria-hidden /></button>
    <span aria-live="polite">{page + 1} / {pages}</span>
    <button type="button" className="web-icon" aria-label="下一页" aria-disabled={page + 1 >= pages} onClick={() => { if (page + 1 < pages) go(page + 1); }}><ChevronRight size={16} aria-hidden /></button>
  </div>;
}

export function ShowAll({ open, total, toggle }: { open: boolean; total: number; toggle: () => void }) {
  return <button type="button" className="web-more" aria-expanded={open} onClick={toggle}>
    {open ? '收起' : `展开全部 ${total} 个网站`}<ChevronDown size={14} aria-hidden />
  </button>;
}
