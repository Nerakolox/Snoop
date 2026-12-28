use super::{
    random_id, token_digest, ClearRangeResult, ExportSiteRecord, Identity, RawSiteFact, Rules,
    SourceMetadata, MAX_SAFE_INTEGER,
};
use crate::app_identity::canonical_id;
use crate::browser_fusion::{bundle_ids_equal, classify_browser_family};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use snoop_browser_native_bridge::BrowserHint;
use std::path::Path;
use subtle::ConstantTimeEq;

const APPLICATION_ID: i64 = 0x534E4252; // SNBR
const SCHEMA_VERSION: i64 = 4;
const MAX_SITE_ICON_QUERY: usize = 200;
const SNAPSHOT_MERGE_GAP_MS: i64 = 12 * 60 * 60 * 1000;

pub(super) struct Store {
    conn: Connection,
    pub desktop_id: String,
    // All writers share the receiver mutex. Only in-flight calculations need
    // this generation, so it doesn't need to survive a process restart.
    pub report_revision: u64,
}

#[derive(Clone)]
pub(super) struct Binding {
    pub source_id: String,
    pub stream_id: String,
    pub acked_through: i64,
}

pub(super) struct Source {
    pub source_id: String,
    pub origin: String,
    pub binding_active: bool,
    pub record_count: i64,
    pub last_sync_at: Option<i64>,
    pub conflict_ms: i64,
    pub rules_acked_through: i64,
    pub detected_bundle_id: Option<String>,
    pub detected_family: Option<String>,
    pub manual_bundle_id: Option<String>,
    pub label: Option<String>,
}

// 老版本浏览器绑定仍保存原始路径。状态和融合计算读到同一 ID，
// 无需改写历史绑定或触发用户手动重新选择。
fn read_browser_id(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Option<String>> {
    Ok(row.get::<_, Option<String>>(index)?.map(|raw| canonical_id(&raw).into_owned()))
}

pub(super) enum Item {
    Skip {
        seq: i64,
    },
    Fact {
        seq: i64,
        domain: String,
        started_at: i64,
        ended_at: i64,
        // When the user explicitly asked for this history, absent for normal sync.
        imported_at: Option<i64>,
    },
}

impl Item {
    pub fn seq(&self) -> i64 {
        match self {
            Self::Skip { seq } | Self::Fact { seq, .. } => *seq,
        }
    }
}

impl Store {
    pub fn new(dir: &Path, paused: bool) -> Result<Self, String> {
        let mut conn = crate::db::open_side_database(&dir.join("browser.db"))
            .map_err(|_| "无法打开网站记录库")?;
        let tx = conn.transaction().map_err(|_| "无法初始化网站记录库")?;
        let version: i64 = tx
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(|_| "无法读取网站记录库版本")?;
        let application_id: i64 = tx
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .map_err(|_| "无法读取网站记录库标识")?;
        match (version, application_id) {
            (0, 0) => {
                let table_count: i64 = tx
                    .query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))
                    .map_err(|_| "无法读取网站记录库")?;
                if table_count != 0 {
                    return Err("无法识别网站记录库".into());
                }
                tx.execute_batch(
                    "CREATE TABLE browser_meta (
                        desktop_id TEXT NOT NULL,
                        rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
                        paused INTEGER NOT NULL CHECK (paused IN (0, 1))
                    );
                    CREATE TABLE browser_sources (
                        source_id TEXT PRIMARY KEY,
                        origin TEXT NOT NULL,
                        installation_id TEXT NOT NULL,
                        profile_instance_id TEXT NOT NULL,
                        last_sync_at INTEGER,
                        conflict_ms INTEGER NOT NULL DEFAULT 0,
                        detected_bundle_id TEXT,
                        detected_family TEXT,
                        manual_bundle_id TEXT,
                        label TEXT,
                        UNIQUE (origin, installation_id, profile_instance_id)
                    );
                    CREATE TABLE sync_streams (
                        source_id TEXT PRIMARY KEY REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                        stream_id TEXT UNIQUE NOT NULL,
                        token_hash BLOB NOT NULL,
                        acked_through INTEGER NOT NULL DEFAULT 0,
                        rules_acked_through INTEGER NOT NULL DEFAULT 0
                    );
                    CREATE TABLE site_facts (
                        source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                        stream_id TEXT NOT NULL,
                        seq INTEGER NOT NULL,
                        part INTEGER NOT NULL,
                        domain TEXT NOT NULL,
                        started_at INTEGER NOT NULL,
                        ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                        PRIMARY KEY (source_id, stream_id, seq, part)
                    );
                    CREATE INDEX idx_site_facts_source_start ON site_facts(source_id, started_at);
                    CREATE INDEX idx_site_facts_time ON site_facts(started_at, ended_at);
                    CREATE TABLE desktop_ignored_domains (
                        rule TEXT PRIMARY KEY,
                        created_at INTEGER NOT NULL
                    );
                    CREATE TABLE browser_report_snapshots (
                        report_date TEXT NOT NULL,
                        report_type TEXT NOT NULL CHECK (report_type IN ('day', 'week', 'month')),
                        generated_at_ms INTEGER NOT NULL,
                        snapshot_json TEXT NOT NULL,
                        PRIMARY KEY (report_date, report_type)
                    );
                    CREATE TABLE IF NOT EXISTS site_icons (
                        domain TEXT PRIMARY KEY,
                        png BLOB NOT NULL,
                        updated_at INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS cleared_ranges (
                        source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                        started_at INTEGER NOT NULL,
                        ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                        cleared_at INTEGER NOT NULL
                    );"
                ).map_err(|_| "无法创建网站记录表")?;
                tx.execute(
                    "INSERT INTO browser_meta VALUES (?1, 1, ?2)",
                    params![random_id(16)?, paused],
                )
                .map_err(|_| "无法写入网站记录库标识")?;
                tx.pragma_update(None, "application_id", APPLICATION_ID)
                    .map_err(|_| "无法保存网站记录库标识")?;
                tx.pragma_update(None, "user_version", SCHEMA_VERSION)
                    .map_err(|_| "无法保存网站记录库版本")?;
            }
            (1, APPLICATION_ID) => {
                tx.execute_batch(
                    "ALTER TABLE browser_sources ADD COLUMN detected_bundle_id TEXT;
                    ALTER TABLE browser_sources ADD COLUMN detected_family TEXT;
                    ALTER TABLE browser_sources ADD COLUMN manual_bundle_id TEXT;
                    ALTER TABLE browser_sources ADD COLUMN label TEXT;
                    CREATE TABLE IF NOT EXISTS desktop_ignored_domains (
                        rule TEXT PRIMARY KEY,
                        created_at INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS browser_report_snapshots (
                        report_date TEXT NOT NULL,
                        report_type TEXT NOT NULL CHECK (report_type IN ('day', 'week', 'month')),
                        generated_at_ms INTEGER NOT NULL,
                        snapshot_json TEXT NOT NULL,
                        PRIMARY KEY (report_date, report_type)
                    );
                    CREATE INDEX IF NOT EXISTS idx_site_facts_time ON site_facts(started_at, ended_at);
                    CREATE TABLE IF NOT EXISTS site_icons (
                        domain TEXT PRIMARY KEY,
                        png BLOB NOT NULL,
                        updated_at INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS cleared_ranges (
                        source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                        started_at INTEGER NOT NULL,
                        ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                        cleared_at INTEGER NOT NULL
                    );"
                ).map_err(|_| "无法升级网站记录库结构")?;
                tx.pragma_update(None, "user_version", SCHEMA_VERSION)
                    .map_err(|_| "无法保存网站记录库版本")?;
            }
            (2 | 3, APPLICATION_ID) => {
                tx.execute_batch(
                    "CREATE TABLE IF NOT EXISTS site_icons (
                        domain TEXT PRIMARY KEY,
                        png BLOB NOT NULL,
                        updated_at INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS cleared_ranges (
                        source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                        started_at INTEGER NOT NULL,
                        ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                        cleared_at INTEGER NOT NULL
                    );"
                ).map_err(|_| "无法升级网站记录库结构")?;
                tx.pragma_update(None, "user_version", SCHEMA_VERSION)
                    .map_err(|_| "无法保存网站记录库版本")?;
            }
            (SCHEMA_VERSION, APPLICATION_ID) => {}
            _ => return Err("无法识别网站记录库版本".into()),
        }
        let desktop_id: String = tx
            .query_row("SELECT desktop_id FROM browser_meta", [], |row| row.get(0))
            .map_err(|_| "无法读取桌面实例标识")?;
        tx.commit().map_err(|_| "无法提交网站记录库初始化")?;
        let mut store = Self {
            conn,
            desktop_id,
            report_revision: 0,
        };
        store
            .refresh_rules(paused)
            .map_err(|_| "无法更新网站采集规则")?;
        Ok(store)
    }

    pub fn ignored_domains(&self) -> rusqlite::Result<Vec<String>> {
        ignored_domains_in(&self.conn)
    }

    pub fn refresh_rules(&mut self, paused: bool) -> rusqlite::Result<Rules> {
        let (mut version, previous): (i64, bool) = self.conn.query_row(
            "SELECT rules_version, paused FROM browser_meta",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if previous != paused {
            if version >= MAX_SAFE_INTEGER {
                return Err(rusqlite::Error::InvalidQuery);
            }
            version += 1;
            self.conn.execute(
                "UPDATE browser_meta SET rules_version=?1, paused=?2",
                params![version, paused],
            )?;
        }
        let ignored_domains = self.ignored_domains()?;
        Ok(Rules {
            rules_version: version,
            paused,
            ignored_domains,
        })
    }

    pub fn set_ignored_domains(&mut self, rules: &[String], now: i64) -> rusqlite::Result<bool> {
        let tx = self.conn.transaction()?;
        let existing = ignored_domains_in(&tx)?;
        if existing == rules {
            return Ok(false);
        }
        let version: i64 = tx.query_row("SELECT rules_version FROM browser_meta", [], |r| {
            r.get(0)
        })?;
        if version >= MAX_SAFE_INTEGER {
            return Err(rusqlite::Error::InvalidQuery);
        }
        tx.execute("DELETE FROM desktop_ignored_domains", [])?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO desktop_ignored_domains (rule, created_at) VALUES (?1, ?2)",
            )?;
            for rule in rules {
                stmt.execute(params![rule, now])?;
            }
        }
        tx.execute(
            "UPDATE browser_meta SET rules_version=?1",
            params![version + 1],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn source_id(&self, identity: &Identity) -> rusqlite::Result<Option<String>> {
        source_id(&self.conn, identity)
    }

    pub fn pair(
        &mut self,
        identity: &Identity,
        suggested_id: &str,
        stream_id: &str,
        token: &str,
        browser: Option<&BrowserHint>,
    ) -> rusqlite::Result<Binding> {
        let tx = self.conn.transaction()?;
        let detected_bundle_id = browser.and_then(|hint| hint.bundle_id.as_deref());
        let detected_family = browser.and_then(|hint| hint.family.as_deref());
        let (source_id, changed) = match source_id(&tx, identity)? {
            Some(id) => {
                let changed = update_detected_browser(&tx, &id, detected_bundle_id, detected_family)?;
                (id, changed)
            }
            None => {
                tx.execute(
                    "INSERT INTO browser_sources
                        (source_id, origin, installation_id, profile_instance_id, detected_bundle_id, detected_family)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        suggested_id,
                        identity.origin,
                        identity.installation_id,
                        identity.profile_instance_id,
                        detected_bundle_id,
                        detected_family,
                    ],
                )?;
                (suggested_id.to_owned(), true)
            }
        };
        tx.execute("DELETE FROM sync_streams WHERE source_id=?1", [&source_id])?;
        tx.execute(
            "INSERT INTO sync_streams (source_id, stream_id, token_hash) VALUES (?1, ?2, ?3)",
            params![source_id, stream_id, token_digest(token).as_slice()],
        )?;
        tx.commit()?;
        if changed {
            self.report_revision += 1;
        }
        Ok(Binding {
            source_id,
            stream_id: stream_id.to_owned(),
            acked_through: 0,
        })
    }

    pub fn resume(
        &mut self,
        identity: &Identity,
        source_id: &str,
        stream_id: &str,
        token: &str,
        browser: Option<&BrowserHint>,
    ) -> rusqlite::Result<Option<Binding>> {
        let stored = self.conn.query_row(
            "SELECT st.token_hash, st.acked_through FROM sync_streams st
             JOIN browser_sources s ON s.source_id = st.source_id
             WHERE s.source_id=?1 AND st.stream_id=?2 AND s.origin=?3 AND s.installation_id=?4 AND s.profile_instance_id=?5",
            params![source_id, stream_id, identity.origin, identity.installation_id, identity.profile_instance_id],
            |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, i64>(1)?)),
        ).optional()?;
        let Some((digest, acked_through)) = stored else {
            return Ok(None);
        };
        if !bool::from(digest.as_slice().ct_eq(&token_digest(token))) {
            return Ok(None);
        }
        let detected_bundle_id = browser.and_then(|hint| hint.bundle_id.as_deref());
        let detected_family = browser.and_then(|hint| hint.family.as_deref());
        if detected_bundle_id.is_some() || detected_family.is_some() {
            let tx = self.conn.transaction()?;
            let changed = update_detected_browser(&tx, source_id, detected_bundle_id, detected_family)?;
            tx.commit()?;
            if changed {
                self.report_revision += 1;
            }
        }
        Ok(Some(Binding {
            source_id: source_id.to_owned(),
            stream_id: stream_id.to_owned(),
            acked_through,
        }))
    }

    pub fn update_source(
        &mut self,
        source_id: &str,
        label: Option<Option<&str>>,
        manual_bundle_id: Option<Option<&str>>,
    ) -> rusqlite::Result<bool> {
        let tx = self.conn.transaction()?;
        let existing_manual: Option<Option<String>> = tx
            .query_row(
                "SELECT manual_bundle_id FROM browser_sources WHERE source_id=?1",
                [source_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(existing_manual) = existing_manual else {
            return Ok(false);
        };
        if let Some(new_label) = label {
            tx.execute(
                "UPDATE browser_sources SET label=?2 WHERE source_id=?1",
                params![source_id, new_label],
            )?;
        }
        let changed = manual_bundle_id.is_some_and(|new| {
            !same_bundle(existing_manual.as_deref(), new)
        });
        if changed {
            tx.execute(
                "UPDATE browser_sources SET manual_bundle_id=?2 WHERE source_id=?1",
                params![source_id, manual_bundle_id.flatten()],
            )?;
            delete_snapshots_for_facts(&tx, Some(source_id), None)?;
        }
        tx.commit()?;
        if changed {
            self.report_revision += 1;
        }
        Ok(true)
    }

    pub fn ack_rules(&self, binding: &Binding, rules_version: i64) -> rusqlite::Result<()> {
        let changed = self.conn.execute(
            "UPDATE sync_streams SET rules_acked_through=?3 WHERE source_id=?1 AND stream_id=?2",
            params![binding.source_id, binding.stream_id, rules_version],
        )?;
        if changed != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    }

    pub fn commit_batch(
        &mut self,
        binding: &Binding,
        items: &[Item],
        now: i64,
    ) -> rusqlite::Result<i64> {
        let tx = self.conn.transaction()?;
        let current: i64 = tx.query_row(
            "SELECT acked_through FROM sync_streams WHERE source_id=?1 AND stream_id=?2",
            params![binding.source_id, binding.stream_id],
            |row| row.get(0),
        )?;
        if current != binding.acked_through {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let mut acked = current;
        let mut conflict = 0i64;
        let mut inserted = Vec::new();
        for item in items.iter().filter(|item| item.seq() > current) {
            if item.seq() != acked + 1 {
                return Err(rusqlite::Error::InvalidQuery);
            }
            if let Item::Fact {
                seq,
                domain,
                started_at,
                ended_at,
                imported_at,
            } = item
            {
                conflict = (conflict
                    + insert_uncovered(
                        &tx,
                        binding,
                        *seq,
                        domain,
                        *started_at,
                        *ended_at,
                        *imported_at,
                        &mut inserted,
                    )?)
                .min(MAX_SAFE_INTEGER);
            }
            acked = item.seq();
        }
        if acked > current {
            tx.execute(
                "UPDATE sync_streams SET acked_through=?3 WHERE source_id=?1 AND stream_id=?2",
                params![binding.source_id, binding.stream_id, acked],
            )?;
            tx.execute(
                "UPDATE browser_sources SET last_sync_at=?2, conflict_ms=min(?3, conflict_ms+?4) WHERE source_id=?1",
                params![binding.source_id, now, MAX_SAFE_INTEGER, conflict],
            )?;
        }
        let changed = !inserted.is_empty();
        delete_overlapping_snapshots(&tx, inserted)?;
        tx.commit()?;
        if changed {
            self.report_revision += 1;
        }
        Ok(acked)
    }

    pub fn revoke(&self, source_id: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("DELETE FROM sync_streams WHERE source_id=?1", [source_id])?;
        Ok(())
    }

    pub fn clear(&mut self, source_id: Option<&str>) -> rusqlite::Result<()> {
        // Cascades remove streams, progress and facts in one SQLite transaction.
        let tx = self.conn.transaction()?;
        if let Some(id) = source_id {
            delete_snapshots_for_facts(&tx, Some(id), None)?;
            tx.execute("DELETE FROM browser_sources WHERE source_id=?1", [id])?;
        } else {
            tx.execute("DELETE FROM browser_sources", [])?;
            tx.execute("DELETE FROM browser_report_snapshots", [])?;
        }
        prune_orphan_site_icons(&tx)?;
        tx.commit()?;
        self.report_revision += 1;
        Ok(())
    }

    pub fn clear_range(
        &mut self,
        start_ms: i64,
        end_ms: i64,
        source_id: Option<&str>,
        now: i64,
    ) -> rusqlite::Result<ClearRangeResult> {
        let tx = self.conn.transaction()?;
        delete_snapshots_for_facts(&tx, source_id, Some((start_ms, end_ms)))?;
        let deleted_records = match source_id {
            Some(id) => tx.execute(
                "DELETE FROM site_facts WHERE source_id=?1 AND started_at>=?2 AND ended_at<=?3",
                params![id, start_ms, end_ms],
            )?,
            None => tx.execute(
                "DELETE FROM site_facts WHERE started_at>=?1 AND ended_at<=?2",
                params![start_ms, end_ms],
            )?,
        } as u64;

        let overlapping: Vec<(String, String, i64, i64, String, i64, i64)> = match source_id {
            Some(id) => {
                let mut stmt = tx.prepare(
                    "SELECT source_id, stream_id, seq, part, domain, started_at, ended_at
                     FROM site_facts
                     WHERE source_id=?1 AND ended_at>?2 AND started_at<?3",
                )?;
                let rows = stmt.query_map(params![id, start_ms, end_ms], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                })?;
                rows.collect::<rusqlite::Result<_>>()?
            }
            None => {
                let mut stmt = tx.prepare(
                    "SELECT source_id, stream_id, seq, part, domain, started_at, ended_at
                     FROM site_facts
                     WHERE ended_at>?1 AND started_at<?2",
                )?;
                let rows = stmt.query_map(params![start_ms, end_ms], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                })?;
                rows.collect::<rusqlite::Result<_>>()?
            }
        };

        let mut trimmed_records = 0u64;
        for (src, stream_id, seq, part, domain, f_start, f_end) in overlapping {
            if f_start < start_ms && f_end > end_ms {
                tx.execute(
                    "UPDATE site_facts SET ended_at=?5
                     WHERE source_id=?1 AND stream_id=?2 AND seq=?3 AND part=?4",
                    params![src, stream_id, seq, part, start_ms],
                )?;
                let next_part: i64 = tx.query_row(
                    "SELECT COALESCE(MAX(part), -1) + 1 FROM site_facts
                     WHERE source_id=?1 AND stream_id=?2 AND seq=?3",
                    params![src, stream_id, seq],
                    |row| row.get(0),
                )?;
                tx.execute(
                    "INSERT INTO site_facts (source_id, stream_id, seq, part, domain, started_at, ended_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![src, stream_id, seq, next_part, domain, end_ms, f_end],
                )?;
                trimmed_records += 1;
            } else if f_start < start_ms && f_end <= end_ms {
                tx.execute(
                    "UPDATE site_facts SET ended_at=?5
                     WHERE source_id=?1 AND stream_id=?2 AND seq=?3 AND part=?4",
                    params![src, stream_id, seq, part, start_ms],
                )?;
                trimmed_records += 1;
            } else if f_start >= start_ms && f_end > end_ms {
                tx.execute(
                    "UPDATE site_facts SET started_at=?5
                     WHERE source_id=?1 AND stream_id=?2 AND seq=?3 AND part=?4",
                    params![src, stream_id, seq, part, end_ms],
                )?;
                trimmed_records += 1;
            }
        }

        // A page still open or an offline queue may upload this time again later.
        // Never cover the future, or clearing today would block the rest of it.
        let cleared_end = end_ms.min(now);
        if start_ms < cleared_end {
            tx.execute(
                "DELETE FROM cleared_ranges
                 WHERE started_at>=?1 AND ended_at<=?2 AND (?3 IS NULL OR source_id=?3)",
                params![start_ms, cleared_end, source_id],
            )?;
            tx.execute(
                "INSERT INTO cleared_ranges (source_id, started_at, ended_at, cleared_at)
                 SELECT source_id, ?1, ?2, ?3 FROM browser_sources
                 WHERE ?4 IS NULL OR source_id=?4",
                params![start_ms, cleared_end, now, source_id],
            )?;
        }

        prune_orphan_site_icons(&tx)?;
        tx.commit()?;
        self.report_revision += 1;
        Ok(ClearRangeResult {
            deleted_records,
            trimmed_records,
        })
    }

    pub fn sources(&self) -> rusqlite::Result<Vec<Source>> {
        let mut stmt = self.conn.prepare(
            "SELECT s.source_id, s.origin, st.source_id IS NOT NULL,
                    (SELECT count(*) FROM site_facts f WHERE f.source_id=s.source_id),
                    s.last_sync_at, s.conflict_ms, coalesce(st.rules_acked_through,0),
                    s.detected_bundle_id, s.detected_family, s.manual_bundle_id, s.label
             FROM browser_sources s LEFT JOIN sync_streams st ON s.source_id=st.source_id
             ORDER BY s.last_sync_at DESC, s.source_id",
        )?;
        let sources = stmt.query_map([], |row| {
            Ok(Source {
                source_id: row.get(0)?,
                origin: row.get(1)?,
                binding_active: row.get(2)?,
                record_count: row.get(3)?,
                last_sync_at: row.get(4)?,
                conflict_ms: row.get(5)?,
                rules_acked_through: row.get(6)?,
                detected_bundle_id: read_browser_id(row, 7)?,
                detected_family: row.get(8)?,
                manual_bundle_id: read_browser_id(row, 9)?,
                label: row.get(10)?,
            })
        })?;
        sources.collect()
    }

    pub fn source_metadata(&self) -> rusqlite::Result<Vec<SourceMetadata>> {
        read_sources(&self.conn)
    }

    pub fn availability(&self) -> rusqlite::Result<(bool, bool)> {
        let has_sources: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_sources)",
            [],
            |row| row.get(0),
        )?;
        let has_records: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM site_facts)",
            [],
            |row| row.get(0),
        )?;
        Ok((has_sources, has_records))
    }

    pub fn load_fusion_inputs(
        &self,
        start_ms: i64,
        end_ms: i64,
    ) -> rusqlite::Result<(Vec<SourceMetadata>, Vec<RawSiteFact>)> {
        read_inputs(&self.conn, start_ms, end_ms)
    }

    pub fn export_records(
        &self,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        source_id: Option<&str>,
    ) -> rusqlite::Result<(String, Vec<ExportSiteRecord>)> {
        let today: String =
            self.conn
                .query_row("SELECT date('now', 'localtime')", [], |row| row.get(0))?;
        let mut stmt = self.conn.prepare(
            "SELECT f.source_id,
                    COALESCE(s.manual_bundle_id, s.detected_bundle_id, s.detected_family, ''),
                    f.domain, f.started_at, f.ended_at
             FROM site_facts f
             JOIN browser_sources s ON s.source_id = f.source_id
             WHERE (?1 IS NULL OR f.ended_at > ?1)
               AND (?2 IS NULL OR f.started_at < ?2)
               AND (?3 IS NULL OR f.source_id = ?3)
             ORDER BY f.started_at ASC, f.source_id ASC, f.seq ASC, f.part ASC",
        )?;
        let rows = stmt.query_map(params![start_ms, end_ms, source_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        let mut records = Vec::new();
        for row in rows {
            let (src, browser, domain, raw_start, raw_end) = row?;
            let eff_start = start_ms.map_or(raw_start, |s| raw_start.max(s));
            let eff_end = end_ms.map_or(raw_end, |e| raw_end.min(e));
            if eff_end > eff_start {
                records.push(ExportSiteRecord {
                    source_id: src,
                    browser,
                    domain,
                    started_at: eff_start,
                    ended_at: eff_end,
                    duration_ms: eff_end - eff_start,
                });
            }
        }
        Ok((today, records))
    }

    pub fn get_report_snapshot(
        &self,
        report_date: &str,
        report_type: &str,
    ) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT snapshot_json FROM browser_report_snapshots
                 WHERE report_date=?1 AND report_type=?2",
                params![report_date, report_type],
                |row| row.get(0),
            )
            .optional()
    }

    pub fn save_report_snapshot(
        &self,
        report_date: &str,
        report_type: &str,
        generated_at_ms: i64,
        snapshot_json: &str,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO browser_report_snapshots
                (report_date, report_type, generated_at_ms, snapshot_json)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(report_date, report_type) DO UPDATE SET
                generated_at_ms = excluded.generated_at_ms,
                snapshot_json = excluded.snapshot_json",
            params![report_date, report_type, generated_at_ms, snapshot_json],
        )?;
        Ok(())
    }

    pub fn delete_report_snapshot(
        &self,
        report_date: &str,
        report_type: &str,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "DELETE FROM browser_report_snapshots WHERE report_date=?1 AND report_type=?2",
            params![report_date, report_type],
        )?;
        Ok(())
    }

    pub fn upsert_site_icons(
        &mut self,
        icons: &[(String, Vec<u8>)],
        now: i64,
    ) -> rusqlite::Result<()> {
        if icons.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO site_icons (domain, png, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(domain) DO UPDATE SET
                     png = excluded.png,
                     updated_at = excluded.updated_at",
            )?;
            for (domain, png) in icons {
                stmt.execute(params![domain, png, now])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_site_icons(&self, domains: &[String]) -> rusqlite::Result<Vec<(String, Vec<u8>)>> {
        let mut unique: Vec<&str> = Vec::new();
        for domain in domains {
            let trimmed = domain.trim();
            if trimmed.is_empty() || unique.contains(&trimmed) {
                continue;
            }
            unique.push(trimmed);
            if unique.len() >= MAX_SITE_ICON_QUERY {
                break;
            }
        }
        if unique.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = std::iter::repeat_n("?", unique.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT domain, png FROM site_icons WHERE domain IN ({placeholders})"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(unique.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        rows.collect()
    }
}

fn prune_orphan_site_icons(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM site_icons
         WHERE domain NOT IN (SELECT DISTINCT domain FROM site_facts)",
        [],
    )?;
    Ok(())
}

fn same_bundle(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => bundle_ids_equal(a, b),
        (None, None) => true,
        _ => false,
    }
}

fn update_detected_browser(
    tx: &Transaction<'_>,
    source_id: &str,
    bundle: Option<&str>,
    family: Option<&str>,
) -> rusqlite::Result<bool> {
    if bundle.is_none() && family.is_none() {
        return Ok(false);
    }
    let (old_bundle, old_family, automatic): (Option<String>, Option<String>, bool) = tx.query_row(
        "SELECT detected_bundle_id, detected_family, manual_bundle_id IS NULL
         FROM browser_sources WHERE source_id = ?1",
        [source_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    // A family-only hint (e.g. a long Windows path) can reuse a previously
    // detected path only if that path belongs to the same family.
    let family = family.or_else(|| bundle.and_then(classify_browser_family));
    let bundle = bundle.or_else(|| {
        old_bundle.as_deref().filter(|id| {
            classify_browser_family(id).or(old_family.as_deref()) == family
        })
    });
    if same_bundle(old_bundle.as_deref(), bundle) && old_family.as_deref() == family {
        return Ok(false);
    }
    tx.execute(
        "UPDATE browser_sources SET detected_bundle_id = ?2, detected_family = ?3 WHERE source_id = ?1",
        params![source_id, bundle, family],
    )?;
    // Record the new hint while a manual override masks it. Removing the
    // override later invalidates the corresponding reports.
    if automatic {
        delete_snapshots_for_facts(tx, Some(source_id), None)?;
    }
    Ok(automatic)
}

// Run before deleting or trimming facts. Within a source facts never overlap,
// so a single indexed predecessor lookup tells us whether a report contains
// any affected time, even if a source has years of history and long gaps.
fn delete_snapshots_for_facts(
    tx: &Transaction<'_>,
    source_id: Option<&str>,
    range: Option<(i64, i64)>,
) -> rusqlite::Result<()> {
    let (start, end) = range.unwrap_or((i64::MIN, i64::MAX));
    tx.execute(
        "WITH periods AS (
             SELECT report_date, report_type,
                    max(?2, CAST(strftime('%s', report_date, 'utc') AS INTEGER) * 1000) AS lo,
                    min(?3, CAST(strftime('%s', report_date,
                      CASE report_type WHEN 'day' THEN '+1 day' WHEN 'week' THEN '+7 days' ELSE '+1 month' END,
                      'utc') AS INTEGER) * 1000) AS hi
             FROM browser_report_snapshots
         )
         DELETE FROM browser_report_snapshots WHERE (report_date, report_type) IN (
             SELECT report_date, report_type FROM periods p
             WHERE p.lo < p.hi AND EXISTS (
                 SELECT 1 FROM browser_sources s
                 WHERE (?1 IS NULL OR s.source_id = ?1)
                   AND (SELECT f.ended_at FROM site_facts f
                        WHERE f.source_id = s.source_id AND f.started_at < p.hi
                        ORDER BY f.started_at DESC LIMIT 1) > p.lo
             )
         )",
        params![source_id, start, end],
    )?;
    Ok(())
}

// Late facts make stored report snapshots too low. Drop only the periods they
// touch, using the same SQLite local midnights as `browser_fusion`.
fn delete_overlapping_snapshots(
    tx: &Transaction<'_>,
    mut inserted: Vec<(i64, i64)>,
) -> rusqlite::Result<()> {
    if inserted.is_empty() {
        return Ok(());
    }
    // A gap shorter than any local day cannot skip a whole period, so merging
    // across it stays exact and a usual batch needs a single DELETE.
    inserted.sort_unstable();
    let mut spans: Vec<(i64, i64)> = Vec::new();
    for (start, end) in inserted {
        match spans.last_mut() {
            Some(last) if start - last.1 < SNAPSHOT_MERGE_GAP_MS => last.1 = last.1.max(end),
            _ => spans.push((start, end)),
        }
    }
    // The date bounds only narrow the primary key scan (a month starts at most
    // 31 days earlier). The millisecond comparison decides.
    let mut stmt = tx.prepare(
        "DELETE FROM browser_report_snapshots
         WHERE report_date BETWEEN date(?1 / 1000, 'unixepoch', 'localtime', '-32 days')
                               AND date(?2 / 1000, 'unixepoch', 'localtime', '+1 day')
           AND CAST(strftime('%s', report_date, 'utc') AS INTEGER) * 1000 < ?2
           AND CAST(strftime('%s', report_date,
                   CASE report_type WHEN 'day' THEN '+1 day' WHEN 'week' THEN '+7 days' ELSE '+1 month' END,
                   'utc') AS INTEGER) * 1000 > ?1",
    )?;
    for (start, end) in spans {
        stmt.execute(params![start, end])?;
    }
    Ok(())
}

pub(crate) fn ignored_domains_in(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT rule FROM desktop_ignored_domains ORDER BY rule ASC")?;
    let rows = stmt.query_map([], |row| row.get(0))?;
    rows.collect()
}

fn source_id(conn: &Connection, identity: &Identity) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT source_id FROM browser_sources WHERE origin=?1 AND installation_id=?2 AND profile_instance_id=?3",
        params![identity.origin, identity.installation_id, identity.profile_instance_id],
        |row| row.get(0),
    )
    .optional()
}

// Committed facts are immutable and non-overlapping within a source, regardless
// of stream. Only the uncovered intervals can become facts under a new seq.
// Time the user cleared stays empty unless they asked for the history afterwards.
// New intervals are appended to `inserted`; the return value is the conflicting time.
#[allow(clippy::too_many_arguments)]
fn insert_uncovered(
    tx: &Transaction<'_>,
    binding: &Binding,
    seq: i64,
    domain: &str,
    start: i64,
    end: i64,
    imported_at: Option<i64>,
    inserted: &mut Vec<(i64, i64)>,
) -> rusqlite::Result<i64> {
    let read_interval = |row: &rusqlite::Row<'_>| -> rusqlite::Result<(i64, i64, Option<String>)> {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    };
    let predecessor = tx
        .query_row(
            "SELECT started_at,ended_at,domain FROM site_facts WHERE source_id=?1 AND started_at<=?2 ORDER BY started_at DESC LIMIT 1",
            params![binding.source_id, start],
            read_interval,
        )
        .optional()?
        .filter(|(_, ended_at, _)| *ended_at > start);
    let mut stmt = tx.prepare(
        "SELECT started_at,ended_at,domain FROM site_facts WHERE source_id=?1 AND started_at>?2 AND started_at<?3 ORDER BY started_at",
    )?;
    let following = stmt.query_map(params![binding.source_id, start, end], read_interval)?;
    let mut cleared_stmt = tx.prepare(
        "SELECT started_at,ended_at,NULL FROM cleared_ranges WHERE source_id=?1 AND ended_at>?2 AND started_at<?3 AND cleared_at>?4",
    )?;
    let cleared = cleared_stmt.query_map(
        params![binding.source_id, start, end, imported_at.unwrap_or(-1)],
        read_interval,
    )?;
    let mut intervals: Vec<_> = predecessor
        .into_iter()
        .map(Ok)
        .chain(following)
        .chain(cleared)
        .collect::<rusqlite::Result<_>>()?;
    intervals.sort_by_key(|(started_at, _, _)| *started_at);
    let mut cursor = start;
    let mut part = 0i64;
    let mut conflict = 0i64;
    let mut insert = tx.prepare(
        "INSERT INTO site_facts (source_id,stream_id,seq,part,domain,started_at,ended_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
    )?;
    for (existing_start, existing_end, existing_domain) in intervals {
        if cursor < existing_start {
            insert.execute(params![
                binding.source_id,
                binding.stream_id,
                seq,
                part,
                domain,
                cursor,
                existing_start
            ])?;
            inserted.push((cursor, existing_start));
            part += 1;
        }
        if existing_domain.is_some_and(|existing| existing != domain) {
            conflict += existing_end.min(end) - existing_start.max(start);
        }
        cursor = cursor.max(existing_end);
    }
    if cursor < end {
        insert.execute(params![
            binding.source_id,
            binding.stream_id,
            seq,
            part,
            domain,
            cursor,
            end
        ])?;
        inserted.push((cursor, end));
    }
    Ok(conflict)
}

fn read_sources(conn: &Connection) -> rusqlite::Result<Vec<SourceMetadata>> {
    let mut stmt = conn.prepare(
        "SELECT s.source_id, s.detected_bundle_id, s.detected_family,
                s.manual_bundle_id, s.label
         FROM browser_sources s
         ORDER BY s.last_sync_at DESC, s.source_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(SourceMetadata {
            source_id: row.get(0)?,
            detected_bundle_id: read_browser_id(row, 1)?,
            detected_family: row.get(2)?,
            manual_bundle_id: read_browser_id(row, 3)?,
            label: row.get(4)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn read_inputs(
    conn: &Connection,
    start_ms: i64,
    end_ms: i64,
) -> rusqlite::Result<(Vec<SourceMetadata>, Vec<RawSiteFact>)> {
    let sources = read_sources(conn)?;
    let mut stmt = conn.prepare(
        "SELECT source_id, seq, part, domain, started_at, ended_at
         FROM site_facts
         WHERE ended_at > ?1 AND started_at < ?2
         ORDER BY started_at ASC, source_id ASC, seq ASC, part ASC",
    )?;
    let rows = stmt.query_map(params![start_ms, end_ms], |row| {
        Ok(RawSiteFact {
            source_id: row.get(0)?,
            seq: row.get(1)?,
            part: row.get(2)?,
            domain: row.get(3)?,
            started_at: row.get(4)?,
            ended_at: row.get(5)?,
        })
    })?;
    let facts = rows.collect::<rusqlite::Result<_>>()?;
    Ok((sources, facts))
}
