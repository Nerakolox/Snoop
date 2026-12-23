import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  esbuild: { jsx: "automatic" },
});

try {
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.document = { documentElement: { dataset: {} }, querySelector: () => null };
  globalThis.window = Object.assign(new EventTarget(), { innerHeight: 800, matchMedia: () => ({ matches: false }) });
  const { holidayForDate, holidays, previewDates, holidayCodes } = await server.ssrLoadModule("/src/holidays/calendar.ts");
  const { holidayCopy } = await server.ssrLoadModule("/src/holidays/copy.ts");
  const { listenForHolidayKey } = await server.ssrLoadModule("/src/holidays/shortcut.ts");
  const { default: HolidayNote } = await server.ssrLoadModule("/src/holidays/HolidayNote.tsx");
  const { locales, setLanguage, tr } = await server.ssrLoadModule("/src/i18n/index.ts");
  const { formatAnchor, parseAnchor } = await server.ssrLoadModule("/src/data/ranges.ts");
  for (const [date, expected] of [
    ["2026-12-23", null], ["2026-12-24", "snow"], ["2026-12-25", "snow"], ["2026-12-26", "snow"], ["2026-12-27", null],
    ["2026-12-31", null], ["2027-01-01", "year"], ["2027-01-02", "year"], ["2027-01-03", null],
    ["2027-02-04", null], ["2027-02-05", "home"], ["2027-02-06", "home"], ["2027-02-11", "home"],
    ["2027-02-12", "home"], ["2027-02-13", null], ["2028-01-01", null],
  ]) {
    const local = parseAnchor(date);
    assert.equal(holidayForDate(formatAnchor(local)), expected, date + " 00:00");
    local.setHours(23, 59, 59, 999);
    assert.equal(holidayForDate(formatAnchor(local)), expected, date + " 23:59:59.999");
  }
  assert.equal(previewDates.snow, "2026-12-25");
  assert.equal(previewDates.year, "2027-01-01");

  for (const locale of locales) {
    setLanguage(locale);
    const snow = spaces => holidayCopy("snow", "2026-12-25", spaces).before;
    assert.deepEqual(snow(0), snow());
    assert.doesNotMatch(snow().join(""), /\d/);
    assert.ok(snow(1678)[0].includes((1678).toLocaleString(locale)));
    for (const [date, label] of [
      ["2026-12-24", "平安夜"], ["2026-12-25", "圣诞节"], ["2026-12-26", "圣诞余温"],
      ["2027-01-01", "元旦"], ["2027-01-02", "新年"],
      ["2027-02-05", "除夕夜"], ["2027-02-06", "春节"], ["2027-02-12", "春节"],
    ]) assert.equal(holidayCopy(holidayForDate(date), date).date, tr(label));
    const cards = holidays.map(holiday => {
      const today = previewDates[holiday];
      assert.equal(holidayForDate(today), holiday);
      assert.ok(holidayCopy(holiday, today).action.includes(holidayCodes[holiday]));
      return createElement(HolidayNote, { key: holiday, holiday, today });
    });
    const markup = renderToStaticMarkup(cards);
    for (const code of ["Space", "Enter", "Home"]) {
      assert.ok(markup.includes(`>${code}</text>`));
      assert.ok(markup.includes(`aria-keyshortcuts="${code}"`));
    }
    // 三张卡同屏时，光晕和剪裁路径必须各自引用自己的定义。
    const ids = Array.from(markup.matchAll(/ id="([^"]+)"/g), m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const [, id] of markup.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.includes(id));
  }
  // 三张预览卡同时挂载，直接在窗口按键，不预先点击或聚焦。
  globalThis.Element = class {};
  const hits = [];
  const remove = holidays.map(holiday => listenForHolidayKey(holiday, {
    closest: () => null,
    getBoundingClientRect: () => ({ top: 100, bottom: 300, height: 200 }),
    click: () => hits.push(holiday),
  }));
  function press(code, options = {}) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { code, ...options });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  assert.ok(press("Space"));
  assert.ok(press("Space", { repeat: true }));
  assert.ok(press("Enter"));
  assert.ok(press("Home"));
  assert.ok(press("NumpadEnter", { key: "Enter" }));
  for (const flag of ["ctrlKey", "metaKey", "altKey", "shiftKey", "isComposing"]) {
    assert.equal(press("Enter", { [flag]: true }), false);
  }
  document.querySelector = () => ({ role: "dialog" });
  assert.equal(press("Home"), false);
  document.querySelector = () => null;
  remove.forEach(stop => stop());
  assert.equal(press("Space"), false);
  assert.deepEqual(hits, ["snow", "year", "home", "year"]);
  console.log("Holiday dates, localized copy, fallback counts, SVG references and keyboard shortcuts passed.");
} finally {
  await server.close();
}
