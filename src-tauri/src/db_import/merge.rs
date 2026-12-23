//! 只从外部快照读取白名单字段，不复制它的表定义、触发器、迁移标记或自增 ID。
//! 预览和写入使用同一套 SELECT，确认时在写事务中重新判断本地冲突。
use super::{snapshot_uri, verify_snapshot, ImportCounts};
use crate::{
    app_classify::{ASSIGNMENT_RANK_SQL, MAX_ACTIVE_CATEGORIES},
    db,
};
use rusqlite::{Connection, Result, TransactionBehavior};
use std::path::Path;

pub(super) enum Mode {
    Preview,
    Apply,
}

pub(super) fn run(
    current: &Path,
    source: &Path,
    totals: &ImportCounts,
    fingerprint: &str,
    mode: Mode,
) -> Result<ImportCounts, String> {
    let apply = matches!(mode, Mode::Apply);
    let mut conn = if apply {
        db::open_connection(current)
    } else {
        db::open_read_only(current)
    }
    .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA trusted_schema=OFF;")
        .map_err(|e| e.to_string())?;
    conn.execute(
        "ATTACH DATABASE ?1 AS incoming KEY ''",
        [snapshot_uri(source)?],
    )
    .map_err(|e| format!("无法读取导入快照：{e}"))?;
    let behavior = if apply {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let tx = conn
        .transaction_with_behavior(behavior)
        .map_err(|e| e.to_string())?;
    let added = Merge { conn: &tx, apply }
        .run(totals)
        .map_err(|e| format!("无法合并 Snoop 数据：{e}"))?;
    verify_snapshot(source, fingerprint)?;
    if apply {
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(added)
}

struct Merge<'a> {
    conn: &'a Connection,
    apply: bool,
}

impl Merge<'_> {
    // table / fields / query 均来自下面的固定 SQL，文件和 IPC 不提供标识符。
    fn rows(&self, table: &str, fields: &str, query: &str) -> Result<i64> {
        if self.apply {
            let sql = format!("INSERT INTO main.{table} ({fields}) {query}");
            self.conn.execute(&sql, []).map(|n| n as i64)
        } else {
            self.conn
                .query_row(&format!("SELECT count(*) FROM ({query})"), [], |r| r.get(0))
        }
    }

    // 在只读快照上用视图兼容历史字段。缺失的可选列按原有迁移的默认值补齐。
    fn view(&self, table: &str, fields: &[(&str, &str)]) -> Result<()> {
        let mut stmt = self
            .conn
            .prepare(&format!("PRAGMA incoming.table_info({table})"))?;
        let existing = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<Vec<_>>>()?;
        let projection = fields
            .iter()
            .filter(|(name, _)| !existing.iter().any(|col| col == name))
            .map(|(name, fallback)| format!(", {fallback} AS {name}"))
            .collect::<String>();
        self.conn.execute_batch(&format!(
            "CREATE TEMP VIEW src_{table} AS SELECT *{projection} FROM incoming.{table}"
        ))
    }

    fn run(&self, totals: &ImportCounts) -> Result<ImportCounts> {
        let (activity_rows, key_detail_rows, imported_usage_rows) =
            self.activity(totals.unmapped_rows > 0)?;
        let mut added = ImportCounts {
            activity_rows,
            key_detail_rows,
            imported_usage_rows,
            ..Default::default()
        };
        if totals.heartbeat_rows > 0 {
            added.heartbeat_rows = self.rows(
                "heartbeats",
                "timestamp",
                "SELECT DISTINCT h.timestamp FROM incoming.heartbeats h
                 WHERE NOT EXISTS (SELECT 1 FROM main.heartbeats l WHERE l.timestamp=h.timestamp)",
            )?;
        }
        if totals.report_rows > 0 {
            self.view(
                "daily_reports",
                &[
                    ("report_type", "'day'"),
                    ("status", "'ok'"),
                    ("snapshot_json", "NULL"),
                    ("narrative", "NULL"),
                    ("headline", "NULL"),
                    ("copy_json", "NULL"),
                    ("narrative_source", "NULL"),
                ],
            )?;
            let fields = "report_date, report_type, status, generated_at_ms, active_ms, foreground_ms,
                          data_json, narrative, headline, narrative_source, snapshot_json, copy_json";
            added.report_rows = self.rows(
                "daily_reports",
                fields,
                &format!(
                    "SELECT {fields} FROM src_daily_reports r WHERE NOT EXISTS (
                     SELECT 1 FROM main.daily_reports l
                     WHERE l.report_date=r.report_date AND l.report_type=r.report_type
                 ) GROUP BY report_date, report_type"
                ),
            )?;
        }
        if totals.category_rows > 0 {
            added.category_rows = self.categories()?;
        }
        if totals.assignment_rows > 0 {
            let new_category = if totals.category_rows > 0 {
                "OR EXISTS (SELECT 1 FROM incoming.categories c WHERE c.id=a.category)"
            } else {
                ""
            };
            // 只在有效的外部候选之间排序。即便快照里有更新的手动分类，本地已有值仍优先。
            added.assignment_rows = self.rows(
                "app_categories",
                "app_id, category, source, confidence, classified_at_ms",
                &format!(
                    "WITH ranked AS (
                         SELECT stable_app_id(app_id) AS stable_id, category, source,
                                confidence, classified_at_ms, {ASSIGNMENT_RANK_SQL} AS priority
                         FROM incoming.app_categories a
                         WHERE source IN ('manual', 'ai') AND category != 'uncategorized'
                           AND (EXISTS (SELECT 1 FROM main.categories c WHERE c.id=a.category) {new_category})
                     )
                     SELECT stable_id, category, source, confidence, classified_at_ms FROM ranked
                     WHERE priority=1 AND NOT EXISTS (
                         SELECT 1 FROM main.app_categories l WHERE l.app_id=ranked.stable_id
                     )"
                ),
            )?;
        }
        if totals.ai_audit_rows > 0 {
            self.view(
                "ai_audit_log",
                &[
                    ("request_json", "NULL"),
                    ("response_len", "NULL"),
                    ("error_kind", "NULL"),
                    ("prompt_tokens", "NULL"),
                    ("completion_tokens", "NULL"),
                    ("total_tokens", "NULL"),
                    ("duration_ms", "NULL"),
                ],
            )?;
            let fields =
                "created_at_ms, feature_id, tier, sent, request_json, response_len, success,
                          error_kind, prompt_tokens, completion_tokens, total_tokens, duration_ms";
            // EXCEPT 比较整行（包括 NULL），既不依赖源 ID，也不会丢掉同毫秒的不同请求。
            added.ai_audit_rows = self.rows("ai_audit_log", fields, &format!(
                "SELECT {fields} FROM src_ai_audit_log EXCEPT SELECT {fields} FROM main.ai_audit_log"))?;
        }
        if totals.unmapped_rows > 0 {
            // 只有累计值，没有按时间分段的信息。相同原始键保留本地值，不能求和。
            added.unmapped_rows = self.rows(
                "unmapped_keys",
                "raw_value, count",
                "SELECT raw_value, count FROM incoming.unmapped_keys k WHERE NOT EXISTS (
                     SELECT 1 FROM main.unmapped_keys l WHERE l.raw_value=k.raw_value)",
            )?;
        }
        Ok(added)
    }

    fn activity(&self, has_unmapped: bool) -> Result<(i64, i64, i64)> {
        self.view(
            "activity_buckets",
            &[
                ("duration_ms", "duration_sec * 1000"),
                ("key_total", "0"),
                ("mouse_left", "0"),
                ("mouse_right", "0"),
                ("mouse_middle", "0"),
                ("mouse_back", "0"),
                ("mouse_forward", "0"),
                ("mouse_extra", "0"),
                ("mouse_extra_buttons", "NULL"),
                ("input_available", "1"),
                ("mouse_move_dist", "0"),
                ("scroll_dist", "0"),
                ("long_press_count", "0"),
                ("long_press_duration_ms", "0"),
                ("source", "'snoop'"),
                ("imported_period", "NULL"),
            ],
        )?;
        // 先固定新增桶集合；同一快照中重复的桶只留最小源 ID，与启动迁移一致。
        // 只存源 ID，不把全部活动或按键明细复制进内存。
        self.conn.execute_batch(
            "CREATE TEMP VIEW buckets AS SELECT
                CASE app_bundle_id WHEN 'com.snoop.app' THEN 'org.feedra.snoop' ELSE app_bundle_id END AS bundle, *
             FROM src_activity_buckets;
             CREATE TEMP TABLE new_ids (id INTEGER PRIMARY KEY);
             INSERT INTO new_ids SELECT min(s.id) FROM buckets s
             WHERE NOT EXISTS (SELECT 1 FROM main.activity_buckets l
                               WHERE l.bucket_start=s.bucket_start AND l.app_bundle_id=s.bundle
                                 AND l.source=s.source)
             GROUP BY s.bucket_start, s.bundle, s.source;")?;
        let fields = "bucket_start, duration_ms, app_name, app_bundle_id, key_total,
                      mouse_left, mouse_right, mouse_middle, mouse_back, mouse_forward,
                      mouse_extra, mouse_extra_buttons, input_available, mouse_move_dist, scroll_dist,
                      long_press_count, long_press_duration_ms, source, imported_period";
        let activity_total = self.rows("activity_buckets", fields,
            "SELECT bucket_start, duration_ms, CASE WHEN bundle='org.feedra.snoop' THEN 'Snoop' ELSE app_name END,
                    bundle, key_total, mouse_left, mouse_right, mouse_middle, mouse_back, mouse_forward,
                    mouse_extra, mouse_extra_buttons, input_available, mouse_move_dist, scroll_dist,
                    long_press_count, long_press_duration_ms, source, imported_period
             FROM new_ids n JOIN buckets s ON s.id=n.id")?;
        let imported_usage_rows = self.conn.query_row(
            "SELECT count(*) FROM new_ids n JOIN buckets s ON s.id=n.id WHERE s.source='tai'",
            [],
            |r| r.get(0),
        )?;
        let activity = activity_total - imported_usage_rows;
        if activity_total == 0 {
            return Ok((0, 0, 0));
        }
        // 预览时本地还没有新增桶，实际写入时再用业务键重新查本地 ID。
        let legacy_unmapped = self.prepare_key_codes(has_unmapped)?;
        let keys = if self.apply {
            self.rows("key_details", "bucket_id, key_code, count",
                "SELECT l.id, k.key_code, k.count
                 FROM new_ids n JOIN buckets s ON s.id=n.id
                 JOIN main.activity_buckets l ON l.bucket_start=s.bucket_start AND l.app_bundle_id=s.bundle
                   AND l.source=s.source
                 JOIN src_key_details k ON k.bucket_id=n.id")?
        } else {
            self.conn.query_row(
                "SELECT count(*) FROM src_key_details k JOIN new_ids n ON n.id=k.bucket_id",
                [],
                |r| r.get::<_, i64>(0),
            )?
        };
        // 老版未映射键来自文件的按键明细，合计后每个原始键只新增一条记录。
        Ok((activity, keys + legacy_unmapped, imported_usage_rows))
    }

    fn prepare_key_codes(&self, has_unmapped: bool) -> Result<i64> {
        let has_meta = self
            .conn
            .prepare("SELECT 1 FROM incoming.sqlite_schema WHERE type='table' AND name='app_meta'")?
            .exists([])?;
        if has_meta
            && self
                .conn
                .prepare("SELECT 1 FROM incoming.app_meta WHERE key='key_codes_migrated'")?
                .exists([])?
        {
            self.conn.execute_batch(
                "CREATE TEMP VIEW src_key_details AS SELECT bucket_id, key_code, count FROM incoming.key_details",
            )?;
            return Ok(0);
        }
        self.conn.execute_batch(
            "CREATE TEMP TABLE key_translation(raw TEXT PRIMARY KEY, code TEXT);
             CREATE TEMP VIEW src_key_details AS SELECT k.bucket_id, t.code AS key_code, k.count
                FROM incoming.key_details k JOIN key_translation t ON t.raw=k.key_code
                WHERE t.code IS NOT NULL",
        )?;
        let mut codes = self
            .conn
            .prepare("SELECT DISTINCT key_code FROM incoming.key_details")?;
        let mut insert = self
            .conn
            .prepare("INSERT INTO key_translation VALUES (?1,?2)")?;
        for raw in codes.query_map([], |r| r.get::<_, String>(0))? {
            let raw = raw?;
            insert.execute((&raw, crate::key_code::translate_debug_name(&raw)))?;
        }
        // 快照若已经自带同名累计值，交给 unmapped_keys 合并，不能重复相加。
        let exclude = if has_unmapped {
            "AND NOT EXISTS (SELECT 1 FROM incoming.unmapped_keys u WHERE u.raw_value=t.raw)"
        } else {
            ""
        };
        self.rows(
            "unmapped_keys",
            "raw_value, count",
            &format!(
                "SELECT t.raw, sum(k.count) FROM incoming.key_details k
             JOIN new_ids n ON n.id=k.bucket_id JOIN key_translation t ON t.raw=k.key_code
             WHERE t.code IS NULL AND NOT EXISTS (
                 SELECT 1 FROM main.unmapped_keys l WHERE l.raw_value=t.raw
             ) {exclude} GROUP BY t.raw"
            ),
        )
    }

    fn categories(&self) -> Result<i64> {
        self.view(
            "categories",
            &[
                ("description", "''"),
                ("custom_color", "NULL"),
                ("is_archived", "0"),
            ],
        )?;
        // 保留本地排序，新增的排到末尾；超过启用上限的分类仍保留，但先归档。
        self.rows("categories", "id, name, description, hue, custom_color, is_system, is_archived, sort_order", &format!(
            "WITH missing AS (
               SELECT * FROM src_categories s WHERE NOT EXISTS (SELECT 1 FROM main.categories l WHERE l.id=s.id)
             ) SELECT id, name, description, hue, custom_color, 0,
               CASE WHEN is_archived OR sum(is_archived=0) OVER (ORDER BY sort_order,id)
                 + (SELECT count(*) FROM main.categories WHERE is_archived=0) > {MAX_ACTIVE_CATEGORIES}
                 THEN 1 ELSE 0 END,
               (SELECT coalesce(max(sort_order),-1) FROM main.categories) + row_number() OVER (ORDER BY sort_order,id)
             FROM missing"))
    }
}
