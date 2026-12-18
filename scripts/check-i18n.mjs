import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "vite";

// 译文可以重排参数，也可以复用同一参数选择单复数。
function parameters(text) {
  const matches = text.matchAll(/\{(\d+)(?:\|[^{}|]*\|[^{}|]*)?\}/g);
  return new Set(Array.from(matches, match => match[1]));
}

async function loadMessages(language) {
  const directory = new URL(`../src/i18n/${language}/`, import.meta.url);
  const messages = new Map();
  for (const file of await readdir(directory)) {
    if (!file.endsWith(".json")) continue;
    const translations = JSON.parse(await readFile(new URL(file, directory), "utf8"));
    for (const [source, text] of Object.entries(translations)) {
      const location = `${language}/${file}: ${source}`;
      assert(!messages.has(source), `Duplicate translation in ${location}`);
      assert(text.trim(), `Empty translation in ${location}`);
      assert.deepEqual(parameters(text), parameters(source), `Mismatched parameters in ${location}`);
      messages.set(source, text);
    }
  }
  return messages;
}
const messages = await loadMessages("en");

// 直接加载应用的 TS 模块，使用独立的内存偏好设置。
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.document = { documentElement: {} };
  globalThis.window = new EventTarget();
  Object.defineProperty(globalThis, "navigator", { value: { language: "zh-TW" } });

  const i18n = await server.ssrLoadModule("/src/i18n/index.ts");
  const { formatDuration, anchorLabel } = await server.ssrLoadModule("/src/utils/format.ts");
  const { displayCategory } = await server.ssrLoadModule("/src/categories/localize.ts");
  const { localizedAnnualCopy } = await server.ssrLoadModule("/src/i18n/annualCopy.ts");
  const { formatLargeNumber } = await server.ssrLoadModule("/src/annual/format.ts");
  const { narrativeLines, timeSamples } = await server.ssrLoadModule("/src/report/sheet/copy.ts");
  const { getLocale, setLanguage, tr, calendarWeek, compactCount } = i18n;
  const preset = { id: "development", name: "开发", description: "IDE、终端、版本控制、数据库" };
  assert.equal(getLocale(), "zh-CN");
  assert.deepEqual(calendarWeek(), [..."一二三四五六日"]);
  assert.equal(formatDuration(3660000), "1 小时 1 分钟");
  assert.equal(compactCount(12345), "1.2万");
  assert.equal(tr("{0} 个应用", 2), "2 个应用");

  setLanguage("en-US");
  assert.equal(storage.get("language"), "en-US");
  assert.equal(document.documentElement.lang, "en-US");
  for (const [source, text] of messages) assert.equal(tr(source), text);
  assert.deepEqual(calendarWeek(), ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  assert.equal(formatDuration(3660000), "1 h 1 min");
  assert.equal(compactCount(12345), "12.3K");
  assert.equal(anchorLabel("day", "2025-12-31", "2026-01-01"), "Yesterday");
  assert.equal(tr("{0}年{1}月{2}日", 2025, 3, 5), "3/5/2025");
  assert.equal(tr("{0} 个应用", 1), "1 app");
  assert.equal(tr("{0} 个应用", 0), "0 apps");
  assert.equal(tr("{0} 个应用", 2), "2 apps");
  assert.equal(tr("对比{0}", "{0}"), "Compare with {0}");
  assert.equal(displayCategory(preset).name, "Development");
  assert.equal(displayCategory({ ...preset, name: "编程" }).name, "编程");
  assert.equal(displayCategory({ ...preset, description: "工作" }).description, "工作");
  const custom = { ...preset, id: "custom" };
  assert.deepEqual(displayCategory(custom), custom);
  const report = { narrative_source: "template", narrative: "离线模板" };
  assert.deepEqual(narrativeLines(report), []);
  assert.deepEqual(narrativeLines({ ...report, narrative_source: "ai" }), ["离线模板"]);
  const days = Array.from({ length: 7 }, (_, dow) => ({ dow, date: `2025-01-${6 + dow}`, active_ms: 60000 }));
  assert.deepEqual(timeSamples({ report_type: "week", data: { days } }).map(day => day.tick), calendarWeek());
  const shortYear = { year: 2026, status: "too_little", data: { recorded_days: 1 } };
  const light = localizedAnnualCopy(shortYear);
  assert.match(light.light.body, /1 day\b/);

  window.dispatchEvent(new Event("languagechange"));
  assert.equal(getLocale(), "en-US");
  setLanguage("system");
  assert.equal(getLocale(), "zh-CN");
  assert.equal(displayCategory(preset).name, "开发");
  assert.deepEqual(narrativeLines(report), ["离线模板"]);
  for (const [locale, week, duration, date, category, count, title] of [
    ["ja-JP", "月火水木金土日", "1時間1分", "3月5日", "開発", "1.2万", "2026年のしおり"],
    ["ko-KR", "월화수목금토일", "1시간 1분", "3월 5일", "개발", "1.2만", "2026년의 책갈피"],
  ]) {
    const language = locale.slice(0, 2);
    const translated = await loadMessages(language);
    assert.deepEqual(new Set(translated.keys()), new Set(messages.keys()), locale);
    assert.equal(i18n.resolveLocale("system", language), locale);
    navigator.language = locale.toUpperCase().replace("-", "_");
    window.dispatchEvent(new Event("languagechange"));
    assert.equal(getLocale(), locale);
    setLanguage(locale);
    assert.equal(storage.get("language"), locale);
    navigator.language = "zh-CN";
    window.dispatchEvent(new Event("languagechange"));
    assert.equal(document.documentElement.lang, locale);
    for (const [source, text] of translated) assert.equal(tr(source), text, source);
    assert.deepEqual(calendarWeek(), [...week]);
    assert.equal(formatDuration(3660000), duration);
    assert.equal(anchorLabel("day", "2026-03-05", "2026-03-10"), date);
    assert.equal(displayCategory(preset).name, category);
    assert.equal(displayCategory({ ...preset, name: "编程" }).name, "编程");
    assert.deepEqual(displayCategory(custom), custom);
    assert.equal(formatLargeNumber(12345), count);
    assert.equal(compactCount(12345), count);
    assert.equal(localizedAnnualCopy(shortYear).light.title, title);
    assert.deepEqual(narrativeLines(report), []);
    assert.deepEqual(narrativeLines({ ...report, narrative_source: "ai" }), ["离线模板"]);
    assert.equal(tr("对比{0}", "{1}"), translated.get("对比{0}").replace("{0}", "{1}"));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "language" }));
    assert.equal(getLocale(), locale);
    setLanguage("system");
    assert.equal(getLocale(), "zh-CN");
  }
  navigator.language = "fr-FR";
  window.dispatchEvent(new Event("languagechange"));
  assert.equal(getLocale(), "en-US");
  storage.set("language", "zh-CN");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "language" }));
  assert.equal(getLocale(), "zh-CN");
  console.log(`Checked ${messages.size} messages in en/ja/ko, locale switching, formatting and category names.`);
} finally {
  await server.close();
}
