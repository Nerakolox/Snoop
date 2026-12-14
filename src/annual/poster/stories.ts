import { displayLabelByCode } from "../../keyboardLayout";
import type { AnnualData } from "../types";
import type { PosterTheme } from "./Poster";

export interface Story {
  id: "night" | "switch" | "keys" | "days";
  label: string;
  theme: PosterTheme;
  title: [string, string];
  value: string;
  unit: string;
  fact: string;
  note: string;
  quiz?: {
    title?: [string, string];
    question: [string, string];
    choices: string[];
  };
}

const count = (n: number) => n.toLocaleString("zh-CN");

// 干扰项只出现在题面，按数值排序。同一份记录每次导出都是同一题。
function choices(n: number, unit: string, limit = Infinity) {
  const gap = Math.max(1, Math.round(n * 0.32));
  // 调用处确保 n >= 3，最多往前取两格。临近天数上限时把正确选项后移。
  const slot = Math.max(n % 3, 2 - Math.floor((limit - n) / gap));
  return [0, 1, 2].map(i => count(n + (i - slot) * gap) + unit);
}

export function buildStories(data: AnnualData): Story[] {
  const stories: Story[] = [];
  const { night, recorded_days: days, keyboard, fragments } = data;
  const late = night.late_nights;
  if (late >= 3) {
    const frequent = late >= 10 && late >= days * 0.35;
    stories.push({
      id: "night", label: "夜猫子", theme: "dusk",
      title: frequent ? ["「马上就睡」", "是我的年度谎言。"] : ["零点以后，", "还有一扇窗亮着。"],
      value: count(late), unit: "个夜晚",
      fact: "过了零点，我还在用电脑。",
      note: "你怎么也没睡？",
      quiz: {
        question: ["今年有多少个夜晚，", "我过了零点还在用电脑？"],
        choices: choices(late, " 夜", Math.max(late, days)),
      },
    });
  }
  const day = fragments.max_switch_day;
  if (day && day.switches >= 3) {
    const [, month, date] = day.date.split("-").map(Number);
    const when = `${month} 月 ${date} 日`;
    stories.push({
      id: "switch", label: "切窗口", theme: "warm",
      title: ["我就切出去", "看一眼。"],
      value: count(day.switches), unit: "次",
      fact: `${when}，我切应用切出了年度纪录。`,
      note: "我刚刚要干嘛来着？",
      quiz: {
        question: [`${when}那天，`, "猜猜我切了多少次应用？"],
        choices: choices(day.switches, " 次"),
      },
    });
  }
  const [first, second] = keyboard.top_keys;
  if (first?.count > 0 && first.count !== second?.count) {
    const label = (code: string) => code === "Space" ? "空格" : displayLabelByCode(code);
    const key = label(first.code);
    const forward = keyboard.key_counts.KeyW;
    const sideways = (first.code === "KeyA" || first.code === "KeyD") && forward > 0 && first.count > forward;
    const options = [...new Set(keyboard.top_keys.map(({ code }) => label(code)))]
      .filter((name) => name.length <= 8).slice(0, 3);
    if (key.length <= 8) stories.push({
      id: "keys", label: "本命键", theme: "warm",
      title: sideways ? ["嘴上说着向前，", `手却一直往${key === "A" ? "左" : "右"}。`] : ["这颗键，", "该放个年假了。"],
      value: key, unit: "键",
      fact: sideways
        ? `按了 ${count(first.count)} 次，比 W 多 ${count(first.count - forward)} 次。`
        : `今年最忙的键，被我按了 ${count(first.count)} 次。`,
      note: sideways ? "走位，全靠走位。" : "辛苦了，明年继续。",
      quiz: options.length < 3 ? undefined : {
        title: ["这颗键，", "该放个年假了。"],
        question: [`被我按了 ${count(first.count)} 次的键，`, "你猜是哪一颗？"],
        choices: options.sort((a, b) => a.localeCompare(b, "zh-CN")),
      },
    });
  }
  if (!stories.length) stories.push({
    id: "days", label: "日常", theme: "warm",
    title: ["又是一年，", "老地方见。"],
    value: count(days), unit: "天",
    fact: "今年，我和这台电脑一起度过的日子。",
    note: "明年也请多关照。",
    quiz: days >= 3 ? {
      question: ["猜猜今年有多少天，", "这台电脑记下了我的足迹？"],
      choices: choices(days, " 天", Math.max(days, data.span_days)),
    } : undefined,
  });
  return stories;
}
