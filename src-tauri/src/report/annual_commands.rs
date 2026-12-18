use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use chrono::NaiveDate;
use rusqlite::{Connection, OpenFlags};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use tauri::State;
use tokio::sync::Mutex;

use crate::ai::AiState;
use crate::commands::DbPath;
use crate::db::{run_blocking, with_connection};
use crate::time::now_ms;

use super::annual::{compute_annual_report, year_start, AnnualReport, MIN_ANNUAL_ACTIVE_DAYS};
use super::annual_ai;
use super::annual_narrative::{app_names_by_id, template_copy};
use super::snapshot::{self, ReportSnapshot};
use super::store::{self, ReportRow};

const ANNUAL_TYPE: &str = "year";
static SEAL_LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
pub struct AnnualView {
    pub year: i32,
    pub status: String,
    pub sealed_at_ms: i64,
    pub narrative_source: String,
    pub data: AnnualReport,
    pub copy: Value,
    pub snapshot: ReportSnapshot,
}

#[derive(Clone, Copy)]
struct AnnualPeriod {
    year: i32,
    report_date: NaiveDate,
}

impl AnnualPeriod {
    fn new(year: i32) -> Result<Self, String> {
        Ok(Self {
            year,
            report_date: year_start(year).map_err(|e| e.to_string())?,
        })
    }
}

async fn read_only<T: Send + 'static>(
    path: &Path,
    work: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = path.to_owned();
    run_blocking(move || {
        let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| e.to_string())?;
        work(&mut conn)
    })
    .await
}

#[tauri::command]
pub async fn get_annual_report(
    state: State<'_, DbPath>,
    year: i32,
) -> Result<Option<AnnualView>, String> {
    let period = AnnualPeriod::new(year)?;
    read_only(&state.0, move |conn| read_stored(conn, period)).await
}

fn decode_json<T: DeserializeOwned>(json: Option<&str>, column: &str) -> Result<T, String> {
    let json = json.ok_or_else(|| format!("封存年报缺少 {column}"))?;
    serde_json::from_str(json).map_err(|e| format!("读取封存年报的 {column} 失败：{e}"))
}

fn read_stored(conn: &Connection, period: AnnualPeriod) -> Result<Option<AnnualView>, String> {
    store::get(conn, &period.report_date.to_string(), ANNUAL_TYPE)
        .map_err(|e| e.to_string())?
        .map(|row| {
            Ok(AnnualView {
                year: period.year,
                status: row.status,
                sealed_at_ms: row.generated_at_ms,
                narrative_source: row
                    .narrative_source
                    .ok_or_else(|| "封存年报缺少 narrative_source".to_string())?,
                data: decode_json(Some(&row.data_json), "data_json")?,
                copy: decode_json(row.copy_json.as_deref(), "copy_json")?,
                snapshot: decode_json(row.snapshot_json.as_deref(), "snapshot_json")?,
            })
        })
        .transpose()
}

#[cfg(dev)]
#[tauri::command]
pub async fn dev_preview_annual_report(
    state: State<'_, DbPath>,
    year: i32,
) -> Result<AnnualView, String> {
    preview(&state.0, year, now_ms()).await
}

#[cfg(dev)]
async fn preview(path: &Path, year: i32, cutoff_ms: i64) -> Result<AnnualView, String> {
    read_only(path, move |conn| {
        let (data, _, snapshot) = compute_with_snapshot(conn, year, cutoff_ms)?;
        Ok(template_view(data, snapshot))
    })
    .await
}

fn compute_with_snapshot(
    conn: &mut Connection,
    year: i32,
    cutoff_ms: i64,
) -> Result<(AnnualReport, Value, ReportSnapshot), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    if super::missing_input(&tx, &format!("{year:04}-01-01"), &format!("{year:04}-12-31"), cutoff_ms)? {
        return Err("本年有未采集输入的时段，暂不能生成完整年度报告。可在概览和时间线查看前台时长。".into());
    }
    let data = compute_annual_report(&tx, year, cutoff_ms).map_err(|e| e.to_string())?;
    let json = serde_json::to_value(&data).map_err(|e| e.to_string())?;
    let snapshot = snapshot::build(&tx, &json).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((data, json, snapshot))
}

fn template_view(data: AnnualReport, snapshot: ReportSnapshot) -> AnnualView {
    let too_little = data.active_days < MIN_ANNUAL_ACTIVE_DAYS;
    let copy = template_copy(&data, too_little);
    AnnualView {
        year: data.year,
        status: if too_little { "too_little" } else { "ok" }.into(),
        sealed_at_ms: 0,
        narrative_source: "template".into(),
        data,
        copy,
        snapshot,
    }
}

#[tauri::command]
pub async fn seal_annual_report(
    state: State<'_, DbPath>,
    ai: State<'_, Arc<AiState>>,
    year: i32,
) -> Result<AnnualView, String> {
    if tauri::is_dev() {
        return Err("开发环境请通过预览打开年报".into());
    }
    let period = AnnualPeriod::new(year)?;
    let path = state.0.clone();
    let ai = ai.inner().clone();
    // 让封存任务持有锁直至落库，即使发起命令的窗口提前关闭。
    tauri::async_runtime::spawn(async move {
        seal(&path, period, now_ms, async |report, copy| {
            annual_ai::polish(&ai, &path, report, copy).await
        })
        .await
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn seal(
    path: &Path,
    period: AnnualPeriod,
    clock: impl FnOnce() -> i64,
    polish: impl AsyncFnOnce(&AnnualReport, &mut Value) -> bool,
) -> Result<AnnualView, String> {
    let _guard = SEAL_LOCK.lock().await;
    if let Some(view) = read_only(path, move |conn| read_stored(conn, period)).await? {
        return Ok(view);
    }
    // 只有首次确认封存才取本机时间，聚合内部会将统计窗口截在本地年末。
    let now = clock();
    let started_at = Instant::now();
    let (data, data_json, snapshot) = with_connection(path, move |mut conn| {
        compute_with_snapshot(&mut conn, period.year, now)
    })
    .await?;

    let mut view = template_view(data, snapshot);
    if view.data.active_days >= MIN_ANNUAL_ACTIVE_DAYS && polish(&view.data, &mut view.copy).await {
        view.narrative_source = "ai".into();
    }
    with_connection(path, move |conn| {
        let elapsed = i64::try_from(started_at.elapsed().as_millis()).unwrap_or(i64::MAX);
        view.sealed_at_ms = now.saturating_add(elapsed);
        write_sealed(&conn, period, view, data_json)
    })
    .await
}

fn plain_headline(mut title: &str, report: &AnnualReport) -> String {
    let mut output = String::new();
    while let Some((before, marker)) = title.split_once("{{") {
        output.push_str(before);
        let Some((marker, remaining)) = marker.split_once("}}") else {
            output.push_str("{{");
            output.push_str(marker);
            return output;
        };
        if let Some(text) = marker
            .strip_prefix("em:")
            .or_else(|| marker.strip_prefix("n:"))
        {
            output.push_str(text);
        } else if let Some(id) = marker.strip_prefix("app:") {
            if let Some(name) = app_names_by_id(report).get(id) {
                output.push_str(name);
            }
        }
        title = remaining;
    }
    output.push_str(title);
    output
}

fn write_sealed(
    conn: &Connection,
    period: AnnualPeriod,
    view: AnnualView,
    data_json: Value,
) -> Result<AnnualView, String> {
    let row = ReportRow {
        report_date: period.report_date.to_string(),
        report_type: ANNUAL_TYPE.into(),
        status: view.status.clone(),
        generated_at_ms: view.sealed_at_ms,
        active_ms: view.data.totals.active_ms,
        foreground_ms: view.data.totals.foreground_ms,
        data_json: serde_json::to_string(&data_json).map_err(|e| e.to_string())?,
        narrative: view
            .copy
            .pointer("/a09/monologue")
            .and_then(Value::as_str)
            .map(str::to_owned),
        headline: view
            .copy
            .pointer("/a09/title")
            .and_then(Value::as_str)
            .map(|title| plain_headline(title, &view.data)),
        narrative_source: Some(view.narrative_source.clone()),
        snapshot_json: Some(serde_json::to_string(&view.snapshot).map_err(|e| e.to_string())?),
        copy_json: Some(serde_json::to_string(&view.copy).map_err(|e| e.to_string())?),
    };
    store::upsert(conn, &row, false).map_err(|e| e.to_string())?;
    read_stored(conn, period)?.ok_or_else(|| "读取已封存年报失败".into())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::db::Database;
    use crate::report::annual::tests::{insert_bucket, local_ms};

    async fn unused_polish(_: &AnnualReport, _: &mut Value) -> bool {
        panic!("这个封存路径不应润色")
    }

    struct TestDb {
        directory: PathBuf,
        path: PathBuf,
    }

    impl TestDb {
        fn new() -> Self {
            static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
            let directory = std::env::temp_dir().join(format!(
                "snoop-test-annual-{}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&directory).unwrap();
            let db = Self {
                path: directory.join("snoop.db"),
                directory,
            };
            Database::new(db.path.clone())
                .unwrap()
                .init_schema()
                .unwrap();
            db
        }
    }

    impl Drop for TestDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    #[test]
    fn missing_input_blocks_only_reports_that_cover_it() {
        let db = TestDb::new();
        let mut conn = crate::db::open_connection(&db.path).unwrap();
        insert_bucket(&conn, "2026-07-01", "12:00:00", ("editor", "编辑器"), 5_000, 0);
        let cutoff = local_ms(&conn, "2026-07-01 12:00:00");
        let missing = crate::report::missing_input;
        assert!(!missing(&conn, "2026-07-01", "2026-07-01", i64::MAX).unwrap());
        conn.execute("UPDATE activity_buckets SET input_available = 0", []).unwrap();
        assert!(!missing(&conn, "2026-06-01", "2026-06-30", i64::MAX).unwrap());
        assert!(!missing(&conn, "2026-07-01", "2026-07-01", cutoff).unwrap());
        assert!(missing(&conn, "2026-07-01", "2026-07-01", cutoff + 1).unwrap());
        assert!(compute_with_snapshot(&mut conn, 2026, cutoff + 1).is_err());
    }

    #[cfg(dev)]
    #[test]
    fn preview_uses_live_data_without_touching_stored_report() {
        let db = TestDb::new();
        let period = AnnualPeriod::new(2026).unwrap();
        let conn = Connection::open(&db.path).unwrap();
        let cutoff = local_ms(&conn, "2026-12-22 00:00:00");
        for date in ["2026-07-01", "2026-12-23"] {
            insert_bucket(&conn, date, "12:00:00", ("editor", "编辑器"), 5_000, 1);
        }

        tauri::async_runtime::block_on(async {
            let first = preview(&db.path, period.year, cutoff).await.unwrap();
            assert_eq!(first.data.window.cutoff_ms, Some(cutoff));
            assert_eq!(first.data.active_days, 1);
            assert_eq!(first.status, "too_little");
            assert_eq!(first.sealed_at_ms, 0);
            assert!(read_stored(&conn, period).unwrap().is_none());

            let sealed = seal(
                &db.path,
                period,
                || local_ms(&conn, "2026-12-24 00:00:00"),
                unused_polish,
            )
            .await
            .unwrap();
            assert_eq!(sealed.data.active_days, 2);

            let reopened = preview(&db.path, period.year, cutoff).await.unwrap();
            assert_eq!(
                serde_json::to_value(first).unwrap(),
                serde_json::to_value(reopened).unwrap()
            );
            assert_eq!(
                serde_json::to_value(sealed).unwrap(),
                serde_json::to_value(read_stored(&conn, period).unwrap().unwrap()).unwrap()
            );
        });
    }

    #[test]
    fn early_seal_uses_local_cutoff_and_stays_frozen() {
        let db = TestDb::new();
        let period = AnnualPeriod::new(2026).unwrap();
        let first_open = {
            let conn = Connection::open(&db.path).unwrap();
            for day in 1..=14 {
                insert_bucket(
                    &conn,
                    &format!("2026-07-{day:02}"),
                    "12:00:00",
                    ("editor", "编辑器"),
                    5_000,
                    1,
                );
            }
            for date in ["2026-12-14", "2026-12-16"] {
                insert_bucket(&conn, date, "12:00:00", ("editor", "编辑器"), 5_000, 1);
            }
            local_ms(&conn, "2026-12-15 12:00:00")
        };
        tauri::async_runtime::block_on(async {
            let times = AtomicUsize::new(0);
            let calls = AtomicUsize::new(0);
            let clock = || {
                times.fetch_add(1, Ordering::Relaxed);
                first_open
            };
            let polish = async |_: &AnnualReport, copy: &mut Value| {
                calls.fetch_add(1, Ordering::Relaxed);
                copy["a09"]["title"] = Value::String("封存的{{em:年度称号}}".into());
                true
            };
            let (first, second) = futures_util::future::join(
                seal(&db.path, period, clock, polish),
                seal(&db.path, period, clock, polish),
            )
            .await;
            let first = first.unwrap();
            assert_eq!(first.status, "ok");
            assert_eq!(first.narrative_source, "ai");
            assert_eq!(first.data.window.cutoff_ms, Some(first_open));
            assert_eq!(first.data.active_days, 15);
            assert_eq!(times.load(Ordering::Relaxed), 1);
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            assert_eq!(
                serde_json::to_value(&first).unwrap(),
                serde_json::to_value(second.unwrap()).unwrap()
            );
            let date = period.report_date.to_string();
            {
                let conn = Connection::open(&db.path).unwrap();
                let mut row = store::get(&conn, &date, ANNUAL_TYPE).unwrap().unwrap();
                assert_eq!(row.generated_at_ms, first.sealed_at_ms);
                assert_eq!(row.headline.as_deref(), Some("封存的年度称号"));
                assert_eq!(
                    row.narrative.as_deref(),
                    first.copy.pointer("/a09/monologue").and_then(Value::as_str)
                );
                row.generated_at_ms += 42;
                row.copy_json = Some("null".into());
                assert!(!store::upsert(&conn, &row, true).unwrap());
                // 让任何意外重算都会失败。
                conn.execute("DROP TABLE activity_buckets", []).unwrap();
            }
            let unused_clock = || panic!("封存后不应重新取截止时间");
            let sealed = seal(&db.path, period, unused_clock, unused_polish)
                .await
                .unwrap();
            assert_eq!(
                serde_json::to_value(first).unwrap(),
                serde_json::to_value(sealed).unwrap()
            );
        });
    }

    #[test]
    fn too_little_seals_only_light_copy() {
        let db = TestDb::new();
        let period = AnnualPeriod::new(2026).unwrap();
        let conn = Connection::open(&db.path).unwrap();
        let view = tauri::async_runtime::block_on(seal(
            &db.path,
            period,
            || local_ms(&conn, "2026-03-01 12:00:00"),
            unused_polish,
        ))
        .unwrap();
        assert_eq!(view.status, "too_little");
        assert_eq!(view.narrative_source, "template");
        assert_eq!(view.data.active_days, 0);
        assert_eq!(view.copy.as_object().unwrap().len(), 1);
        assert!(view.copy.get("light").is_some());
        let row = store::get(&conn, &period.report_date.to_string(), ANNUAL_TYPE)
            .unwrap()
            .unwrap();
        assert!(row.headline.is_none() && row.narrative.is_none());
        assert_eq!(row.generated_at_ms, view.sealed_at_ms);
        assert_eq!(
            decode_json::<Value>(row.copy_json.as_deref(), "copy_json").unwrap(),
            view.copy
        );
    }
}
