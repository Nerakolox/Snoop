/**
 * 分析层常量配置 —— 集中放置所有可调参数。
 */

import { tr, type Message } from "../i18n";
import type { Intensity } from "./types";

/** 鼠标移动像素 → 物理距离（米）的换算系数。
 * 假设典型显示器 DPI ~96，1 像素约等于 0.26mm。
 * 这个值可根据实际显示器调整；1000 像素 ≈ 0.26 米。 */
export const MOUSE_PIXELS_PER_METER = 3846; // ~1 米 = 3846 像素

/** "此刻状态"判断的时间窗口（ms）—— 取最近这段时间的桶算当前强度。 */
export const RECENT_ACTIVITY_WINDOW_MS = 2 * 60_000; // 2 分钟

/** 侧栏实时区的四态标签——五档强度折叠成四态，3/4 合并为"爆肝中"。 */
export function moodLabelOf(intensity: Intensity): string {
  if (intensity >= 3) return tr("爆肝中");
  if (intensity === 2) return tr("正常节奏");
  if (intensity === 1) return tr("摸鱼中");
  return tr("挂机中");
}

/** 侧栏小猫与实时状态标签使用相同的四档强度。 */
export function moodFaceOf(intensity: Intensity) {
  if (intensity >= 3) return "surprised";
  if (intensity === 2) return "awake";
  if (intensity === 1) return "drowsy";
  return "sleeping";
}

/** 猫吐槽文案库 —— 按强度 + App 类型匹配。
 * 结构：intensity → appPattern → quips[]，随机抽一句。
 * appPattern 用简单的关键词匹配（toLowerCase + includes）。
 *
 * 人设：贱兮兮、爱抬杠（与 ai/quip 的 SYSTEM_PROMPT 同源）。
 * 这里是 AI 不可用时的兜底。模板不会自我更新，所以**不使用任何时效性梗**，
 * 只写能从状态本身看出来的观察和挤兑；需要新鲜语感的句子交给 AI 侧，
 * 那边不维护梗表，靠模型自己的语感 + 批次判重。
 * 只用品类词（浏览器 / 群 / 编辑器 / 终端），不出现具体应用名，与 AI 侧口径一致。 */
type QuipDb = Record<
  0 | 1 | 2 | 3 | 4,
  { pattern?: string; quips: Message[] }[]
>;

export const CAT_QUIPS: QuipDb = {
  // 挂机档只能拿「没输入」这个事实说事，不能断言人跑了/偷懒（与 AI 侧同一条禁令）。
  0: [
    {
      quips: [
        "没动静了，先记一笔",
        "安静得有点过分",
        "人还在吗，屏幕都没醒",
        "这次停得挺彻底",
        "键盘今天提前下班",
        "没输入，别的不好说",
      ],
    },
  ],
  1: [
    {
      pattern: "chrome",
      quips: [
        "标签页开一片，哪个都不深",
        "刷得挺认真，就是不知道在看啥",
        "搜索框没停，答案没来",
      ],
    },
    {
      pattern: "qq",
      quips: [
        "消息回得勤，正事没影",
        "群里聊得热，活还凉着",
        "打字挺快，全是闲话",
      ],
    },
    {
      pattern: "wechat",
      quips: [
        "消息回得比活快",
        "群聊翻得勤，正事呢",
        "一有红点就伸手",
      ],
    },
    {
      quips: [
        "手在动，活没见着",
        "点点划划，也算忙",
        "这节奏，摸得不亏",
        "有输入，但不多",
        "看起来在忙，忙着看",
      ],
    },
  ],
  2: [
    {
      pattern: "vscode",
      quips: [
        "代码敲得不慌，进度也不慌",
        "屏幕上挺忙，结果未知",
        "这节奏，能交差",
      ],
    },
    {
      pattern: "terminal",
      quips: [
        "命令一条条，结果没眼看",
        "黑框框里跑着啥",
        "敲得很稳，稳得让人担心",
      ],
    },
    {
      quips: [
        "稳定发挥，稳定平庸",
        "手没停，脑子在不在",
        "节奏正常，正常得没话说",
        "不快不慢，刚好卡在及格线",
        "干着呢，就是看不出在干啥",
      ],
    },
  ],
  3: [
    {
      pattern: "vscode",
      quips: [
        "键盘没停，bug 也没停",
        "码得挺猛，别停",
        "光标跑得比人快",
      ],
    },
    {
      pattern: "terminal",
      quips: [
        "命令刷得飞起，别出事",
        "这一通操作，看着挺唬人",
        "终端都跟不上了",
      ],
    },
    {
      quips: [
        "键盘终于热起来了",
        "手速上来了，早干嘛去了",
        "这状态来得有点晚",
        "开始赶了，赶得还算像样",
        "动静不小，成果待定",
      ],
    },
  ],
  4: [
    {
      pattern: "vscode",
      quips: [
        "代码敲出残影了",
        "编辑器都要冒烟了",
        "这手速，bug 追得上吗",
      ],
    },
    {
      pattern: "terminal",
      quips: [
        "命令刷屏，终端冒烟",
        "这一通，别把机器干趴",
        "输出太密，看都看不过来",
      ],
    },
    {
      quips: [
        "手速拉满，命还要吗",
        "键盘要冒烟了",
        "这一波，键盘先扛不住",
        "敲得这么猛，收得住吗",
        "屏幕都快跟不上了",
        "少见，今天真出力了",
      ],
    },
  ],
};

/** 从匹配的吐槽库随机挑一句，手动换句时跳过当前文案。 */
export function pickCatQuip(
  intensity: 0 | 1 | 2 | 3 | 4,
  appName: string,
  previous?: string
): string {
  const candidates = CAT_QUIPS[intensity];
  const app = appName.toLowerCase();
  // 先找有 pattern 且匹配的
  const matched = candidates.find((c) => c.pattern && app.includes(c.pattern));
  const pool = (matched
    ? matched.quips
    : candidates.find((c) => !c.pattern)?.quips || []).map(line => tr(line));
  // 兜底的兜底（池为空才会走到）：「啊这」是万能的无语反应，比「喵～」更贴人设。
  if (pool.length === 0) return tr("啊这");
  const choices = previous && pool.length > 1 ? pool.filter((line) => line !== previous) : pool;
  return choices[Math.floor(Math.random() * choices.length)];
}

/** 时间线只记录键鼠强度的变化，不猜用户在做什么。 */
const SPIKE_QUIP_TEMPLATES = {
  start: [
    "刚有动静，我就记下了。",
    "耳朵先醒了，眼睛还没。",
    "这段空白，到这儿为止。",
    "刚把爪子揣好，你就动了。",
    "这一笔，记在空白后面。",
    "好，接着往下记。",
    "正好，我也伸了个懒腰。",
    "刚想打个盹，有动静了。",
    "这一段，从这里看起。",
    "我把书签夹在这儿了。",
  ],
  1: [
    "就这点动静，够我睁一只眼。",
    "轻手轻脚的，我听见了。",
    "动了一点，胡须也跟着动了。",
    "你先热身，我再眯会儿。",
    "这点动静，刚够打破安静。",
    "我翻了个身，继续旁观。",
    "爪子还不用从肚子底下拿出来。",
    "差点就没注意到这一小截。",
  ],
  2: [
    "尾巴开始跟着打拍子了。",
    "好，另一只眼也睁开了。",
    "这几下，终于连成串了。",
    "刚才还挺安静，突然来劲了？",
    "你一提速，我就坐直了。",
    "这节奏，我还能单爪跟上。",
    "动静大了一点，值得抬个头。",
    "刚才那段，原来是在热身。",
    "我先把哈欠收回去。",
    "这一截，尾巴得多摆两下。",
  ],
  3: [
    "突然这么忙，谁按了快进？",
    "这下得两只爪子一起数了。",
    "刚才还跟得上，现在有点悬。",
    "耳朵竖起来了，你继续。",
    "这几下，瞌睡都给我赶跑了。",
    "我就眨了个眼，怎么快了这么多？",
    "好好好，键盘让给你。",
    "这段得倒回去看一眼。",
    "我端着爪子看了好一会儿。",
    "这节奏，尾巴快摆不过来了。",
  ],
  4: [
    "五档了，刻度就这么长。",
    "我数到一半，决定相信统计。",
    "四只爪子都不够我数的。",
    "柱子顶到头了，给它留点地方。",
    "这么密，爪子都插不进去。",
    "这手速，逗猫棒都得认输。",
    "尾巴先歇会儿，跟不上了。",
    "这一段，我得开慢放。",
    "你管这叫正常速度？",
    "刻度用完了，别催。",
  ],
} as const;

/** 按实际点开的顺序轮换，平移和缩放不影响已读标记。切换日期时随时间线销毁。 */
export function createSpikeQuipPicker() {
  type Kind = keyof typeof SPIKE_QUIP_TEMPLATES;
  const seen = new Map<Kind, Map<string, string>>();
  return (time: number, kind: Kind, appId = "") => {
    const pool = SPIKE_QUIP_TEMPLATES[kind];
    const lines = seen.get(kind) ?? new Map<string, string>();
    const key = `${time}:${appId}`;
    const previous = lines.get(key);
    if (previous) return previous;
    const offset = new Date(time).getDate();
    const line = tr(pool[(offset + lines.size) % pool.length]);
    lines.set(key, line);
    seen.set(kind, lines);
    return line;
  };
}
