use super::config::*;
use serde_json::{json, Value};

pub const OVERVIEW: &str = "snoop_get_overview";
pub const USAGE: &str = "snoop_get_app_usage";
pub const SESSIONS: &str = "snoop_get_timeline";
pub const INPUTS: &str = "snoop_get_input_summary";
pub const HEAT: &str = "snoop_get_key_heatmap";
pub const LIST: &str = "snoop_list_reports";
pub const REPORT: &str = "snoop_get_report";
pub const SITES: &str = "snoop_get_website_usage";
pub const TOOLS: [(&str, &str, &str); 8] = [
    (
        OVERVIEW,
        APPS,
        "Overview, top apps and categories. Up to 93 calendar days.",
    ),
    (
        USAGE,
        APPS,
        "Union of foreground and active intervals, and foreground visits. Up to 31 days.",
    ),
    (
        SESSIONS,
        TIMELINE,
        "Consecutive native foreground sessions, joined across gaps up to one second. Up to 7 days.",
    ),
    (
        INPUTS,
        INPUT,
        "Aggregate keyboard and mouse activity without key codes. Up to 31 days.",
    ),
    (
        HEAT,
        KEYS,
        "Key frequencies only, never keystroke order. Up to 31 days.",
    ),
    (
        LIST,
        REPORTS,
        "Stored report summaries by period start. Missing periods have no row. Up to 366 days.",
    ),
    (
        REPORT,
        REPORTS,
        "Read a saved report by period start (YYYY-MM-DD). Narrative requires separate permission.",
    ),
    (
        SITES,
        WEB,
        "Registered domains intersected with native browser foreground intervals. Up to 31 days.",
    ),
];
pub const CAPS: &str = "snoop://capabilities";
pub const METRICS: &str = "snoop://metrics";
pub const CATEGORIES: &str = "snoop://categories";
pub const RESOURCES: [(&str, &str); 3] = [
    (CAPS, "Granted scopes and data availability"),
    (METRICS, "Measurement definitions"),
    (CATEGORIES, "Application directory and category labels"),
];
pub const PROMPTS: [(&str, &str); 3] = [
    (
        "daily-review",
        "Review a day using snoop_get_overview and snoop_get_app_usage. If available, use snoop_get_timeline to explain the rhythm of the day.",
    ),
    (
        "focus-diagnosis",
        "Use snoop_get_timeline and snoop_get_overview to estimate the share of long sessions and locate frequent switching. Distinguish gaps from inactivity.",
    ),
    (
        "weekly-comparison",
        "Compare two consecutive Monday-based weeks with snoop_get_app_usage and snoop_get_overview. If available, use snoop_list_reports and snoop_get_report to contextualize changes.",
    ),
];
pub fn allowed(name: &str, s: &Scopes) -> bool {
    TOOLS
        .iter()
        .any(|&(n, scope, _)| name == n && s.contains(scope))
}
pub fn resource(uri: &str, s: &Scopes) -> bool {
    matches!(uri, CAPS | METRICS) || (uri == CATEGORIES && s.contains(APPS))
}
pub fn prompt(name: &str, s: &Scopes) -> bool {
    s.contains(APPS)
        && PROMPTS.iter().any(|&(n, _)| name == n)
        && (name != "focus-diagnosis" || s.contains(TIMELINE))
}

pub fn schema(name: &str) -> Value {
    let period = json!({"type":"string","enum":["daily","weekly","monthly","annual"]});
    if name == REPORT {
        return json!({"type":"object","additionalProperties":false,"properties":{"period_type":period,"period_key":{"type":"string"},"cursor":{"type":"string"},"include_narrative":{"type":"boolean"},"timezone":{"type":"string"}},"required":["period_type","period_key"]});
    }
    let mut p = json!({
        "from_date":{"type":"string","format":"date"},"to_date_exclusive":{"type":"string","format":"date"},
        "start_ms":{"type":"integer"},"end_ms":{"type":"integer"},"timezone":{"type":"string","description":"IANA time zone, defaults to the local zone"}
    });
    let filters = json!({"type":"array","maxItems":20,"items":{"type":"string","maxLength":253}});
    if name != OVERVIEW {
        p["cursor"] = json!({"type":"string"});
        p["limit"] = json!({"type":"integer","minimum":1,"maximum":if name==LIST{50}else{100},"default":if matches!(name,SESSIONS|HEAT){30}else{20}});
    }
    if matches!(name, USAGE | OVERVIEW) {
        p["include_imported"] = json!({"type":"boolean","default":false})
    }
    if matches!(name, USAGE | SESSIONS | INPUTS | HEAT) {
        p["app_ids"] = filters.clone()
    }
    match name {
        OVERVIEW => p["top_n"] = json!({"type":"integer","minimum":1,"maximum":20,"default":5}),
        USAGE => {
            p["categories"] = filters;
            p["group_by"] = json!({"type":"string","enum":["app","day","day_app"]})
        }
        SESSIONS => {
            p["min_duration_sec"] =
                json!({"type":"integer","minimum":0,"maximum":604800,"default":10})
        }
        INPUTS => p["granularity"] = json!({"type":"string","enum":["summary","hour","day"]}),
        HEAT => {
            p["key_codes"] = filters;
            p["group_by"] = json!({"type":"string","enum":["key","hour","app"]})
        }
        LIST => p["period_type"] = period,
        SITES => {
            p["domains"] = filters;
            p["group_by"] = json!({"type":"string","enum":["domain","day","day_domain"]})
        }
        _ => {}
    }
    json!({"type":"object","additionalProperties":false,"properties":p,"oneOf":[{"required":["start_ms","end_ms"]},{"required":["from_date","to_date_exclusive"]}]})
}

// Check the same bounds and enumerations advertised by tools/list before opening a DB.
pub fn validate(name: &str, args: &Value) -> bool {
    let schema = schema(name);
    let Some(obj) = args.as_object() else {
        return false;
    };
    obj.iter().all(|(k, v)| {
        let spec = &schema["properties"][k];
        match spec["type"].as_str() {
            Some("integer") => v.as_i64().is_some_and(|x| {
                x >= spec["minimum"].as_i64().unwrap_or(i64::MIN)
                    && x <= spec["maximum"].as_i64().unwrap_or(i64::MAX)
            }),
            Some("string") => {
                v.as_str().is_some_and(|x| x.len() <= 256)
                    && spec["enum"].as_array().is_none_or(|a| a.contains(v))
            }
            Some("boolean") => v.is_boolean(),
            Some("array") => v.as_array().is_some_and(|a| {
                a.len() <= 20 && a.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 253))
            }),
            _ => false,
        }
    })
}
