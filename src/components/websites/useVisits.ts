import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchWebsiteVisits, type WebsiteVisitFilter, type WebsiteVisits,
} from "../../data/browserFusion";

const PAGE = 60;
const MAX_PAGE = 500; // 与后端 MAX_VISIT_PAGE 一致

export interface VisitQuery {
  startMs: number;
  endMs: number;
  filter: WebsiteVisitFilter;
}

/**
 * 停留记录的分页读取。条件变化时先保留旧内容，新结果到达后整体替换。
 * scope 含停留方式，story 不含：停留方式只筛明细，最久、最勤和各档时长不随它变。
 * revision 变化表示后台刷新：按已加载的条数重读，列表不会缩回第一页。
 */
export function useVisits(query: VisitQuery | null, story: string, scope: string, revision: unknown) {
  const [data, setData] = useState<{ story: string; scope: string; result: WebsiteVisits } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ query, data });
  latest.current = { query, data };
  const request = useRef(0);
  const appending = useRef(false);

  useEffect(() => {
    const id = ++request.current;
    const { query, data: shown } = latest.current;
    if (!query) return;
    const { startMs, endMs, filter } = query;
    const loaded = shown?.scope === scope ? shown.result.visits.length : 0;
    appending.current = false;
    setFailed(null);
    fetchWebsiteVisits(startMs, endMs, filter, 0, Math.min(MAX_PAGE, Math.max(PAGE, loaded))).then(
      (result) => { if (id === request.current) setData({ story, scope, result }); },
      () => { if (id === request.current) setFailed(scope); },
    );
    return () => { request.current += 1; };
  }, [story, scope, revision, attempt]);

  const more = useCallback(() => {
    const { query, data: shown } = latest.current;
    if (!query || !shown || shown.scope !== scope || appending.current) return;
    const { startMs, endMs, filter } = query;
    const offset = shown.result.visits.length;
    if (offset >= shown.result.total) return;
    appending.current = true;
    const id = request.current;
    fetchWebsiteVisits(startMs, endMs, filter, offset, PAGE).then(
      (next) => {
        if (id !== request.current) return;
        appending.current = false;
        setData({ story, scope, result: { ...next, visits: [...shown.result.visits, ...next.visits] } });
      },
      () => {
        if (id !== request.current) return;
        appending.current = false;
        setFailed(scope);
      },
    );
  }, [story, scope]);

  return {
    result: data?.result ?? null,
    stale: data !== null && data.scope !== scope,
    sameStory: data?.story === story,
    failed: failed === scope,
    more,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
