use super::{
    catalog::{PERIOD_TYPE_ERROR, REPORT},
    config::*,
    protocol::Handler,
    query::*,
};
use chrono::{Datelike, Days, Months, NaiveDate, Weekday};
use rusqlite::Connection;
use serde_json::{json, Value};

const UNSAFE: Error =
    Error::invalid("This saved report cannot be safely disclosed under current permissions.");
pub const PERIOD_KEY_ERROR: Error = Error::invalid(concat!(
    "period_key must identify a valid period for period_type. Use daily: YYYY-MM-DD, ",
    "weekly: YYYY-Www (ISO week), monthly: YYYY-MM, annual: YYYY, or a valid period start date."
));
pub(super) const COMPARISON_FIELDS: &[&str] = &[
    "active_ms",
    "foreground_ms",
    "avg_active_ms",
    "avg_daily_active_ms",
    "avg_weekly_active_ms",
    "active_delta_pct",
    "daily_delta_pct",
    "weeks_counted",
];
pub(super) const TREND_FIELDS: &[&str] = &[
    "hour",
    "month",
    "active_ms",
    "foreground_ms",
    "active_days",
    "days_with_data",
    "avg_daily_active_ms",
];
pub(super) const TOP_APP_FIELDS: &[&str] = &["active_ms", "foreground_ms", "share_pct"];
fn kind(a: &Value) -> Result<&'static str> {
    match a["period_type"].as_str() {
        Some("daily") => Ok("day"),
        Some("weekly") => Ok("week"),
        Some("monthly") => Ok("month"),
        Some("annual") => Ok("year"),
        _ => Err(PERIOD_TYPE_ERROR),
    }
}
pub fn period(a: &Value) -> Result<(NaiveDate, NaiveDate)> {
    let k = kind(a)?;
    let key = a["period_key"].as_str().ok_or(PERIOD_KEY_ERROR)?;
    let d = match (k, key.len()) {
        ("year", 4) => format!("{key}-01-01").parse().ok(),
        ("month", 7) => format!("{key}-01").parse().ok(),
        ("week", 8) => NaiveDate::parse_from_str(&format!("{key}-1"), "%G-W%V-%u").ok(),
        _ => date(&a["period_key"]),
    }
    .ok_or(PERIOD_KEY_ERROR)?;
    let end = match k {
        "day" => d.succ_opt(),
        "week" if d.weekday() == Weekday::Mon => d.checked_add_days(Days::new(7)),
        "month" if d.day() == 1 => d.checked_add_months(Months::new(1)),
        "year" if d.ordinal() == 1 => d.checked_add_months(Months::new(12)),
        _ => None,
    }
    .ok_or(PERIOD_KEY_ERROR)?;
    Ok((d, end))
}

fn hidden(v: &Value, rules: &[String]) -> bool {
    match v {
        Value::Object(o) => o.values().any(|x| hidden(x, rules)),
        Value::Array(a) => a.iter().any(|x| hidden(x, rules)),
        Value::String(s) => crate::settings::is_ignored(rules, s, s),
        _ => false,
    }
}
fn numeric(data: &Value, keys: &[&str]) -> Value {
    let mut fields = json!({});
    for &k in keys {
        if data[k].is_number() {
            fields[k] = data[k].clone()
        }
    }
    fields
}
fn details(out: &mut Value, data: &Value, kind: &str, h: &Handler) {
    let (trend, comparison) = match kind {
        "day" => ("hourly", "vs_7d"),
        "week" => ("days", "baseline"),
        "month" => ("weeks", "prev_month"),
        _ => ("months", "totals"),
    };
    out["comparison"] = numeric(&data[comparison], COMPARISON_FIELDS);
    if let Some(values) = data[trend].as_array() {
        out["trend"] = values
            .iter()
            .take(31)
            .map(|x| {
                let mut v = numeric(x, TREND_FIELDS);
                for k in ["date", "week_start"] {
                    if let Some(d) = date(&x[k]) {
                        v[k] = d.to_string().into()
                    }
                }
                v
            })
            .collect::<Vec<_>>()
            .into()
    }
    if h.scopes.contains(APPS) {
        if let Some(apps) = data["top_apps"].as_array() {
            out["top_apps"] = apps
                .iter()
                .take(20)
                .filter_map(|x| {
                    let mut v = numeric(x, TOP_APP_FIELDS);
                    v["app_id"] =
                        id(&crate::app_identity::canonical_id(x["bundle_id"].as_str()?)).into();
                    v["name"] = label(x["name"].as_str()?).into();
                    Some(v)
                })
                .collect::<Vec<_>>()
                .into();
        }
    }
}

pub fn query(h: &Handler, c: &Connection, name: &str, a: &Value, r: Range) -> Result<Output> {
    let single = name == REPORT;
    let narrative = a["include_narrative"] == true;
    if narrative && !h.scopes.contains(NARRATIVE) {
        return Err(UNSAFE);
    }
    let filter = if single || a.get("period_type").is_some() {
        Some(kind(a)?)
    } else {
        None
    };
    let mut out = Output::default();
    let mut stmt = c.prepare(
        "SELECT report_date, report_type, status, generated_at_ms, active_ms, foreground_ms,
        data_json,snapshot_json,CASE WHEN ?4 THEN narrative END
        FROM daily_reports WHERE report_date>=?1 AND report_date<=?2 AND (?3 IS NULL OR report_type=?3)
        ORDER BY report_date DESC,report_type",
    )?;
    let mut rows = stmt.query(rusqlite::params![
        r.day(r.start).to_string(),
        r.day(r.end - 1).to_string(),
        filter,
        narrative
    ])?;
    while let Some(row) = rows.next()? {
        let d = row
            .get::<_, String>(0)?
            .parse::<NaiveDate>()
            .map_err(|_| UNSAFE)?;
        let t = midnight(r.tz, d).ok_or(UNSAFE)?;
        if t < r.start || t >= r.end {
            continue;
        }
        let k: String = row.get(1)?;
        let ty = match k.as_str() {
            "day" => "daily",
            "week" => "weekly",
            "month" => "monthly",
            "year" => "annual",
            _ => continue,
        };
        let status: String = row.get(2)?;
        if !matches!(status.as_str(), "ok" | "too_little") {
            continue;
        }
        let generated: i64 = row.get(3)?;
        let data: Value = serde_json::from_str(&row.get::<_, String>(6)?).map_err(|_| UNSAFE)?;
        let snap: Option<Value> = row
            .get::<_, Option<String>>(7)?
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|_| UNSAFE)?;
        let mut item = json!({"period_type":ty,"period_key":d.to_string(),"status":status,"generated_at_ms":generated});
        let (_, end) = period(&item)?;
        // A top-app list can omit a hidden contributor. Check the underlying period too.
        let mut forbidden =
            hidden(&data, &h.ignored) || snap.as_ref().is_some_and(|v| hidden(v, &h.ignored));
        if !forbidden && !h.ignored.is_empty() {
            // A caller-selected zone must never move a contributor outside a saved report.
            // Include its comparison baseline when the response contains comparison fields.
            let start_day = match k.as_str() {
                "day" if single => d.checked_sub_days(Days::new(7)),
                "week" if single => d.checked_sub_days(Days::new(28)),
                "month" if single => d.checked_sub_months(Months::new(1)),
                _ => Some(d),
            }
            .ok_or(UNSAFE)?
            .to_string();
            let last_day = end.pred_opt().ok_or(UNSAFE)?.to_string();
            let (lo, hi) = crate::report::common::local_day_bounds(&start_day, &last_day, 0)?;
            let mut apps = c.prepare_cached(&format!(
                "SELECT DISTINCT app_bundle_id, app_name FROM activity_buckets
                 WHERE bucket_start >= ?1 AND bucket_start < ?2 AND {} BETWEEN ?3 AND ?4",
                crate::report::common::LOCAL_DAY
            ))?;
            let mut input = apps.query(rusqlite::params![lo, hi, start_day, last_day])?;
            while let Some(app) = input.next()? {
                if crate::settings::is_ignored(
                    &h.ignored,
                    &app.get::<_, String>(0)?,
                    &app.get::<_, String>(1)?,
                ) {
                    forbidden = true;
                    break;
                }
            }
        }
        if forbidden {
            if single {
                return Err(UNSAFE);
            }
            continue;
        }
        item["active_ms"] = row.get::<_, i64>(4)?.into();
        item["foreground_ms"] = row.get::<_, i64>(5)?.into();
        out.observe(generated);
        if single {
            details(&mut item, &data, &k, h);
            if narrative {
                let text: Option<String> = row.get(8)?;
                if let Some(s) = text.as_deref() {
                    // Free text cannot be trimmed reliably. Refuse unsafe combinations.
                    if s.contains(['\\', '/'])
                        || s.contains("snoop_mc_")
                        || h.ignored.iter().any(|x| !x.is_empty() && s.contains(x))
                        || (!h.scopes.contains(APPS)
                            && (data.get("top_apps").is_some()
                                || snap.as_ref().is_some_and(|v| v.get("apps").is_some())))
                        || (!h.scopes.contains(WEB)
                            && s.split(|ch: char| {
                                !ch.is_ascii_alphanumeric() && !matches!(ch, '.' | '-')
                            })
                            .any(|word| {
                                crate::browser_sync::normalize_ignored_domain(
                                    word.trim_matches('.'),
                                )
                                .is_some()
                            }))
                        || (!h.scopes.contains(INPUT)
                            && ["keyboard", "mouse", "key_total"]
                                .iter()
                                .any(|key| data.get(key).is_some()))
                        || (!h.scopes.contains(KEYS) && data.get("keyboard").is_some())
                        || (k == "year" && (!h.scopes.contains(INPUT) || !h.scopes.contains(KEYS)))
                    {
                        return Err(UNSAFE);
                    }
                    let side = h.service.dir.join("browser.db");
                    if side.try_exists().map_err(|_| Error::Database)?
                        && crate::browser_sync::ignored_domains_in(&reader(h, &side)?)?
                            .iter()
                            .any(|x| s.to_lowercase().contains(x.trim_start_matches("*.")))
                    {
                        return Err(UNSAFE);
                    }
                }
                item["narrative"] = json!(text)
            }
            out.data = item;
            return Ok(out);
        }
        out.rows.push(item)
    }
    if single {
        out.data =
            json!({"status":"missing","period_type":a["period_type"],"period_key":a["period_key"]})
    }
    Ok(out)
}
