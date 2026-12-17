/**
 * 键盘热力图面板 —— 键盘渲染 + 光学缩放。
 * 1U 固定为 KEY_UNIT，实际倍率取「可用宽 / 高度预算 / MAX_SCALE」三者最小值：
 * 窄容器下缩小（缩到 MIN_SCALE 为止，再窄由 .kle-viewport 横向滚动），
 * 宽容器下放大（最多 MAX_SCALE，且不超过窗口高的 HEIGHT_BUDGET_RATIO）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import KLEKeyboard from "../KLEKeyboard";
import type { LayoutKey } from "../../keyboardLayout";
import {
  HEIGHT_BUDGET_RATIO,
  KEY_UNIT,
  MAX_SCALE,
  MIN_SCALE,
  SCALER_PAD_X,
} from "../../layouts/metrics";

type KeyboardPanelProps = {
  keys: LayoutKey[];
  keyCounts: Record<string, number>;
  allKeyCounts: number[];
  maxX: number;
  maxY: number;
};

/** 额外 1px 安全余量：quantized 已向下取整保证不溢出，此处只是吸收浮点/浏览器
 *  布局舍入的最后一道保险。基准为 viewport.clientWidth（滚动条占位已扣除）。 */
const SCROLLBAR_RESERVE = 1;
/** scale 量化步长：千分位。0.01 在 704px 配列上一次跳 7px，拖窗口会"跳档" */
const SCALE_STEP = 0.001;
/** 死区阈值：新旧 scale 差小于此值不 setState，防震荡最后一道保险 */
const SCALE_EPSILON = 0.0005;

export default function KeyboardPanel({
  keys,
  keyCounts,
  allKeyCounts,
  maxX,
  maxY,
}: KeyboardPanelProps) {
  // 观测对象是 .kle-viewport 本身，读 clientWidth —— 它已扣除 padding、border
  // 和真实滚动条占位，正是内容真正可用的宽度。视口不预留 scrollbar-gutter
  // （原因见 keyboard.css 的 .kle-viewport 注释），故键盘在内容盒内真正居中。
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [needsScroll, setNeedsScroll] = useState(false);
  const rafRef = useRef<number | null>(null);

  // rAF 合并：同一帧内多次触发（ResizeObserver + window resize）只处理最后一次
  const schedule = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const vp = viewportRef.current;
      if (!vp || maxX <= 0 || !vp.clientWidth) return;
      // clientWidth 已扣除真实滚动条占位；正常区间根本不会出现滚动条，故它就是
      // 内容可用宽。再扣 SCROLLBAR_RESERVE(1) 作浮点/布局舍入的最后保险，扣
      // 2*SCALER_PAD_X 让出 scaler 的水平内边距（这 16px 只在此处扣一次）。
      const usable = vp.clientWidth - SCROLLBAR_RESERVE - SCALER_PAD_X * 2;
      const byWidth = usable / (maxX * KEY_UNIT);
      // 高度预算取 window.innerHeight 而非 getBoundingClientRect().top：后者随页面
      // 滚动变化，会让「滚动 → 变大 → 布局跳」形成反馈。窗口高是恒定基准。
      const byHeight =
        maxY > 0
          ? (window.innerHeight * HEIGHT_BUDGET_RATIO) / (maxY * KEY_UNIT)
          : MAX_SCALE;
      const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, byWidth, byHeight));
      // Math.floor 只向下取整，保证量化后内容宽必定 ≤ 可用宽，永不溢出。
      // +1e-9 吸收浮点表示误差（如 1/0.01=99.999…），不破坏「≤」保证。
      const quantized = Math.floor(clamped / SCALE_STEP + 1e-9) * SCALE_STEP;

      // 直接判据：缩放后内容宽 > 可用宽才需滚动（正常缩放区间因向下量化必为假）。
      const scaledWidth = Math.round(maxX * KEY_UNIT * quantized);
      const needScroll = scaledWidth > usable;

      setScale((prev) =>
        Math.abs(quantized - prev) < SCALE_EPSILON ? prev : quantized
      );
      setNeedsScroll((prev) => (prev === needScroll ? prev : needScroll));
    });
  }, [maxX, maxY]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    // 观测 viewport 只能拿到宽度变化；纯竖向拉窗口宽度不变，故 window resize 另挂一路。
    // 放大不改变 viewport 宽（它恒为 100%），不会形成观测反馈环。
    const ro = new ResizeObserver(schedule);
    ro.observe(vp);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [schedule]);

  return (
    <div className="kb-keyboard-section" ref={containerRef}>
      <KLEKeyboard
        keys={keys}
        keyCounts={keyCounts}
        allCounts={allKeyCounts}
        maxX={maxX}
        maxY={maxY}
        scale={scale}
        scrollable={needsScroll}
        viewportRef={viewportRef}
      />
    </div>
  );
}
