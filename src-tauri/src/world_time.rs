use std::time::Duration;

use chrono::DateTime;
use futures_util::future::join_all;
use reqwest::header::{CACHE_CONTROL, DATE};

const SOURCES: [&str; 5] = [
    "https://snoop.duskbit.dev/",
    "https://www.baidu.com/",
    "https://www.qq.com/",
    "https://www.apple.com/",
    "https://www.cloudflare.com/",
];
const REQUEST_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_DEVIATION_MS: u64 = 24 * 60 * 60 * 1000;

pub(crate) async fn network_now_ms() -> Option<i64> {
    #[cfg(debug_assertions)]
    if let Some(value) = std::env::var("SNOOP_FAKE_NOW_MS")
        .ok()
        .and_then(|value| value.parse().ok())
    {
        return Some(value);
    }

    let client = crate::http_client::client().ok()?;
    let readings = join_all(SOURCES.map(|url| async move {
        let response = client
            .head(url)
            .timeout(REQUEST_TIMEOUT)
            .header(CACHE_CONTROL, "no-cache")
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        parse_date(response.headers().get(DATE)?.to_str().ok()?)
    }))
    .await;

    estimate_time(readings.into_iter().flatten().collect())
}

fn parse_date(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc2822(value)
        .ok()
        .map(|value| value.timestamp_millis())
}

fn median(sorted: &[i64]) -> Option<i64> {
    let mid = sorted.len() / 2;
    let upper = *sorted.get(mid)?;
    if sorted.len() % 2 == 0 {
        let lower = sorted[mid - 1];
        Some(((i128::from(lower) + i128::from(upper)) / 2) as i64)
    } else {
        Some(upper)
    }
}

fn estimate_time(mut readings: Vec<i64>) -> Option<i64> {
    readings.sort_unstable();
    let center = median(&readings)?;
    // 偶数个读数可能在中位数两侧各留出超过一天的空档。用较早的中间读数作为保守基准。
    let center = if readings
        .iter()
        .any(|time| time.abs_diff(center) <= MAX_DEVIATION_MS)
    {
        center
    } else {
        readings[(readings.len() - 1) / 2]
    };
    readings.retain(|time| time.abs_diff(center) <= MAX_DEVIATION_MS);
    median(&readings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_date_as_utc_milliseconds() {
        assert_eq!(
            parse_date("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(784_111_777_000)
        );
        assert_eq!(parse_date("Sun, 32 Nov 1994 08:49:37 GMT"), None);
        assert_eq!(parse_date("not a date"), None);
    }

    #[test]
    fn combines_readings_by_median() {
        assert_eq!(estimate_time(vec![]), None);
        assert_eq!(estimate_time(vec![5_000]), Some(5_000));
        assert_eq!(estimate_time(vec![7_000, 5_000]), Some(6_000));
        assert_eq!(estimate_time(vec![7_000, 5_000, 6_000]), Some(6_000));
    }

    #[test]
    fn excludes_readings_more_than_one_day_from_the_median() {
        let day = MAX_DEVIATION_MS as i64;
        assert_eq!(estimate_time(vec![0, day * 2]), Some(day));
        assert_eq!(estimate_time(vec![day * 3, 2_000, 0]), Some(1_000));
        assert_eq!(estimate_time(vec![day * 6, 0, day * 3]), Some(day * 3));
        assert_eq!(estimate_time(vec![0, day * 3]), Some(0));
    }
}
