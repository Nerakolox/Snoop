import { formatAnchor, parseAnchor } from "../data/ranges";

function offsetDay(anchor: string, days: number) {
  const date = parseAnchor(anchor);
  date.setDate(date.getDate() + days);
  return formatAnchor(date);
}

const christmas = "2026-12-25";
// 香港天文台《2027 年公曆與農曆日期對照表》。用当季初一推算除夕，兼容腊月廿九过年。
const lunarNewYear = "2027-02-06";

// 以本机日历为准，首尾两天均包含在内。跨年插画和贴纸属于 2026–2027 这一季。
export const holidayDates = {
  snow: [offsetDay(christmas, -1), offsetDay(christmas, 1)],
  year: ["2027-01-01", "2027-01-02"],
  home: [offsetDay(lunarNewYear, -1), offsetDay(lunarNewYear, 6)],
} as const;

export type Holiday = keyof typeof holidayDates;
export const holidays = Object.keys(holidayDates) as Holiday[];
export const holidayCodes = { snow: "Space", year: "Enter", home: "Home" } as const;
export const previewDates = {
  snow: christmas,
  year: holidayDates.year[0],
  home: holidayDates.home[0],
};

export function holidayForDate(today: string): Holiday | null {
  return holidays.find((holiday) => {
    const [start, end] = holidayDates[holiday];
    return start <= today && today <= end;
  }) ?? null;
}
