// node --test scripts/diagnostics/report-story.test.mjs
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { createServer } from "vite";

// 只加载前端纯函数，用内存偏好和合成报告，不调用 Tauri 或读取任何报告文件。
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
globalThis.localStorage = { getItem: () => "zh-CN", setItem() {} };
globalThis.document = { documentElement: {} };
const { setLanguage } = await server.ssrLoadModule("/src/i18n/index.ts");
const { storyFor } = await server.ssrLoadModule("/src/report/story.ts");
const { comparison, reportCopy, timeSamples } = await server.ssrLoadModule("/src/report/sheet/copy.ts");
beforeEach(() => setLanguage("zh-CN"));

const minute = 60_000;
const sum = rows => rows.reduce((total, row) => total + row.active_ms, 0);
const average = rows => Math.floor(sum(rows) / rows.length) || 0;
const date = day => `2026-06-${String(day).padStart(2, "0")}`; // 1 日是周一

function view(report_type, data) {
  return {
    report_type, status: "ok", data, snapshot: { categories: [], apps: [] },
    headline: "AI 标题", narrative: "旧文案", ai_copy: { headline: "AI 标题" },
  };
}

function day(minutes) {
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, active_ms: (minutes[hour] ?? 0) * minute }));
  const peak = hourly.reduce((a, b) => a.active_ms >= b.active_ms ? a : b);
  return view("day", {
    date: date(1), hourly, peak_hour: peak.hour, active_ms: sum(hourly), foreground_ms: sum(hourly),
    longest_focus: { start_ms: 0, end_ms: 0, duration_ms: 0 }, vs_7d: { avg_active_ms: 500 * minute },
  });
}

function period(kind, minutes) {
  const days = Array.from({ length: kind === "week" ? 7 : 30 }, (_, i) => ({
    date: date(i + 1), dow: i % 7, active_ms: (minutes[i] ?? 0) * minute,
  }));
  const active = days.filter(d => d.active_ms);
  const data = {
    days, days_with_data: active.length, active_ms: sum(days), avg_daily_active_ms: average(active), foreground_ms: sum(days),
  };
  if (kind === "week") {
    const weekdays = active.filter(d => d.dow < 5), weekend = active.filter(d => d.dow >= 5);
    return view(kind, {
      ...data, rhythm_summary: { days_counted: 0 }, baseline: { baseline_sufficient: true, avg_daily_active_ms: 1 },
      weekday_weekend: {
        weekday_days: weekdays.length, weekend_days: weekend.length,
        weekday_avg_active_ms: average(weekdays), weekend_avg_active_ms: average(weekend),
      },
    });
  }
  const weeks = [0, 7, 14, 21, 28].map(i => {
    const slice = days.slice(i, i + 7), withInput = slice.filter(d => d.active_ms);
    return { clip_from: date(i + 1), partial: slice.length < 7, days_with_data: withInput.length, avg_daily_active_ms: average(withInput) };
  });
  return view(kind, { ...data, weeks, half_shift: [], prev_month: { avg_daily_active_ms: 1 } });
}

const category = { id: "development", name: "开发", active_ms: 100 * minute, share_pct: 62.5 };
const app = { category_id: "development", name: "Editor", active_ms: 75 * minute, share_pct: 46.875 };
function example() {
  const detail = day({ 9: 20, 10: 25, 14: 30, 15: 50, 20: 35 });
  const start = new Date(2026, 5, 1, 14, 32).getTime();
  detail.data.longest_focus = { start_ms: start, end_ms: start + 78 * minute, duration_ms: 78 * minute };
  detail.snapshot = { categories: [{ ...category }], apps: [{ ...app }] };
  return detail;
}

test("日报：高峰、总量、跨应用活动跨度和整天的分配各说一件事", () => {
  const detail = example();
  const original = structuredClone(detail);
  const story = storyFor(detail);
  assert.deepEqual(story, {
    headline: "下午3点那一小时，我用电脑最多",
    lead: "全天操作电脑 2 小时 40 分钟，光这一小时就占了 31%。",
    rhythm: "最长的一段活动从 14:32 开始，算上不超过 5 分钟的停顿，前后共 1 小时 18 分钟。",
    allocation: "在开发类应用里共活跃了 1 小时 40 分钟，其中 Editor 占了 1 小时 15 分钟。",
    reflection: "你呢，一天里几点用电脑最多？",
  });
  assert.deepEqual(detail, original);
  detail.data.vs_7d.avg_active_ms = 0;
  detail.data.span_start_ms = 1;
  assert.deepEqual(storyFor(detail), story);
  detail.data.date = date(2);
  assert.doesNotMatch(storyFor(detail).rhythm, /14:32/);
});

test("日报：凌晨、中午、晚间和并列高峰，不把小时分布当连续时长", () => {
  for (const [hour, label] of [[0, "零点"], [4, "凌晨4点"], [8, "上午8点"], [12, "中午12点"], [23, "晚上11点"]]) {
    assert.ok(storyFor(day({ [hour]: 0.005 })).headline.includes(label));
  }
  const evening = storyFor(day({ 10: 20, 18: 40, 20: 35, 23: 25 }));
  assert.match(evening.headline, /晚上/);
  assert.match(evening.lead, /2 小时.*18:00.*次日 00:00.*1 小时 40 分钟/);
  const tie = storyFor(day({ 1: 25, 23: 25 }));
  assert.doesNotMatch(tie.headline, /用电脑最多/);
  assert.match(tie.lead, /01:00.*次日 00:00.*50 分钟/);
  assert.match(storyFor(day({ 12: 0.005 })).lead, /不到 1 秒/);
  assert.doesNotMatch(storyFor(day({ 12: 18, 13: 10 })).headline, /用电脑最多/);
});

test("周报：按有输入的工作日和周末分别求均值，作息按 04:00 日界而非前台/睡眠时间", () => {
  const detail = period("week", [120, 0, 120, 120, 0, 210, 270]);
  detail.data.rhythm_summary = { days_counted: 4, avg_start_min: 552, avg_end_min: 1520 };
  const story = storyFor(detail);
  assert.equal(story.headline, "我周末用电脑，日均比工作日多 2 小时");
  assert.match(story.lead, /14 小时.*工作日平均 2 小时.*周末 4 小时/);
  assert.match(story.rhythm, /凌晨 4 点.*4 天.*09:12.*次日 01:20/);
  detail.data.baseline.baseline_sufficient = false;
  assert.deepEqual(storyFor(detail), story);
  detail.data.rhythm_summary.days_counted = 2;
  assert.match(storyFor(detail).rhythm, /连续 2 天/);
  assert.match(storyFor(period("week", [120, 120, 120, 0, 0, 60, 60])).headline, /少 1 小时/);
});

test("周报：不把单个周末样本当两天；周日映射、并列和缺失日", () => {
  assert.equal(storyFor(period("week", [60, 60, 0, 0, 0, 0, 180])).headline, "这一周，我用电脑最多的是周日");
  const tied = storyFor(period("week", [180, 0, 180, 60]));
  assert.match(tied.headline, /差了 2 小时/);
  assert.match(tied.lead, /6月3日最多，6月4日最少/);
  assert.match(storyFor(period("week", [60, 61, 62])).headline, /不到半小时/);
  assert.match(storyFor(period("week", [120, 0, 300])).headline, /只有 2 天/);
});

test("月报：15/16 日分界，不以总量或日历天数比两半；只比较有足够记录的相邻完整周", () => {
  const detail = period("month", [...Array(15).fill(60), ...Array(13).fill(120), 0, 0]);
  const story = storyFor(detail);
  assert.match(story.headline, /下半月.*多了 1 小时/);
  assert.match(story.lead, /41 小时.*上半月.*1 小时.*下半月 2 小时/);
  assert.match(story.rhythm, /6月15日.*多了 51 分钟/);
  detail.data.prev_month.avg_daily_active_ms = 0;
  assert.deepEqual(storyFor(detail), story);
  const partial = period("month", [...Array(28).fill(60), 450, 450]);
  assert.match(storyFor(partial).rhythm, /连续 30 天/);
  const gap = period("month", [...Array(7).fill(120), ...Array(7).fill(0), ...Array(7).fill(60)]);
  assert.match(storyFor(gap).rhythm, /连续 7 天/);
  assert.match(storyFor(period("month", Array(9).fill(10))).headline, /只有 9 天/);
});

test("快照：只显示快照分类和应用；半月差值按百分点，不是百分比；不重新解释名称", () => {
  const detail = period("month", Array(30).fill(60));
  detail.data.top_apps = [{ name: "非快照应用" }];
  detail.data.half_shift = [{ category: "unknown", delta_pp: 45 }, { category: category.id, delta_pp: -12.7 }];
  assert.match(storyFor(detail).allocation, /没有保留/);
  detail.snapshot.categories = [{ ...category, name: "手动{0}" }];
  assert.equal(storyFor(detail).allocation, "下半月，手动{0}占活跃时间的比例比上半月低了 13 个百分点。");
  detail.status = "too_little";
  assert.doesNotMatch(storyFor(detail).allocation, /百分点/);
  const short = day({ 12: 30 });
  short.snapshot.apps = [{ ...app, active_ms: 30 * minute - 1, share_pct: 99.99994 }];
  assert.match(storyFor(short).allocation, /超过 99%/);
});

test("零输入：手动生成可能仍为 ok，区分纯前台和完全无记录，不能构造高峰或归因", () => {
  for (const detail of [day({}), period("week", []), period("month", [])]) {
    detail.snapshot.apps = [app];
    const story = storyFor(detail);
    assert.match(story.headline, /没有输入记录/);
    assert.match(story.lead, /没有应用/);
    assert.doesNotMatch(Object.values(story).join(""), /Editor|零点|0%|最活跃/);
    detail.data.foreground_ms = 40 * minute;
    assert.match(storyFor(detail).lead, /前台.*40 分钟/);
  }
});

test("四语在调用时切换：本地化默认分类，保留改名、应用名，报告正文为无标记纯文本", () => {
  const detail = example();
  const month = period("month", Array(30).fill(90));
  month.data.half_shift = [{ category: category.id, delta_pp: 11.7 }];
  month.snapshot.categories = [category];
  for (const [locale, name, hour] of [["zh-CN", "开发", "下午3点"], ["en-US", "Development", "3 PM"],
    ["ja-JP", "開発", "午後3時"], ["ko-KR", "개발", "오후 3시"]]) {
    setLanguage(locale);
    detail.snapshot.categories[0].name = category.name;
    const story = storyFor(detail);
    assert.ok(story.headline.includes(hour));
    assert.ok(story.allocation.includes(name) && story.allocation.includes(app.name));
    assert.ok(storyFor(month).allocation.includes(name));
    detail.snapshot.categories[0].name = "旧称";
    assert.ok(storyFor(detail).allocation.includes("旧称"));
    for (const report of [story, storyFor(month), storyFor(day({})), storyFor(period("week", [60, 60, 120]))]) {
      for (const text of Object.values(report)) {
        assert.ok(text.trim());
        assert.doesNotMatch(text, /undefined|NaN|Infinity|\{\d|\*\*|<[^>]+>|\n/);
      }
      assert.match(report.reflection, /[？?]$/);
    }
  }
});

test("报告结尾：周末、月内反差和少数几天集中的发现，分别问朋友自己的用时", () => {
  const weekend = storyFor(period("week", [120, 120, 120, 120, 120, 210, 270]));
  assert.equal(weekend.lead, "全周活跃 18 小时，周末两天占了 44%。");
  assert.equal(weekend.reflection, "你周末一天用电脑多久？");
  const halves = storyFor(period("month", [...Array(15).fill(150), ...Array(15).fill(60)]));
  assert.match(halves.headline, /下半月.*少了 1 小时 30 分钟/);
  assert.equal(halves.reflection, "你是上半月用电脑多，还是下半月多？");
  const three = storyFor(period("month", [180, 180, 180, ...Array(27).fill(10)]));
  assert.match(three.headline, /三天/);
  assert.match(three.lead, /13 小时 30 分钟.*9 小时/);
  assert.match(three.reflection, /你.*多久？/);
  assert.doesNotMatch(storyFor(period("month", [180, 180, 180, 180, ...Array(26).fill(1)])).headline, /三天/);
});

test("四语本地导语与结尾：陈述不把读者当数据主人，结尾问朋友", () => {
  const missing = example();
  missing.data.hourly = [];
  const foreground = day({});
  foreground.data.foreground_ms = 60 * minute;
  const samples = [
    example(), missing, foreground, day({}), day({ 0: 15 }), day({ 0: 25, 23: 25 }),
    day({ 0: 15, 1: 15, 2: 15 }), day({ 6: 15, 8: 10, 11: 25 }),
    day({ 12: 15, 13: 15, 14: 15 }), day({ 18: 15, 20: 15, 21: 15, 4: 5 }),
    ...[[], [20], [20, 0, 40], [15, 20, 30], [10, 60, 70], [80, 0, 80, 20],
      [120, 120, 120, 120, 120, 240, 240], [240, 240, 0, 0, 0, 120, 120]].map(rows => period("week", rows)),
    ...[[], [15], [90, 90, 90, ...Array(27).fill(2)], Array(30).fill(80),
      ...[15, 120].map(n => [...Array(15).fill(60), ...Array(15).fill(n)])].map(rows => period("month", rows)),
  ];
  const intro = ({ headline, lead, reflection }) => ({ headline, lead, reflection });
  for (const locale of ["zh-CN", "en-US", "ja-JP", "ko-KR"]) {
    setLanguage(locale);
    for (const report of samples) {
      const { headline, lead, reflection } = storyFor(report);
      const copy = structuredClone(report);
      copy.snapshot = { categories: [{ ...category, name: "PRIVATE_CAT" }], apps: [{ ...app, name: "PRIVATE_APP" }] };
      copy.ai_copy = copy.narrative = copy.headline = null;
      assert.deepEqual(intro(storyFor(copy)), { headline, lead, reflection });
      assert.doesNotMatch(headline + lead, /你|您|\byou(?:r|rs)?\b|あなた|당신|여러분/i);
      assert.doesNotMatch(headline + lead + reflection, /\{\d|undefined|NaN|Infinity|\n/);
      assert.match(reflection, /^[^?？]+[?？]$/);
      if (locale === "zh-CN") {
        assert.match(reflection, /你/);
        assert.doesNotMatch(headline, /\d+月\d+日|\d{4}-|前七天|前四周|上月/);
        assert.ok(headline.replaceAll(" ", "").length <= 22, headline);
      } else if (locale === "en-US") {
        assert.match(reflection, /\byou(?:r)?\b/i);
        assert.doesNotMatch(headline + lead + reflection, /\p{Script=Han}/u);
      }
    }
  }
});

test("切换次数异常只在基线充足时作比较，且不把应用切换解释成打断", () => {
  const d = day({ 10: 40, 15: 30, 20: 5 });
  d.data.switch_count = 327;
  d.data.vs_7d = { avg_active_ms: 60 * minute, avg_switch_count: 251, switch_delta_pct: 30 };
  assert.equal(storyFor(d).headline, "这一天，我切换了 327 次应用");
  assert.match(storyFor(d).lead, /多了约 76 次/);
  assert.match(comparison(d).insight, /多了 15 分/);
  d.data.vs_7d.avg_active_ms = 29 * minute;
  assert.doesNotMatch(storyFor(d).headline, /切换/);
  assert.equal(comparison(d), null);
  assert.equal(timeSamples(d).length, 24);
});

test("周月按日均对比，缺少基线时不显示差值", () => {
  const w = period("week", [60, 120, 60]);
  const m = period("month", Array(12).fill(75));
  assert.equal(comparison(w).value, 80 * minute);
  assert.equal(comparison(m).value, 75 * minute);
  w.data.baseline.baseline_sufficient = false;
  m.data.prev_month.avg_daily_active_ms = 0;
  assert.equal(comparison(w), null);
  assert.equal(comparison(m), null);
});

test("报告正文：按章节读取 AI 文案，其余保留含应用原名的本期解读", () => {
  const d = example();
  d.ai_copy = { version: 2, report_type: "day", deck: "本期导语", sections: { "01": { aside: "本期高峰" } } };
  const result = reportCopy(d);
  assert.equal(result.lead, "本期导语");
  assert.equal(result.rhythm, "本期高峰");
  assert.match(result.allocation, /Editor/);
  assert.equal(result.closing, storyFor(d).reflection);
  d.ai_copy.report_type = "week";
  assert.equal(reportCopy(d).lead, storyFor(d).lead);
});
