import { formatDate, formatDuration, formatLargeNumber } from "../../annual/format";
import type { AnnualCopy, AnnualView } from "../../annual/types";
import { tr } from "..";

// 英文离线版只读年报快照，与 Rust 的 template_copy 使用同一组章节和标记。
// 不改写封存文案，也不重新推断作息或分类。
const subjects: Record<string, string> = {
  development: "Builder", design: "Artist", entertainment: "Gamer", document: "Writer",
  communication: "Connector", browsing: "Scout", download: "Scout", remote: "Partner", ai_assistant: "Partner",
};
const hours: Record<string, string> = { night: "Midnight", early: "Sunrise", day: "Daytime", evening: "Twilight" };
const rhythms: Record<string, string> = {
  weekend_heavy: "Busy weekends", weekday_heavy: "Busy weekdays", even: "Steady pace",
};

function number(value: string | number) {
  return `{{n:${value}}}`;
}

export function englishAnnualCopy({ year, data, status }: AnnualView): AnnualCopy {
  const days = tr("{0} 天", data.recorded_days);
  if (status === "too_little") {
    return { light: {
      title: "A bookmark for " + year,
      body: `I saved ${number(days)} in your journal. That’s a short story for now. There’s room for more next year.`,
    } };
  }

  const { first, totals, hero_apps, peak_day, night, keyboard, mouse, directions } = data;
  const { max_switch_day, longest_focus, silent_companion, idle_day } = data.fragments;
  const duration = (ms: number) => number(formatDuration(ms));
  const app = (ref: { bundle_id: string }) => `{{app:${ref.bundle_id}}}`;
  const hour = hours[directions?.chronotype ?? ""] ?? "Everyday";
  const subject = subjects[directions?.domain ?? ""] ?? "Explorer";
  const rhythm = rhythms[directions?.rhythm ?? ""] ?? "Your own pace";
  const start = first ? `The first entry was on ${number(formatDate(first.date))}.` : `The first page of ${year}.`;
  const end = data.last_date ? `The last was on ${number(formatDate(data.last_date))}.` : "A few pages in between.";
  return {
    a01: {
      title: data.first_year_together ? "The year we met" : "Back at your desk",
      lead: [start, end, `I marked ${number(days)} on the calendar.`].join("\n"),
      aside: first ? `Your first window was ${app(first.app)}. I found a spot on the desk and settled in.`
        : "I kept a spot on the desk for you.",
    },
    a02: {
      title: "Screen time and busy hands",
      aside: `Apps were in front for ${duration(totals.foreground_ms)}. I caught your hands moving for ${duration(totals.active_ms)}. Reading takes time, too.`,
    },
    a03: {
      title: "The usual crowd",
      aside: hero_apps.length ? `${app(hero_apps[0])} topped the list with ${duration(hero_apps[0].active_ms)} of activity.`
        : "No clear favorite this year. I still have mine. It’s the window with the birds.",
    },
    a04: {
      title: "A year of changing windows",
      aside: "I turned the calendar each month and wrote down the apps that kept your hands busiest.",
    },
    a05: {
      title: "Your busiest day",
      lead: peak_day ? `You logged ${duration(peak_day.active_ms)} of activity on ${number(formatDate(peak_day.date))}.` : "",
      aside: peak_day?.top_app ? `${app(peak_day.top_app)} led the day with ${duration(peak_day.top_app.active_ms)}.`
        : "I took my nap between the peaks.",
    },
    a06: {
      title: "Around the clock",
      aside: night.late_nights ? `I counted ${number(tr("{0} 个夜晚", night.late_nights))} with activity past midnight.`
        : "No typing or clicking past midnight this year. The night shift was all mine.",
    },
    a07: {
      title: "The sound of your keys",
      aside: keyboard.key_total ? `I counted ${number(formatLargeNumber(keyboard.key_total))} key presses. The words stayed yours.`
        : "No key presses recorded this year.",
    },
    a07b: {
      title: "The trail of a mouse",
      aside: `Your mouse made ${number(formatLargeNumber(mouse.clicks_total))} clicks. I watched every move from the edge of the desk.`,
    },
    a08: {
      title: "Small moments I kept",
      aside: "These are the scraps I tucked between the pages so we could find them again.",
      beats: {
        switch: { headline: "Window hopping", body: max_switch_day
          ? `Your busiest day for app switching had ${number(max_switch_day.switches)} switches.` : "No app switches recorded." },
        focus: { headline: "One long stretch", body: longest_focus
          ? `Starting at ${number(longest_focus.start_time)}, activity continued for ${duration(longest_focus.duration_ms)}.`
          : "No continuous stretch recorded." },
        silent: silent_companion ? { headline: "A quiet companion", body:
          `${app(silent_companion)} spent ${duration(silent_companion.foreground_ms)} in the foreground, with ${duration(silent_companion.active_ms)} of input.` } : undefined,
        idle: { headline: "A quiet screen", body: idle_day
          ? `Apps were in front for ${duration(idle_day.foreground_ms)}. Your hands were active for ${duration(idle_day.active_ms)}.`
          : "No quiet day stood out." },
      },
    },
    a09: {
      tags: [hour, rhythm, days, data.missing_days ? `${tr("{0} 天", data.missing_days)} missing` : "No gaps"],
      title: `${hour} {{em:${subject}}}`,
      summary: `In ${number(year)}, I recorded ${number(days)} with ${duration(totals.foreground_ms)} in the foreground and ${duration(totals.active_ms)} of input.`,
      monologue: "You may forget the ordinary afternoons. I had a good view from the windowsill.",
    },
    a10: { quote: "I saved your place. Next time you open this book, stay a little while." },
  };
}
