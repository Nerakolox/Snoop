//! 年报 AI 文案逐字段校验。模板在调用前已完整填好。

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;

use crate::ai::{envelope, AiState};

use super::annual::{AnnualReport, Directions};
use super::annual_ai_prompt::build_payload;
use super::annual_narrative::{
    app_names_by_id, app_placeholders, placeholders_annual, CopyField, COPY_FIELDS, TAG_COUNT,
    TAG_FIELD,
};
use super::narrative::{sanitize_fact_value, strip_code_fence, valid_placeholder_name};

pub(super) async fn polish(
    ai: &AiState,
    db_path: &Path,
    report: &AnnualReport,
    copy: &mut Value,
) -> bool {
    let facts = placeholders_annual(report);
    let apps = app_placeholders(report);
    let names = app_names_by_id(report);
    let result = envelope::call_ai_with_payload(
        &ai.config,
        &ai.code_map,
        db_path,
        envelope::ANNUAL_REPORT_FEATURE,
        true,
        || build_payload(&ai.code_map, report, copy, &facts, &apps, &names),
    )
    .await;
    if !result.ok {
        return false;
    }
    result.content.is_some_and(|raw| {
        merge_copy(
            copy,
            &raw,
            &CopyContext {
                facts: &facts,
                apps: &apps,
                names: &names,
                directions: &report.directions,
            },
        )
    })
}

struct CopyContext<'a> {
    facts: &'a BTreeMap<String, String>,
    apps: &'a BTreeMap<String, String>,
    names: &'a BTreeMap<&'a str, &'a str>,
    directions: &'a Directions,
}

#[derive(Clone, Copy, PartialEq)]
enum Markup {
    Standard,
    AnnualTitle,
    Plain,
}

impl CopyContext<'_> {
    fn app_marker(&self, id: &str) -> Option<String> {
        let name = self.names.get(id)?;
        if name.is_empty()
            || name.chars().any(char::is_control)
            || !self.apps.values().any(|known| known == id)
        {
            return None;
        }
        Some(format!("{{{{app:{id}}}}}"))
    }

    fn substitute(&self, mut raw: &str, markup: Markup, literal: &mut String) -> Option<String> {
        let mut text = String::with_capacity(raw.len());
        let mut used_em = false;
        while !raw.is_empty() {
            if let Some(token) = raw.strip_prefix("[[") {
                let (token, rest) = token.split_once("]]")?;
                let (kind, key) = token.split_once(':')?;
                if !valid_placeholder_name(key) {
                    return None;
                }
                match kind {
                    "fact" => text.push_str(&sanitize_fact_value(self.facts.get(key)?)),
                    "app" if markup == Markup::Standard => {
                        text.push_str(&self.app_marker(self.apps.get(key)?)?);
                    }
                    _ => return None,
                }
                literal.push(' ');
                raw = rest;
            } else if let Some(marker) = raw.strip_prefix("{{") {
                let (marker, rest) = marker.split_once("}}")?;
                let (kind, body) = marker.split_once(':')?;
                if body.trim().is_empty() || body.contains('\n') {
                    return None;
                }
                match (markup, kind) {
                    (Markup::Standard, "app") => text.push_str(&self.app_marker(body)?),
                    (Markup::Standard, "n" | "em") | (Markup::AnnualTitle, "em") => {
                        if markup == Markup::AnnualTitle && used_em {
                            return None;
                        }
                        used_em |= kind == "em";
                        let inner = self.substitute(body, Markup::Plain, literal)?;
                        if inner.trim().is_empty() {
                            return None;
                        }
                        text.push_str(&format!("{{{{{kind}:{inner}}}}}"));
                    }
                    _ => return None,
                }
                if kind == "app" {
                    literal.push(' ');
                }
                raw = rest;
            } else {
                let c = raw.chars().next()?;
                if matches!(c, '{' | '}') || (c.is_control() && c != '\n') || raw.starts_with("]]")
                {
                    return None;
                }
                text.push(c);
                literal.push(c);
                raw = &raw[c.len_utf8()..];
            }
        }
        Some(text)
    }

    fn validate_field(&self, raw: &str, field: CopyField, markup: Markup) -> Option<String> {
        let raw = raw.trim();
        if raw.len() > 4096 {
            return None;
        }
        let mut literal = String::new();
        let text = self.substitute(raw, markup, &mut literal)?;
        if literal.chars().any(char::is_numeric)
            || contains_chinese_quantity(&literal)
            || contains_any(
                &literal,
                &[
                    "猝死",
                    "短命",
                    "不要命",
                    "不想活",
                    "活不过",
                    "伤身",
                    "不健康",
                    "该去睡",
                    "早点睡",
                    "作息糟糕",
                    "作息太差",
                ],
            )
            || contradicts_directions(&literal, self.directions)
            || self
                .names
                .values()
                .any(|name| name.chars().count() >= 3 && literal.contains(name))
            || !field.fits(&text, self.names)
            || text.split('\n').any(|line| line.trim().is_empty())
        {
            return None;
        }
        Some(text)
    }
}

fn contains_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.contains(word))
}

fn contains_chinese_quantity(text: &str) -> bool {
    const NUMERALS: &str = "零〇二三四五六七八九十百千万亿两";
    const UNITS: &[&str] = &[
        "小时", "分钟", "分", "点", "天", "晚", "夜", "次", "个", "倍", "成", "月", "日", "号",
        "年", "周",
    ];
    contains_any(text, &["一半", "翻倍", "几倍"])
        || text.char_indices().any(|(index, c)| {
            NUMERALS.contains(c) && {
                let tail = text[index + c.len_utf8()..].trim_start();
                UNITS.iter().any(|unit| tail.starts_with(unit))
            }
        })
}

fn contradicts_directions(text: &str, directions: &Directions) -> bool {
    let talks_about_next_day = contains_any(text, &["次日", "隔天", "翌日", "次晨", "后一天"]);
    if talks_about_next_day {
        let down = contains_any(text, &["回落", "下降", "减少", "变少", "降温", "更安静"]);
        let up = contains_any(
            text,
            &["走高", "上升", "增加", "翻番", "更忙", "又加", "变多"],
        );
        let opposite = match directions.next_day.as_str() {
            "drop" => up,
            "rise" => down,
            "flat" => up || down,
            _ => true,
        };
        if opposite {
            return true;
        }
    }
    let weekend_heavy = contains_any(
        text,
        &[
            "周末火力",
            "周末更忙",
            "周末更活跃",
            "周末才是主场",
            "工作日更安静",
            "平日更安静",
        ],
    );
    let weekday_heavy = contains_any(
        text,
        &[
            "平日火力",
            "周末更安静",
            "周末更少",
            "平日更忙",
            "工作日更忙",
            "工作日更活跃",
        ],
    );
    match directions.rhythm.as_str() {
        "weekend_heavy" => weekday_heavy,
        "weekday_heavy" => weekend_heavy,
        _ => weekend_heavy || weekday_heavy,
    }
}

fn merge_copy(copy: &mut Value, raw: &str, context: &CopyContext<'_>) -> bool {
    let Ok(candidate) = serde_json::from_str::<Value>(strip_code_fence(raw)) else {
        return false;
    };
    let mut changed = false;
    for &field in COPY_FIELDS {
        let Some(target) = copy.pointer_mut(field.pointer) else {
            continue;
        };
        let markup = if field.pointer == "/a09/title" {
            Markup::AnnualTitle
        } else {
            Markup::Standard
        };
        let new = candidate
            .pointer(field.pointer)
            .and_then(Value::as_str)
            .and_then(|value| context.validate_field(value, field, markup));
        if let Some(text) = new {
            // 只有当参考模板能容纳应用标记时，主角标题才要求带图标。
            if field.pointer == "/a03/title"
                && target.as_str().is_some_and(|old| old.contains("{{app:"))
                && !text.contains("{{app:")
            {
                continue;
            }
            *target = Value::String(text);
            changed = true;
        }
    }
    if let (Some(target), Some(list)) = (
        copy.pointer_mut(TAG_FIELD.pointer),
        candidate
            .pointer(TAG_FIELD.pointer)
            .and_then(Value::as_array),
    ) {
        if (TAG_COUNT.0..=TAG_COUNT.1).contains(&list.len()) {
            let tags = list
                .iter()
                .map(|tag| {
                    context
                        .validate_field(tag.as_str()?, TAG_FIELD, Markup::Plain)
                        .map(Value::String)
                })
                .collect::<Option<Vec<_>>>();
            if let Some(tags) = tags {
                *target = Value::Array(tags);
                changed = true;
            }
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::report::annual::{
        compute_annual_report,
        tests::{full_year_cutoff, insert_bucket, test_db},
    };
    use crate::report::annual_narrative::template_copy;
    use serde_json::json;

    const APP_ID: &str = r"C:\Apps\Editor.exe";

    fn report() -> AnnualReport {
        let conn = test_db();
        for day in 1..=14 {
            insert_bucket(
                &conn,
                &format!("2026-07-{day:02}"),
                "14:30:00",
                (APP_ID, "编辑工具"),
                5_000,
                1,
            );
        }
        compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap()
    }

    fn edited(report: &AnnualReport, raw: &str) -> (Value, bool) {
        let mut copy = template_copy(report, false);
        let changed = merge_copy(
            &mut copy,
            raw,
            &CopyContext {
                facts: &placeholders_annual(report),
                apps: &app_placeholders(report),
                names: &app_names_by_id(report),
                directions: &report.directions,
            },
        );
        (copy, changed)
    }

    #[test]
    fn rejects_literal_quantities_and_unverified_apps() {
        let report = report();
        for title in [
            "整整十三小时都在敲键盘",
            "从九点零八分留到天亮",
            "隔天的操作砍了一半",
            "忽然翻倍的键盘声响起来",
            "原地走出了几倍的热度",
            "灯亮了12个小时才停下",
        ] {
            let raw = json!({"a02": {"title": title}}).to_string();
            assert!(!edited(&report, &raw).1, "{title}");
        }
        for title in [
            "窗口留给了[[app:made_up]]",
            "窗口留给了{{app:C:\\Other.exe}}",
        ] {
            let raw = json!({"a03": {"title": title}}).to_string();
            assert!(!edited(&report, &raw).1, "{title}");
        }
    }

    #[test]
    fn invalid_json_keeps_complete_template() {
        let report = report();
        let (copy, changed) = edited(&report, "{ malformed");
        assert!(!changed);
        assert_eq!(copy, template_copy(&report, false));
    }

    #[test]
    fn only_valid_fields_replace_template() {
        let report = report();
        let draft = json!({
            "a01": {"lead": "这行太少了"},
            "a02": {"title": "屏幕留下了{{n:[[fact:recorded_days]]}}天痕迹"},
            "a03": {"title": "那扇偏爱的窗留给[[app:hero_1]]"},
            "a09": {"tags": ["有光", "{{em:无锡}}", "线索"]},
            "light": {"title": "这里不能生成轻卡"},
        });
        let (copy, changed) = edited(&report, &draft.to_string());
        assert!(changed);
        let mut expected = template_copy(&report, false);
        expected["a02"]["title"] = json!("屏幕留下了{{n:14}}天痕迹");
        expected["a03"]["title"] = json!(format!("那扇偏爱的窗留给{{{{app:{APP_ID}}}}}"));
        assert_eq!(copy, expected);
    }

    #[test]
    fn rejects_copy_that_reverses_next_day_direction() {
        let mut report = report();
        report.directions.next_day = "drop".into();
        let draft = json!({"a05": {"aside": "次日操作又上升了，猫趴在窗边听着桌面上的响动，也懒得找地方躲开。"}});
        assert!(!edited(&report, &draft.to_string()).1);
    }
}
