import { categoryName } from "../categories/localize";
import { formatAnchor } from "../data/ranges";
import { tr, weekdayLabel } from "../i18n";
import { formatDuration, formatTime } from "../utils/format";
import { BASELINE_MIN_DAILY_MS, dateLabel, formatSleepMin } from "./format";
import type { CategoryHalfShift, DailyReport, DayCell, MonthlyReport, ReportSnapshot, ReportView, WeeklyReport } from "./types";

type Story = {
  headline: string;
  lead: string;
  rhythm: string;
  allocation: string;
  reflection: string;
};
// 报告开篇用第一人称，结尾留一个读者也能回答的问题。
type Finding = Pick<Story, "headline" | "lead" | "reflection">;
type Period = Exclude<ReportView, { report_type: "day" }>;

const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;

// 时长沿用报告的整分钟口径；很短的记录也不能写成 0 秒或 60 秒。
function duration(ms: number) {
  return ms < 1000 ? tr("不到 1 秒") : formatDuration(Math.floor(ms / 1000) * 1000);
}

function percent(pct: number) {
  if (pct > 0 && pct < 1) return tr("不到 1%");
  if (pct > 99 && pct < 100) return tr("超过 99%");
  return `${Math.round(pct)}%`;
}

function emptyStory(detail: ReportView): Story {
  const foreground = detail.data.foreground_ms;
  return {
    headline: detail.report_type === "day" ? tr("这一天，我的电脑没有输入记录")
      : detail.report_type === "week" ? tr("这一周，我的电脑没有输入记录") : tr("这个月，我的电脑没有输入记录"),
    lead: foreground > 0
      ? tr("应用在前台共 {0}，没记录到按键、点击或滚动。", duration(foreground))
      : tr("也没有应用在前台的记录。"),
    rhythm: tr("没有输入记录，无法判断哪个时段更活跃。"),
    allocation: tr("没有可按应用或分类统计的活跃时间。"),
    reflection: foreground > 0 ? tr("你看屏幕时，最长多久没碰键鼠？") : tr("你一周有几天完全不用电脑？"),
  };
}

// 小时柱是报告当地的自然小时，不从首末前台记录反推输入时间。
function hourLabel(hour: number) {
  if (hour === 0) return tr("零点");
  if (hour < 6) return tr("凌晨{0}点", hour);
  if (hour < 12) return tr("上午{0}点", hour);
  if (hour === 12) return tr("中午12点");
  if (hour < 18) return tr("下午{0}点", hour - 12);
  return tr("晚上{0}点", hour - 12);
}

// 句内时钟使用 24 小时制，次日标识放在各语言自然的位置。
function clock(minutes: number) {
  const time = formatSleepMin(minutes % 1440);
  return minutes >= 1440 ? tr("次日 {0}", time) : time;
}

function dailyFinding(d: DailyReport, sparse: boolean): Finding {
  const total = duration(d.active_ms);
  const hours = d.hourly.filter(h => h.active_ms > 0);
  const peak = hours.find(h => h.hour === d.peak_hour);
  if (hours.length === 1) {
    const hour = hourLabel(hours[0].hour);
    return {
      headline: tr("我只在{0}那一小时有输入记录", hour),
      lead: tr("全天算下来，实际操作电脑的时间是 {0}。", total),
      reflection: tr("你平时几点第一次碰电脑？"),
    };
  }

  // 单小时未过半，才考虑横跨至少三个小时、合计占全天三分之二以上的时段。
  if (!sparse && peak && peak.active_ms * 2 <= d.active_ms) {
    const blocks = ["我这天用电脑，大半时间在凌晨", "我这天用电脑，大半时间在上午",
      "我这天用电脑，大半时间在下午", "我这天用电脑，大半时间在晚上"] as const;
    for (const [index, headline] of blocks.entries()) {
      const start = index * 6;
      const block = hours.filter(h => h.hour >= start && h.hour < start + 6);
      const active = block.reduce((sum, h) => sum + h.active_ms, 0);
      if (block.length < 3 || active * 3 < d.active_ms * 2) continue;
      const from = clock(start * 60);
      const to = clock((start + 6) * 60);
      return {
        headline: tr(headline),
        lead: active === d.active_ms ? tr("从 {0} 到 {1}，我在电脑上累计活跃了 {2}。", from, to, total)
          : tr("全天活跃 {0}，从 {2} 到 {3} 就占了 {1}。", total, duration(active), from, to),
        reflection: tr("你用电脑最多的是哪个时段？"),
      };
    }
  }
  // 与单个高峰相比，明显偏离平常的应用切换次数更值得讲。切换不等于打断。
  const avg = d.vs_7d;
  if (!sparse && d.foreground_ms > 0 && avg.avg_active_ms >= BASELINE_MIN_DAILY_MS
    && avg.avg_switch_count >= 10 && d.switch_count >= 10 && Math.abs(avg.switch_delta_pct) >= 25) {
    const change = Math.round(Math.abs(d.switch_count - avg.avg_switch_count));
    return {
      headline: tr("这一天，我切换了 {0} 次应用", d.switch_count),
      lead: d.switch_count > avg.avg_switch_count
        ? tr("全天在电脑上活跃了 {0}，切换应用的次数比前七天日均多了约 {1} 次。", total, change)
        : tr("全天在电脑上活跃了 {0}，切换应用的次数比前七天日均少了约 {1} 次。", total, change),
      reflection: tr("你一天会切换多少次应用？"),
    };
  }
  // 后端并列时返回最早的小时，不能写成唯一的高峰。
  if (!sparse && peak && hours.every(h => h === peak || h.active_ms < peak.active_ms)) {
    const hour = hourLabel(peak.hour);
    return {
      headline: tr("{0}那一小时，我用电脑最多", hour),
      lead: tr("全天操作电脑 {0}，光这一小时就占了 {1}。", total, percent(peak.active_ms / d.active_ms * 100)),
      reflection: tr("你呢，一天里几点用电脑最多？"),
    };
  }
  return {
    headline: tr("我这天的电脑操作分布在 {0} 个小时里", hours.length),
    lead: tr("从 {0} 到 {1}，我在电脑上累计活跃了 {2}。", clock(hours[0].hour * 60),
      clock((hours[hours.length - 1].hour + 1) * 60), total),
    reflection: tr("你一般从几点用电脑到几点？"),
  };
}

function dailyRhythm(d: DailyReport) {
  const f = d.longest_focus;
  if (!f.duration_ms) return tr("这份报告没有记录连续活动的起止时间。");
  // 这是含短暂停顿的墙钟跨度，不是累计输入时长。只在本地日期吻合时使用起点时钟。
  const span = duration(f.duration_ms);
  const start = new Date(f.start_ms);
  const local = f.start_ms > 0 && formatAnchor(start) === d.date
    && d.hourly.some(h => h.hour === start.getHours() && h.active_ms > 0);
  return local
    ? tr("最长的一段活动从 {0} 开始，算上不超过 5 分钟的停顿，前后共 {1}。", formatTime(f.start_ms), span)
    : tr("把不超过 5 分钟的停顿也算上，最长的一段活动持续了 {0}。", span);
}

function weekendFinding(d: WeeklyReport): Finding | undefined {
  const w = d.weekday_weekend;
  const diff = w.weekend_avg_active_ms - w.weekday_avg_active_ms;
  if (w.weekday_days < 2 || w.weekend_days !== 2 || Math.abs(diff) < HALF_HOUR) return;
  const weekend = d.days.filter(day => day.dow >= 5).reduce((sum, day) => sum + day.active_ms, 0);
  return {
    headline: diff > 0
      ? tr("我周末用电脑，日均比工作日多 {0}", duration(diff))
      : tr("我周末用电脑，日均比工作日少 {0}", duration(-diff)),
    lead: w.weekday_days === 5
      ? tr("全周活跃 {0}，周末两天占了 {1}。", duration(d.active_ms), percent(weekend / d.active_ms * 100))
      : tr("全周活跃 {0}。只算有输入的日子，工作日平均 {1}，周末 {2}。",
        duration(d.active_ms), duration(w.weekday_avg_active_ms), duration(w.weekend_avg_active_ms)),
    reflection: diff > 0 ? tr("你周末一天用电脑多久？") : tr("你是周末用电脑多，还是工作日多？"),
  };
}

// 与 monthly.rs 的 half_shift 一样，1–15 日、16 日至月底。两边各有至少 5 个活跃日才比较。
function halfSplit(days: DayCell[]) {
  const split = days.findIndex(day => Number(day.date.slice(-2)) > 15);
  return split >= 5 && days.length - split >= 5 ? split : 0;
}

function halfFinding(days: DayCell[], split: number, total: string): Finding | undefined {
  if (!split) return;
  const mean = (part: DayCell[]) => part.reduce((sum, day) => sum + day.active_ms, 0) / part.length;
  const before = mean(days.slice(0, split)), after = mean(days.slice(split));
  const diff = after - before;
  if (Math.abs(diff) < HALF_HOUR) return;
  return {
    headline: diff > 0
      ? tr("下半月，我用电脑平均每天多了 {0}", duration(diff))
      : tr("下半月，我用电脑平均每天少了 {0}", duration(-diff)),
    lead: tr("整月活跃 {0}。只算有输入的日子，上半月日均 {1}，下半月 {2}。",
      total, duration(before), duration(after)),
    reflection: tr("你是上半月用电脑多，还是下半月多？"),
  };
}

function periodFinding(detail: Period, days: DayCell[], sparse: boolean, split: number): Finding {
  const week = detail.report_type === "week";
  const total = duration(detail.data.active_ms);
  const count = days.length;
  if (sparse) {
    return {
      headline: week ? tr("这周我的电脑只有 {0} 天有输入记录", count) : tr("这个月我的电脑只有 {0} 天有输入记录", count),
      lead: count === 1 ? tr("{0}那天，我一共活跃了 {1}。", dateLabel(days[0].date), total) : tr("这几天，我一共活跃了 {0}。", total),
      reflection: week ? tr("你一周有几天会用电脑？") : tr("你一个月大概有几天不用电脑？"),
    };
  }
  // 后端 min_by_key 并列取最早、max_by_key 并列取最晚。按时长稳定升序，保留日期顺序。
  const ranked = [...days].sort((a, b) => a.active_ms - b.active_ms);
  const low = ranked[0], peak = ranked[count - 1];
  // 第三、四名并列时，不任意挑一天写进导语。
  if (!week && ranked[count - 3].active_ms > ranked[count - 4].active_ms) {
    const active = ranked.slice(-3).reduce((sum, day) => sum + day.active_ms, 0);
    if (active * 2 > detail.data.active_ms) {
      return {
        headline: tr("这三天，我用电脑比其余日子加起来还久"),
        lead: tr("整月活跃 {0}，用得最多的三天就占了 {1}。", total, duration(active)),
        reflection: tr("你用电脑最多的那天，用了多久？"),
      };
    }
  }
  const contrast = week ? weekendFinding(detail.data) : halfFinding(days, split, total);
  if (contrast) return contrast;
  const spread = peak.active_ms - low.active_ms;
  if (spread < HALF_HOUR) {
    return {
      headline: tr("我有 {0} 天用过电脑，用时相差不到半小时", count),
      lead: tr("累计活跃 {0}，平均每天 {1}。", total, duration(detail.data.avg_daily_active_ms)),
      reflection: tr("你每天用电脑的时间能差多少？"),
    };
  }
  if (week && peak.active_ms > ranked[count - 2].active_ms) {
    const label = weekdayLabel(peak.dow + 1);
    return {
      headline: tr("这一周，我用电脑最多的是{0}", label),
      lead: tr("全周活跃 {0}，这一天就占了 {1}。", total, duration(peak.active_ms)),
      reflection: tr("一周里，你哪天用电脑最多？"),
    };
  }
  const more = dateLabel(peak.date), less = dateLabel(low.date);
  return {
    headline: tr("我用电脑最久和最短的两天，差了 {0}", duration(spread)),
    lead: tr("只算有输入的日子，共活跃 {0}，{1}最多，{2}最少。", total, more, less),
    reflection: tr("你每天用电脑的时间能差多少？"),
  };
}

function weeklyRhythm(d: WeeklyReport) {
  // 只有作息用 04:00 日界；后端已排除跨界、活跃不足 30 分钟的日子。1440 起是次日。
  const s = d.rhythm_summary;
  if (s.days_counted < 3 || s.avg_start_min == null || s.avg_end_min == null) return;
  return tr("以凌晨 4 点为界，计入统计的 {0} 天里，平均在 {1} 开始活动，在 {2} 结束。",
    s.days_counted, clock(s.avg_start_min), clock(s.avg_end_min));
}

function monthlyRhythm(d: MonthlyReport) {
  // 只比较相邻的完整周，不把月初、月末的半周或缺整周的空档连成趋势。
  let change = 0, start = "";
  for (let i = 1; i < d.weeks.length; i++) {
    const prev = d.weeks[i - 1], curr = d.weeks[i];
    if (prev.partial || curr.partial || prev.days_with_data < 3 || curr.days_with_data < 3) continue;
    const diff = curr.avg_daily_active_ms - prev.avg_daily_active_ms;
    if (Math.abs(diff) > Math.abs(change)) {
      change = diff;
      start = curr.clip_from;
    }
  }
  if (Math.abs(change) < 15 * MINUTE) return;
  return change > 0
    ? tr("只算有输入的日子，{0}开始的那周，日均活跃比前一周多了 {1}。", dateLabel(start), duration(change))
    : tr("只算有输入的日子，{0}开始的那周，日均活跃比前一周少了 {1}。", dateLabel(start), duration(-change));
}

function calendarRhythm(days: DayCell[]) {
  let run = 0, longest = 0, end = "";
  for (const day of days) {
    run = day.active_ms > 0 ? run + 1 : 0;
    if (run > longest) {
      longest = run;
      end = day.date;
    }
  }
  if (longest === 1) return tr("没有连续两天都记录到输入。");
  return tr("到 {0} 为止，连续 {1} 天都有输入记录。", dateLabel(end), longest);
}

// 名称只取生成时的快照。应用和分类都是整期汇总，不能把它们放进某个小时或某一天。
function allocation({ categories, apps }: ReportSnapshot, shifts: CategoryHalfShift[] = []) {
  // 后端按变化幅度降序，delta_pp 是百分点，不是相对增幅。
  for (const shift of shifts) {
    const category = categories.find(c => c.id === shift.category);
    if (!category?.name || Math.abs(shift.delta_pp) < 5) continue;
    const pp = Math.round(Math.abs(shift.delta_pp));
    const name = categoryName(category);
    return shift.delta_pp > 0
      ? tr("下半月，{0}占活跃时间的比例比上半月高了 {1} 个百分点。", name, pp)
      : tr("下半月，{0}占活跃时间的比例比上半月低了 {1} 个百分点。", name, pp);
  }
  const app = apps.find(a => a.active_ms > 0 && a.name);
  const cat = categories.find(c => c.active_ms > 0 && c.name);
  if (cat && app && app.category_id === cat.id && app.active_ms < cat.active_ms && app.active_ms * 2 >= cat.active_ms) {
    return tr("在{0}类应用里共活跃了 {1}，其中 {3} 占了 {2}。",
      categoryName(cat), duration(cat.active_ms), duration(app.active_ms), app.name);
  }
  if (app && (!cat || app.share_pct >= 40)) {
    return tr("在 {0} 里累计活跃 {1}，占全部活跃时间的 {2}。", app.name, duration(app.active_ms), percent(app.share_pct));
  }
  if (cat) return tr("按分类看，{0}占了全部活跃时间的 {1}，合计 {2}。", categoryName(cat), percent(cat.share_pct), duration(cat.active_ms));
  return tr("这份报告没有保留应用或分类的用时明细。");
}

/** 只从归档事实派生。AI 文案由阅读页单独处理。手动生成的空报告也可能是 ok。 */
export function storyFor(detail: ReportView): Story {
  if (detail.data.active_ms <= 0) return emptyStory(detail);
  const cells = detail.report_type === "day" ? detail.data.hourly : detail.data.days;
  if (!cells.some(cell => cell.active_ms > 0)) {
    return {
      headline: tr("我在电脑上累计活跃了 {0}", duration(detail.data.active_ms)),
      lead: tr("报告里没有这段时间的分布明细。"),
      rhythm: detail.report_type === "day" ? dailyRhythm(detail.data) : tr("缺少逐日记录，无法比较每天的变化。"),
      allocation: allocation(detail.snapshot),
      reflection: tr("你平时一天用电脑多久？"),
    };
  }
  // 对齐后端自动生成门槛：日报 30 分钟，周报 3 个活跃日，月报 10 个活跃日。
  if (detail.report_type === "day") {
    const sparse = detail.status === "too_little" || detail.data.active_ms < HALF_HOUR;
    return { ...dailyFinding(detail.data, sparse), rhythm: dailyRhythm(detail.data), allocation: allocation(detail.snapshot) };
  }
  const days = detail.data.days.filter(day => day.active_ms > 0);
  const sparse = detail.status === "too_little" || days.length < (detail.report_type === "week" ? 3 : 10);
  const split = !sparse && detail.report_type === "month" ? halfSplit(days) : 0;
  const rhythm = sparse ? undefined : detail.report_type === "week" ? weeklyRhythm(detail.data) : monthlyRhythm(detail.data);
  return {
    ...periodFinding(detail, days, sparse, split),
    rhythm: rhythm ?? calendarRhythm(detail.data.days),
    allocation: allocation(detail.snapshot, split && detail.report_type === "month" ? detail.data.half_shift : []),
  };
}
