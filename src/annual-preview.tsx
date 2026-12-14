// 年报开发预览页入口（只在 vite serve / 预览构建时存在）

import "./App.css";
import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AnnualOverlay } from "./annual/AnnualOverlay";
import type { AnnualContent, AnnualView } from "./annual/types";

const fixtures = import.meta.glob<AnnualContent>("./annual/fixtures/*.local.json", { import: "default" });
const params = new URLSearchParams(location.search);
const startOnCover = params.get("unsealed") === "1" && !params.has("scene");

function AnnualPreviewApp() {
  const [data, setData] = useState<AnnualContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [cover, setCover] = useState(startOnCover);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const load = Object.values(fixtures)[0];
    if (!load) {
      setData(makeMockData());
      return;
    }
    load()
      .then(setData)
      .catch((e) => setError(String(e)));
  }, []);

  if (error) {
    return (
      <div style={{ padding: 32, fontFamily: "monospace", color: "#D1602C" }}>
        加载 fixture 失败：{error}
      </div>
    );
  }

  if (!data) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          fontFamily: "monospace",
          color: "#9B96A0",
        }}
      >
        加载中…
      </div>
    );
  }

  if (!open) {
    return (
      <div style={{ padding: 64, textAlign: "center" }}>
        <button
          style={{
            padding: "12px 28px",
            borderRadius: 99,
            border: "none",
            background: "#2A2730",
            color: "#FAF8F5",
            fontSize: 14,
            cursor: "pointer",
          }}
          onClick={() => {
            setCover(startOnCover);
            setOpen(true);
          }}
        >
          重新打开年报
        </button>
      </div>
    );
  }

  return (
    <AnnualOverlay
      year={data.view.year}
      content={cover ? null : data}
      preview
      onClose={close}
      onSeal={async () => setCover(false)}
    />
  );
}

function makeMockData(): AnnualContent {
  const app = {
    name: "Google Chrome",
    bundle_id: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    category_id: "browsing",
    category_name: "浏览",
  };

  const view: AnnualView = {
    year: 2026,
    status: "ok",
    sealed_at_ms: 0,
    narrative_source: "template",
    data: {
      version: 1,
      year: 2026,
      window: { start_date: "2026-01-01", end_date: "2026-12-11", cutoff_ms: null },
      first_year_together: true,
      snoop_debut_year: true,
      first: { date: "2026-07-10", time: "21:08", app },
      last_date: "2026-12-11",
      days_before_first: 190,
      span_days: 155,
      recorded_days: 155,
      active_days: 155,
      missing_days: 0,
      longest_streak: { days: 155, start: "2026-07-10", end: "2026-12-11" },
      daily: [],
      totals: { foreground_ms: 0, active_ms: 0, distinct_apps: 0 },
      base_apps: [],
      hero_apps: [],
      top_apps: [],
      categories: [],
      months: [],
      peak_day: null,
      night: {
        hourly_active_ms: new Array(24).fill(0),
        peak_hour: 21,
        quiet_hour: 4,
        quiet_hour_active_ms: 0,
        late_nights: 0,
        late_night_active_ms: 0,
        latest: null,
        weekend_avg_active_ms: 0,
        weekday_avg_active_ms: 0,
        weekend_ratio: null,
      },
      keyboard: {
        dedup_since: "2026-07-10",
        key_counts: {},
        key_total: 0,
        top_keys: [],
        long_press_count: 0,
        long_press_ms: 0,
      },
      mouse: {
        left: 0,
        right: 0,
        middle: 0,
        back: 0,
        forward: 0,
        clicks_total: 0,
        move_px: 0,
        screens_1080p: 0,
        scroll_units: 0,
      },
      fragments: {
        max_switch_day: null,
        longest_focus: null,
        silent_companion: null,
        idle_day: null,
      },
    },
    copy: {},
    snapshot: { categories: [], apps: [] },
  };

  return { view, icons: {} };
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AnnualPreviewApp />
  </StrictMode>
);
