import { tr, getLocale } from "../../i18n";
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

const count = (n: number) => n.toLocaleString(getLocale());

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
      id: "night", label: tr("夜猫子"), theme: "dusk",
      title: frequent ? [tr("「马上就睡」"), tr("是我的年度谎言。")] : [tr("零点以后，"), tr("还有一扇窗亮着。")],
      value: count(late), unit: tr("个夜晚"),
      fact: tr("过了零点，我还在用电脑。"),
      note: tr("你怎么也没睡？"),
      quiz: {
        question: [tr("今年有多少个夜晚，"), tr("我过了零点还在用电脑？")],
        choices: choices(late, tr(" 夜"), Math.max(late, days)),
      },
    });
  }
  const day = fragments.max_switch_day;
  if (day && day.switches >= 3) {
    const [, month, date] = day.date.split("-").map(Number);
    const when = tr("{0} 月 {1} 日", month, date);
    stories.push({
      id: "switch", label: tr("切窗口"), theme: "warm",
      title: [tr("我就切出去"), tr("看一眼。")],
      value: count(day.switches), unit: tr("次"),
      fact: tr("{0}，我切应用切出了年度纪录。", when),
      note: tr("我刚刚要干嘛来着？"),
      quiz: {
        question: [tr("{0}那天，", when), tr("猜猜我切了多少次应用？")],
        choices: choices(day.switches, tr(" 次")),
      },
    });
  }
  const [first, second] = keyboard.top_keys;
  if (first?.count > 0 && first.count !== second?.count) {
    const label = (code: string) => code === "Space" ? tr("空格") : displayLabelByCode(code);
    const key = label(first.code);
    const forward = keyboard.key_counts.KeyW;
    const sideways = (first.code === "KeyA" || first.code === "KeyD") && forward > 0 && first.count > forward;
    const options = [...new Set(keyboard.top_keys.map(({ code }) => label(code)))]
      .filter((name) => name.length <= 8).slice(0, 3);
    if (key.length <= 8) stories.push({
      id: "keys", label: tr("本命键"), theme: "warm",
      title: sideways ? [tr("嘴上说着向前，"), tr("手却一直往{0}。", key === "A" ? tr("左") : tr("右"))] : [tr("这颗键，"), tr("该放个年假了。")],
      value: key, unit: tr("键"),
      fact: sideways
        ? tr("按了 {0} 次，比 W 多 {1} 次。", count(first.count), count(first.count - forward))
        : tr("今年最忙的键，被我按了 {0} 次。", count(first.count)),
      note: sideways ? tr("走位，全靠走位。") : tr("辛苦了，明年继续。"),
      quiz: options.length < 3 ? undefined : {
        title: [tr("这颗键，"), tr("该放个年假了。")],
        question: [tr("被我按了 {0} 次的键，", count(first.count)), tr("你猜是哪一颗？")],
        choices: options.sort((a, b) => a.localeCompare(b, getLocale())),
      },
    });
  }
  if (!stories.length) stories.push({
    id: "days", label: tr("日常"), theme: "warm",
    title: [tr("又是一年，"), tr("老地方见。")],
    value: count(days), unit: tr("天"),
    fact: tr("今年，我和这台电脑一起度过的日子。"),
    note: tr("明年也请多关照。"),
    quiz: days >= 3 ? {
      question: [tr("猜猜今年有多少天，"), tr("这台电脑记下了我的足迹？")],
      choices: choices(days, tr(" 天"), Math.max(days, data.span_days)),
    } : undefined,
  });
  return stories;
}
