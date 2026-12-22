use super::{random_id, token_digest, Identity, Rules, MAX_SAFE_INTEGER};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::path::Path;
use subtle::ConstantTimeEq;

pub(super) struct Store {
    conn: Connection,
    pub desktop_id: String,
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
        const APPLICATION_ID: i64 = 0x534E4252; // SNBR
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
                    CREATE INDEX idx_site_facts_source_start ON site_facts(source_id, started_at);"
                ).map_err(|_| "无法创建网站记录表")?;
                tx.execute(
                    "INSERT INTO browser_meta VALUES (?1, 1, ?2)",
                    params![random_id(16)?, paused],
                )
                .map_err(|_| "无法写入网站记录库标识")?;
                tx.pragma_update(None, "application_id", APPLICATION_ID)
                    .map_err(|_| "无法保存网站记录库标识")?;
                tx.pragma_update(None, "user_version", 1)
                    .map_err(|_| "无法保存网站记录库版本")?;
            }
            (1, APPLICATION_ID) => {}
            _ => return Err("无法识别网站记录库版本".into()),
        }
        let desktop_id: String = tx
            .query_row("SELECT desktop_id FROM browser_meta", [], |row| row.get(0))
            .map_err(|_| "无法读取桌面实例标识")?;
        tx.commit().map_err(|_| "无法提交网站记录库初始化")?;
        let mut store = Self { conn, desktop_id };
        store
            .refresh_rules(paused)
            .map_err(|_| "无法更新网站采集规则")?;
        Ok(store)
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
        Ok(Rules {
            rules_version: version,
            paused,
            ignored_domains: vec![],
        })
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
    ) -> rusqlite::Result<Binding> {
        let tx = self.conn.transaction()?;
        let source_id = match source_id(&tx, identity)? {
            Some(id) => id,
            None => {
                tx.execute(
                    "INSERT INTO browser_sources (source_id, origin, installation_id, profile_instance_id) VALUES (?1, ?2, ?3, ?4)",
                    params![suggested_id, identity.origin, identity.installation_id, identity.profile_instance_id],
                )?;
                suggested_id.to_owned()
            }
        };
        tx.execute("DELETE FROM sync_streams WHERE source_id=?1", [&source_id])?;
        tx.execute(
            "INSERT INTO sync_streams (source_id, stream_id, token_hash) VALUES (?1, ?2, ?3)",
            params![source_id, stream_id, token_digest(token).as_slice()],
        )?;
        tx.commit()?;
        Ok(Binding {
            source_id,
            stream_id: stream_id.to_owned(),
            acked_through: 0,
        })
    }

    pub fn resume(
        &self,
        identity: &Identity,
        source_id: &str,
        stream_id: &str,
        token: &str,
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
        Ok(Some(Binding {
            source_id: source_id.to_owned(),
            stream_id: stream_id.to_owned(),
            acked_through,
        }))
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
        for item in items.iter().filter(|item| item.seq() > current) {
            if item.seq() != acked + 1 {
                return Err(rusqlite::Error::InvalidQuery);
            }
            if let Item::Fact {
                seq,
                domain,
                started_at,
                ended_at,
            } = item
            {
                conflict = (conflict
                    + insert_uncovered(&tx, binding, *seq, domain, *started_at, *ended_at)?)
                .min(MAX_SAFE_INTEGER);
            }
            acked = item.seq();
        }
        if acked > current {
            tx.execute(
                "UPDATE sync_streams SET acked_through=?3 WHERE source_id=?1 AND stream_id=?2",
                params![binding.source_id, binding.stream_id, acked],
            )?;
            tx.execute("UPDATE browser_sources SET last_sync_at=?2, conflict_ms=min(?3, conflict_ms+?4) WHERE source_id=?1",
                params![binding.source_id, now, MAX_SAFE_INTEGER, conflict])?;
        }
        tx.commit()?;
        Ok(acked)
    }

    pub fn revoke(&self, source_id: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("DELETE FROM sync_streams WHERE source_id=?1", [source_id])?;
        Ok(())
    }

    pub fn clear(&self, source_id: Option<&str>) -> rusqlite::Result<()> {
        // Cascades remove streams, progress and facts in one SQLite transaction.
        if let Some(id) = source_id {
            self.conn
                .execute("DELETE FROM browser_sources WHERE source_id=?1", [id])?;
        } else {
            self.conn.execute("DELETE FROM browser_sources", [])?;
        }
        Ok(())
    }

    pub fn sources(&self) -> rusqlite::Result<Vec<Source>> {
        let mut stmt = self.conn.prepare(
            "SELECT s.source_id, s.origin, st.source_id IS NOT NULL,
                    (SELECT count(*) FROM site_facts f WHERE f.source_id=s.source_id),
                    s.last_sync_at, s.conflict_ms, coalesce(st.rules_acked_through,0)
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
            })
        })?;
        sources.collect()
    }
}

fn source_id(conn: &Connection, identity: &Identity) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT source_id FROM browser_sources WHERE origin=?1 AND installation_id=?2 AND profile_instance_id=?3",
        params![identity.origin, identity.installation_id, identity.profile_instance_id], |row| row.get(0),
    ).optional()
}

// Committed facts are immutable and non-overlapping within a source, regardless
// of stream. Only the uncovered intervals can become facts under a new seq.
fn insert_uncovered(
    tx: &Transaction<'_>,
    binding: &Binding,
    seq: i64,
    domain: &str,
    start: i64,
    end: i64,
) -> rusqlite::Result<i64> {
    let read_interval = |row: &rusqlite::Row<'_>| -> rusqlite::Result<(i64, i64, String)> {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    };
    let predecessor = tx.query_row(
        "SELECT started_at,ended_at,domain FROM site_facts WHERE source_id=?1 AND started_at<=?2 ORDER BY started_at DESC LIMIT 1",
        params![binding.source_id, start], read_interval,
    ).optional()?.filter(|(_, ended_at, _)| *ended_at > start);
    let mut stmt = tx.prepare(
        "SELECT started_at,ended_at,domain FROM site_facts WHERE source_id=?1 AND started_at>?2 AND started_at<?3 ORDER BY started_at",
    )?;
    let following = stmt.query_map(params![binding.source_id, start, end], read_interval)?;
    let intervals: Vec<_> = predecessor
        .into_iter()
        .map(Ok)
        .chain(following)
        .collect::<rusqlite::Result<_>>()?;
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
            part += 1;
        }
        if existing_domain != domain {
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
    }
    Ok(conflict)
}
