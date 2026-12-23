/**
 * 侧栏底部常驻实时区 —— LIVE，不受任何页面的范围/App 筛选影响。
 * 只读取本地今天内最近两分钟的桶，AI 吐槽生成时才按需读取全天。
 * 唯一从全局取的是 today（当日基准），这样跨过午夜时它会自动翻到新的一天。
 */

import { tr, useLocale } from "../../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  computeIntensity,
  moodFaceOf,
  moodLabelOf,
  pickCatQuip,
  type Intensity,
} from "../../analytics";
import { useRecentActivity } from "../../data/useRecentActivity";
import { useToday } from "../../store/context";
import { ensureQuipCache, getQuip, useQuipVersion } from "../../ai/quip";
import { SnoopCatFace } from "../shared/SnoopCatFace";
import { holidayForDate } from "../../holidays/calendar";
import { holidayQuip } from "../../holidays/copy";
import { HolidayCat } from "../../holidays/HolidayHat";
import Tooltip from "../shared/Tooltip";
import LocaleText from "../shared/LocaleText";

export default function SidebarLive() {
  const today = useToday();
  const holiday = holidayForDate(today);
  const locale = useLocale();
  const recent = useRecentActivity(today);

  const { intensity, appName } = useMemo(() => {
    if (!recent?.length) {
      return { appName: "", intensity: 0 as Intensity };
    }
    const byApp = new Map<string, number>();
    for (const b of recent) {
      const key = b.app_name || b.app_bundle_id;
      byApp.set(key, (byApp.get(key) || 0) + (b.duration_ms || 0));
    }
    const dominant = [...byApp.entries()].sort((a, b) => b[1] - a[1])[0];
    return { appName: dominant[0], intensity: computeIntensity(recent) };
  }, [recent]);

  // 每 30 分钟批量生成一批 AI 吐槽（内部按 TTL + inflight 去重，多数调用 no-op）。
  // 无感降级：AI 不可用 / 关闭 / tier 不足时 getQuip 返回 null，回落到模板。
  useEffect(() => {
    if (recent) void ensureQuipCache(today, recent.length > 0);
  }, [recent, today]);

  const quipVersion = useQuipVersion();
  const [quip, setQuip] = useState("");
  const [greeted, setGreeted] = useState<string>();
  const greeting = holiday && greeted !== today ? holidayQuip(holiday) : null;
  useEffect(() => {
    if (!greeting) return;
    const timer = window.setTimeout(() => setGreeted(today), 30_000);
    return () => window.clearTimeout(timer);
  }, [today, greeting]);
  const refreshQuip = useCallback((previous?: string) => {
    const next = getQuip(intensity, today);
    setQuip(next && next !== previous ? next : pickCatQuip(intensity, appName, previous));
  }, [intensity, appName, today]);

  // 取缓存会推进游标，不在渲染期间消费。首帧绘制前同步表情和文案。
  useLayoutEffect(() => refreshQuip(), [refreshQuip, quipVersion, locale]);

  return (
    <Tooltip content={tr("点击换一句")}>
      <button
        type="button"
        className="sidebar-live"
        aria-description={tr("实时状态不随筛选变化，点击换一句")}
        onClick={() => greeting ? setGreeted(today) : refreshQuip(quip)}
      >
        <span className="sidebar-live-top">
          <span className={`sidebar-live-dot sidebar-live-dot--${intensity}`} aria-hidden />
          <span className="sidebar-live-label"><LocaleText>{moodLabelOf(intensity)}</LocaleText></span>
          <svg className="sidebar-live-face" width="25" height="22" viewBox="-110 -100 220 200" aria-hidden>
            {holiday ? <HolidayCat holiday={holiday} expression={moodFaceOf(intensity)} /> : (
              <g transform="translate(2 0) rotate(-10)">
                <SnoopCatFace expression={moodFaceOf(intensity)} outlineWidth={8} />
              </g>
            )}
          </svg>
        </span>
        <span className="sidebar-live-quip"><LocaleText>{greeting || quip}</LocaleText></span>
      </button>
    </Tooltip>
  );
}
