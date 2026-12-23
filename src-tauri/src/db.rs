mod cipher;
mod key;
#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod upgrade_tests;

pub(crate) use cipher::{export_plaintext, initialize, open_read_only, open_side_database};
use rusqlite::{Connection, Result, Transaction, TransactionBehavior};
use std::path::{Path, PathBuf};

/// 「有输入桶」的 SQL 判定式 —— 概览分类占比 / 报告时长共用的单一来源，
/// 保证「有输入」只有一个定义，别再在别处各写一份（那正是分类占比口径分叉的成因）。
///
/// 与 [`crate::report::common::RawBucket::is_active`] 是同一判定的 SQL 版 / Rust 版，
/// 改一边必须同步另一边。`mouse_move_dist` 故意不计：纯位移是连续信号，计入会让
/// 「只晃鼠标不点击」被当成活跃，挂机判定就失效了。
pub(crate) const ACTIVE_PREDICATE: &str = "(key_total > 0 OR mouse_left > 0 OR mouse_right > 0 \
    OR mouse_middle > 0 OR mouse_back > 0 OR mouse_forward > 0 OR mouse_extra > 0 OR scroll_dist > 0)";

pub(crate) fn open_connection(path: &Path) -> Result<Connection> {
    let conn = cipher::open_existing(path)?;
    conn.pragma_update(None, "foreign_keys", true)?;

    // WAL persists on disk. Avoid requesting a mode change on already initialized databases.
    let mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") && !mode.eq_ignore_ascii_case("memory") {
        conn.pragma_update(None, "journal_mode", "WAL")?;
    }
    Ok(conn)
}

pub(crate) async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::result::Result<T, String> + Send + 'static,
) -> std::result::Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| err.to_string())?
}

pub(crate) async fn with_connection<T: Send + 'static>(
    path: &Path,
    work: impl FnOnce(Connection) -> std::result::Result<T, String> + Send + 'static,
) -> std::result::Result<T, String> {
    let path = path.to_owned();
    run_blocking(move || work(open_connection(&path).map_err(|err| err.to_string())?)).await
}

fn has_migration(conn: &Connection, key: &str) -> Result<bool> {
    conn.prepare("SELECT 1 FROM app_meta WHERE key = ?1")?
        .exists([key])
}

fn mark_migration(conn: &Connection, key: &str) -> Result<()> {
    conn.execute("INSERT INTO app_meta (key, value) VALUES (?1, '1')", [key])?;
    Ok(())
}

fn remove_duplicate_buckets(tx: &Transaction<'_>, select_ids: &str) -> Result<usize> {
    tx.execute_batch("CREATE TEMP TABLE duplicate_bucket_ids (id INTEGER PRIMARY KEY)")?;
    let count = tx.execute(
        &format!("INSERT INTO duplicate_bucket_ids {select_ids}"),
        [],
    )?;
    tx.execute_batch(
        "DELETE FROM key_details WHERE bucket_id IN (SELECT id FROM duplicate_bucket_ids);
         DELETE FROM activity_buckets WHERE id IN (SELECT id FROM duplicate_bucket_ids);
         DROP TABLE duplicate_bucket_ids;",
    )?;
    Ok(count)
}

pub struct Database {
    conn: Connection,
    db_path: PathBuf,
}

impl Database {
    pub fn new(db_path: PathBuf) -> Result<Self> {
        let conn = open_connection(&db_path)?;
        Ok(Database { conn, db_path })
    }

    pub fn init_schema(&self) -> Result<()> {
        self.conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS activity_buckets (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                bucket_start    INTEGER NOT NULL,
                duration_ms     INTEGER NOT NULL,
                app_name        TEXT NOT NULL,
                app_bundle_id   TEXT NOT NULL,
                key_total       INTEGER NOT NULL,
                mouse_left      INTEGER NOT NULL,
                mouse_right     INTEGER NOT NULL,
                mouse_middle    INTEGER NOT NULL,
                mouse_back      INTEGER NOT NULL DEFAULT 0,
                mouse_forward   INTEGER NOT NULL DEFAULT 0,
                mouse_extra     INTEGER NOT NULL DEFAULT 0,
                mouse_extra_buttons TEXT,
                input_available INTEGER NOT NULL DEFAULT 1,
                mouse_move_dist INTEGER NOT NULL,
                scroll_dist     INTEGER NOT NULL,
                long_press_count       INTEGER NOT NULL DEFAULT 0,
                long_press_duration_ms INTEGER NOT NULL DEFAULT 0,
                source          TEXT NOT NULL DEFAULT 'snoop',
                imported_period TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_bucket_start
            ON activity_buckets(bucket_start);

            CREATE INDEX IF NOT EXISTS idx_bucket_app
            ON activity_buckets(app_bundle_id);

            CREATE TABLE IF NOT EXISTS key_details (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                bucket_id INTEGER NOT NULL,
                key_code  TEXT NOT NULL,
                count     INTEGER NOT NULL,
                FOREIGN KEY(bucket_id) REFERENCES activity_buckets(id)
            );

            CREATE INDEX IF NOT EXISTS idx_key_details_covering
            ON key_details(bucket_id, key_code, count);

            DROP INDEX IF EXISTS idx_bucket_id;

            -- 未映射按键：翻译不到 W3C code 的平台原始键（媒体键 / Fn / Unknown 等），
            -- 按 raw 值累计计数，供设置页「未识别按键」展示（见 key_code.rs / 采集层）。
            CREATE TABLE IF NOT EXISTS unmapped_keys (
                raw_value TEXT PRIMARY KEY,
                count     INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS heartbeats (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_heartbeat_timestamp
            ON heartbeats(timestamp);

            -- AI 调用审计日志（隐私承诺的兑现方式，也是调试主要手段）
            CREATE TABLE IF NOT EXISTS ai_audit_log (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at_ms     INTEGER NOT NULL,
                feature_id        TEXT NOT NULL,
                tier              TEXT NOT NULL,
                sent              INTEGER NOT NULL,
                request_json      TEXT,
                response_len      INTEGER,
                success           INTEGER NOT NULL,
                error_kind        TEXT,
                prompt_tokens     INTEGER,
                completion_tokens INTEGER,
                total_tokens      INTEGER,
                duration_ms       INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_ai_audit_created
            ON ai_audit_log(created_at_ms);

            -- 应用分类（F4）。只落 manual/ai 两类持久化来源，builtin 由规则表计算。
            -- 优先级 hard 规则 manual > builtin > ai 在 store 层读写两处强制。
            -- category 存的是 categories.id，**不是名称**：名称是可改的显示名，
            -- 改名不该动历史数据。
            CREATE TABLE IF NOT EXISTS app_categories (
                app_id           TEXT PRIMARY KEY,
                category         TEXT NOT NULL,
                source           TEXT NOT NULL,
                confidence       REAL,
                classified_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_app_categories_source
            ON app_categories(source);

            -- 一次性迁移/播种的标记位。没有 user_version 机制，用这张表记
            -- 「这批种子灌过了」，避免用户删掉的分类/规则下次启动又长回来。
            CREATE TABLE IF NOT EXISTS app_meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            -- 分类表。分类是**用户可管理的数据**，不再是固定枚举。
            -- id 创建后永不变更，是所有引用（归类、手动覆盖、规则、报告 JSON）的锚点。
            -- 只持久化 hue（OKLCH 色相角）：深浅主题下的 L/C 由主题层各自套用固定值，
            -- 所以切主题分类色自动适配。custom_color 非空时优先，且不再参与主题适配。
            CREATE TABLE IF NOT EXISTS categories (
                id           TEXT PRIMARY KEY,
                name         TEXT NOT NULL,
                description  TEXT NOT NULL DEFAULT '',
                hue          REAL NOT NULL,
                custom_color TEXT,
                is_system    INTEGER NOT NULL DEFAULT 0,
                is_archived  INTEGER NOT NULL DEFAULT 0,
                sort_order   INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_categories_sort
            ON categories(is_archived, sort_order);

            -- 内置规则表。原先是 Rust 静态数组，改成表是因为「永久删除分类」
            -- 要求清掉指向它的规则——静态数组做不到。
            CREATE TABLE IF NOT EXISTS builtin_rules (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                keyword     TEXT NOT NULL,
                category_id TEXT NOT NULL,
                sort_order  INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_builtin_rules_category
            ON builtin_rules(category_id);

            -- 批量 AI 分类的批次快照，供「撤销本次分类」还原。
            -- 只保留最近一个批次：写入新批次或用户手改任一 App 归类时，旧批次即失效。
            CREATE TABLE IF NOT EXISTS classify_batches (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at_ms INTEGER NOT NULL,
                scope         TEXT NOT NULL,
                affected      INTEGER NOT NULL,
                snapshot_json TEXT NOT NULL
            );

            -- 日报存储（批次 4a）。同 (report_date, report_type) 唯一。
            -- status: 'ok'（正常报告）| 'too_little'（记录太少，不调 AI、无叙事）。
            -- snapshot_json: 生成那一刻的分类显示名 / 颜色 / 聚合结果（见 report::snapshot）。
            -- 允许为 NULL，只为兼容加列之前就存在的历史报告——首次打开时补写。
            CREATE TABLE IF NOT EXISTS daily_reports (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                report_date      TEXT NOT NULL,
                report_type      TEXT NOT NULL DEFAULT 'day',
                status           TEXT NOT NULL DEFAULT 'ok',
                generated_at_ms  INTEGER NOT NULL,
                active_ms        INTEGER NOT NULL,
                foreground_ms    INTEGER NOT NULL,
                data_json        TEXT NOT NULL,
                narrative        TEXT,
                headline         TEXT,
                narrative_source TEXT,
                snapshot_json    TEXT,
                copy_json        TEXT,
                UNIQUE(report_date, report_type)
            );
            ",
        )?;

        self.migrate_duration_column()?;
        self.migrate_input_columns()?;
        self.migrate_long_press()?;
        self.migrate_snoop_bundle_id()?;
        // 必须在建唯一索引之前跑：存量库里已有重复行，索引创建会因
        // UNIQUE 冲突直接失败，导致老用户升级后启动崩溃。
        self.migrate_dedup_buckets()?;
        self.migrate_import_source()?;
        self.migrate_category_seed()?;
        self.migrate_report_snapshot()?;
        self.migrate_report_headline()?;
        self.migrate_report_copy()?;
        self.migrate_key_codes()?;
        crate::app_classify::migrate_app_ids(&self.conn)?;
        Ok(())
    }

    /// 把改造前的 11 个固定枚举分类灌进 `categories` 表，并把内置规则从
    /// Rust 静态数组灌进 `builtin_rules` 表。
    ///
    /// **迁移是无损的，且不需要改写任何历史数据**：新分类的 id 直接沿用旧枚举的
    /// snake_case 字符串（`development` / `ai_assistant` / `other` …），所以
    /// `app_categories.category` 里已有的归类结果和手动覆盖天然就指向正确的
    /// 分类 id，一行都不用动。
    ///
    /// 两批种子各自打标记，只灌一次：用户删掉的分类或规则不会下次启动又长回来。
    fn migrate_category_seed(&self) -> Result<()> {
        use crate::app_classify::{builtin, SEED_CATEGORIES};

        const CATEGORIES: &str = "categories_seeded";
        const RULES: &str = "builtin_rules_seeded";
        if has_migration(&self.conn, CATEGORIES)? && has_migration(&self.conn, RULES)? {
            return Ok(());
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let seed_categories = !has_migration(&tx, CATEGORIES)?;
        let seed_rules = !has_migration(&tx, RULES)?;
        if seed_categories {
            for (i, c) in SEED_CATEGORIES.iter().enumerate() {
                tx.execute(
                    "INSERT OR IGNORE INTO categories
                        (id, name, description, hue, custom_color, is_system, is_archived, sort_order)
                     VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, ?6)",
                    rusqlite::params![c.id, c.name, c.description, c.hue, c.is_system as i64, i as i64],
                )?;
            }
            mark_migration(&tx, CATEGORIES)?;
        }

        if seed_rules {
            for (i, (kw, cat)) in builtin::SEED_RULES.iter().enumerate() {
                tx.execute(
                    "INSERT INTO builtin_rules (keyword, category_id, sort_order)
                     SELECT ?1, ?2, ?3 WHERE NOT EXISTS (
                         SELECT 1 FROM builtin_rules WHERE keyword = ?1 AND category_id = ?2
                     )",
                    rusqlite::params![kw, cat, i as i64],
                )?;
            }
            mark_migration(&tx, RULES)?;
        }
        tx.commit()?;
        if seed_categories {
            println!("✓ 已初始化 {} 个内置分类", SEED_CATEGORIES.len());
        }
        if seed_rules {
            println!("✓ 已初始化 {} 条内置分类规则", builtin::SEED_RULES.len());
        }

        Ok(())
    }

    /// 删除 (bucket_start, app_bundle_id) 完全重复的历史桶，保留 id 较小者
    /// （更早写入的那一行携带 key_details，后写入的重复行没有）。
    fn migrate_dedup_buckets(&self) -> Result<()> {
        const KEY: &str = "deduplicated_activity_buckets_v1";
        if has_migration(&self.conn, KEY)? {
            return Ok(());
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        if has_migration(&tx, KEY)? {
            return Ok(());
        }

        // 已有唯一索引的存量库已经去重。由同一事务创建索引并写标记。
        let indexed = tx
            .prepare(
                "SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'idx_bucket_unique'",
            )?
            .exists([])?;
        let removed = if indexed {
            0
        } else {
            let removed = remove_duplicate_buckets(
                &tx,
                "SELECT a.id FROM activity_buckets a WHERE EXISTS (
                     SELECT 1 FROM activity_buckets b
                     WHERE b.bucket_start = a.bucket_start
                       AND b.app_bundle_id = a.app_bundle_id AND b.id < a.id
                 )",
            )?;
            tx.execute_batch(
                "CREATE UNIQUE INDEX idx_bucket_unique ON activity_buckets(bucket_start, app_bundle_id)",
            )?;
            removed
        };

        mark_migration(&tx, KEY)?;
        tx.commit()?;
        if removed > 0 {
            println!("✓ 清理历史重复桶：{removed} 行");
        }
        Ok(())
    }

    fn migrate_snoop_bundle_id(&self) -> Result<()> {
        const KEY: &str = "snoop_bundle_id_v1";
        if has_migration(&self.conn, KEY)? {
            return Ok(());
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        if has_migration(&tx, KEY)? {
            return Ok(());
        }

        // 旧 ID 和新 ID 可能已在同一时刻各存一桶。先保留较早的桶，再改 ID，
        // 避免已经部署唯一索引的库在改名时触发冲突。
        remove_duplicate_buckets(
            &tx,
            "SELECT a.id FROM activity_buckets a
             WHERE a.app_bundle_id IN ('com.snoop.app', 'org.feedra.snoop') AND EXISTS (
                 SELECT 1 FROM activity_buckets b
                 WHERE b.bucket_start = a.bucket_start AND b.id < a.id
                   AND b.app_bundle_id IN ('com.snoop.app', 'org.feedra.snoop')
             )",
        )?;
        let changed = tx.execute(
            "UPDATE activity_buckets
             SET app_name = 'Snoop', app_bundle_id = 'org.feedra.snoop'
             WHERE app_bundle_id = 'com.snoop.app'
                OR (app_bundle_id = 'org.feedra.snoop' AND app_name != 'Snoop')",
            [],
        )?;
        mark_migration(&tx, KEY)?;
        tx.commit()?;
        if changed > 0 {
            println!(
                "✓ 迁移 Snoop 自身记录到 org.feedra.snoop / 'Snoop'：{} 行",
                changed
            );
        }
        Ok(())
    }

    fn migrate_duration_column(&self) -> Result<()> {
        let has_duration_sec: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('activity_buckets') WHERE name='duration_sec'")?
            .exists([])?;

        if has_duration_sec {
            self.conn.execute_batch(
                "
                ALTER TABLE activity_buckets RENAME COLUMN duration_sec TO duration_ms;
                UPDATE activity_buckets SET duration_ms = duration_ms * 1000;
                ",
            )?;
            println!("✓ 已迁移 duration_sec -> duration_ms");
        }
        Ok(())
    }

    /// 给存量库的 `daily_reports` 补上 `snapshot_json` 列。
    ///
    /// 不回填内容：历史报告的快照按「首次打开时按当时的分类聚合一次再固化」补
    /// （见 `report::commands::get_report`）。启动时全表回填要为每份历史报告解一遍
    /// 分类，成本压在启动路径上，而绝大多数历史报告用户再也不会打开。
    fn migrate_report_snapshot(&self) -> Result<()> {
        let has_col: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('daily_reports') WHERE name='snapshot_json'")?
            .exists([])?;

        if !has_col {
            self.conn
                .execute_batch("ALTER TABLE daily_reports ADD COLUMN snapshot_json TEXT;")?;
            println!("✓ 已添加报告快照字段 snapshot_json");
        }
        Ok(())
    }

    /// 给存量库的 `daily_reports` 补上 AI 标题列。
    ///
    /// 不回填：历史报告没有 AI 标题，前端按数据另起一句，不必为旧报告编造标题。
    fn migrate_report_headline(&self) -> Result<()> {
        let has_col: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('daily_reports') WHERE name='headline'")?
            .exists([])?;

        if !has_col {
            self.conn
                .execute_batch("ALTER TABLE daily_reports ADD COLUMN headline TEXT;")?;
            println!("✓ 已添加报告标题字段 headline");
        }
        Ok(())
    }

    /// 给存量库的 `daily_reports` 补上结构化编辑层文案列。
    ///
    /// 不回填：历史报告没有 AI 编辑层文案，前端按现有模板渲染；
    /// 只有用户手动「重新生成」才会写入新文案。
    fn migrate_report_copy(&self) -> Result<()> {
        let has_col: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('daily_reports') WHERE name='copy_json'")?
            .exists([])?;

        if !has_col {
            self.conn
                .execute_batch("ALTER TABLE daily_reports ADD COLUMN copy_json TEXT;")?;
            println!("✓ 已添加报告编辑层文案字段 copy_json");
        }
        Ok(())
    }

    fn migrate_input_columns(&self) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for (column, definition) in [
            ("mouse_back", "INTEGER NOT NULL DEFAULT 0"),
            ("mouse_forward", "INTEGER NOT NULL DEFAULT 0"),
            ("mouse_extra", "INTEGER NOT NULL DEFAULT 0"),
            ("mouse_extra_buttons", "TEXT"),
            ("input_available", "INTEGER NOT NULL DEFAULT 1"),
        ] {
            if !tx.prepare("SELECT 1 FROM pragma_table_info('activity_buckets') WHERE name=?1")?
                .exists([column])?
            {
                tx.execute_batch(&format!("ALTER TABLE activity_buckets ADD COLUMN {column} {definition}"))?;
            }
        }
        tx.commit()
    }

    /// 给存量库的 `activity_buckets` 补上长按独立统计两列。
    /// 长按与按键次数分开存储，不混入 `key_total`；历史桶的这两列恒为 0（见 tech-debt.md）。
    fn migrate_long_press(&self) -> Result<()> {
        let has_col: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('activity_buckets') WHERE name='long_press_count'")?
            .exists([])?;

        if !has_col {
            self.conn.execute_batch(
                "
                ALTER TABLE activity_buckets ADD COLUMN long_press_count INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE activity_buckets ADD COLUMN long_press_duration_ms INTEGER NOT NULL DEFAULT 0;
                ",
            )?;
            println!("✓ 已添加长按统计字段 long_press_count, long_press_duration_ms");
        }
        Ok(())
    }

    /// 为外部应用导入保留来源和汇总粒度。Tai 的记录是整点汇总，不能伪装成
    /// Snoop 的 5 秒活动桶，因此单独标记为 `source=tai` / `imported_period=hour`。
    fn migrate_import_source(&self) -> Result<()> {
        const KEY: &str = "import_source_columns_v1";
        if has_migration(&self.conn, KEY)? {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        for (column, definition) in [
            ("source", "TEXT NOT NULL DEFAULT 'snoop'"),
            ("imported_period", "TEXT"),
        ] {
            if !tx.prepare("SELECT 1 FROM pragma_table_info('activity_buckets') WHERE name=?1")?.exists([column])? {
                tx.execute_batch(&format!("ALTER TABLE activity_buckets ADD COLUMN {column} {definition}"))?;
            }
        }
        // 旧索引只有 (bucket_start, app_bundle_id)，会阻止 Tai 记录与本地记录
        // 共存。原生 Snoop 桶仍按同一业务键去重，外部来源再纳入 source。
        tx.execute_batch(
            "DROP INDEX IF EXISTS idx_bucket_unique;
             CREATE UNIQUE INDEX IF NOT EXISTS idx_bucket_unique
             ON activity_buckets(bucket_start, app_bundle_id, source);",
        )?;
        mark_migration(&tx, KEY)?;
        tx.commit()
    }

    /// 按键身份迁移：把历史 `key_details.key_code` 从旧印字/rdev Debug 名统一成 W3C `code`。
    ///
    /// 旧采集层写的是 `format!("{:?}", key)`（rdev Debug 名，如 "Num1" / "Dot" / "ShiftLeft"），
    /// 新采集层写 W3C `code`（"Digit1" / "Period" / "ShiftLeft"）。两套都能落到同一张
    /// `translate_debug_name` 表：恒等映射（"KeyA"→"KeyA"、"ShiftLeft"→"ShiftLeft"）不动，
    /// 需要改名的（"Num1"→"Digit1"、"Dot"→"Period"、"Kp1"→"Numpad1" …）直接 UPDATE。
    ///
    /// 翻译失败（媒体键 / Fn / Unknown 等旧记录，它们本不该出现在配列里）不静默丢弃，
    /// 而是按 raw 值合计归入 `unmapped_keys`，再从 key_details 删除，见【四】未映射兜底。
    ///
    fn migrate_key_codes(&self) -> Result<()> {
        use crate::key_code::translate_debug_name;

        let migrated: bool = self
            .conn
            .prepare("SELECT 1 FROM app_meta WHERE key = 'key_codes_migrated'")?
            .exists([])?;
        if migrated {
            return Ok(());
        }

        if self.conn.prepare("SELECT 1 FROM key_details LIMIT 1")?.exists([])? {
            cipher::backup_keycodes(&self.conn, &self.db_path)?;
        }

        let codes: Vec<String> = {
            let mut stmt = self
                .conn
                .prepare("SELECT DISTINCT key_code FROM key_details")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        let mut renamed = 0usize;
        let mut collected = 0usize;
        self.conn.execute_batch("BEGIN;")?;
        let result = (|| -> Result<()> {
            for code in &codes {
                match translate_debug_name(code.as_str()) {
                    Some(new_code) if new_code != code.as_str() => {
                        self.conn.execute(
                            "UPDATE key_details SET key_code = ?1 WHERE key_code = ?2",
                            rusqlite::params![new_code, code.as_str()],
                        )?;
                        renamed += 1;
                    }
                    Some(_) => {} // 恒等映射，已是新 code，无需动
                    None => {
                        let total: i64 = self.conn.query_row(
                            "SELECT COALESCE(SUM(count), 0) FROM key_details WHERE key_code = ?1",
                            [code.as_str()],
                            |row| row.get(0),
                        )?;
                        self.conn.execute(
                            "INSERT INTO unmapped_keys (raw_value, count) VALUES (?1, ?2)
                             ON CONFLICT(raw_value) DO UPDATE SET count = count + excluded.count",
                            rusqlite::params![code.as_str(), total],
                        )?;
                        self.conn
                            .execute("DELETE FROM key_details WHERE key_code = ?1", [code.as_str()])?;
                        collected += 1;
                    }
                }
            }
            self.conn.execute(
                "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('key_codes_migrated', '1')",
                [],
            )?;
            Ok(())
        })();
        match result {
            Ok(()) => self.conn.execute_batch("COMMIT;")?,
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                return Err(e);
            }
        }

        println!(
            "✓ 按键身份迁移完成：重命名 {} 个，归入未映射 {} 个",
            renamed,
            collected
        );
        Ok(())
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    fn initialized_db() -> Database {
        let db = Database::new(PathBuf::from(":memory:")).unwrap();
        // 内存库无须生成按键迁移的磁盘备份。
        db.conn
            .execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('key_codes_migrated', '1');",
            )
            .unwrap();
        db.init_schema().unwrap();
        db
    }

    fn insert_bucket(db: &Database, app_id: &str) -> i64 {
        db.conn
            .execute(
                "INSERT INTO activity_buckets (
                 bucket_start, duration_ms, app_name, app_bundle_id, key_total, mouse_left,
                 mouse_right, mouse_middle, mouse_move_dist, scroll_dist
             ) VALUES (1000, 5000, 'App', ?1, 1, 0, 0, 0, 0, 0)",
                [app_id],
            )
            .unwrap();
        let id = db.conn.last_insert_rowid();
        db.conn
            .execute(
                "INSERT INTO key_details (bucket_id, key_code, count) VALUES (?1, 'KeyA', 1)",
                [id],
            )
            .unwrap();
        id
    }

    #[test]
    fn extra_button_upgrade_keeps_old_counts_and_can_run_twice() {
        let db = Database::new(PathBuf::from(":memory:")).unwrap();
        db.conn.execute_batch(
            "CREATE TABLE activity_buckets (mouse_back INTEGER NOT NULL, mouse_forward INTEGER NOT NULL);
             INSERT INTO activity_buckets VALUES (3, 2);"
        ).unwrap();
        db.migrate_input_columns().unwrap();
        db.migrate_input_columns().unwrap();
        assert!(db.conn.query_row("SELECT input_available FROM activity_buckets", [], |row| row.get::<_, bool>(0)).unwrap());
        let counts: (i64, i64, i64, Option<String>) = db.conn.query_row(
            "SELECT mouse_back, mouse_forward, mouse_extra, mouse_extra_buttons FROM activity_buckets",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).unwrap();
        assert_eq!(counts, (3, 2, 0, None));
    }

    #[test]
    fn snoop_id_migration_handles_existing_unique_index() {
        let db = initialized_db();
        db.conn
            .execute("DELETE FROM app_meta WHERE key = 'snoop_bundle_id_v1'", [])
            .unwrap();
        let kept = insert_bucket(&db, "com.snoop.app");
        insert_bucket(&db, "org.feedra.snoop");

        db.migrate_snoop_bundle_id().unwrap();
        let buckets: (i64, String, String) = db
            .conn
            .query_row(
                "SELECT id, app_name, app_bundle_id FROM activity_buckets",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(buckets, (kept, "Snoop".into(), "org.feedra.snoop".into()));
        assert_eq!(
            db.conn
                .query_row("SELECT COUNT(*) FROM key_details", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(has_migration(&db.conn, "snoop_bundle_id_v1").unwrap());
        db.migrate_snoop_bundle_id().unwrap();
    }

    #[test]
    fn dedup_migration_rolls_back_child_deletes_and_retries() {
        let db = initialized_db();
        db.conn
            .execute_batch(
                "DROP INDEX idx_bucket_unique;
             DELETE FROM app_meta WHERE key = 'deduplicated_activity_buckets_v1';
             CREATE TRIGGER abort_dedup BEFORE DELETE ON activity_buckets
                 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;",
            )
            .unwrap();
        let kept = insert_bucket(&db, "old.app");
        insert_bucket(&db, "old.app");

        assert!(db.migrate_dedup_buckets().is_err());
        assert!(!has_migration(&db.conn, "deduplicated_activity_buckets_v1").unwrap());
        let key_count = || {
            db.conn
                .query_row("SELECT COUNT(*) FROM key_details", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert_eq!(key_count(), 2);
        db.conn.execute_batch("DROP TRIGGER abort_dedup").unwrap();
        db.migrate_dedup_buckets().unwrap();

        assert_eq!(key_count(), 1);
        assert_eq!(
            db.conn
                .query_row("SELECT id FROM activity_buckets", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            kept
        );
        assert!(has_migration(&db.conn, "deduplicated_activity_buckets_v1").unwrap());
        assert!(db
            .conn
            .execute_batch(
                "INSERT INTO activity_buckets (
                 bucket_start, duration_ms, app_name, app_bundle_id, key_total, mouse_left,
                 mouse_right, mouse_middle, mouse_move_dist, scroll_dist
             ) VALUES (1000, 5000, 'App', 'old.app', 1, 0, 0, 0, 0, 0)",
            )
            .is_err());
    }

    #[test]
    fn range_key_lookup_uses_time_and_covering_indexes() {
        let db = initialized_db();
        let mut stmt = db
            .conn
            .prepare(
                "EXPLAIN QUERY PLAN
             SELECT SUM(kd.count) FROM activity_buckets ab
             JOIN key_details kd ON kd.bucket_id = ab.id
             WHERE ab.bucket_start >= ?1 AND ab.bucket_start < ?2 AND kd.key_code = ?3",
            )
            .unwrap();
        let plan = stmt
            .query_map(rusqlite::params![0, 2000, "KeyA"], |row| {
                row.get::<_, String>(3)
            })
            .unwrap()
            .collect::<Result<Vec<_>>>()
            .unwrap();
        assert!(
            plan.iter().any(|line| line.contains("SEARCH ab")
                && line.contains("bucket_start>? AND bucket_start<?")),
            "{plan:?}"
        );
        assert!(
            plan.iter()
                .any(|line| line.contains("COVERING INDEX idx_key_details_covering")),
            "{plan:?}"
        );
    }
}
