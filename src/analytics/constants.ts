/**
 * 分析层常量配置 —— 集中放置所有可调参数。
 */

import type { Intensity } from "./types";

/** 鼠标移动像素 → 物理距离（米）的换算系数。
 * 假设典型显示器 DPI ~96，1 像素约等于 0.26mm。
 * 这个值可根据实际显示器调整；1000 像素 ≈ 0.26 米。 */
export const MOUSE_PIXELS_PER_METER = 3846; // ~1 米 = 3846 像素

/** "此刻状态"判断的时间窗口（ms）—— 取最近这段时间的桶算当前强度。 */
export const RECENT_ACTIVITY_WINDOW_MS = 2 * 60_000; // 2 分钟

/** 侧栏实时区的四态标签——五档强度折叠成四态，3/4 合并为"爆肝中"。 */
export function moodLabelOf(intensity: Intensity): string {
  if (intensity >= 3) return "爆肝中";
  if (intensity === 2) return "正常节奏";
  if (intensity === 1) return "摸鱼中";
  return "挂机中";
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
  { pattern?: string; quips: string[] }[]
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
  const pool = matched
    ? matched.quips
    : candidates.find((c) => !c.pattern)?.quips || [];
  // 兜底的兜底（池为空才会走到）：「啊这」是万能的无语反应，比「喵～」更贴人设。
  if (pool.length === 0) return "啊这";
  const choices = previous && pool.length > 1 ? pool.filter((line) => line !== previous) : pool;
  return choices[Math.floor(Math.random() * choices.length)];
}

/** 时间线突变标记的吐槽模板库 —— 按强度分池，描述行为本身（时刻已在气泡标题里）。
 * 毒舌低音量人设（与 ai/quip 的猫同源）：阴阳怪气挤兑突变本身，少「喵」，不夸人。 */
const SPIKE_QUIP_TEMPLATES: Record<0 | 1 | 2 | 3 | 4, string[]> = {
  0: [
    "猫耳朵动了一下，又没了",
    "差点算，就这点活跃",
    "稍微有点动静，可以忽略不计",
    "比刚才多了几下，也没多到哪去",
    "这也算突变，标准是不是太松了",
  ],
  1: [
    "摸鱼还摸出节奏了",
    "比刚才活跃点，就这",
    "提了一点速，不知道能撑多久",
    "终于动了动，下一秒可能又没了",
    "还没热身完，别太早高兴",
  ],
  2: [
    "这波来劲了，撑得住吗",
    "突然加速，早干嘛去了",
    "状态起来了，珍惜一下",
    "这速度多少有点东西",
    "真正开工了？还是假的",
  ],
  3: [
    "键盘没停，欠了多少活",
    "deadline 追到眼前了",
    "这手速，猫都要退避三舍",
    "今天终于出了点力",
    "这波高光，明天还有吗",
  ],
  4: [
    "手速拉满，命不要了",
    "键盘要冒烟了，节哀",
    "全力输出，顶峰状态",
    "猫跑了，键盘声太大",
    "这一波，五十年难遇",
  ],
};

/** 从突变吐槽库里按小时稳定取一句——同一突变点反复点击文案不变。 */
export function pickSpikeQuip(hour: number, intensity: 0 | 1 | 2 | 3 | 4): string {
  const pool = SPIKE_QUIP_TEMPLATES[intensity];
  return pool[hour % pool.length];
}
