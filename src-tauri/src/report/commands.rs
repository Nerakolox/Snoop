//! 报告命令（Task 4）—— 暴露给前端的 Tauri 命令。
//!
//! 与顶层 `commands.rs` / `ai::commands.rs` 一致：命令按需打开自己的 SQLite 连接
//! （短生命周期），命名 snake_case，前端 `invoke` 同名调用。

use std::sync::Arc;

use tauri::State;

use crate::ai::AiState;
use crate::commands::DbPath;
use crate::db::with_connection;
use crate::report::store::ReportMeta;
use crate::report::{snapshot, store, ReportView};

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
    let row = store::get(conn, report_date, rtype).map_err(|e| e.to_string())?;
    match row {
        None => Ok(None),
        Some(r) => {
            let data: serde_json::Value =
                serde_json::from_str(&r.data_json).map_err(|e| e.to_string())?;

            let snapshot = match r.snapshot_json.as_deref() {
                Some(json) => snapshot::parse(json),
                None if r.report_type == "year" => snapshot::ReportSnapshot::default(),
                None => {
                    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
                    let snap = snapshot::build(&tx, &data).map_err(|e| e.to_string())?;
                    tx.commit().map_err(|e| e.to_string())?;
                    if let Ok(json) = serde_json::to_string(&snap) {
                        let _ = store::set_snapshot(conn, &r.report_date, &r.report_type, &json);
                    }
                    snap
                }
            };

            // 坏 JSON 不报错：当作没有编辑层文案，报告仍可打开。
            let ai_copy = r
                .copy_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok());

            Ok(Some(ReportView {
                report_type: r.report_type,
                status: r.status,
                data,
                narrative: r.narrative,
                headline: r.headline,
                narrative_source: r.narrative_source,
                snapshot,
                ai_copy,
            }))
        }
    }
}

/// 手动重新生成某个报告（重算 + 重调 AI + 覆盖落库）。
#[tauri::command]
pub async fn regenerate_report(
    state: State<'_, Arc<AiState>>,
    db: State<'_, DbPath>,
    report_date: String,
    report_type: Option<String>,
) -> Result<ReportView, String> {
    let rtype = regenerable_report_type(report_type)?;
    let ai = state.inner().clone();
    let db_path = db.0.clone();
    drop(state);
    drop(db);

    match crate::report::generate_report(
        &ai.config,
        &ai.code_map,
        &db_path,
        &report_date,
        &rtype,
        true,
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

    #[test]
    fn regenerate_report_rejects_year() {
        assert_eq!(
            regenerable_report_type(Some("year".into())),
            Err("年报一经封存不可重新生成".into())
        );
        assert_eq!(regenerable_report_type(None).unwrap(), "day");
    }
}
