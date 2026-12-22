export const DATABASE_NAME = "snoop-browser-extension";
export const DATABASE_VERSION = 3;

export const SEGMENTS_STORE = "segments";
export const SETTINGS_STORE = "settings";
export const RUNTIME_STORE = "runtime";
export const SYNC_META_STORE = "syncMeta";
export const OUTBOX_STORE = "outbox";
export const DESKTOP_RULES_STORE = "desktopRules";
export const ACTIVE_SESSION_KEY = "active-session";

export const SETTINGS_KEY = "settings";
export const DATA_SCHEMA_VERSION = 1;
export const MIN_SEGMENT_DURATION_MS = 1;
// Allow some jitter in the 30s alarm, but do not bridge a missed series of observations.
export const MAX_OBSERVATION_GAP_MS = 90_000;
