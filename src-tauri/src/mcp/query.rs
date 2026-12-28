use super::{catalog::*, config::*, protocol::Handler, reports};
use chrono::{NaiveDate, Offset, TimeZone, Timelike};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    path::Path,
    time::{Duration, Instant},
};

#[derive(Debug)]
pub enum Error {
    Invalid(Cow<'static, str>),
    Database,
}
impl Error {
    pub const fn invalid(message: &'static str) -> Self {
        Self::Invalid(Cow::Borrowed(message))
    }
}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Database
    }
}
pub type Result<T> = std::result::Result<T, Error>;
pub const STALE: Error =
    Error::invalid("Cursor is invalid or expired, or filters changed. Restart the query.");
pub const BUDGET: usize = 31 * 1024;

#[derive(Clone, Copy)]
pub struct Range {
    pub start: i64,
    pub end: i64,
    pub tz: Tz,
}
impl Range {
    pub fn new(name: &str, a: &Value) -> Result<Self> {
        let tz = match a["timezone"].as_str() {
            Some(z) => z.parse::<Tz>().map_err(|_| TIMEZONE_ERROR)?,
            None => local_zone(),
        };
        let (start, end) = if name == REPORT {
            let (d, e) = reports::period(a)?;
            (
                midnight(tz, d).ok_or(reports::PERIOD_KEY_ERROR)?,
                midnight(tz, e).ok_or(reports::PERIOD_KEY_ERROR)?,
            )
        } else {
            match (
                a.get("from_date"),
                a.get("to_date_exclusive"),
                a.get("start_ms"),
                a.get("end_ms"),
            ) {
                (Some(s), Some(e), None, None) => (
                    date(s).and_then(|d| midnight(tz, d)).ok_or_else(|| Error::invalid(
                        "from_date must be a valid YYYY-MM-DD date in timezone.",
                    ))?,
                    date(e).and_then(|d| midnight(tz, d)).ok_or_else(|| Error::invalid(
                        "to_date_exclusive must be a valid YYYY-MM-DD date in timezone.",
                    ))?,
                ),
                (None, None, Some(s), Some(e)) => (
                    s.as_i64().ok_or(Error::invalid("start_ms must be a Unix timestamp in integer milliseconds."))?,
                    e.as_i64().ok_or(Error::invalid("end_ms must be a Unix timestamp in integer milliseconds."))?,
                ),
                _ => return Err(Error::invalid(
                    "date_range requires exactly one complete pair: from_date and to_date_exclusive (YYYY-MM-DD), or start_ms and end_ms (Unix milliseconds).",
                )),
            }
        };
        let field = if name == REPORT {
            "period_key"
        } else {
            "date_range"
        };
        if start < -62135510400000 || end > 253402214400000 {
            return Err(Error::Invalid(format!(
                "{field} boundaries must be within -62135510400000 to 253402214400000 Unix milliseconds."
            ).into()));
        }
        if start >= end {
            return Err(Error::Invalid(
                format!("{field} start must be before its exclusive end.").into(),
            ));
        }
        let r = Self { start, end, tz };
        let days = match name {
            OVERVIEW => 93,
            SESSIONS => 7,
            LIST | REPORT => 366,
            _ => 31,
        };
        if (r.day(end - 1) - r.day(start)).num_days() >= days {
            return Err(Error::Invalid(
                format!("{field} may span at most {days} calendar days in the selected timezone.")
                    .into(),
            ));
        }
        Ok(r)
    }
    pub fn day(&self, ms: i64) -> NaiveDate {
        self.tz.timestamp_millis_opt(ms).unwrap().date_naive()
    }
    pub fn offset(&self, ms: i64) -> i32 {
        self.tz
            .timestamp_millis_opt(ms)
            .unwrap()
            .offset()
            .fix()
            .local_minus_utc()
            / 60
    }
    pub fn hour(&self, ms: i64) -> String {
        let t = self.tz.timestamp_millis_opt(ms).unwrap();
        format!("{}T{:02}:00{}", t.date_naive(), t.hour(), t.format("%:z"))
    }
}
pub fn date(v: &Value) -> Option<NaiveDate> {
    let s = v.as_str()?;
    if s.len() != 10 {
        return None;
    }
    s.parse().ok()
}
pub fn midnight(tz: Tz, d: NaiveDate) -> Option<i64> {
    // Some zones skip midnight or repeat it. Use the first valid instant of the day.
    for minute in 0..1440 {
        if let Some(t) = tz
            .from_local_datetime(&d.and_hms_opt(minute / 60, minute % 60, 0)?)
            .earliest()
        {
            return Some(t.timestamp_millis());
        }
    }
    None
}
fn local_zone() -> Tz {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|z| z.parse().ok())
        .unwrap_or(chrono_tz::UTC)
}

pub fn reader(h: &Handler, path: &Path) -> Result<Connection> {
    if h.stop.is_cancelled() {
        return Err(Error::Database);
    }
    let c = crate::db::open_read_only(path)?;
    c.busy_timeout(Duration::from_millis(250))?;
    c.pragma_update(None, "query_only", true)?;
    let stop = h.stop.clone();
    let deadline = Instant::now() + Duration::from_secs(11);
    c.progress_handler(
        1000,
        Some(move || stop.is_cancelled() || Instant::now() >= deadline),
    )?;
    c.execute_batch("BEGIN DEFERRED")?;
    Ok(c)
}
pub fn matches(a: &Value, k: &str, s: &str) -> bool {
    a[k].as_array()
        .is_none_or(|v| v.is_empty() || v.iter().any(|x| x == s))
}
pub fn label(s: &str) -> String {
    let base = s.rsplit(['\\', '/']).next().unwrap_or("");
    if base.is_empty()
        || base.contains("snoop_mc_")
        || base.contains(':')
        || base.chars().any(char::is_control)
    {
        return "—".into();
    }
    base.chars().take(80).collect()
}
pub fn id(s: &str) -> String {
    format!("app_{}", hex::encode(&Sha256::digest(s.as_bytes())[..16]))
}

pub fn is_key_code(s: &str) -> bool {
    s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        && !s.contains("snoop_mc_")
}

fn is_registered_domain(s: &str) -> bool {
    crate::browser_sync::normalize_ignored_domain(s).as_deref() == Some(s)
        && psl::domain_str(s) == Some(s)
}

fn applied_filters(h: &Handler, args: &Value) -> Value {
    let mut filters = json!({
        "ignored_apps_excluded":true,"ignored_domains_excluded":true,
        "imported_tai_included":args["include_imported"]==true
    });
    for &key in ECHOED_FILTERS {
        let Some(value) = args.get(key) else { continue };
        if key == "include_narrative" && !h.scopes.contains(NARRATIVE) {
            continue;
        }
        // Echo only public identifier forms. Arbitrary selectors can contain local paths or secrets.
        if let Some(items) = value.as_array() {
            let safe: Vec<_> = items
                .iter()
                .filter(|v| {
                    let s = v.as_str().unwrap();
                    match key {
                        "app_ids" => s.strip_prefix("app_").is_some_and(|id| {
                            id.len() == 32
                                && id
                                    .bytes()
                                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                        }),
                        "categories" => label(s) == s,
                        "domains" => is_registered_domain(s),
                        "key_codes" => is_key_code(s),
                        _ => false,
                    }
                })
                .collect();
            if items.is_empty() || !safe.is_empty() {
                filters[key] = json!(safe);
            }
        } else {
            filters[key] = value.clone();
        }
    }
    filters
}

// Also include a JSON text block for clients that only surface unstructured content.
pub fn encoded_size(json: &str) -> usize {
    json.len() + serde_json::to_vec(json).unwrap().len()
}

pub struct Output {
    pub data: Value,
    pub rows: Vec<Value>,
    pub as_of: Option<i64>,
    pub coverage: Option<f64>,
}
impl Default for Output {
    fn default() -> Self {
        Self {
            data: json!({}),
            rows: vec![],
            as_of: None,
            coverage: None,
        }
    }
}
impl Output {
    pub fn observe(&mut self, end: i64) {
        self.as_of = Some(self.as_of.unwrap_or(end).max(end))
    }
    fn envelope(
        mut self,
        h: &Handler,
        name: &str,
        mut args: Value,
        effective: &Value,
        r: Range,
    ) -> Result<Value> {
        let cursor = args.as_object_mut().unwrap().remove("cursor");
        let mut meta = json!({
            "schema_version":"1","timezone":r.tz.name(),"utc_offset_minutes":r.offset(r.start),
            "range_start_ms":r.start,"range_end_ms":r.end,"day_assignment":"bucket_start",
            "queried_at_ms":crate::time::now_ms(),"data_as_of_ms":self.as_of,"input_coverage":self.coverage,
            "applied_filters":applied_filters(h, effective),
            "next_cursor":null,"truncated":false
        });
        let mut hash = Sha256::new();
        hash.update(h.service.cursor_salt);
        hash.update(
            serde_json::to_vec(&(
                name,
                &args,
                r.start,
                r.end,
                r.tz.name(),
                &h.client,
                h.generation,
                &h.scopes,
                &h.ignored,
            ))
            .unwrap(),
        );
        if name == REPORT {
            if let Some(text) = self.data["narrative"].as_str() {
                // Split only the free-text field, never in the middle of a UTF-8 character.
                hash.update(self.data.to_string().as_bytes());
                let mut start = 0;
                let mut found = cursor.is_none();
                loop {
                    let mut end = (start + 8192).min(text.len());
                    while !text.is_char_boundary(end) {
                        end -= 1;
                    }
                    hash.update((end as u64).to_be_bytes());
                    let next = hex::encode(hash.clone().finalize());
                    if found {
                        if end < text.len() {
                            meta["truncated"] = true.into();
                            meta["next_cursor"] = next.into();
                        }
                        self.data["narrative"] = text[start..end].to_string().into();
                        break;
                    }
                    if end == text.len() {
                        return Err(STALE);
                    }
                    found = cursor.as_ref().and_then(Value::as_str) == Some(next.as_str());
                    start = end;
                }
            } else if cursor.is_some() {
                return Err(STALE);
            }
        }
        if !matches!(name, OVERVIEW | REPORT) {
            let limit = effective["limit"].as_u64().unwrap() as usize;
            // A rolling digest binds the position to the complete ordered prefix, including
            // ties, without encoding internal row IDs, hidden names or client data in the cursor.
            let mut after = cursor.is_none();
            let mut page = vec![];
            let mut size =
                encoded_size(&meta.to_string()) + encoded_size(&self.data.to_string()) + 320;
            for (i, row) in self.rows.into_iter().enumerate() {
                if h.stop.is_cancelled() {
                    return Err(Error::Database);
                }
                let b = row.to_string();
                let cost = encoded_size(&b) + 2;
                if after && (page.len() == limit || size + cost > BUDGET) {
                    if page.is_empty() {
                        return Err(Error::invalid("Row exceeds response budget"));
                    }
                    meta["truncated"] = true.into();
                    meta["next_cursor"] = hex::encode(hash.finalize()).into();
                    break;
                }
                hash.update((i as u64).to_be_bytes());
                hash.update(&b);
                if !after {
                    if cursor.as_ref().and_then(Value::as_str)
                        == Some(&hex::encode(hash.clone().finalize()))
                    {
                        after = true
                    }
                    continue;
                }
                size += cost;
                page.push(row)
            }
            if !after || cursor.is_some() && page.is_empty() {
                return Err(STALE);
            }
            self.data["items"] = page.into();
        }
        let result = json!({"data":self.data,"meta":meta});
        if result.to_string().len() > BUDGET {
            return Err(Error::invalid(
                "Result too large. Reduce the requested detail.",
            ));
        }
        Ok(result)
    }
}
pub fn execute(h: &Handler, name: &str, args: Value) -> Result<Value> {
    if resource(name, &h.scopes) {
        return metadata(h, name);
    }
    if !allowed(name, &h.scopes) {
        return Err(Error::invalid("Insufficient permissions for this tool."));
    }
    let effective = effective_args(name, &args)?;
    let range = Range::new(name, &effective)?;
    let conn = reader(h, &h.service.dir.join("snoop.db"))?;
    let result = match name {
        REPORT | LIST => reports::query(h, &conn, name, &effective, range)?,
        SITES => sites(h, &conn, &effective, range)?,
        _ => super::activity::query(h, &conn, name, &effective, range)?,
    };
    drop(conn);
    result.envelope(h, name, args, &effective, range)
}
fn metadata(h: &Handler, name: &str) -> Result<Value> {
    if name == METRICS {
        return Ok(json!({
            "foreground_ms":"Union of foreground intervals. Timeline sessions instead sum recorded bucket durations.",
            "active_ms":"Union of intervals with typing, clicks or scrolling. Movement alone does not count.",
            "foreground_visits":"Consecutive foreground entries, not process launches.",
            "timeline":"Adjacent native buckets of the same app merge across gaps up to 1000 ms. Gaps and filtered sessions break links.",
            "input_coverage":"Fraction of foreground time covered by input monitoring, null if unavailable. Missing input is not zero activity.",
            "freshness":"Only committed data is visible. The recorder writes asynchronously.",
            "dates":"Half-open ranges by bucket start, local calendar days by default. Site intervals are clipped to day boundaries."
        }));
    }
    let c = reader(h, &h.service.dir.join("snoop.db"))?;
    if name == CAPS {
        let mut bounds = [None, None];
        if [APPS, TIMELINE, INPUT, KEYS]
            .iter()
            .any(|s| h.scopes.contains(*s))
        {
            for (i, order) in ["ASC", "DESC"].iter().enumerate() {
                let mut stmt = c.prepare(&format!(
                    "SELECT bucket_start, app_bundle_id, app_name FROM activity_buckets
                     WHERE source='snoop' ORDER BY bucket_start {order}"
                ))?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    if !crate::settings::is_ignored(
                        &h.ignored,
                        &row.get::<_, String>(1)?,
                        &row.get::<_, String>(2)?,
                    ) {
                        bounds[i] = chrono::DateTime::from_timestamp_millis(row.get(0)?)
                            .map(|t| t.with_timezone(&local_zone()).date_naive().to_string());
                        break;
                    }
                }
            }
        }
        let browser = h.service.dir.join("browser.db");
        let enabled = h.scopes.contains(WEB)
            && browser.exists()
            && reader(h, &browser)?.query_row(
                "SELECT EXISTS(SELECT 1 FROM browser_sources)",
                [],
                |r| r.get::<_, bool>(0),
            )?;
        return Ok(
            json!({"scopes":h.scopes,"tools":TOOLS.iter().filter(|t|h.scopes.contains(t.1)).map(|t|json!({"name":t.0,"description":t.2})).collect::<Vec<_>>(),"earliest_date":bounds[0],"latest_date":bounds[1],"browser_enabled":enabled}),
        );
    }
    let resolver = crate::app_classify::store::Resolver::load(&c)?;
    let mut apps = BTreeMap::new();
    let mut stmt = c.prepare(
        "SELECT DISTINCT stable_app_id(app_bundle_id), app_name
         FROM activity_buckets WHERE source='snoop' ORDER BY 1,2",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let (bundle, name) = (row.get::<_, String>(0)?, row.get::<_, String>(1)?);
        if crate::settings::is_ignored(&h.ignored, &bundle, &name) {
            continue;
        }
        apps.insert(id(&bundle), super::activity::app(&resolver, &bundle, &name));
    }
    let categories = c
        .prepare("SELECT id,name FROM categories ORDER BY sort_order,id")?
        .query_map([], |row| {
            Ok(json!({"id":label(&row.get::<_,String>(0)?),"name":label(&row.get::<_,String>(1)?)}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"categories":categories,"apps":apps.into_values().collect::<Vec<_>>()}))
}
fn sites(h: &Handler, c: &Connection, a: &Value, r: Range) -> Result<Output> {
    let path = h.service.dir.join("browser.db");
    if !path.try_exists().map_err(|_| Error::Database)? {
        return Ok(Output::default());
    }
    let (sources, facts) = {
        let side = reader(h, &path)?;
        let ignored = crate::browser_sync::ignored_domains_in(&side)?;
        let (sources, mut facts) = crate::browser_sync::read_inputs(&side, r.start, r.end)?;
        // browser.db uses a rollback journal. Release it before parsing or fusing domains.
        drop(side);
        facts.retain(|f| {
            let d = &f.domain;
            is_registered_domain(d)
                && !ignored.iter().any(|rule| {
                    let suffix = rule.trim_start_matches("*.");
                    d == suffix || d.ends_with(&format!(".{suffix}"))
                })
        });
        (sources, facts)
    };
    let group = a["group_by"].as_str().unwrap();
    let mut out = Output::default();
    let mut totals = BTreeMap::new();
    let mut sum = 0i64;
    for seg in
        crate::browser_fusion::visible_segments(c, &facts, &sources, r.start, r.end, &h.ignored)?
    {
        if !matches(a, "domains", &seg.domain) {
            continue;
        }
        out.observe(seg.ended_at);
        let mut t = seg.started_at;
        while t < seg.ended_at {
            let day = r.day(t);
            let end = if group == "domain" {
                seg.ended_at
            } else {
                day.succ_opt()
                    .and_then(|day| midnight(r.tz, day))
                    .ok_or(Error::invalid(
                        "date_range crosses a date without a local day boundary in timezone.",
                    ))?
                    .min(seg.ended_at)
            };
            if end <= t {
                return Err(Error::Database);
            }
            let k = (
                (group != "domain").then_some(day),
                (group != "day").then(|| seg.domain.clone()),
            );
            *totals.entry(k).or_insert(0i64) += end - t;
            sum += end - t;
            t = end
        }
    }
    out.rows=totals.into_iter().map(|((d,domain),ms)|json!({"day":d.map(|x|x.to_string()),"domain":domain,"foreground_ms":ms,"share":ms as f64/sum as f64})).collect();
    out.rows
        .sort_by_key(|v| std::cmp::Reverse(v["foreground_ms"].as_i64()));
    out.data["foreground_ms"] = sum.into();
    Ok(out)
}
