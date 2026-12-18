/**
 * 键盘渲染器组件
 * 根据项目自有配列（src/assets/layout/ansi-104.json，见 keyboardLayout.ts）渲染键盘热力图。
 * 每个键：code（身份，用于匹配统计）、几何（x/y/w/h）、印字（lower 基准大字 / upper Shift 小字）。
 *
 * 尺寸模型：1U = KEY_UNIT 固定像素，整体缩放交给外层 transform: scale。
 * - .kle-viewport：横向滚动容器（宽配列缩到下限后可滚动）
 * - .kle-scaler：承担缩放后的实际占位（显式写缩放后宽高，margin:0 auto 居中；
 *   子元素 .kle-keyboard 不参与居中，从内容盒左上角起算缩放）
 * - .kle-keyboard：原始尺寸绘制，transform: scale 缩放
 */

import { tr } from "../i18n";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
  type RefObject,
} from "react";
import { inputKeyLabel, type LayoutKey } from "../keyboardLayout";
import { PawPrint } from "lucide-react";
import { bucketWithThresholds, computePercentileThresholds, intensityVar } from "../analytics";
import { KEY_UNIT, KEY_GAP, SCALER_PAD_X, SCALER_PAD_Y } from "../layouts/metrics";
import {
  lookupTiers,
  fitLabel,
  fitSubLabel,
  usableLabelWidth,
  type FittedLabel,
} from "../layouts/labels";
import KeyCountTooltip, { type KeyCountAnchor } from "./keyboard/KeyCountTooltip";
import { useKeySelection } from "./keyboard/KeySelectionContext";
import { listenForKeys } from "./keyboard/inputFeedback";

type UpdateTooltip = (anchor: KeyCountAnchor | null) => void;

// 沿方向找最近的键，跨行时优先投影落在键帽上的候选，兼容长空格、双高回车及自定义配列。
function neighbor(keys: LayoutKey[], index: number, direction: string) {
  const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
  const sign = direction === "ArrowLeft" || direction === "ArrowUp" ? -1 : 1;
  const from = keys[index];
  const x = from.x + from.w / 2, y = from.y + from.h / 2;
  let best = index, distance = Infinity;
  keys.forEach((k, i) => {
    if (!k.code || i === index) return;
    const dx = k.x + k.w / 2 - x, dy = k.y + k.h / 2 - y;
    const ahead = sign * (horizontal ? dx : dy);
    const across = Math.abs(horizontal ? dy : dx);
    const halfSize = (horizontal ? k.w : k.h) / 2;
    if (ahead < halfSize) return;
    const score = ahead - halfSize + across * .1 + Math.max(0, across - (horizontal ? k.h : k.w) / 2) * 4;
    if (score < distance) { best = i; distance = score; }
  });
  return best;
}

function HoverTooltip({ updater }: { updater: Ref<UpdateTooltip> }) {
  // 坐标只更新浮层，键盘几何和标签无需随指针重算。
  const [anchor, setAnchor] = useState<KeyCountAnchor | null>(null);
  const frame = useRef<number | null>(null);
  const pending = useRef<KeyCountAnchor | null>(null);
  const cancelUpdate = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    pending.current = null;
  }, []);

  useEffect(() => cancelUpdate, [cancelUpdate]);
  useImperativeHandle(updater, () => (next) => {
    if (next === null) {
      cancelUpdate();
      setAnchor(null);
      return;
    }
    pending.current = next;
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setAnchor(pending.current);
      pending.current = null;
    });
  }, [cancelUpdate]);

  return anchor ? <KeyCountTooltip anchor={anchor} /> : null;
}

type KLEKeyboardProps = {
  keys: LayoutKey[];
  keyCounts: Record<string, number>;
  allCounts: number[];
  /** 配列总 U 宽（由 LAYOUT_MAX_X 一次算出） */
  maxX: number;
  /** 配列总 U 高（由 LAYOUT_MAX_Y 一次算出） */
  maxY: number;
  /** 缩放系数（由容器宽度换算，默认 1 = 原始尺寸） */
  scale?: number;
  /** 是否允许横向滚动（仅在缩到 MIN_SCALE 仍放不下时由上层置 true） */
  scrollable?: boolean;
  /** 外层用于 ResizeObserver 观测的 .kle-viewport 引用 */
  viewportRef?: RefObject<HTMLDivElement | null>;
};

export default function KLEKeyboard({
  keys,
  keyCounts,
  allCounts,
  maxX,
  maxY,
  scale = 1,
  scrollable = false,
  viewportRef,
}: KLEKeyboardProps) {
  // 单键下钻的交互状态经 Context 传入，见 KeySelectionContext.tsx 顶部注释
  const { onKeyClick, selectedIndex, previewIndex, onPreview, testKeys, live } = useKeySelection();
  const board = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = board.current;
    if (!live || !root) return;
    // 只动匹配的键帽，不为每次击键重新排版整张键盘。
    return listenForKeys(root, keys, (code, down) => {
      for (const cap of root.querySelectorAll(`[data-code="${CSS.escape(code)}"]`)) {
        cap.toggleAttribute("data-down", down);
      }
    });
  }, [keys, live]);
  const thresholds = useMemo(() => computePercentileThresholds(allCounts), [allCounts]);
  const updateTooltip = useRef<UpdateTooltip>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const tabStop = focusIndex ?? selectedIndex ?? keys.findIndex((k) => k.code);
  useEffect(() => { updateTooltip.current?.(null); }, [keyCounts, keys]);

  const layoutWidth = maxX * KEY_UNIT;
  const layoutHeight = maxY * KEY_UNIT;

  return (
    <>
    <div
      ref={viewportRef}
      className={`kle-viewport${scrollable ? " kle-viewport--scrollable" : ""}`}
    >
      <div
        className="kle-scaler"
        style={{
          // 用浮点写入尺寸，不做 Math.round：升/降舍入（最多 ±0.5px）会让内容盒
          // 与 transform 后的视觉宽不等，制造亚像素溢出或偏移。浮点保证盒子内容区
          // 严格等于 layout 尺寸 * scale，与 .kle-keyboard 变换后的视觉宽一致。
          // box-sizing 全局为 border-box：显式 width/height 含 padding，故各 +2*SCALER_PAD，
          // 使内容区（承载缩放后键盘）恰为 layout 尺寸 * scale。
          width: layoutWidth * scale + SCALER_PAD_X * 2,
          height: layoutHeight * scale + SCALER_PAD_Y * 2,
          // 四周留白容纳键 hover 时向外扩散的 box-shadow，避免被 .kle-viewport 裁切
          paddingLeft: SCALER_PAD_X,
          paddingRight: SCALER_PAD_X,
          paddingTop: SCALER_PAD_Y,
          paddingBottom: SCALER_PAD_Y,
          margin: "0 auto",
        }}
      >
        <div
          ref={board}
          className="kle-keyboard"
          role={onKeyClick ? "group" : undefined}
          aria-label={onKeyClick ? tr("键盘热力图，用方向键移动，回车选择") : undefined}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setFocusIndex(null);
          }}
          style={{
            width: layoutWidth,
            height: layoutHeight,
            position: "relative",
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {keys.map((key, index) => {
            // upper 非空 → 双行（上排小字 upper / 下排大字 lower）；否则单行只显示 lower。
            const hasDualLabel = key.upper !== "";

            const testState = testKeys && key.code
              ? testKeys.pressed.has(key.code) ? "pressed" : testKeys.tested.has(key.code) ? "tested" : "idle"
              : undefined;
            // 自定义配列的键没有 code（legend→code 映射不在本次范围内），按 0 次/无数据处理
            const count = key.code ? (keyCounts[key.code] ?? 0) : 0;
            const level = bucketWithThresholds(count, thresholds);

            // 计算键位的像素位置和尺寸（扣除间隙）
            const left = key.x * KEY_UNIT;
            const top = key.y * KEY_UNIT;
            const width = key.w * KEY_UNIT - KEY_GAP;
            const height = key.h * KEY_UNIT - KEY_GAP;

            const usable = usableLabelWidth(key.w);
            // 命名键取三级表，裸标签退化为单档（full=abbr=原文）
            const tiersFor = (raw: string) =>
              lookupTiers(raw) ?? { full: raw, abbr: raw };

            // 双行的主标签是 lower（下排基准字符，大字），副标签是 upper（上排 Shift，小字）
            let primaryFit: FittedLabel | null = null;
            let secondaryFit: FittedLabel | null = null;
            if (hasDualLabel) {
              primaryFit = fitLabel(tiersFor(key.lower), usable);
              secondaryFit = fitSubLabel(tiersFor(key.upper), usable);
            } else {
              primaryFit = fitLabel(tiersFor(key.lower), usable);
            }
            const clickable = !!onKeyClick && !!key.code;
            const Cap = clickable ? "button" : "div";
            const readableLabel = clickable ? inputKeyLabel(key.code!) : key.lower;

            const keyStyle: CSSProperties = {
              ...onKeyClick && { "--heat-delay": `${Math.round(key.x / maxX * 135)}ms` },
              position: "absolute",
              left: `${left}px`,
              top: `${top}px`,
              width: `${width}px`,
              height: `${height}px`,
              backgroundColor: testKeys ? undefined : intensityVar(level),
              color: onKeyClick || testKeys ? undefined : level >= 3 ? "#fff" : "var(--color-text-2)",
              alignItems: hasDualLabel ? "flex-end" : "center",
              justifyContent: hasDualLabel ? "flex-start" : "center",
              fontWeight: 600,
              letterSpacing: "0.01em",
              cursor: clickable ? "pointer" : "default",
              padding: hasDualLabel ? "4px 6px" : "0",
            };

            const hoverable = clickable || count > 0;
            const setTip = (e: React.MouseEvent) =>
              updateTooltip.current?.({ label: readableLabel, count, x: e.clientX, y: e.clientY });

            return (
              <Cap
                key={index}
                type={clickable ? "button" : undefined}
                data-code={key.code}
                data-test-state={testState}
                data-level={level}
                data-preview={previewIndex === index}
                className={`kle-key${selectedIndex === index ? " kle-key--selected" : ""}`}
                style={keyStyle}
                aria-label={testKeys ? key.code : tr("{0}, {1} 次", readableLabel, count)}
                aria-pressed={clickable ? selectedIndex === index : undefined}
                tabIndex={clickable ? (index === tabStop ? 0 : -1) : undefined}
                onClick={clickable ? () => onKeyClick!(key) : undefined}
                onKeyDown={clickable ? (e) => {
                  if (e.key === "Escape") updateTooltip.current?.(null);
                  if (!e.key.startsWith("Arrow")) return;
                  e.preventDefault();
                  const next = neighbor(keys, index, e.key);
                  (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
                } : undefined}
                onFocus={clickable ? (e) => {
                  setFocusIndex(index);
                  if (e.currentTarget.matches(":focus-visible")) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    updateTooltip.current?.({ label: readableLabel, count, x: rect.right, y: rect.top });
                    onPreview?.(key.code!);
                  }
                } : undefined}
                onBlur={clickable ? () => { updateTooltip.current?.(null); onPreview?.(null); } : undefined}
                onMouseEnter={hoverable ? (e) => { setTip(e); onPreview?.(key.code ?? null); } : undefined}
                onMouseMove={hoverable ? setTip : undefined}
                onMouseLeave={hoverable ? () => { updateTooltip.current?.(null); onPreview?.(null); } : undefined}
              >
                {(clickable || testKeys) && key.code === "Space" && !key.lower && !hasDualLabel ? (
                  <PawPrint size={18} fill="currentColor" strokeWidth={1.5} aria-hidden />
                ) : hasDualLabel ? (
                  <span className="kle-key-dual">
                    <span
                      className={`kle-key-sub${secondaryFit!.truncated ? " kle-key-label--truncated" : ""}`}
                      style={{ fontSize: secondaryFit!.fontSize }}
                    >
                      {secondaryFit!.text}
                    </span>
                    <span
                      className={`kle-key-main${primaryFit!.truncated ? " kle-key-label--truncated" : ""}`}
                      style={{ fontSize: primaryFit!.fontSize }}
                    >
                      {primaryFit!.text}
                    </span>
                  </span>
                ) : (
                  <span
                    className={`kle-key-label${primaryFit!.truncated ? " kle-key-label--truncated" : ""}`}
                    style={{ fontSize: primaryFit!.fontSize }}
                  >
                    {primaryFit!.text}
                  </span>
                )}
              </Cap>
            );
          })}
        </div>
      </div>
    </div>
    <HoverTooltip updater={updateTooltip} />
    </>
  );
}
