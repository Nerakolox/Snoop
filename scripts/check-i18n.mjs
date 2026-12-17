import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "vite";

// 译文可以重排参数，也可以复用同一参数选择单复数。
function parameters(text) {
  const matches = text.matchAll(/\{(\d+)(?:\|[^{}|]*\|[^{}|]*)?\}/g);
  return new Set(Array.from(matches, match => match[1]));
}

const directory = new URL("../src/i18n/en/", import.meta.url);
const messages = new Map();
for (const file of await readdir(directory)) {
  if (!file.endsWith(".json")) continue;
  const translations = JSON.parse(await readFile(new URL(file, directory), "utf8"));
  for (const [source, text] of Object.entries(translations)) {
    assert(!messages.has(source), `Duplicate translation in ${file}: ${source}`);
    assert(text.trim(), `Empty translation in ${file}: ${source}`);
    assert.deepEqual(parameters(text), parameters(source), `Mismatched parameters in ${file}: ${source}`);
    messages.set(source, text);
  }
}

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
  const { englishAnnualCopy } = await server.ssrLoadModule("/src/i18n/en/annualCopy.ts");
  const { narrativeLines, nightMarks } = await server.ssrLoadModule("/src/report/sheet/copy.ts");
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
  const rhythm = Array.from({ length: 7 }, () => ({ active_ms: 60000, end_min: 1350 }));
  assert.deepEqual(nightMarks({ data: { rhythm } }).map(day => day.dow), calendarWeek());
  const light = englishAnnualCopy({ year: 2026, status: "too_little", data: { recorded_days: 1 } });
  assert.match(light.light.body, /1 day\b/);

  window.dispatchEvent(new Event("languagechange"));
  assert.equal(getLocale(), "en-US");
  setLanguage("system");
  assert.equal(getLocale(), "zh-CN");
  assert.equal(displayCategory(preset).name, "开发");
  assert.deepEqual(narrativeLines(report), ["离线模板"]);
  navigator.language = "fr-FR";
  window.dispatchEvent(new Event("languagechange"));
  assert.equal(getLocale(), "en-US");
  storage.set("language", "zh-CN");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "language" }));
  assert.equal(getLocale(), "zh-CN");
  console.log(`Checked ${messages.size} translations, locale switching, formatting and category names.`);
} finally {
  await server.close();
}
