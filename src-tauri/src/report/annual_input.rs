use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::common::LOCAL_DAY;

#[derive(Clone, Serialize, Deserialize)]
pub struct AnnualKey {
    pub code: String,
    pub count: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AnnualKeyboard {
    pub dedup_since: Option<String>,
    pub key_counts: BTreeMap<String, i64>,
    pub key_total: i64,
    pub top_keys: Vec<AnnualKey>,
    pub long_press_count: i64,
    pub long_press_ms: i64,
}

pub(super) fn keyboard(
    conn: &Connection,
    start_date: &str,
    end_date: &str,
    lower_ms: i64,
    upper_ms: i64,
    long_press_count: i64,
    long_press_ms: i64,
) -> rusqlite::Result<AnnualKeyboard> {
    // 用封存时刻前的第一条长按记录作为分水岭，只有键位明细受它限制。
    let (epoch, dedup_since): (Option<i64>, Option<String>) = conn.query_row(
        "SELECT epoch, strftime('%Y-%m-%d %H:%M', epoch / 1000, 'unixepoch', 'localtime')
         FROM (SELECT MIN(bucket_start) AS epoch FROM activity_buckets
               WHERE long_press_count > 0 AND bucket_start < ?1)",
        [upper_ms],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let dedup_since = dedup_since.filter(|local| local.as_str() >= start_date);
    let key_start_ms = lower_ms.max(epoch.unwrap_or(lower_ms));
    let sql = format!(
        "SELECT kd.key_code, SUM(kd.count)
         FROM activity_buckets
         JOIN key_details kd ON kd.bucket_id = activity_buckets.id
         WHERE bucket_start >= ?1 AND bucket_start < ?2 AND {LOCAL_DAY} BETWEEN ?3 AND ?4
         GROUP BY kd.key_code"
    );
    let mut stmt = conn.prepare(&sql)?;
    let key_counts: BTreeMap<String, i64> = stmt
        .query_map(
            params![key_start_ms, upper_ms, start_date, end_date],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let key_total = key_counts.values().sum();
    let mut ranked: Vec<_> = key_counts.iter().collect();
    ranked.sort_unstable_by(|(a_code, a_count), (b_code, b_count)| {
        b_count.cmp(a_count).then_with(|| a_code.cmp(b_code))
    });
    let top_keys = ranked
        .into_iter()
        .take(10)
        .map(|(code, count)| AnnualKey {
            code: code.clone(),
            count: *count,
        })
        .collect();

    Ok(AnnualKeyboard {
        dedup_since,
        key_counts,
        key_total,
        top_keys,
        long_press_count,
        long_press_ms,
    })
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct AnnualMouse {
    pub left: i64,
    pub right: i64,
    pub middle: i64,
    pub back: i64,
    pub forward: i64,
    #[serde(default)]
    pub extra: i64,
    pub clicks_total: i64,
    pub move_px: i64,
    pub screens_1080p: i64,
    pub scroll_units: i64,
}

impl AnnualMouse {
    pub(super) fn add_bucket(&mut self, buttons: [i64; 6], move_px: i64, scroll_dist: i64) {
        let [left, right, middle, back, forward, extra] = buttons;
        self.left += left;
        self.right += right;
        self.middle += middle;
        self.back += back;
        self.forward += forward;
        self.extra += extra;
        self.move_px += move_px;
        self.scroll_units += scroll_dist;
    }

    pub(super) fn finish(mut self) -> Self {
        self.clicks_total = self.left + self.right + self.middle + self.back + self.forward + self.extra;
        self.screens_1080p = self.move_px / 1920;
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::report::annual::{
        compute_annual_report,
        tests::{full_year_cutoff, insert_bucket, test_db},
    };

    fn key_bucket(conn: &Connection, date: &str, code: &str, count: i64, holds: i64) -> i64 {
        let id = insert_bucket(conn, date, "01:43:00", ("app", "App"), 5000, count);
        conn.execute(
            "INSERT INTO key_details (bucket_id, key_code, count) VALUES (?1, ?2, ?3)",
            params![id, code, count],
        )
        .unwrap();
        conn.execute(
            "UPDATE activity_buckets
             SET long_press_count = ?1, long_press_duration_ms = ?1 * 800,
                 mouse_left = 3, mouse_move_dist = 1925, scroll_dist = 10
             WHERE id = ?2",
            params![holds, id],
        )
        .unwrap();
        id
    }

    #[test]
    fn extra_buttons_are_included_once_in_the_annual_total() {
        let conn = test_db();
        let id = insert_bucket(&conn, "2026-06-12", "12:00:00", ("app", "App"), 5000, 0);
        conn.execute(
            "UPDATE activity_buckets SET mouse_back=3, mouse_forward=2, mouse_extra=4 WHERE id=?1",
            [id],
        ).unwrap();
        let report = compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap();
        assert_eq!(report.mouse.clicks_total, 9);
        assert_eq!(report.mouse.extra, 4);
    }

    #[test]
    fn dedup_epoch_applies_only_to_key_details() {
        let conn = test_db();
        key_bucket(&conn, "2026-09-10", "KeyB", 20, 0);
        key_bucket(&conn, "2026-09-11", "KeyA", 2, 1);
        key_bucket(&conn, "2026-09-12", "KeyA", 3, 2);
        key_bucket(&conn, "2027-01-01", "KeyC", 5, 4);

        let report = compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap();
        let keyboard = report.keyboard;
        assert_eq!(keyboard.dedup_since.as_deref(), Some("2026-09-11 01:43"));
        assert_eq!(
            keyboard.key_counts,
            BTreeMap::from([("KeyA".to_owned(), 5)])
        );
        assert_eq!(keyboard.key_total, 5);
        assert_eq!(keyboard.top_keys.len(), 1);
        assert_eq!(keyboard.top_keys[0].code, "KeyA");
        assert_eq!(keyboard.top_keys[0].count, 5);
        assert_eq!(keyboard.long_press_count, 3);
        assert_eq!(keyboard.long_press_ms, 2400);
        assert!(report.directions.has_dedup_gap);
        assert_eq!(report.mouse.clicks_total, 9);
        assert_eq!(report.mouse.move_px, 5775);
        assert_eq!(report.mouse.screens_1080p, 3);
        assert_eq!(report.mouse.scroll_units, 30);
    }

    #[test]
    fn dedup_epoch_before_window_keeps_full_window_without_note() {
        let conn = test_db();
        key_bucket(&conn, "2025-12-31", "KeyC", 10, 1);
        key_bucket(&conn, "2026-02-01", "KeyA", 5, 0);
        key_bucket(&conn, "2026-03-01", "KeyC", 8, 0);

        let report = compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap();
        assert_eq!(report.keyboard.dedup_since, None);
        assert_eq!(report.keyboard.key_total, 13);
        assert_eq!(report.keyboard.top_keys[0].code, "KeyC");
        assert_eq!(report.keyboard.top_keys[0].count, 8);
        assert_eq!(report.keyboard.long_press_count, 0);
        assert!(!report.directions.has_dedup_gap);
    }

    #[test]
    fn cutoff_excludes_keys_and_dedup_markers_at_same_millisecond() {
        let conn = test_db();
        key_bucket(&conn, "2026-12-26", "KeyA", 5, 0);
        let at_cutoff = key_bucket(&conn, "2026-12-27", "KeyB", 7, 2);
        key_bucket(&conn, "2026-12-28", "KeyC", 9, 3);
        let cutoff_ms = conn
            .query_row(
                "SELECT bucket_start FROM activity_buckets WHERE id = ?1",
                [at_cutoff],
                |row| row.get(0),
            )
            .unwrap();

        let report = compute_annual_report(&conn, 2026, cutoff_ms).unwrap();
        assert_eq!(report.keyboard.dedup_since, None);
        assert_eq!(
            report.keyboard.key_counts,
            BTreeMap::from([("KeyA".into(), 5)])
        );
        assert_eq!(report.keyboard.long_press_count, 0);
        assert_eq!(report.mouse.clicks_total, 3);
    }
}
