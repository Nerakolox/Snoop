import { tr, weekdayLabel } from "../i18n";

export function startOfDay(d: Date): Date {
  const result = new Date(d);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function startOfWeek(d: Date): Date {
  const result = new Date(d);
  result.setHours(0, 0, 0, 0);
  const dow = result.getDay();
  const offsetToMonday = dow === 0 ? 6 : dow - 1;
  result.setDate(result.getDate() - offsetToMonday);
  return result;
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatPeriodLabel(
  d: Date,
  mode: "day" | "week",
  isCurrentPeriod: boolean
): string {
  if (isCurrentPeriod) {
    return mode === "day" ? tr("今天") : tr("本周");
  }
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const date = String(d.getDate()).padStart(2, "0");
  if (mode === "day") {
    return `${year}-${month}-${date} ${weekdayLabel(d.getDay())}`;
  } else {
    const weekStart = startOfWeek(d);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    const endMonth = String(weekEnd.getMonth() + 1).padStart(2, "0");
    const endDate = String(weekEnd.getDate()).padStart(2, "0");
    return `${month}-${date} ~ ${endMonth}-${endDate}`;
  }
}
