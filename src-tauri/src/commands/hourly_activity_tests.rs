use super::{Connection, HOURLY_ACTIVITY_SQL};

const ORIGINAL_SQL: &str = "
    SELECT CAST(strftime('%s', strftime('%Y-%m-%d %H:00:00',
                datetime(bucket_start / 1000, 'unixepoch', 'localtime')), 'utc') AS INTEGER) * 1000 AS hour_start,
           COALESCE(SUM(key_total), 0),
           COALESCE(SUM(mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward + mouse_extra), 0),
           COALESCE(SUM(mouse_move_dist), 0), COALESCE(SUM(scroll_dist), 0),
           COALESCE(SUM(duration_ms), 0), COALESCE(SUM(long_press_duration_ms), 0)
    FROM activity_buckets
    WHERE bucket_start >= ?1 AND bucket_start < ?2
    GROUP BY hour_start
    ORDER BY hour_start ASC";

fn activity_db(first_ms: i64, bucket_count: i64) -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE activity_buckets (
            bucket_start INTEGER NOT NULL,
            key_total INTEGER NOT NULL,
            mouse_left INTEGER NOT NULL,
            mouse_right INTEGER NOT NULL,
            mouse_middle INTEGER NOT NULL,
            mouse_back INTEGER NOT NULL,
            mouse_forward INTEGER NOT NULL,
            mouse_extra INTEGER NOT NULL,
            mouse_move_dist INTEGER NOT NULL,
            scroll_dist INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL,
            long_press_duration_ms INTEGER NOT NULL
         );
         CREATE INDEX idx_bucket_start ON activity_buckets(bucket_start);",
    )
    .unwrap();
    conn.execute(
        "WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?2)
         INSERT INTO activity_buckets
         SELECT ?1 + i * 5000, i % 17, i % 13, i % 11, i % 7, i % 5, i % 3, i % 2,
                i % 109, i % 19, 5000, i % 2500
         FROM n",
        [first_ms, bucket_count],
    )
    .unwrap();
    conn
}

fn hours(conn: &Connection, sql: &str, range: [i64; 2]) -> Vec<[i64; 7]> {
    conn.prepare(sql)
        .unwrap()
        .query_map(range, |row| {
            Ok([
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ])
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn hourly_activity_preserves_totals_and_range_boundaries() {
    for start in [-7_200_001, 1_710_028_800_000, 1_730_592_000_000] {
        let conn = activity_db(start, 17_280);
        for range in [
            [start, start],
            [start - 5000, start],
            [start, start + 5000],
            [start + 5000, start + 5001],
            [start + 1234, start + 86_398_765],
        ] {
            assert_eq!(
                hours(&conn, HOURLY_ACTIVITY_SQL, range),
                hours(&conn, ORIGINAL_SQL, range),
                "{range:?}"
            );
        }
    }
}

#[test]
fn hourly_activity_preserves_non_hour_offsets() {
    let conn = activity_db(-7_200_001, 4_320);
    for (offset, inverse) in [("+05:45", "-05:45"), ("+05:42", "-05:42")] {
        let with_offset = |sql: &str| {
            sql.replace("'localtime'", &format!("'{offset}'"))
                .replace("'utc'", &format!("'{inverse}'"))
        };
        let range = [-3_602_000, 7_202_000];
        assert_eq!(
            hours(&conn, &with_offset(HOURLY_ACTIVITY_SQL), range),
            hours(&conn, &with_offset(ORIGINAL_SQL), range),
            "{offset}"
        );
    }
}

#[test]
fn hourly_activity_splits_a_slice_when_the_offset_changes() {
    // The clock rolls back at 02:08 UTC. Both ends of the quarter are in
    // local hour 01, but a few records in the middle are in local hour 02.
    let with_rollback = |sql: &str| {
        let mut sql = sql.replace("'utc'", "'+0 seconds'");
        for column in ["first_ms", "last_ms", "bucket_start"] {
            sql = sql.replace(
                &format!("{column} / 1000, 'unixepoch', 'localtime'"),
                &format!("{column} / 1000, 'unixepoch', CASE WHEN {column} / 1000 < 7680 THEN '-5 minutes' ELSE '-35 minutes' END"),
            );
        }
        sql
    };
    let conn = activity_db(7_200_000, 180);
    let range = [7_200_000, 8_100_000];
    let expected = hours(&conn, &with_rollback(ORIGINAL_SQL), range);
    assert_eq!(expected.len(), 2);
    assert_eq!(
        hours(&conn, &with_rollback(HOURLY_ACTIVITY_SQL), range),
        expected
    );
}

#[test]
#[ignore = "manual hourly query benchmark"]
fn compare_hourly_activity_performance() {
    let start_ms = 1_730_000_000_000;
    let conn = activity_db(start_ms, 172_800);
    let range = [start_ms + 1234, start_ms + 864_000_000];
    let expected = hours(&conn, ORIGINAL_SQL, range);
    assert_eq!(hours(&conn, HOURLY_ACTIVITY_SQL, range), expected);
    for _ in 0..3 {
        let start = std::time::Instant::now();
        assert_eq!(hours(&conn, ORIGINAL_SQL, range), expected);
        let before = start.elapsed();
        let start = std::time::Instant::now();
        assert_eq!(hours(&conn, HOURLY_ACTIVITY_SQL, range), expected);
        let after = start.elapsed();
        eprintln!(
            "original {before:?}, optimized {after:?}, {:.2}x speedup",
            before.as_secs_f64() / after.as_secs_f64()
        );
    }
}
