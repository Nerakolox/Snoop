// 年报数据类型定义（按 fixture 实际结构）

export interface AnnualView {
  year: number;
  status: "ok" | "too_little";
  sealed_at_ms: number;
  narrative_source: "ai" | "template";
  data: AnnualData;
  copy: AnnualCopy;
  snapshot: AnnualSnapshot;
}

export interface AnnualData {
  version: number;
  year: number;
  window: WindowData;
  first_year_together: boolean;
  snoop_debut_year: boolean;
  first: FirstRecord | null;
  last_date: string | null;
  days_before_first: number;
  span_days: number;
  recorded_days: number;
  active_days: number;
  missing_days: number;
  longest_streak: StreakRecord | null;
  daily: DailyEntry[];
  totals: Totals;
  base_apps: AppYear[];
  hero_apps: AppYear[];
  top_apps: TopApp[];
  categories: CategoryShare[];
  months: MonthSeason[];
  peak_day: PeakDay | null;
  night: NightData;
  keyboard: KeyboardData;
  mouse: MouseData;
  fragments: FragmentsData;
}

export interface WindowData {
  start_date: string;
  end_date: string;
  cutoff_ms: number | null;
}

export interface FirstRecord {
  date: string;
  time: string;
  app: AppRef;
}

export interface StreakRecord {
  days: number;
  start: string;
  end: string;
}

export interface DailyEntry {
  date: string;
  active_ms: number;
  foreground_ms: number;
}

export interface Totals {
  foreground_ms: number;
  active_ms: number;
  distinct_apps: number;
}

export interface AppRef {
  name: string;
  bundle_id: string;
  category_id: string;
  category_name: string;
}

// serde(flatten)：基础字段平铺在顶层
export interface AppYear extends AppRef {
  active_ms: number;
  foreground_ms: number;
  days: number;
  keys: number;
  clicks: number;
  is_base: boolean;
}

export interface TopApp {
  name: string;
  bundle_id: string;
  active_ms: number;
  share_pct: number;
}

export interface CategoryShare {
  category: string;
  active_ms: number;
  share_pct: number;
}

export interface MonthSeason {
  month: number;
  active_ms: number;
  active_days: number;
  is_peak: boolean;
  heroes: MonthApp[];
}

export interface MonthApp extends AppRef {
  active_ms: number;
  days: number;
}

export interface PeakDay {
  date: string;
  active_ms: number;
  foreground_ms: number;
  hourly_active_ms: number[];
  top_app: PeakApp | null;
  next_day: NextDayContrast | null;
}

export interface PeakApp extends AppRef {
  active_ms: number;
}

export interface NextDayContrast {
  date: string;
  active_ms: number;
}

export interface NightData {
  hourly_active_ms: number[];
  peak_hour: number;
  quiet_hour: number;
  quiet_hour_active_ms: number;
  late_nights: number;
  late_night_active_ms: number;
  latest: LatestNight | null;
  weekend_avg_active_ms: number;
  weekday_avg_active_ms: number;
  weekend_ratio: number | null;
}

export interface LatestNight {
  date: string;
  end_time: string;
  overnight: boolean;
  app: AppRef | null;
}

export interface KeyboardData {
  dedup_since: string | null;
  key_counts: Record<string, number>;
  key_total: number;
  top_keys: KeyCount[];
  long_press_count: number;
  long_press_ms: number;
}

export interface KeyCount {
  code: string;
  count: number;
}

export interface MouseData {
  left: number;
  right: number;
  middle: number;
  back: number;
  forward: number;
  clicks_total: number;
  move_px: number;
  screens_1080p: number;
  scroll_units: number;
}

export interface FragmentsData {
  max_switch_day: MaxSwitchDay | null;
  longest_focus: LongestFocus | null;
  silent_companion: SilentCompanion | null;
  idle_day: IdleDay | null;
}

export interface MaxSwitchDay {
  date: string;
  switches: number;
}

export interface LongestFocus {
  date: string;
  start_time: string;
  duration_ms: number;
  app: AppRef | null;
}

export interface SilentCompanion extends AppRef {
  active_ms: number;
  foreground_ms: number;
  days: number;
  keys: number;
  clicks: number;
  is_base: boolean;
}

export interface IdleDay {
  date: string;
  active_ms: number;
  foreground_ms: number;
}

// 文案结构

export interface AnnualCopy {
  light?: LightCopy;
  a01?: SceneCopy01;
  a02?: SceneCopy02;
  a03?: SceneCopy03;
  a04?: SceneCopy04;
  a05?: SceneCopy05;
  a06?: SceneCopy06;
  a07?: SceneCopy07;
  a07b?: SceneCopy07b;
  a08?: SceneCopy08;
  a09?: SceneCopy09;
  a10?: SceneCopy10;
}

export interface LightCopy {
  title: string;
  body: string;
}

export interface SceneCopy01 {
  title: string;
  lead: string; // 多行，\n 分隔
  aside: string;
}

export interface SceneCopy02 {
  title: string;
  aside: string;
}

export interface SceneCopy03 {
  title: string;
  aside: string;
}

export interface SceneCopy04 {
  title: string;
  aside: string;
}

export interface SceneCopy05 {
  title: string;
  lead: string;
  aside: string;
}

export interface SceneCopy06 {
  title: string;
  aside: string;
}

export interface SceneCopy07 {
  title: string;
  aside: string;
}

export interface SceneCopy07b {
  title: string;
  aside: string;
}

export interface SceneCopy08 {
  title: string;
  aside: string;
  beats: BeatsCopy;
}

export interface BeatsCopy {
  switch: BeatCopy;
  focus: BeatCopy;
  silent?: BeatCopy;
  idle: BeatCopy;
}

export interface BeatCopy {
  headline: string;
  body: string;
}

export interface SceneCopy09 {
  title: string;
  summary: string;
  monologue: string;
  tags: string[]; // 纯文本，无标记
}

export interface SceneCopy10 {
  quote: string;
}

// 快照数据

export interface AnnualSnapshot {
  categories: unknown[];
  apps: unknown[];
}

// 解锁状态
export interface AnnualUnlockStatus {
  year: number;
  unlock_at_ms: number;
  network_now_ms: number | null;
  unlocked: boolean;
  sealed: boolean;
  offline: boolean;
}

export interface AnnualContent {
  view: AnnualView;
  icons: AnnualIcons;
}

// 图标加载结果
export interface AnnualIcons {
  [bundle_id: string]: string | null;
}
