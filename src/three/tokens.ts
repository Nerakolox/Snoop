// @ts-nocheck
/**
 * 设计 token → THREE.Color：从 :root / [data-theme] 读 CSS 变量，供 3D 键帽取色。
 *
 * - 键帽填充色沿用暖色阶 --intensity-0..4（0 档为中性「挂机」色，不进暖色 ramp），
 *   与 analytics/intensity.ts 的分档输出同域。
 * - 标签的深/浅两色取自 --color-text 与 --color-bg 的明暗两极：浅色键帽用深标签、
 *   深色键帽用浅标签。之所以不直接写死「深=--color-text」，是因为深色主题下
 *   --color-text 会反转为浅色，反而失去对比；取明暗两极可保证任意主题下
 *   「深标签 / 浅标签」都各自成立。
 * - 切主题时 data-theme 属性变化，经 observeTheme 通知上层重读 token。
 */

import { Color } from "three";

export type ThemeColors = {
  /** 档位 0..4 的填充色（sRGB 读入，three 内部转为线性，渲染回 sRGB 不变）。 */
  intensity: Color[];
  /** 浅色键帽上的深色标签色。 */
  darkText: Color;
  /** 深色键帽上的浅色标签色。 */
  lightText: Color;
  /** 定位板（键帽缝隙露出的深中性表面）。 */
  plate: Color;
  /** 外壳（四周边框 + 底座的中性色）。 */
  caseColor: Color;
};

/** 3D 键帽色阶回退值（浅色主题）。3D 自成一套：0 档奶油白、上行琥珀。 */
const FALLBACK_KEY = ["#E9E2D3", "#EBC389", "#E6A961", "#D98A43", "#C4632C"];

function readVar(name: string, fallback: string, scope?: Element | null): string {
  if (typeof document === "undefined") return fallback;
  // 默认读 :root；传 scope 时读该元素上的局部变量（年报浮层会写死一套浅色 kb3d token，
  // 避免用户开着深色主题时在暖纸背景上出现一把深色键盘）
  const el = scope ?? document.documentElement;
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v || fallback;
}

/** 相对亮度（BT.601），用于决定标签用深色还是浅色。 */
function luminance(c: Color): number {
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}

/** 读当前主题的键帽填充色 + 标签深/浅色。 */
export function readThemeColors(scope?: Element | null): ThemeColors {
  // 键帽填充优先读 3D 专用 --kb3d-key-*；旧主题 / 未定义时回落到 2D 强度阶，
  // 保证任何主题下都有可用的五档颜色。
  const intensity = FALLBACK_KEY.map((fallback, lvl) =>
    new Color(readVar(`--kb3d-key-${lvl}`, readVar(`--intensity-${lvl}`, fallback, scope), scope))
  );
  const text = new Color(readVar("--color-text", "#2A2730", scope));
  const bg = new Color(readVar("--color-bg", "#FAF8F5", scope));
  const darkText = luminance(text) <= luminance(bg) ? text : bg;
  const lightText = luminance(text) <= luminance(bg) ? bg : text;
  const plate = new Color(readVar("--kb3d-plate", "#3B363F", scope));
  const caseColor = new Color(readVar("--kb3d-case", "#CCC7BE", scope));
  return { intensity, darkText, lightText, plate, caseColor };
}

/** 监听 `data-theme` 属性变化（含系统主题切换），回调中重读 token。返回清理函数。 */
export function observeTheme(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const mo = new MutationObserver(() => onChange());
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => mo.disconnect();
}
