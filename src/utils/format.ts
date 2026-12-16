import { DAY_MS, formatAnchor, parseAnchor } from "../data/ranges";
import { normalizeAnchor, type RangeKind } from "../store/context";

/**
 * 顶栏 anchor 导航与概览页头共用的范围文案：今天 / 昨天 / 具体日期 / 本周 / 区间 / 本月 / 年月。
 *
 * `today` 传全局当日基准（useToday()），**不要传 `new Date()`**。
 * 这里只用到年月日、从不读时分秒，所以参数类型就是 'YYYY-MM-DD' 字符串——
 * 让类型如实表达依赖，顺便让「各自读时钟」这种写法压根编译不过。
 */
export function anchorLabel(kind: RangeKind, anchor: string, today: string): string {
  if (kind === "day") {
    if (anchor === today) return "今天";
    const t = parseAnchor(today);
    const yesterday = formatAnchor(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1));
    if (anchor === yesterday) return "昨天";
    const d = parseAnchor(anchor);
    return d.getFullYear() === t.getFullYear()
      ? `${d.getMonth() + 1}月${d.getDate()}日`
      : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }

  if (kind === "week") {
    if (anchor === normalizeAnchor("week", today)) return "本周";
    const start = parseAnchor(anchor);
    const end = new Date(start.getTime() + 6 * DAY_MS);
    return `${start.getMonth() + 1}月${start.getDate()}日 – ${end.getMonth() + 1}月${end.getDate()}日`;
  }

  // month
  if (anchor === normalizeAnchor("month", today)) return "本月";
  const d = parseAnchor(anchor);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** 主视图页头的日期。日视图始终给出具体日期和星期。 */
export function periodText(kind: RangeKind, anchor: string, today: string) {
  const label = anchorLabel(kind, anchor, today);
  if (kind !== "day") return label;
  const d = parseAnchor(anchor);
  const date = label === "今天" || label === "昨天" ? `${d.getMonth() + 1}月${d.getDate()}日` : label;
  return `${date} 周${"日一二三四五六"[d.getDay()]}`;
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes();
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) {
    const s = Math.round(ms / 1000);
    return s < 1 ? "<1 秒" : `${s} 秒`;
  }
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/**
 * 紧凑时长 —— 海报专用：单位「分」而非「分钟」，整小时省「0 分」，不换算成天。
 * 边界：零值 →「0 分」；<1 分钟 →「45 秒」（<1 秒 →「<1 秒」）；<1 小时 →「38 分」；
 * 整小时 →「5 小时」；>24 小时（月报）→「128 小时 30 分」。应用内其它页面仍用上面的 `formatDuration`。
 */
export function formatDurationCompact(ms: number): string {
  if (ms <= 0) return "0 分";
  if (ms < 60_000) {
    const s = Math.round(ms / 1000);
    return s < 1 ? "<1 秒" : `${s} 秒`;
  }
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 60) return `${totalMin} 分`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** 占比百分比：小于 0.1% 显示「<0.1%」，避免「0.0%」看起来像没有数据。 */
export function formatSharePct(pct: number): string {
  return pct > 0 && pct < 0.1 ? "<0.1%" : `${pct.toFixed(1)}%`;
}

export function fmtHours(h: number): string {
  return Number.isInteger(h) ? `${h}` : h.toFixed(1);
}

