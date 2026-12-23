//! 报告命令（Task 4）—— 暴露给前端的 Tauri 命令。
//!
//! 与顶层 `commands.rs` / `ai::commands.rs` 一致：命令按需打开自己的 SQLite 连接
//! （短生命周期），命名 snake_case，前端 `invoke` 同名调用。

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::ai::AiState;
use crate::commands::DbPath;
use crate::db::with_connection;
use crate::report::narrative::{self, GeneratedCopy};
use crate::report::store::{self, ReportMeta, ReportRow};
use crate::report::{snapshot, Computed, ReportView};

/// 全部已生成报告（含 `too_little`），按日期降序。
#[tauri::command]
pub async fn get_report_list(state: State<'_, DbPath>) -> Result<Vec<ReportMeta>, String> {
    with_connection(&state.0, |conn| {
        store::list_meta(&conn).map_err(|e| e.to_string())
    })
    .await
}

/// 取某个报告的完整内容（含叙事与快照）。无行返回 `None`。
///
/// `data` 原样透传 `data_json`（三种报形状不同，前端靠 `report_type` 收窄）。
///
/// # 历史报告的一次性固化
///
/// 加快照列之前生成的报告 `snapshot_json` 为空。这类报告**首次被打开时**按当时的
/// 分类表构造一次快照并写回，此后就和新报告一样凝固。补写只动 `snapshot_json`
/// 这一列，叙述文本一个字不改——那是当初 AI 写的，不该被今天的分类改写。
///
/// 补写失败（比如库只读）不让打开报告失败：仍然返回刚算出的快照，只是没落盘，
/// 下次打开会再算一遍。报告能看比固化更要紧。
#[tauri::command]
pub async fn get_report(
    state: State<'_, DbPath>,
    report_date: String,
    report_type: Option<String>,
) -> Result<Option<ReportView>, String> {
    let rtype = report_type.unwrap_or_else(|| "day".to_string());
    with_connection(&state.0, move |conn| {
        read_report(&conn, &report_date, &rtype)
    })
    .await
}

fn read_report(
    conn: &rusqlite::Connection,
    report_date: &str,
    rtype: &str,
) -> Result<Option<ReportView>, String> {
    let Some(row) = store::get(conn, report_date, rtype).map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let needs_snapshot = row.snapshot_json.is_none() && row.report_type != "year";
    let mut view = stored_view(row)?;
    if needs_snapshot {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        view.snapshot = snapshot::build(&tx, &view.data).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if let Ok(json) = serde_json::to_string(&view.snapshot) {
            let _ = store::set_snapshot(conn, report_date, rtype, &json);
        }
    }
    Ok(Some(view))
}

/// 只解码归档；解读结果不能走普通打开报告时的历史快照补写路径。
fn stored_view(row: ReportRow) -> Result<ReportView, String> {
    Ok(ReportView {
        report_type: row.report_type,
        status: row.status,
        data: serde_json::from_str(&row.data_json).map_err(|e| e.to_string())?,
        narrative: row.narrative,
        headline: row.headline,
        narrative_source: row.narrative_source,
        snapshot: row
            .snapshot_json
            .as_deref()
            .map(snapshot::parse)
            .unwrap_or_default(),
        // 坏 JSON 当作没有编辑层文案，报告仍可打开。
        ai_copy: row
            .copy_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok()),
    })
}

/// 只用归档事实解读，不重新聚合。无可解读数据、模板回落或归档已变更时不写报告。
#[tauri::command]
pub async fn interpret_report(
    state: State<'_, Arc<AiState>>,
    db: State<'_, DbPath>,
    report_date: String,
    report_type: String,
) -> Result<Option<ReportView>, String> {
    let ai = state.inner().clone();
    let path = db.0.clone();
    drop(state);
    drop(db);

    interpret(&path, report_date, report_type, async |report| {
        generate_archived_copy(&ai, &path, report).await
    })
    .await
}

async fn generate_archived_copy(ai: &AiState, path: &Path, report: &Computed) -> GeneratedCopy {
    let (config, codes) = (&ai.config, &ai.code_map);
    match report {
        Computed::Day(r) => narrative::generate_narrative(config, codes, path, r).await,
        Computed::Week(r) => narrative::generate_weekly_narrative(config, codes, path, r).await,
        Computed::Month(r) => narrative::generate_monthly_narrative(config, codes, path, r).await,
    }
}

async fn interpret(
    path: &Path,
    report_date: String,
    report_type: String,
    generate: impl AsyncFnOnce(&Computed) -> GeneratedCopy,
) -> Result<Option<ReportView>, String> {
    let decode: fn(&str) -> serde_json::Result<Computed> = match report_type.as_str() {
        "day" => |json| serde_json::from_str(json).map(Computed::Day),
        "week" => |json| serde_json::from_str(json).map(Computed::Week),
        "month" => |json| serde_json::from_str(json).map(Computed::Month),
        _ => return Err("只能解读已归档的日报、周报或月报".into()),
    };
    let original = with_connection(path, move |conn| {
        store::get_with_id(&conn, &report_date, &report_type).map_err(|e| e.to_string())
    })
    .await?;
    let Some(original) = original else {
        return Ok(None);
    };
    let row = &original.1;
    if row.status != "ok" || row.active_ms <= 0 || row.foreground_ms <= 0 {
        return Ok(None);
    }
    let report = decode(&row.data_json).map_err(|e| format!("读取报告归档失败：{e}"))?;
    if report.report_date() != row.report_date
        || report.active_ms() != row.active_ms
        || report.foreground_ms() != row.foreground_ms
    {
        return Err("报告归档与摘要不一致".into());
    }

    // 模板也可能带部分 ai_copy；必须确认叙事本身来自 AI。
    let generated = generate(&report).await;
    let Some(serde_json::Value::Object(copy)) = generated.ai_copy else {
        return Ok(None);
    };
    if generated.source != "ai" || generated.narrative.trim().is_empty() || copy.is_empty() {
        return Ok(None);
    }
    let copy_json = serde_json::to_string(&copy).map_err(|e| e.to_string())?;
    with_connection(path, move |mut conn| {
        store::update_ai_copy_if_unchanged(
            &mut conn,
            &original,
            generated.headline.as_deref(),
            &generated.narrative,
            &copy_json,
        )
        .map_err(|e| e.to_string())?
        .map(stored_view)
        .transpose()
    })
    .await
}

/// 手动重新生成某个报告（重算 + 重调 AI + 覆盖落库）。
#[tauri::command]
pub async fn regenerate_report(
    app: AppHandle,
    state: State<'_, Arc<AiState>>,
    db: State<'_, DbPath>,
    report_date: String,
    report_type: Option<String>,
) -> Result<ReportView, String> {
    let rtype = regenerable_report_type(report_type)?;
    let ai = state.inner().clone();
    let db_path = db.0.clone();
    let browser_sync = app
        .try_state::<Arc<crate::browser_sync::BrowserSync>>()
        .map(|s| Arc::clone(s.inner()));
    drop(state);
    drop(db);

    match crate::report::generate_report(
        &ai.config,
        &ai.code_map,
        &db_path,
        &report_date,
        &rtype,
        true,
        browser_sync,
    )
    .await
    {
        Ok(Some(view)) => Ok(view),
        Ok(None) => Err("这个周期没有采集记录".to_string()),
        Err(e) => Err(e),
    }
}

fn regenerable_report_type(report_type: Option<String>) -> Result<String, String> {
    let rtype = report_type.unwrap_or_else(|| "day".to_string());
    if rtype == "year" {
        return Err("年报一经封存不可重新生成".to_string());
    }
    Ok(rtype)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::report::annual::tests::{insert_bucket, test_db};
    use serde_json::json;
    use tauri::async_runtime::block_on;

    #[test]
    fn regenerate_report_rejects_year() {
        assert_eq!(
            regenerable_report_type(Some("year".into())),
            Err("年报一经封存不可重新生成".into())
        );
        assert_eq!(regenerable_report_type(None).unwrap(), "day");
    }

    const DATE: &str = "2026-06-01"; // 同为周一、月首

    fn archive(path: &Path) -> rusqlite::Connection {
        // 原始桶只存在于独立内存库，命令打开的临时库里仅有归档。
        let source = test_db();
        insert_bucket(&source, DATE, "12:00:00", ("editor", "编辑器"), 5000, 1);
        crate::db::Database::new(path.into())
            .unwrap()
            .init_schema()
            .unwrap();
        let conn = crate::db::open_connection(path).unwrap();
        for kind in ["day", "week", "month"] {
            let report = crate::report::compute(&source, DATE, kind).unwrap();
            let mut data = report.to_json();
            data["extra"] = json!("未知字段也要保留");
            let row = ReportRow {
                report_date: DATE.into(),
                report_type: kind.into(),
                status: "ok".into(),
                generated_at_ms: 123,
                active_ms: report.active_ms(),
                foreground_ms: report.foreground_ms(),
                data_json: serde_json::to_string_pretty(&data).unwrap(),
                narrative: Some("旧文案".into()),
                headline: Some("旧标题".into()),
                narrative_source: Some("template".into()),
                snapshot_json: (kind != "day").then(|| {
                    serde_json::to_string(&snapshot::build(&source, &data).unwrap()).unwrap()
                }),
                copy_json: Some(r#"{"deck":"原文"}"#.into()),
            };
            store::upsert(&conn, &row, false).unwrap();
        }
        conn
    }

    fn success(kind: &str) -> GeneratedCopy {
        GeneratedCopy {
            headline: Some("新标题".into()),
            narrative: "解读".into(),
            source: "ai".into(),
            ai_copy: Some(
                json!({"version":2, "report_type":kind, "headline":"新标题", "quips":["解读"]}),
            ),
        }
    }

    #[test]
    fn interpretation_uses_archived_facts_and_only_changes_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = archive(&path);
        for kind in ["day", "week", "month"] {
            let mut expected = store::get(&conn, DATE, kind).unwrap().unwrap();
            let view = block_on(interpret(&path, DATE.into(), kind.into(), async |report| {
                assert_eq!(report.report_type(), kind);
                assert_eq!(report.active_ms(), 5000);
                success(kind)
            }))
            .unwrap()
            .unwrap();
            expected.headline = Some("新标题".into());
            expected.narrative = Some("解读".into());
            expected.narrative_source = Some("ai".into());
            expected.copy_json = Some(success(kind).ai_copy.unwrap().to_string());
            assert!(store::get(&conn, DATE, kind).unwrap().unwrap() == expected);
            assert_eq!(view.data["extra"], "未知字段也要保留");
            assert_eq!(view.snapshot.apps.is_empty(), kind == "day");
            assert_eq!(view.ai_copy, success(kind).ai_copy);
            assert_eq!(view.narrative.as_deref(), Some("解读"));
        }
    }

    #[test]
    fn disabled_ai_is_audited_once_per_archive_without_sending_or_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = archive(&path);
        let file = |name| dir.path().join(name);
        let ai = AiState::load(file("config"), file("key"), file("codes"));
        assert!(!ai.config.get().enabled); // 总开关关闭，信封层不会读密钥或发请求。
        for (kind, feature) in [
            ("day", "ai.daily-report"),
            ("week", "ai.weekly-report"),
            ("month", "ai.monthly-report"),
        ] {
            let before = store::get(&conn, DATE, kind).unwrap();
            let result = block_on(interpret(&path, DATE.into(), kind.into(), async |report| {
                generate_archived_copy(&ai, &path, report).await
            }))
            .unwrap();
            assert!(result.is_none());
            assert!(store::get(&conn, DATE, kind).unwrap() == before);
            let audit = crate::ai::audit::query(&conn, 1, false)
                .unwrap()
                .pop()
                .unwrap();
            assert_eq!(audit.feature_id, feature);
            assert!(!audit.sent && audit.request_json.is_none());
            assert_eq!(audit.error_kind.as_deref(), Some("ai_disabled"));
        }
        assert_eq!(crate::ai::audit::query(&conn, 10, false).unwrap().len(), 3);
    }

    #[test]
    fn partial_template_or_unconfirmed_ai_keeps_original_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = archive(&path);
        let before = store::get(&conn, DATE, "day").unwrap();
        for generated in [
            GeneratedCopy {
                source: "template".into(),
                ..success("day")
            },
            GeneratedCopy {
                ai_copy: None,
                ..success("day")
            },
            GeneratedCopy {
                ai_copy: Some(json!({})),
                ..success("day")
            },
        ] {
            let result = block_on(interpret(&path, DATE.into(), "day".into(), async |_| {
                generated
            }))
            .unwrap();
            assert!(result.is_none());
            assert!(store::get(&conn, DATE, "day").unwrap() == before);
        }
    }

    #[test]
    fn ineligible_or_damaged_archive_never_calls_ai() {
        async fn unexpected(_: &Computed) -> GeneratedCopy {
            panic!("不应调用 AI")
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = archive(&path);
        let run = |date: &str, kind: &str| {
            block_on(interpret(&path, date.into(), kind.into(), unexpected))
        };
        assert!(run(DATE, "year").is_err());
        assert!(run(DATE, "other").is_err());
        assert!(run("2026-06-02", "week").unwrap().is_none());
        conn.execute_batch(
            "UPDATE daily_reports SET status='too_little' WHERE report_type='day';
             UPDATE daily_reports SET active_ms=0 WHERE report_type='week';
             UPDATE daily_reports SET data_json='{}' WHERE report_type='month';",
        )
        .unwrap();
        assert!(run(DATE, "day").unwrap().is_none());
        assert!(run(DATE, "week").unwrap().is_none());
        assert!(run(DATE, "month").is_err());
        conn.execute(
            "UPDATE daily_reports SET active_ms=1 WHERE report_type='week'",
            [],
        )
        .unwrap();
        assert!(run(DATE, "week").is_err());
    }

    #[test]
    fn stale_response_cannot_overwrite_or_resurrect_archive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = archive(&path);
        for change in [
            "headline='另一份解读'",
            "snapshot_json='{}'",
            "data_json=data_json || ' '",
            "generated_at_ms=456",
            "重建",
            "删除",
        ] {
            let mut concurrent = store::get(&conn, DATE, "day").unwrap();
            let result = block_on(interpret(&path, DATE.into(), "day".into(), async |_| {
                if matches!(change, "重建" | "删除") {
                    conn.execute("DELETE FROM daily_reports WHERE report_type='day'", [])
                        .unwrap();
                    if change == "重建" {
                        store::upsert(&conn, concurrent.as_ref().unwrap(), false).unwrap();
                    }
                } else {
                    conn.execute(
                        &format!("UPDATE daily_reports SET {change} WHERE report_type='day'"),
                        [],
                    )
                    .unwrap();
                }
                concurrent = store::get(&conn, DATE, "day").unwrap();
                success("day")
            }))
            .unwrap();
            assert!(result.is_none(), "{change}");
            assert!(
                store::get(&conn, DATE, "day").unwrap() == concurrent,
                "{change}"
            );
        }
    }
}
