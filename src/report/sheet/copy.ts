import { isChinese, tr, weekdayLabel } from "../../i18n";
import { formatDurationCompact as duration } from "../../utils/format";
import { BASELINE_MIN_DAILY_MS, dateLabel, monthLabel, weekRangeLabel } from "../format";
import { storyFor } from "../story";
import type { ReportView } from "../types";

export function narrativeLines(detail: ReportView): string[] {
  if (!isChinese() && detail.narrative_source === "template") return [];
  return (detail.narrative ?? "").split("\n").map(s => s.trim()).filter(Boolean);
}

export function periodLabel(detail: ReportView) {
  if (detail.report_type === "day") return tr("{0} · 日报", detail.data.date);
  if (detail.report_type === "week") {
    const date = detail.data.week_start;
    return tr("{0} · 周报", `${date.slice(0, 4)} · ${weekRangeLabel(date)}`);
  }
  return tr("{0} · 月报", monthLabel(detail.data.month_start));
}

/** 旧版解读和逐字段校验过的新版解读都能逐段回落到本地统计。 */
export function reportCopy(detail: ReportView) {
  const local = storyFor(detail);
  const copy = detail.ai_copy?.version === 2 && detail.ai_copy.report_type === detail.report_type
    ? detail.ai_copy : null;
  const sections = copy?.sections;
  const legacy = !copy && detail.narrative_source === "ai" ? narrativeLines(detail) : [];
  const text = (s?: string | null) => typeof s === "string" ? s.trim().replace(/\n+/g, " ") : "";
  return {
    headline: text(copy?.headline) || text(detail.headline) || local.headline,
    lead: text(copy?.deck) || legacy[0] || local.lead,
    rhythm: text(sections?.["01"]?.aside) || local.rhythm,
    allocation: text(sections?.["02"]?.aside) || text(sections?.["02"]?.heading) || local.allocation,
    comparison: text(sections?.["03"]?.aside),
    closing: text(copy?.closing) || (legacy.length > 1 ? legacy[legacy.length - 1] : local.reflection),
    ai: !!(copy || detail.headline || legacy.length),
  };
}

/** 同口径对照：日报比当天和历史日均，周/月比有输入的日均，不把缺失当作 0。 */
export function comparison(detail: ReportView) {
  const pair = (label: string, value: number, baselineLabel: string, baseline: number) => {
    const delta = Math.abs(value - baseline);
    const insight = delta < 60_000 ? tr("{0}和{1}相差不到一分钟", label, baselineLabel)
      : value > baseline ? tr("{0}比{1}多了 {2}", label, baselineLabel, duration(delta))
      : tr("{0}比{1}少了 {2}", label, baselineLabel, duration(delta));
    return { label, value, baselineLabel, baseline, insight };
  };
  if (detail.report_type === "day") {
    const { active_ms, foreground_ms, vs_7d } = detail.data;
    if (foreground_ms && vs_7d.avg_active_ms >= BASELINE_MIN_DAILY_MS) {
      return pair(tr("当天活跃时长"), active_ms, tr("前七天日均"), vs_7d.avg_active_ms);
    }
  } else if (detail.report_type === "week") {
    const { baseline, days_with_data, avg_daily_active_ms } = detail.data;
    if (days_with_data && baseline.baseline_sufficient) {
      return pair(tr("本周日均"), avg_daily_active_ms, tr("前四周日均"), baseline.avg_daily_active_ms);
    }
  } else {
    const { prev_month, days_with_data, avg_daily_active_ms } = detail.data;
    if (days_with_data && prev_month.avg_daily_active_ms > 0) {
      return pair(tr("本月日均"), avg_daily_active_ms, tr("上月日均"), prev_month.avg_daily_active_ms);
    }
  }
  return null;
}

/** 每扇楼窗都是装饰，楼高只来自该小时或该日的真实活跃时长。 */
export function timeSamples(detail: ReportView) {
  if (detail.report_type === "day") {
    const hourLabel = (h: number) => String(h).padStart(2, "0") + ":00";
    return detail.data.hourly.map(({ hour, active_ms }) => ({
      ms: active_ms,
      label: `${hourLabel(hour)}–${hourLabel(hour + 1)}`,
      tick: hour % 3 === 0 ? hourLabel(hour) : "",
    }));
  }
  return detail.data.days.map(({ date, dow, active_ms }, i) => ({
    ms: active_ms,
    label: `${dateLabel(date)} ${weekdayLabel(dow + 1)}`,
    tick: detail.report_type === "week" ? weekdayLabel(dow + 1) : i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : "",
  }));
}
