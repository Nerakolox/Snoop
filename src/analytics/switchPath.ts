import type { AppLane, AppVisit } from "./timeline";

export type PathMark = AppVisit & {
  visits: AppVisit[];
  /** 圆点定位到一次真实停留。startMs / endMs 始终是整组的统计边界。 */
  dot?: AppVisit;
  switches: number;
};

export function nearestVisit(visits: AppVisit[], time: number): AppVisit {
  const distance = (visit: AppVisit) => Math.max(0, time - visit.endMs, visit.startMs - time);
  return visits.reduce((best, visit) => distance(visit) < distance(best) ? visit : best);
}

// 只压缩绘图标记。连续停留按前台时长投票，断档强制分段，回放仍使用原记录。
export function summarizeVisits(visits: AppVisit[], minDuration: number): PathMark[] {
  if (minDuration <= 0) {
    return visits.map(visit => ({ ...visit, visits: [visit], switches: 0 }));
  }
  const groups: { main: AppLane; items: AppVisit[] }[] = [];
  for (let index = 0; index < visits.length;) {
    const first = visits[index++];
    const items = [first];
    let main = first.lane;
    const totals = new Map([[main, first.foregroundMs]]);
    while (index < visits.length && visits[index].linked &&
      visits[index].startMs - first.startMs < minDuration) {
      const next = visits[index];
      if (next.endMs - next.startMs >= minDuration && next.startMs - first.startMs >= minDuration / 3) break;
      items.push(next);
      index++;
      const time = (totals.get(next.lane) ?? 0) + next.foregroundMs;
      totals.set(next.lane, time);
      if (time > totals.get(main)!) main = next.lane;
    }
    const previous = groups[groups.length - 1];
    const tinyTail = items[items.length - 1].endMs - first.startMs < minDuration / 3;
    if (first.linked && previous && (previous.main === main || tinyTail)) previous.items.push(...items);
    else groups.push({ main, items });
  }

  const marks: PathMark[] = [];
  for (const { items } of groups) {
    const first = items[0];
    const last = items[items.length - 1];
    const byLane = new Map<AppLane, PathMark>();
    for (const visit of items) {
      const mark = byLane.get(visit.lane);
      if (mark) {
        mark.visits.push(visit);
        mark.foregroundMs += visit.foregroundMs;
        mark.avgIntensity += visit.avgIntensity * visit.foregroundMs;
        if (visit.peakLevel > mark.peakLevel) mark.peakLevel = visit.peakLevel;
      } else {
        byLane.set(visit.lane, {
          ...visit, visits: [visit], switches: items.length - 1,
          startMs: first.startMs, endMs: last.endMs,
          linked: first.linked,
          avgIntensity: visit.avgIntensity * visit.foregroundMs,
        });
      }
    }
    let primary = byLane.get(first.lane)!;
    for (const mark of byLane.values()) {
      if (mark.foregroundMs > primary.foregroundMs) primary = mark;
      mark.avgIntensity /= mark.foregroundMs;
      marks.push(mark);
    }
    for (const mark of byLane.values()) {
      if (mark !== primary) mark.dot = nearestVisit(mark.visits, (first.startMs + last.endMs) / 2);
    }
  }
  return marks;
}
