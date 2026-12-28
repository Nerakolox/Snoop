use super::config::*;
use super::query::{Error, Result, STALE};
use serde_json::{json, Value};

pub const OVERVIEW: &str = "snoop_get_overview";
pub const USAGE: &str = "snoop_get_app_usage";
pub const SESSIONS: &str = "snoop_get_timeline";
pub const INPUTS: &str = "snoop_get_input_summary";
pub const HEAT: &str = "snoop_get_key_heatmap";
pub const LIST: &str = "snoop_list_reports";
pub const REPORT: &str = "snoop_get_report";
pub const SITES: &str = "snoop_get_website_usage";
pub const PERIOD_KEY_FORMATS: &str =
    "daily: YYYY-MM-DD, weekly: YYYY-Www (ISO week), monthly: YYYY-MM, annual: YYYY. Weekly, monthly, and annual keys also accept their period start as YYYY-MM-DD.";
pub const PERIOD_TYPE_ERROR: Error =
    Error::invalid("period_type must be one of daily, weekly, monthly, or annual.");
pub const TIMEZONE_ERROR: Error = Error::invalid("timezone must be a valid IANA time zone.");
pub const ECHOED_FILTERS: &[&str] = &[
    "top_n",
    "group_by",
    "app_ids",
    "categories",
    "min_duration_sec",
    "granularity",
    "key_codes",
    "domains",
    "limit",
    "period_type",
    "period_key",
    "include_narrative",
];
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
        concat!(
            "Read a saved report by period key. ",
            "daily: YYYY-MM-DD, weekly: YYYY-Www (ISO week), monthly: YYYY-MM, annual: YYYY. ",
            "Weekly, monthly, and annual keys also accept their period start as YYYY-MM-DD. ",
            "Narrative requires separate permission."
        ),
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
    let timezone =
        json!({"type":"string","description":"IANA time zone, defaults to the local zone"});
    if name == REPORT {
        return json!({
            "type":"object","additionalProperties":false,
            "properties":{
                "period_type":period,"period_key":{"type":"string","description":PERIOD_KEY_FORMATS},
                "cursor":{"type":"string"},"include_narrative":{"type":"boolean","default":false},
                "timezone":timezone
            },
            "required":["period_type","period_key"]
        });
    }
    let mut p = json!({
        "from_date":{"type":"string","format":"date"},"to_date_exclusive":{"type":"string","format":"date"},
        "start_ms":{"type":"integer"},"end_ms":{"type":"integer"},"timezone":timezone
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
            p["group_by"] = json!({"type":"string","enum":["app","day","day_app"],"default":"app"})
        }
        SESSIONS => {
            p["min_duration_sec"] =
                json!({"type":"integer","minimum":0,"maximum":604800,"default":10})
        }
        INPUTS => {
            p["granularity"] =
                json!({"type":"string","enum":["summary","hour","day"],"default":"summary"})
        }
        HEAT => {
            p["key_codes"] = filters;
            p["group_by"] = json!({"type":"string","enum":["key","hour","app"],"default":"key"})
        }
        LIST => p["period_type"] = period,
        SITES => {
            p["domains"] = filters;
            p["group_by"] =
                json!({"type":"string","enum":["domain","day","day_domain"],"default":"domain"})
        }
        _ => {}
    }
    json!({"type":"object","additionalProperties":false,"properties":p,"oneOf":[{"required":["start_ms","end_ms"]},{"required":["from_date","to_date_exclusive"]}]})
}

// Validate and apply the same bounds, enumerations and defaults advertised by tools/list.
pub fn effective_args(name: &str, args: &Value) -> Result<Value> {
    let schema = schema(name);
    let props = schema["properties"].as_object().unwrap();
    let mut obj = args
        .as_object()
        .cloned()
        .ok_or(Error::invalid("arguments must be an object."))?;
    for (key, value) in &obj {
        let (key, spec) = props.get_key_value(key).ok_or(Error::invalid(
            "arguments contain an unknown field. See the tool's inputSchema for accepted fields.",
        ))?;
        match spec["type"].as_str() {
            Some("integer") => {
                let min = spec["minimum"].as_i64().unwrap_or(i64::MIN);
                let max = spec["maximum"].as_i64().unwrap_or(i64::MAX);
                if value.as_i64().is_none_or(|n| !(min..=max).contains(&n)) {
                    let message = if spec.get("minimum").is_some() {
                        format!("{key} must be an integer between {min} and {max}.")
                    } else {
                        format!("{key} must be a Unix timestamp in integer milliseconds.")
                    };
                    return Err(Error::Invalid(message.into()));
                }
            }
            Some("string") => {
                if let Some(choices) = spec["enum"].as_array() {
                    if !choices.contains(value) {
                        let choices = choices.iter().filter_map(Value::as_str).collect::<Vec<_>>();
                        return Err(Error::Invalid(
                            format!("{key} must be one of {}.", choices.join(", ")).into(),
                        ));
                    }
                } else if value.as_str().is_none_or(|s| s.len() > 256) {
                    return Err(match key.as_str() {
                        "cursor" => STALE,
                        "timezone" => TIMEZONE_ERROR,
                        "period_key" => super::reports::PERIOD_KEY_ERROR,
                        _ => Error::Invalid(
                            format!("{key} must be a valid date in YYYY-MM-DD format.").into(),
                        ),
                    });
                }
            }
            Some("boolean") if !value.is_boolean() => {
                return Err(Error::Invalid(format!("{key} must be a boolean.").into()));
            }
            Some("array") => {
                let max = spec["maxItems"].as_u64().unwrap() as usize;
                let max_len = spec["items"]["maxLength"].as_u64().unwrap() as usize;
                if value.as_array().is_none_or(|items| {
                    items.len() > max
                        || items
                            .iter()
                            .any(|item| item.as_str().is_none_or(|s| s.len() > max_len))
                }) {
                    return Err(Error::Invalid(format!("{key} must be an array of at most {max} strings, each at most {max_len} bytes.").into()));
                }
            }
            _ => {}
        }
    }
    for (key, spec) in props {
        if let Some(default) = spec.get("default") {
            obj.entry(key.clone()).or_insert_with(|| default.clone());
        }
    }
    Ok(Value::Object(obj))
}
