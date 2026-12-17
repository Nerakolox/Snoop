// 推荐色直接展示，自定义色相与 HEX 共用编辑器的冲突确认逻辑。
import { tr } from "../../i18n";
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  categoryColor,
  defaultSeed,
  displayHue,
  forbiddenArcs,
  hexToOklch,
  hueToHex,
  isHueAllowed,
  pickRecommendedHues,
  type Arc,
} from "../../categories/color";

const RECOMMENDED_COUNT = 8;

/** 把一段（可能跨 0 度的）禁区弧拆成 [0,360) 内的若干段，供滑条上画禁区。 */
function bandsInRange(arc: Arc): { start: number; end: number }[] {
  let s = arc.start % 360;
  if (s < 0) s += 360;
  const width = arc.end - arc.start;
  const e = s + width;
  if (e <= 360) return [{ start: s, end: e }];
  return [
    { start: s, end: 360 },
    { start: 0, end: e - 360 },
  ];
}

export default function CategoryColorPicker({
  id,
  hue,
  customColor,
  existingHues,
  pending,
  onApplyHue,
  onPickHex,
}: {
  id?: string;
  hue: number;
  customColor: string | null;
  /** 其它分类的色相（含已归档），推荐色避开它们。 */
  existingHues: number[];
  pending: boolean;
  /** 选中允许弧内的色相：直接存 hue（推荐色点选 / 滑条落入允许区）。 */
  onApplyHue: (hue: number) => void;
  /** 走 HEX/禁区判定（复用 CategoryEditor 的 handlePick）。 */
  onPickHex: (hex: string) => void;
}) {
  const [customOpen, setCustomOpen] = useState(false);
  const [sliderHue, setSliderHue] = useState(() => displayHue(id, hue, customColor));
  const [hex, setHex] = useState(() => customColor ?? hueToHex(hue, id));

  // 选中后保留色块顺序，避免鼠标下方突然换色。
  const [recommended] = useState(() => {
    const seed = defaultSeed(id);
    const first = seed !== undefined ? [seed] : [];
    if (!customColor && !first.includes(hue)) first.push(hue);
    const used = [...existingHues, ...first.map(h => displayHue(id, h))];
    const options = pickRecommendedHues(used, RECOMMENDED_COUNT);
    // 保留内置默认色和当前色，补足八个可选色块。
    return [...new Set([...first, ...options])].slice(0, RECOMMENDED_COUNT);
  });
  const forbiddenBands = useMemo(() => forbiddenArcs().flatMap(bandsInRange), []);

  // 外部 hue/customColor 变化（点推荐色、重置为默认色）时，让滑条与 HEX 跟上。
  useEffect(() => {
    if (pending) return;
    setSliderHue(displayHue(id, hue, customColor));
    setHex(customColor ?? hueToHex(hue, id));
  }, [id, hue, customColor, pending]);

  function onSlider(v: number) {
    setSliderHue(v);
    if (isHueAllowed(v)) onApplyHue(v);
    else onPickHex(hueToHex(v));
  }

  function commitHex() {
    const v = hex.trim();
    if (v === (customColor ?? hueToHex(hue, id))) return;
    if (!v || !hexToOklch(v)) {
      // 空或非法输入：回退到当前实际色，别让框里留着一个解释不了的字符串。
      setHex(customColor ?? hueToHex(hue, id));
      return;
    }
    onPickHex(v.startsWith("#") ? v : "#" + v);
  }

  return (
    <div className="cat-color-picker">
      <div className="cat-color-swatches">
        {recommended.map(h => (
          <button key={h} type="button" className="cat-color-rec" aria-pressed={!customColor && h === hue}
            style={{ background: categoryColor(h, null, id) }}
            aria-label={defaultSeed(id) === h ? tr("默认色") : tr("色相 {0}°", h.toFixed(1))}
            onClick={() => onApplyHue(h)}>
            {!customColor && h === hue && <Check size={15} />}
          </button>
        ))}
        <button className="cat-color-custom-head" aria-pressed={!!customColor || !recommended.includes(hue)} aria-expanded={customOpen}
          onClick={() => setCustomOpen(v => !v)}>
          {(customColor || !recommended.includes(hue)) && <i className="cab-dot" style={{ background: categoryColor(hue, customColor, id) }} />}
          {tr("自定义")}<ChevronDown size={14} /></button>
      </div>
      {customOpen && (
        <div className="cat-color-custom">
          <div className="cat-color-hue-label">
            {tr("色相")} <b>{sliderHue.toFixed(1)}°</b>
          </div>
          <div className="cat-color-slider">
            <div className="cat-color-slider-track">
              {forbiddenBands.map((b, i) => (
                <span
                  key={i}
                  className="cat-color-slider-forbidden"
                  style={{
                    left: `${(b.start / 360) * 100}%`,
                    width: `${((b.end - b.start) / 360) * 100}%`,
                  }}
                />
              ))}
            </div>
            <input
              type="range" aria-label={tr("色相")}
              className="cat-color-slider-range"
              min={0}
              max={360}
              step={1}
              value={sliderHue}
              onInput={(e) => onSlider(Number(e.currentTarget.value))}
            />
          </div>
          <div className="cat-color-hex">
            <span className="cat-color-hex-label">HEX</span>
            <input
              className="cat-color-hex-input" aria-label="HEX"
              value={hex}
              placeholder="#RRGGBB"
              spellCheck={false}
              onChange={(e) => setHex(e.target.value)}
              onBlur={commitHex}
              onKeyDown={(e) => e.key === "Enter" && commitHex()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
