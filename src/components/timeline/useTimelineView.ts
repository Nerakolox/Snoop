import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { timeToVirt, virtToTime, type SegmentsData } from "../../analytics";
import { useTimeScale } from "../../hooks/useTimeScale";

export type ViewRange = { start: number; end: number };
export const MIN_SPAN = 10 * 60_000;
export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function fitRange(start: number, width: number, total: number): ViewRange {
  const span = Math.min(total, Math.max(MIN_SPAN, width));
  const left = Math.max(0, Math.min(total - span, start));
  return { start: left, end: left + span };
}

function resize(view: ViewRange, span: number, pivot: number, total: number) {
  const width = Math.min(total, Math.max(MIN_SPAN, span));
  return fitRange(view.start + (view.end - view.start - width) * pivot, width, total);
}

// 视口以真实时间保存。切换压缩或分钟刷新导致分段改变时，始终从相同时间点投影。
// 手势、滑块和缓动共用虚拟时间坐标，整天视图则随今天的终点自动延长。
export function useTimelineView({ segments, totalVirt: total }: SegmentsData) {
  const [time, setTime] = useState<ViewRange | null>(null);
  const view = useMemo(() => {
    if (!time) return { start: 0, end: total };
    const start = timeToVirt(time.start, segments);
    const end = timeToVirt(time.end, segments);
    return fitRange((start + end - Math.max(MIN_SPAN, end - start)) / 2, end - start, total);
  }, [time, segments, total]);
  const scale = useTimeScale(segments, view);
  const span = view.end - view.start;
  const full = span >= total - 1;
  const animation = useRef<number | null>(null);
  const latest = useRef(view);
  const chartRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const stop = useCallback(() => {
    if (animation.current !== null) cancelAnimationFrame(animation.current);
    animation.current = null;
  }, []);
  useLayoutEffect(() => stop, [segments, stop]);
  useLayoutEffect(() => { latest.current = view; }, [view]);

  const commit = useCallback((next: ViewRange) => {
    latest.current = next;
    setTime(next.end - next.start >= total - 1 ? null : {
      start: virtToTime(next.start, segments),
      end: virtToTime(next.end, segments),
    });
  }, [segments, total]);

  // 按钮和框选平滑定位。直接操作（拖动、滚轮、滑块）接管时立即停在当帧。
  const move = useCallback((target: ViewRange, smooth = false) => {
    stop();
    if (!smooth || reducedMotion()) return commit(target);
    const origin = latest.current;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 300));
      const u = 1 - (1 - t) ** 3;
      if (t >= 1) {
        animation.current = null;
        commit(target);
        return;
      }
      commit({
        start: origin.start + (target.start - origin.start) * u,
        end: origin.end + (target.end - origin.end) * u,
      });
      animation.current = requestAnimationFrame(tick);
    };
    animation.current = requestAnimationFrame(tick);
  }, [stop, commit]);

  const reset = () => move({ start: 0, end: total }, true);
  const zoom = (factor: number) => move(resize(view, span * factor, .5, total), true);
  const maxZoom = Math.max(0, Math.log2(total / MIN_SPAN));
  const zoomLevel = span > 0 ? Math.log2(total / span) : 0;
  const setZoom = (level: number) => move(resize(view, total / 2 ** level, .5, total));

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !total) return;
    let frame: number | null = null;
    let pending: ViewRange | null = null;
    function wheel(e: WheelEvent) {
      if (!trackRef.current || !(e.target instanceof Element)) return;
      // 泳道内的纵向滚轮留给原生滚动；总览、标尺及 Ctrl/⌘ + 滚轮以指针为缩放中心。
      const pan = Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey && !e.metaKey;
      if (!e.ctrlKey && !e.metaKey && !pan && !e.target.closest(".swimlane-agg-track, .swimlane-axis")) return;
      const rect = trackRef.current.getBoundingClientRect();
      if (!rect.width) return;
      e.preventDefault();
      stop();
      const cur = pending ?? latest.current;
      const width = cur.end - cur.start;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.width : 1;
      if (pan) {
        pending = fitRange(cur.start + e.deltaX * unit / rect.width * width, width, total);
      } else {
        const pivot = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const factor = Math.exp(Math.max(-.5, Math.min(.5, e.deltaY * unit * .0026)));
        pending = resize(cur, width * factor, pivot, total);
      }
      if (frame === null) frame = requestAnimationFrame(() => {
        frame = null;
        if (pending) commit(pending);
        pending = null;
      });
    }
    chart.addEventListener("wheel", wheel, { passive: false });
    return () => {
      chart.removeEventListener("wheel", wheel);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [commit, total, stop]);

  return { chartRef, trackRef, view, scale, span, full, move, stop, reset, zoom, setZoom, maxZoom, zoomLevel };
}
