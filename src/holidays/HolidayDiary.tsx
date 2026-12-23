import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Gift } from "lucide-react";
import { tr } from "../i18n";
import { toMs } from "../data/ranges";
import { useKeyCounts } from "../data/useKeyCounts";
import Tooltip from "../components/shared/Tooltip";
import { holidayForDate, holidays, previewDates, type Holiday } from "./calendar";
import { holidayCopy } from "./copy";
import { HolidayCat } from "./HolidayHat";

const HolidayNote = lazy(() => import("./HolidayNote"));
const STICKERS = "snoop.holidays.2026-27";

function loadStickers() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STICKERS) ?? "[]");
    return Array.isArray(saved) ? holidays.filter(id => saved.includes(id)) : [];
  } catch {
    return [];
  }
}

// 仅今日、未筛选的日记挂载。收藏只记节日标识，重温时不读取旧按键数据。
export default function HolidayDiary({ today, source, hasKeys, children }: {
  today: string;
  source: object;
  hasKeys: boolean;
  children: (stickers?: ReactNode) => ReactNode;
}) {
  const current = holidayForDate(today);
  const [selected, select] = useState(current);
  const [stickers, setStickers] = useState(loadStickers);
  const range = useMemo(() => toMs("day", today), [today]);
  const showCount = selected === "snow" && current === selected && hasKeys;
  const { counts } = useKeyCounts(source, range, null, showCount);

  function collect(holiday: Holiday) {
    const next = [...stickers, holiday];
    setStickers(next);
    try {
      localStorage.setItem(STICKERS, JSON.stringify(next));
    } catch { /* 存储不可用时仍可在当前页面重看。 */ }
  }

  if (selected) {
    const fresh = selected === current && !stickers.includes(selected);
    return (
      <Suspense fallback={children()}>
        <HolidayNote holiday={selected} today={selected === current ? today : previewDates[selected]}
          spaces={showCount ? counts.Space : undefined} onBack={() => select(null)}
          onCollect={fresh ? () => collect(selected) : undefined} />
      </Suspense>
    );
  }

  if (!current && !stickers.length) return children();
  return children(
    <span className="ov-note-stickers">
      {holidays.map(id => {
        const saved = stickers.includes(id);
        if (!saved && id !== current) return null;
        const name = holidayCopy(id, id === current ? today : previewDates[id]).date;
        const label = `${name} · ${saved ? tr("节日纪念贴纸") : tr("查看节日彩蛋")}`;
        return (
          <Tooltip key={id} content={label}>
            <button type="button" aria-label={label} onClick={() => select(id)}>
              {saved ? (
                <svg width="24" height="24" viewBox="-110 -110 220 220" aria-hidden><HolidayCat holiday={id} /></svg>
              ) : <Gift size={16} aria-hidden />}
            </button>
          </Tooltip>
        );
      })}
    </span>
  );
}
