import { memo, useState } from "react";
import { ArrowLeftRight, Keyboard, MousePointer2, Route } from "lucide-react";
import { ratioVerdict } from "../../analytics";
import Tooltip from "../shared/Tooltip";
import TimeBars from "./TimeBars";
import type { InputStats } from "./inputData";

function distance(meters: number) {
  return meters >= 1000 ? [(meters / 1000).toFixed(1), "公里"] : [Math.round(meters).toLocaleString(), "米"];
}

const metrics = [
  { field: "keys", label: "总按键", icon: Keyboard, tip: "键盘按下的总次数" },
  { field: "clicks", label: "总点击", icon: MousePointer2, tip: "左键、右键和中键点击之和" },
  { field: "meters", label: "鼠标里程", icon: Route, tip: "根据指针移动像素估算" },
] as const;

function valueFor(field: typeof metrics[number]["field"], value: number) {
  return field === "meters" ? distance(value) : [value.toLocaleString(), "次"];
}

/** 光标贯穿三条趋势。只预览当前时间片，主数字和下方键盘始终属于整个范围。 */
const InputMetrics = memo(function InputMetrics({ stats, unavailable }: { stats: InputStats; unavailable: boolean }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const { slots, ratio } = stats;
  return (
    <section className="kb-metrics" aria-label="输入概要">
      {metrics.map(({ field, label, icon: Icon, tip }) => {
        const [value, unit] = valueFor(field, stats[field]);
        const describe = (i: number) => `${slots[i].label} · ${valueFor(field, slots[i][field]).join(" ")}`;
        return (
          <div className="kb-metric" key={field} data-field={field}>
            <Tooltip content={tip}>
              <span className="kb-metric-label"><Icon size={16} />{label}</span>
            </Tooltip>
            <div className="kb-number" data-long={value.length + 2 * unit.length >= 9}>
              {unavailable ? "—" : <><strong key={value}>{value}</strong><small>{unit}</small></>}
            </div>
            {!unavailable && (
              <TimeBars className="kb-spark" label={`${label}趋势`} values={slots.map((s) => s[field])}
                cursor={cursor} onCursor={setCursor} describe={describe}>
                {cursor != null && slots[cursor] && <span className="kb-spark-tip">{describe(cursor)}</span>}
              </TimeBars>
            )}
          </div>
        );
      })}
      <div className="kb-metric" data-field="ratio">
        <Tooltip content="总点击 ÷ 总按键，数值越小表示越偏向键盘">
          <span className="kb-metric-label"><ArrowLeftRight size={16} />键鼠比</span>
        </Tooltip>
        <div className="kb-number" data-long={ratio != null && ratio >= 100}>
          <strong key={ratio}>{ratio === null ? "—" : ratio.toFixed(2)}</strong>
          {ratio != null && <span className="kb-verdict">{ratioVerdict(ratio)}</span>}
        </div>
      </div>
    </section>
  );
});
export default InputMetrics;
