//! 应用分类存储与「manual > builtin > ai」优先级硬规则。
//!
//! 模型约定：
//!   - 表 `app_categories` 只落两类需要持久化的来源：`manual`（用户手改）与
//!     `ai`（LLM 结果）。`builtin` 由规则表**计算得出**，不占表行。
//!   - 「未分类」的表示是**没有行**，而不是写一行指向 `uncategorized`。
//!   - 优先级在**读写两处**都强制，不依赖调用方自觉：
//!     - 读：`resolve` 返回顺序 manual（表）→ builtin（计算）→ ai（表）→ 无。
//!     - 写：`write_ai_category` 只允许未分类或已有 AI 结果的应用落库。
//!       用户显式选择覆盖所有归类时，批次使用 `force_set` 并保留原值供撤销。
//!
//! `category` 一律是 `categories.id`。本层**不做归档折叠**——归档只影响展示层
//! 聚合（见 [`super::catalog::fold_archived`]），数据层的归类指向保持原样，
//! 所以恢复一个分类后其下应用自动回来，无需重新归类。

#![allow(dead_code)]

use rusqlite::{params, Connection, Result};
use serde::Serialize;
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use super::builtin;

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 分类来源。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Manual,
    Builtin,
    Ai,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Manual => "manual",
            Source::Builtin => "builtin",
            Source::Ai => "ai",
        }
    }
}

/// 一条分类结果（读回给前端用）。`category` 是 `categories.id`。
#[derive(Clone, Debug, Serialize)]
pub struct ClassifiedApp {
    pub app_id: String,
    pub category: String,
    pub source: String,
    pub confidence: Option<f64>,
    pub classified_at_ms: i64,
}

fn row_to_classified(row: &rusqlite::Row<'_>) -> rusqlite::Result<ClassifiedApp> {
    Ok(ClassifiedApp {
        app_id: row.get(0)?,
        category: row.get(1)?,
        source: row.get(2)?,
        confidence: row.get(3)?,
        classified_at_ms: row.get(4)?,
    })
}

fn stored(conn: &Connection, app_id: &str) -> Result<Option<ClassifiedApp>> {
    let mut stmt = conn.prepare(
        "SELECT app_id, category, source, confidence, classified_at_ms
         FROM app_categories WHERE app_id = ?1",
    )?;
    let mut rows = stmt.query_map([app_id], row_to_classified)?;
    match rows.next() {
        Some(r) => Ok(Some(r?)),
        None => Ok(None),
    }
}

/// 一次业务操作共享一张分类表和一张有序规则表。循环里的解析只访问内存。
pub(crate) struct Resolver {
    stored: HashMap<String, ClassifiedApp>,
    rules: Vec<(String, String)>,
}

impl Resolver {
    pub(crate) fn load(conn: &Connection) -> Result<Self> {
        Ok(Self {
            stored: list_all(conn)?
                .into_iter()
                .map(|row| (row.app_id.clone(), row))
                .collect(),
            rules: builtin::load_rules(conn)?,
        })
    }

    pub(crate) fn resolve(
        &self,
        app_id: &str,
        app_name: &str,
        bundle_id: &str,
    ) -> Option<ClassifiedApp> {
        resolve_with(
            self.stored(app_id),
            &self.rules,
            app_id,
            app_name,
            bundle_id,
        )
    }

    pub(super) fn stored(&self, app_id: &str) -> Option<&ClassifiedApp> {
        self.stored.get(app_id)
    }

    /// 批次内每个应用只写一次。调用方在写事务内加载快照后，才可执行此优先级检查。
    pub(super) fn write_ai_category(
        &self,
        conn: &Connection,
        app_id: &str,
        app_name: &str,
        category_id: &str,
        confidence: Option<f64>,
    ) -> Result<bool> {
        if self
            .resolve(app_id, app_name, app_id)
            .is_some_and(|row| row.source != Source::Ai.as_str())
        {
            return Ok(false);
        }
        force_set(conn, app_id, category_id, Source::Ai, confidence)?;
        Ok(true)
    }
}

/// 单条读取仍按主键查询，避免为一个应用加载整张分类表。
pub fn resolve(
    conn: &Connection,
    app_id: &str,
    app_name: &str,
    bundle_id: &str,
) -> Result<Option<ClassifiedApp>> {
    let row = stored(conn, app_id)?;
    if row
        .as_ref()
        .is_some_and(|row| row.source == Source::Manual.as_str())
    {
        return Ok(row);
    }
    let rules = builtin::load_rules(conn)?;
    Ok(resolve_with(
        row.as_ref(),
        &rules,
        app_id,
        app_name,
        bundle_id,
    ))
}

/// manual → builtin → ai → None。
fn resolve_with(
    stored: Option<&ClassifiedApp>,
    rules: &[(String, String)],
    app_id: &str,
    app_name: &str,
    bundle_id: &str,
) -> Option<ClassifiedApp> {
    if let Some(row) = stored.filter(|row| row.source == Source::Manual.as_str()) {
        return Some(row.clone());
    }
    if let Some(cat) = builtin::match_builtin(rules, app_name, bundle_id) {
        return Some(ClassifiedApp {
            app_id: app_id.to_string(),
            category: cat.to_string(),
            source: Source::Builtin.as_str().to_string(),
            confidence: None,
            classified_at_ms: 0,
        });
    }
    stored
        .filter(|row| row.source == Source::Ai.as_str())
        .cloned()
}

/// 直接写入用户手动指定或明确允许覆盖的分类。普通 AI 归类走 `write_ai_category`。
pub fn force_set(
    conn: &Connection,
    app_id: &str,
    category_id: &str,
    source: Source,
    confidence: Option<f64>,
) -> Result<()> {
    let confidence = if source == Source::Ai {
        confidence
    } else {
        None
    };
    conn.execute(
        "INSERT INTO app_categories (app_id, category, source, confidence, classified_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(app_id) DO UPDATE SET
             category = excluded.category,
             source = excluded.source,
             confidence = excluded.confidence,
             classified_at_ms = excluded.classified_at_ms",
        params![app_id, category_id, source.as_str(), confidence, now_ms()],
    )?;
    Ok(())
}

/// 同 [`force_set`]，但保留原始落库时间（还原快照用）。
pub fn restore_row(
    conn: &Connection,
    app_id: &str,
    category_id: &str,
    source: &str,
    confidence: Option<f64>,
    classified_at_ms: i64,
) -> Result<()> {
    conn.execute(
        "INSERT INTO app_categories (app_id, category, source, confidence, classified_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(app_id) DO UPDATE SET
             category = excluded.category,
             source = excluded.source,
             confidence = excluded.confidence,
             classified_at_ms = excluded.classified_at_ms",
        params![app_id, category_id, source, confidence, classified_at_ms],
    )?;
    Ok(())
}

/// 删除某应用的分类（「重置为自动」：删掉手动覆盖后，重新走 resolve 回落到
/// builtin 或重新进入 AI 队列）。返回删除行数。
pub fn delete(conn: &Connection, app_id: &str) -> Result<u64> {
    conn.execute("DELETE FROM app_categories WHERE app_id = ?1", [app_id])
        .map(|n| n as u64)
}

/// 清空全部分类（验收用：清空后重新跑，确认 builtin 命中的不发请求）。
pub fn clear(conn: &Connection) -> Result<u64> {
    conn.execute("DELETE FROM app_categories", [])
        .map(|n| n as u64)
}

/// 列出表里所有已持久化的分类（manual + ai），供设置页展示。
pub fn list_all(conn: &Connection) -> Result<Vec<ClassifiedApp>> {
    let mut stmt = conn.prepare(
        "SELECT app_id, category, source, confidence, classified_at_ms
         FROM app_categories ORDER BY app_id ASC",
    )?;
    let rows = stmt.query_map([], row_to_classified)?;
    rows.collect()
}

/// 删除全部指向某分类的持久化行（永久删除分类时调用：其下应用落回未分类，
/// 指向它的手动覆盖一并清除）。返回删除行数。
pub fn delete_by_category(conn: &Connection, category_id: &str) -> Result<u64> {
    conn.execute(
        "DELETE FROM app_categories WHERE category = ?1",
        [category_id],
    )
    .map(|n| n as u64)
}

/// 统计指向某分类的手动覆盖条数（永久删除前的影响面提示用）。
pub fn count_manual_by_category(conn: &Connection, category_id: &str) -> Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM app_categories WHERE category = ?1 AND source = 'manual'",
        [category_id],
        |r| r.get(0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolver_preserves_priority_and_supports_legacy_rules_table() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_categories (
                app_id TEXT PRIMARY KEY, category TEXT, source TEXT,
                confidence REAL, classified_at_ms INTEGER
             );",
        )
        .unwrap();
        force_set(&conn, "editor", "other", Source::Ai, Some(0.7)).unwrap();

        let legacy = Resolver::load(&conn).unwrap();
        assert_eq!(
            legacy.resolve("editor", "Editor", "editor").unwrap().source,
            "ai"
        );
        assert!(legacy.resolve("new", "New App", "new").is_none());

        conn.execute_batch(
            "CREATE TABLE builtin_rules (
                id INTEGER PRIMARY KEY, keyword TEXT, category_id TEXT, sort_order INTEGER
             );
             INSERT INTO builtin_rules VALUES (1, 'editor', 'work', 1), (2, 'editor', 'other', 2);",
        )
        .unwrap();
        let resolver = Resolver::load(&conn).unwrap();
        let builtin = resolver.resolve("editor", "EDITOR", "editor").unwrap();
        assert_eq!(builtin.category, "work");
        assert_eq!(builtin.source, "builtin");
        assert!(!resolver
            .write_ai_category(&conn, "editor", "editor", "other", None)
            .unwrap());

        force_set(&conn, "editor", "design", Source::Manual, None).unwrap();
        let resolver = Resolver::load(&conn).unwrap();
        assert_eq!(
            resolver
                .resolve("editor", "Editor", "editor")
                .unwrap()
                .category,
            "design"
        );
        assert!(!resolver
            .write_ai_category(&conn, "editor", "editor", "other", None)
            .unwrap());
        assert_eq!(
            resolve(&conn, "editor", "editor", "editor")
                .unwrap()
                .unwrap()
                .source,
            "manual"
        );
    }
}
