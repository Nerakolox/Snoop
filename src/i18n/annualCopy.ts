import { formatDate, formatDuration, formatLargeNumber } from "../annual/format";
import type { AnnualCopy, AnnualView } from "../annual/types";
import { tr, type Message } from ".";

// 本地化离线版只读年报快照，与 Rust 的 template_copy 使用同一组章节和标记。
// 不改写封存文案，也不重新推断作息或分类。
const subjects: Record<string, Message> = {
  development: "建造者", design: "艺术家", entertainment: "游戏玩家", document: "写作者",
  communication: "联络人", browsing: "侦察员", download: "侦察员", remote: "搭档", ai_assistant: "搭档",
};
const hours: Record<string, Message> = { night: "午夜", early: "日出", day: "白昼", evening: "黄昏" };
const rhythms: Record<string, Message> = {
  weekend_heavy: "周末繁忙", weekday_heavy: "平日繁忙", even: "平稳节奏",
};

function number(value: string | number) {
  return `{{n:${value}}}`;
}

export function localizedAnnualCopy({ year, data, status }: AnnualView): AnnualCopy {
  const days = tr("{0} 天", data.recorded_days);
  if (status === "too_little") {
    return { light: {
      title: tr("{0} 年的书签", year),
      body: tr("手账里存了{0}。故事还短，明年还有很多页。", number(days)),
    } };
  }

  const { first, totals, hero_apps, peak_day, night, keyboard, mouse, directions } = data;
  const { max_switch_day, longest_focus, silent_companion, idle_day } = data.fragments;
  const duration = (ms: number) => number(formatDuration(ms));
  const app = (ref: { bundle_id: string }) => `{{app:${ref.bundle_id}}}`;
  const hour = tr(hours[directions?.chronotype ?? ""] ?? "每一天");
  const subject = tr(subjects[directions?.domain ?? ""] ?? "探索者");
  const rhythm = tr(rhythms[directions?.rhythm ?? ""] ?? "自己的节奏");
  const start = first ? tr("第一笔记在{0}。", number(formatDate(first.date))) : tr("{0} 年的第一页。", year);
  const end = data.last_date ? tr("最后一笔记在{0}。", number(formatDate(data.last_date))) : tr("中间还有几页。");
  return {
    a01: {
      title: data.first_year_together ? tr("相遇的那一年") : tr("又回到桌前"),
      lead: [start, end, tr("我在日历上圈了{0}。", number(days))].join("\n"),
      aside: first ? tr("你的第一扇窗是{0}。我也在桌边找了个位置。", app(first.app))
        : tr("我在桌边给你留了个位置。"),
    },
    a02: {
      title: tr("屏幕与忙碌的双手"),
      aside: tr("应用在前台{0}，双手忙了{1}。阅读也需要时间。", duration(totals.foreground_ms), duration(totals.active_ms)),
    },
    a03: {
      title: tr("熟悉的伙伴"),
      aside: hero_apps.length ? tr("{0}以{1}的活跃时长排在首位。", app(hero_apps[0]), duration(hero_apps[0].active_ms))
        : tr("今年没有明显的偏爱。我还是最喜欢有鸟的那扇窗。"),
    },
    a04: {
      title: tr("窗景变换的一年"),
      aside: tr("每翻过一个月，我都记下让你双手最忙的应用。"),
    },
    a05: {
      title: tr("你最忙的一天"),
      lead: peak_day ? tr("那天活跃了{0}，日期是{1}。", duration(peak_day.active_ms), number(formatDate(peak_day.date))) : "",
      aside: peak_day?.top_app ? tr("{0}以{1}位居当天榜首。", app(peak_day.top_app), duration(peak_day.top_app.active_ms))
        : tr("我在高峰的间隙打了个盹。"),
    },
    a06: {
      title: tr("昼夜之间"),
      aside: night.late_nights ? tr("数了数，有{0}过了零点还在活动。", number(tr("{0} 个夜晚", night.late_nights)))
        : tr("今年零点后没有按键或点击。夜班归我了。"),
    },
    a07: {
      title: tr("键盘的声音"),
      aside: keyboard.key_total ? tr("我数了{0}次敲键，文字只属于你。", number(formatLargeNumber(keyboard.key_total)))
        : tr("今年没有敲键记录。"),
    },
    a07b: {
      title: tr("鼠标的足迹"),
      aside: tr("鼠标点了{0}次。我在桌角看着它跑来跑去。", number(formatLargeNumber(mouse.clicks_total))),
    },
    a08: {
      title: tr("我留下的小事"),
      aside: tr("我把这些碎片夹在书页里，方便以后再找。"),
      beats: {
        switch: { headline: tr("窗口间跳跃"), body: max_switch_day
          ? tr("切换最多的一天换了{0}次应用。", number(max_switch_day.switches)) : tr("没有应用切换记录。") },
        focus: { headline: tr("长长的一段"), body: longest_focus
          ? tr("从{0}开始，连续活动了{1}。", number(longest_focus.start_time), duration(longest_focus.duration_ms))
          : tr("没有连续活动记录。") },
        silent: silent_companion ? { headline: tr("安静的伙伴"), body:
          tr("{0}在前台{1}，其中输入了{2}。", app(silent_companion), duration(silent_companion.foreground_ms), duration(silent_companion.active_ms)) } : undefined,
        idle: { headline: tr("安静的屏幕"), body: idle_day
          ? tr("应用在前台{0}，你的双手动了{1}。", duration(idle_day.foreground_ms), duration(idle_day.active_ms))
          : tr("没有特别安静的一天。") },
      },
    },
    a09: {
      tags: [hour, rhythm, days, data.missing_days ? tr("缺失{0}", tr("{0} 天", data.missing_days)) : tr("没有缺失")],
      title: `${hour} {{em:${subject}}}`,
      summary: tr("{0}年记录了{1}，前台{2}，输入{3}。", number(year), number(days), duration(totals.foreground_ms), duration(totals.active_ms)),
      monologue: tr("你也许忘了那些平常的午后，我从窗台上看得很清楚。"),
    },
    a10: { quote: tr("我给你留了位置。下次翻开时，多坐一会儿。") },
  };
}
