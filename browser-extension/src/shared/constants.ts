export const DATABASE_NAME = "snoop-browser-extension";
export const DATABASE_VERSION = 2;

export const SEGMENTS_STORE = "segments";
export const SETTINGS_STORE = "settings";
export const RUNTIME_STORE = "runtime";
export const ACTIVE_SESSION_KEY = "active-session";

export const SETTINGS_KEY = "settings";
export const DATA_SCHEMA_VERSION = 1;
export const MIN_SEGMENT_DURATION_MS = 1;
// Allow some jitter in the 30s alarm, but do not bridge a missed series of observations.
export const MAX_OBSERVATION_GAP_MS = 90_000;
