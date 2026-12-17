import { tr } from "../../i18n";
import { memo, useState } from "react";
import { ArrowUpRight, Keyboard, Mouse } from "lucide-react";
import { ratioToSliderPos, ratioVerdict } from "../../analytics";
import TimeBars from "../keyboard/TimeBars";
import Tooltip from "../shared/Tooltip";
import { dateText, type useRatioHistory } from "./patternData";

interface Props {
  history: ReturnType<typeof useRatioHistory>;
  appId: string | null;
  ratio: number | null;
  onOpen: () => void;
}

function RatioStrip({ history: { data, retry }, appId, ratio, onOpen }: Props) {
  const [cursor, setCursor] = useState<number | null>(null);
  const days = data?.map(({ ms, totals }) => {
    const day = totals.get(appId);
    const value = day?.keys ? day.clicks / day.keys : null;
    return { value, text: `${dateText(ms)} · ${value == null ? tr("无按键") : value.toFixed(2)}` };
  });
  return (
    <div className="ins-ratio">
      <Tooltip content={tr("点击次数 ÷ 按键次数。低于 0.08 偏键盘，高于 0.25 偏鼠标。点击查看输入详情")}>
        <button type="button" onClick={onOpen} aria-description={tr("查看输入详情")}>
          <span>{tr("键鼠比")} <ArrowUpRight size={13} /></span>
          {ratio != null ? <strong>{ratio.toFixed(2)} <small>{ratioVerdict(ratio)}</small></strong> : <strong>—</strong>}
        </button>
      </Tooltip>
      {ratio != null ? (
        <div className="ins-meter" aria-hidden>
          <Keyboard size={16} /><span><i style={{ left: `${ratioToSliderPos(ratio) * 100}%` }} /></span><Mouse size={15} />
        </div>
      ) : <span>{tr("无按键记录")}</span>}
      {data === undefined && <div className="ins-history" role="status">{tr("正在读取近 14 天…")}</div>}
      {data === null ? <button type="button" className="ins-retry" onClick={retry}>{tr("重试近 14 天趋势")}</button> : days && (
        <div className="ins-history">
          <span>{cursor == null ? tr("近 14 天") : days[cursor].text}</span>
          <TimeBars className="ins-spark" label={tr("截至今天的近 14 天键鼠比")}
            values={days.map((day) => day.value ?? 0)}
            cursor={cursor} onCursor={setCursor} describe={(i) => days[i].text} />
        </div>
      )}
    </div>
  );
}

export default memo(RatioStrip);
