use super::{catalog::*, protocol::Handler, query::*};
use crate::{
    app_classify::{store::Resolver, ID_UNCATEGORIZED},
    range_summary::IntervalUnion,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

pub fn app(resolver: &Resolver, bundle: &str, name: &str) -> Value {
    let category = resolver
        .resolve(bundle, name, bundle)
        .map(|v| label(&v.category))
        .unwrap_or_else(|| ID_UNCATEGORIZED.into());
    json!({"app_id":id(bundle),"name":label(name),"category":category})
}
#[derive(Default)]
struct Stats {
    fg: IntervalUnion,
    active: IntervalUnion,
    covered: IntervalUnion,
    visits: u64,
}
struct Bucket {
    start: i64,
    duration: i64,
    active: bool,
    available: bool,
    entry: bool,
}
impl Stats {
    fn add(&mut self, b: &Bucket) {
        self.fg.push(b.start, b.duration);
        if b.active {
            self.active.push(b.start, b.duration)
        }
        if b.available {
            self.covered.push(b.start, b.duration)
        }
        self.visits += u64::from(b.entry);
    }
    fn coverage(&self) -> Option<f64> {
        let fg = self.fg.finish();
        (fg > 0).then(|| self.covered.finish() as f64 / fg as f64)
    }
    fn write(&self, mut obj: Value) -> Value {
        obj["foreground_ms"] = self.fg.finish().into();
        obj["active_ms"] = self.active.finish().into();
        obj["foreground_visits"] = self.visits.into();
        obj["input_coverage"] = json!(self.coverage());
        obj
    }
}
struct Session {
    app: Value,
    start: i64,
    end: i64,
    foreground: i64,
}
#[derive(Default)]
struct Timeline {
    current: Option<Session>,
    previous: Option<(String, i64)>,
    rows: Vec<Value>,
}
impl Timeline {
    fn push(&mut self, app: &Value, b: &Bucket, a: &Value) {
        let end = b.start + b.duration;
        if let Some(cur) = self.current.as_mut() {
            if app["app_id"] == cur.app["app_id"] && b.start - cur.end <= 1000 {
                cur.end = cur.end.max(end);
                cur.foreground += b.duration;
                return;
            }
        }
        self.finish(a);
        self.current = Some(Session {
            app: app.clone(),
            start: b.start,
            end,
            foreground: b.duration,
        });
    }
    fn finish(&mut self, a: &Value) {
        let Some(session) = self.current.take() else {
            return;
        };
        let mut row = session.app;
        let id = row["app_id"].as_str().unwrap().to_owned();
        let prev = self.previous.take();
        if session.foreground < a["min_duration_sec"].as_i64().unwrap_or(10) * 1000
            || !matches(a, "app_ids", &id)
        {
            return;
        }
        let from = prev
            .filter(|(_, end)| (0..=1000).contains(&(session.start - end)))
            .map(|(id, _)| id);
        row["linked"] = from.is_some().into();
        row["from_app_id"] = json!(from);
        row["start_ms"] = session.start.into();
        row["end_ms"] = session.end.into();
        row["foreground_ms"] = session.foreground.into();
        self.rows.push(row);
        self.previous = Some((id, session.end));
    }
}
const COUNTERS: [&str; 11] = [
    "key_total",
    "mouse_left",
    "mouse_right",
    "mouse_middle",
    "mouse_back",
    "mouse_forward",
    "mouse_extra",
    "mouse_move_dist",
    "scroll_dist",
    "long_press_count",
    "long_press_duration_ms",
];

pub fn query(h: &Handler, c: &Connection, name: &str, a: &Value, r: Range) -> Result<Output> {
    let imported = a["include_imported"] == true;
    let group = a["group_by"]
        .as_str()
        .unwrap_or(if name == HEAT { "key" } else { "app" });
    let grain = a["granularity"].as_str().unwrap_or("summary");
    let resolver = Resolver::load(c)?;
    let mut identities = HashMap::new();
    let mut apps = BTreeMap::<(String, String), (Value, Stats)>::new();
    let mut categories = BTreeMap::<String, Stats>::new();
    let mut inputs = BTreeMap::<String, ([i64; 11], Stats)>::new();
    let mut keys = BTreeMap::<(String, String), (Value, i64)>::new();
    let mut timeline = Timeline::default();
    let mut out = Output::default();
    let mut total = Stats::default();
    let mut previous = None;
    let mut previous_day = None;
    let (columns, join) = match name {
        HEAT => (
            ", k.key_code, k.count",
            " LEFT JOIN key_details k ON k.bucket_id=b.id",
        ),
        INPUTS => (
            ", key_total, mouse_left, mouse_right, mouse_middle, mouse_back, mouse_forward,
             mouse_extra, mouse_move_dist, scroll_dist, long_press_count, long_press_duration_ms",
            "",
        ),
        _ => ("", ""),
    };
    // Only static column lists and the application's shared predicate enter this SQL.
    let mut stmt = c.prepare(&format!(
        "SELECT bucket_start, duration_ms, stable_app_id(app_bundle_id), app_name,
        source,input_available,{} {columns} FROM activity_buckets b {join}
        WHERE bucket_start>=?1 AND bucket_start<?2 AND duration_ms>0 AND (source='snoop' OR (?3 AND source='tai'))
        ORDER BY bucket_start, b.id",
        crate::db::ACTIVE_PREDICATE
    ))?;
    let mut rows = stmt.query(rusqlite::params![r.start, r.end, imported])?;
    while let Some(row) = rows.next()? {
        let (start, duration, bundle, display) = (
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        );
        if duration > 172800000 {
            return Err(Error::Database);
        }
        let identity =
            identities
                .entry((bundle, display))
                .or_insert_with_key(|(bundle, display)| {
                    (!crate::settings::is_ignored(&h.ignored, bundle, display))
                        .then(|| app(&resolver, bundle, display))
                });
        let Some(identity) = identity else {
            previous = None;
            timeline.finish(a);
            timeline.previous = None;
            continue;
        };
        let app_id = identity["app_id"].as_str().unwrap();
        let category = identity["category"].as_str().unwrap();
        let native = row.get_ref(4)?.as_str().ok() == Some("snoop");
        let day = (group == "day" || group == "day_app").then(|| r.day(start));
        let entry = native && (previous.as_deref() != Some(app_id) || day != previous_day);
        if native {
            previous_day = day;
        }
        if native && entry {
            previous = Some(app_id.to_owned())
        }
        let b = Bucket {
            start,
            duration,
            available: row.get(5)?,
            active: row.get(6)?,
            entry,
        };
        if name == SESSIONS {
            timeline.push(identity, &b, a);
            continue;
        }
        if !matches(a, "app_ids", app_id) || !matches(a, "categories", category) {
            continue;
        }
        out.observe(start + duration);
        total.add(&b);
        match name {
            USAGE | OVERVIEW => {
                let day = day.map(|v| v.to_string()).unwrap_or_default();
                let id = if group == "day" {
                    String::new()
                } else {
                    app_id.to_string()
                };
                let (_, stats) = apps.entry((day, id)).or_insert_with_key(|(day, _)| {
                    let mut value = if group == "day" {
                        json!({})
                    } else {
                        identity.clone()
                    };
                    if !day.is_empty() {
                        value["day"] = day.clone().into()
                    }
                    (value, Stats::default())
                });
                stats.add(&b);
                if name == OVERVIEW {
                    categories.entry(category.to_owned()).or_default().add(&b)
                }
            }
            INPUTS => {
                let slot = match grain {
                    "hour" => r.hour(start),
                    "day" => r.day(start).to_string(),
                    _ => String::new(),
                };
                let (counts, stats) = inputs.entry(slot).or_default();
                stats.add(&b);
                for (i, v) in counts.iter_mut().enumerate() {
                    *v = v.saturating_add(row.get(7 + i)?)
                }
            }
            HEAT => {
                let Some(code) = row.get::<_, Option<String>>(7)? else {
                    continue;
                };
                if !matches(a, "key_codes", &code)
                    || code.len() > 64
                    || !code
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    || code.contains("snoop_mc_")
                {
                    continue;
                }
                let attr = match group {
                    "hour" => r.hour(start),
                    "app" => app_id.to_owned(),
                    _ => String::new(),
                };
                let (v, n) = keys.entry((code, attr)).or_insert_with_key(|(code, attr)| {
                    let mut obj = if group == "app" {
                        identity.clone()
                    } else {
                        json!({})
                    };
                    obj["key_code"] = code.clone().into();
                    if group == "hour" {
                        obj["hour"] = attr.clone().into()
                    }
                    (obj, 0)
                });
                *n = n.saturating_add(row.get(8)?);
                v["count"] = (*n).into();
            }
            _ => return Err(BAD),
        }
    }
    out.coverage = total.coverage();
    match name {
        SESSIONS => {
            timeline.finish(a);
            out.rows = timeline.rows;
            out.as_of = out.rows.iter().filter_map(|v| v["end_ms"].as_i64()).max();
        }
        INPUTS => {
            if grain == "summary" {
                inputs.entry(String::new()).or_default();
            }
            for (k, (counts, stats)) in inputs {
                let mut row = json!({"input_coverage":stats.coverage()});
                if !k.is_empty() {
                    row[grain] = k.into()
                }
                for (counter, n) in COUNTERS.iter().zip(counts) {
                    row[*counter] = n.into()
                }
                out.rows.push(row)
            }
        }
        HEAT => {
            out.rows = keys.into_values().map(|v| v.0).collect();
            out.rows
                .sort_by_key(|v| std::cmp::Reverse(v["count"].as_i64()));
        }
        USAGE | OVERVIEW => {
            let mut ranked = apps
                .into_values()
                .map(|(v, stats)| stats.write(v))
                .collect::<Vec<_>>();
            let rank = |v: &Value| std::cmp::Reverse(v["foreground_ms"].as_i64());
            if group != "day" {
                ranked.sort_by_key(rank)
            }
            if name == USAGE {
                out.rows = ranked
            } else {
                let n = a["top_n"].as_u64().unwrap_or(5) as usize;
                let mut cats = categories
                    .into_iter()
                    .map(|(k, s)| s.write(json!({"category":k})))
                    .collect::<Vec<_>>();
                cats.sort_by_key(rank);
                ranked.truncate(n);
                cats.truncate(n);
                let fg = total.fg.finish();
                out.data = total.write(json!({"top_apps":ranked,"top_categories":cats,
                    "active_share":(fg>0).then(||total.active.finish() as f64/fg as f64),
                    "input_gap":out.coverage.is_some_and(|v|v<1.)}));
            }
        }
        _ => return Err(BAD),
    }
    Ok(out)
}
