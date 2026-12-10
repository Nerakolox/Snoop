//! 年报离线文案和 AI 共用的事实表、应用引用与字段规格。

use std::collections::BTreeMap;

use chrono::{Datelike, NaiveDate};
use serde_json::{json, Value};

use super::annual::AnnualReport;

#[derive(Clone, Copy)]
pub(super) struct CopyField {
    pub pointer: &'static str,
    pub min: usize,
    pub max: usize,
    pub lines: (usize, usize),
    pub per_line: bool,
}

const fn one(pointer: &'static str, min: usize, max: usize) -> CopyField {
    CopyField {
        pointer,
        min,
        max,
        lines: (1, 1),
        per_line: false,
    }
}

pub(super) const COPY_FIELDS: &[CopyField] = &[
    one("/a01/title", 8, 30),
    CopyField {
        pointer: "/a01/lead",
        min: 6,
        max: 30,
        lines: (3, 5),
        per_line: true,
    },
    one("/a01/aside", 20, 90),
    one("/a02/title", 8, 34),
    one("/a02/aside", 20, 90),
    one("/a03/title", 8, 34),
    one("/a03/aside", 20, 90),
    one("/a04/title", 8, 34),
    one("/a04/aside", 20, 100),
    one("/a05/title", 8, 34),
    CopyField {
        lines: (1, 2),
        ..one("/a05/lead", 20, 80)
    },
    one("/a05/aside", 20, 90),
    one("/a06/title", 8, 34),
    one("/a06/aside", 20, 100),
    one("/a07/title", 8, 34),
    one("/a07/aside", 20, 90),
    one("/a07b/title", 8, 34),
    one("/a07b/aside", 20, 90),
    one("/a08/title", 8, 30),
    one("/a08/aside", 20, 90),
    one("/a08/beats/switch/headline", 8, 30),
    one("/a08/beats/switch/body", 20, 90),
    one("/a08/beats/focus/headline", 8, 30),
    one("/a08/beats/focus/body", 20, 90),
    one("/a08/beats/silent/headline", 8, 30),
    one("/a08/beats/silent/body", 20, 90),
    one("/a08/beats/idle/headline", 8, 30),
    one("/a08/beats/idle/body", 20, 90),
    one("/a09/title", 4, 14),
    one("/a09/summary", 60, 200),
    one("/a09/monologue", 40, 140),
    one("/a10/quote", 30, 110),
    one("/light/title", 6, 24),
    one("/light/body", 20, 90),
];

pub(super) const TAG_COUNT: (usize, usize) = (3, 5);
pub(super) const TAG_FIELD: CopyField = one("/a09/tags", 2, 10);

impl CopyField {
    pub(super) fn fits(self, text: &str, app_names: &BTreeMap<&str, &str>) -> bool {
        let lengths = text.split('\n').map(|line| visible_len(line, app_names));
        let mut count = 0;
        let mut total = 0;
        for length in lengths {
            let Some(length) = length else { return false };
            if length == 0 || (self.per_line && !(self.min..=self.max).contains(&length)) {
                return false;
            }
            count += 1;
            total += length;
        }
        (self.lines.0..=self.lines.1).contains(&count)
            && (self.per_line || (self.min..=self.max).contains(&total))
    }
}

fn visible_len(mut text: &str, app_names: &BTreeMap<&str, &str>) -> Option<usize> {
    let mut length = 0;
    while let Some((plain, marked)) = text.split_once("{{") {
        if plain.contains(['{', '}']) {
            return None;
        }
        let (marker, rest) = marked.split_once("}}")?;
        let (kind, body) = marker.split_once(':')?;
        length += plain.chars().count();
        length += match kind {
            "app" => app_names.get(body)?.chars().count(),
            "n" | "em" if !body.is_empty() && !body.contains(['{', '}']) => body.chars().count(),
            _ => return None,
        };
        text = rest;
    }
    (!text.contains(['{', '}'])).then(|| length + text.chars().count())
}

fn app_references<'a>(r: &'a AnnualReport) -> BTreeMap<String, (&'a str, &'a str)> {
    let mut refs = BTreeMap::new();
    let mut add = |key: String, id: &'a str, name: &'a str| {
        if !id.is_empty() && !id.contains("}}") && !id.chars().any(char::is_control) {
            refs.insert(key, (id, name));
        }
    };
    if let Some(first) = &r.first {
        add("first_app".into(), &first.app.bundle_id, &first.app.name);
    }
    for (i, base) in r.base_apps.iter().enumerate() {
        add(
            format!("base_{}", i + 1),
            &base.app.bundle_id,
            &base.app.name,
        );
    }
    for (i, hero) in r.hero_apps.iter().enumerate() {
        add(
            format!("hero_{}", i + 1),
            &hero.app.bundle_id,
            &hero.app.name,
        );
    }
    for (i, top) in r.top_apps.iter().enumerate() {
        add(format!("top_{}", i + 1), &top.bundle_id, &top.name);
    }
    for month in &r.months {
        for (i, hero) in month.heroes.iter().enumerate() {
            add(
                format!("month_{}_hero_{}", month.month, i + 1),
                &hero.app.bundle_id,
                &hero.app.name,
            );
        }
    }
    if let Some(peak_app) = r.peak_day.as_ref().and_then(|peak| peak.top_app.as_ref()) {
        let app = &peak_app.app;
        add("peak_app".into(), &app.bundle_id, &app.name);
    }
    if let Some(app) = r
        .night
        .latest
        .as_ref()
        .and_then(|latest| latest.app.as_ref())
    {
        add("latest_app".into(), &app.bundle_id, &app.name);
    }
    if let Some(app) = r
        .fragments
        .longest_focus
        .as_ref()
        .and_then(|focus| focus.app.as_ref())
    {
        add("focus_app".into(), &app.bundle_id, &app.name);
    }
    if let Some(silent) = &r.fragments.silent_companion {
        add("silent_app".into(), &silent.app.bundle_id, &silent.app.name);
    }
    refs
}

pub(super) fn app_placeholders(r: &AnnualReport) -> BTreeMap<String, String> {
    app_references(r)
        .into_iter()
        .map(|(key, (id, _))| (key, id.to_owned()))
        .collect()
}

pub(super) fn app_names_by_id(r: &AnnualReport) -> BTreeMap<&str, &str> {
    let mut names: BTreeMap<&str, &str> = BTreeMap::new();
    for (id, name) in app_references(r).into_values() {
        let previous = names.entry(id).or_insert(name);
        // 首见的名字可能是旧名。用较长的名字验收，覆盖前端查找次序的差异。
        if name.chars().count() > previous.chars().count() {
            *previous = name;
        }
    }
    names
}

fn duration(ms: i64) -> String {
    let minutes = ms / 60_000;
    let hours = minutes / 60;
    if hours >= 100 {
        format!("{hours}小时")
    } else if hours > 0 {
        format!("{hours}小时{}分", minutes % 60)
    } else if minutes > 0 {
        format!("{minutes}分钟")
    } else if ms >= 1000 {
        format!("{}秒", ms / 1000)
    } else {
        format!("{ms}毫秒")
    }
}

fn count(value: i64) -> String {
    let magnitude = value.unsigned_abs();
    let (unit, suffix) = match magnitude {
        100_000_000.. => (100_000_000, "亿"),
        10_000.. => (10_000, "万"),
        _ => return value.to_string(),
    };
    let step = unit / 10;
    let tenths = magnitude / step + u64::from(magnitude % step >= step / 2);
    let sign = if value < 0 { "-" } else { "" };
    if tenths % 10 == 0 {
        format!("{sign}{}{suffix}", tenths / 10)
    } else {
        format!("{sign}{}.{}{suffix}", tenths / 10, tenths % 10)
    }
}

fn date_label(date: &str) -> String {
    date.parse::<NaiveDate>()
        .map(|d| format!("{}月{}日", d.month(), d.day()))
        .unwrap_or_else(|_| date.to_owned())
}

fn key_label(code: &str) -> String {
    match code {
        "Space" => "空格".into(),
        "ArrowUp" => "上方向键".into(),
        "ArrowDown" => "下方向键".into(),
        "ArrowLeft" => "左方向键".into(),
        "ArrowRight" => "右方向键".into(),
        _ => code
            .strip_prefix("Key")
            .or_else(|| code.strip_prefix("Digit"))
            .unwrap_or(code)
            .chars()
            .filter(|&c| c.is_ascii_alphanumeric())
            .take(16)
            .collect(),
    }
}

pub(super) fn placeholders_annual(r: &AnnualReport) -> BTreeMap<String, String> {
    let mut values = BTreeMap::new();
    let mut add = |key: &str, value: String| {
        values.insert(key.to_owned(), value);
    };
    for (key, value) in [
        ("year", r.year.to_string()),
        ("window_start", date_label(&r.window.start_date)),
        ("window_end", date_label(&r.window.end_date)),
        ("days_before_first", r.days_before_first.to_string()),
        ("span_days", r.span_days.to_string()),
        ("recorded_days", r.recorded_days.to_string()),
        ("active_days", r.active_days.to_string()),
        ("missing_days", r.missing_days.to_string()),
        ("foreground", duration(r.totals.foreground_ms)),
        ("active", duration(r.totals.active_ms)),
        ("distinct_apps", r.totals.distinct_apps.to_string()),
        ("active_months", r.months.len().to_string()),
        ("peak_hour", format!("{:02}:00", r.night.peak_hour)),
        ("quiet_hour", format!("{:02}:00", r.night.quiet_hour)),
        ("quiet_hour_active", duration(r.night.quiet_hour_active_ms)),
        ("late_nights", r.night.late_nights.to_string()),
        ("late_night_active", duration(r.night.late_night_active_ms)),
        ("weekend_avg", duration(r.night.weekend_avg_active_ms)),
        ("weekday_avg", duration(r.night.weekday_avg_active_ms)),
        ("key_total", count(r.keyboard.key_total)),
        ("long_press_count", count(r.keyboard.long_press_count)),
        ("long_press", duration(r.keyboard.long_press_ms)),
        ("mouse_left", count(r.mouse.left)),
        ("mouse_right", count(r.mouse.right)),
        ("mouse_middle", count(r.mouse.middle)),
        ("mouse_back", count(r.mouse.back)),
        ("mouse_forward", count(r.mouse.forward)),
        ("mouse_clicks", count(r.mouse.clicks_total)),
        ("mouse_move_px", count(r.mouse.move_px)),
        ("mouse_screens", count(r.mouse.screens_1080p)),
        ("scroll_units", count(r.mouse.scroll_units)),
    ] {
        add(key, value);
    }
    if let Some(first) = &r.first {
        add("first_date", date_label(&first.date));
        add("first_time", first.time.clone());
    }
    if let Some(last) = &r.last_date {
        add("last_date", date_label(last));
    }
    if let Some(streak) = &r.longest_streak {
        add("streak_days", streak.days.to_string());
    }
    if let Some(peak) = &r.peak_day {
        add("peak_date", date_label(&peak.date));
        add("peak_active", duration(peak.active_ms));
        if let Some(app) = &peak.top_app {
            add("peak_app_active", duration(app.active_ms));
        }
        if let Some(next) = &peak.next_day {
            add("next_day_date", date_label(&next.date));
            add("next_day_active", duration(next.active_ms));
        }
    }
    if let Some(latest) = &r.night.latest {
        add("latest_date", date_label(&latest.date));
        add("latest_time", latest.end_time.clone());
    }
    if let Some(ratio) = r.night.weekend_ratio {
        add("weekend_ratio", format!("{ratio:.2}倍"));
    }
    if let Some(since) = &r.keyboard.dedup_since {
        add("dedup_since", since.clone());
    }
    for (i, key) in r.keyboard.top_keys.iter().enumerate() {
        let label = key_label(&key.code);
        if !label.is_empty() {
            add(&format!("key_{}", i + 1), label);
        }
        add(&format!("key_{}_count", i + 1), count(key.count));
    }
    if let Some(day) = &r.fragments.max_switch_day {
        add("switch_date", date_label(&day.date));
        add("switches", count(i64::from(day.switches)));
    }
    if let Some(focus) = &r.fragments.longest_focus {
        add("focus_date", date_label(&focus.date));
        add("focus_time", focus.start_time.clone());
        add("focus_duration", duration(focus.duration_ms));
    }
    if let Some(silent) = &r.fragments.silent_companion {
        add("silent_days", silent.days.to_string());
        add("silent_foreground", duration(silent.foreground_ms));
        add("silent_active", duration(silent.active_ms));
    }
    if let Some(idle) = &r.fragments.idle_day {
        add("idle_date", date_label(&idle.date));
        add("idle_foreground", duration(idle.foreground_ms));
        add("idle_active", duration(idle.active_ms));
    }
    values
}

fn annual_title(rhythm: &str, chronotype: &str, domain: &str) -> String {
    let pace = match rhythm {
        "weekend_heavy" => "周末火力型",
        "weekday_heavy" => "平日火力型",
        "even" => "匀速型",
        _ => "随拍型",
    };
    let hour = match chronotype {
        "night" => "夜色",
        "evening" => "暮色",
        "early" => "晨光",
        _ => "白昼",
    };
    let subject = match domain {
        "development" => "造物者",
        "design" => "创作者",
        "entertainment" => "玩家",
        "document" => "写作者",
        "communication" => "联络员",
        "browsing" | "download" => "寻迹者",
        "remote" | "ai_assistant" => "协作者",
        _ => "探索者",
    };
    format!("{pace}{{{{em:{hour}{subject}}}}}")
}

pub(super) fn template_copy(r: &AnnualReport, too_little: bool) -> Value {
    let facts = placeholders_annual(r);
    let fact = |key: &str| facts[key].as_str();
    let n = |key: &str| format!("{{{{n:{}}}}}", fact(key));

    if too_little {
        return json!({"light": {
            "title": "先收好这枚短短的书签",
            "body": format!("这页记下了{}天有操作的日子。我把这枚书签夹进手账了，能从你桌边捡到这些，已经够我坐一会儿。", n("active_days")),
        }});
    }

    let apps = app_placeholders(r);
    let names = app_names_by_id(r);
    let mark_app = |key: &str, max_len: usize| {
        let id = apps.get(key)?;
        let name = names.get(id.as_str())?;
        (name.chars().count() <= max_len && !name.chars().any(char::is_control))
            .then(|| format!("{{{{app:{id}}}}}"))
    };

    let first_title = match (r.first_year_together, r.days_before_first) {
        (true, 0) => "我们在年历的第一页见面",
        (true, _) => "这一年，我们是半路认识的",
        _ => "从熟悉的那扇窗再见面",
    };
    let first_lead = if r.first.is_some() && r.last_date.is_some() {
        format!(
            "屏幕在{}留下你的身影。\n那时的时钟指向{}。\n最后一页写到{}。\n沿途一共留下{}天记录。",
            n("first_date"),
            n("first_time"),
            n("last_date"),
            n("recorded_days")
        )
    } else {
        "年历从空白页翻开。\n窗边等着熟悉的身影。\n曾经亮起的，都可以写在这里。".into()
    };
    let first_aside = if r.snoop_debut_year {
        "我也是今年夏天才出生的。刚找到窗台，你就亮了屏，倒是挺会挑时候。".into()
    } else if r.directions.zero_absence && r.recorded_days > 0 {
        "从你来过的那天起，每一页都有记录。我本来想替你值班，结果只好坐在窗台上看。".into()
    } else {
        format!(
            "我替你翻了翻，{}天留着空白。恰好，手账边上也得有地方给我搁爪子。",
            n("missing_days")
        )
    };

    let hero_title = mark_app("hero_1", 22)
        .map(|hero| format!("这一年的镜头留给{hero}"))
        .unwrap_or_else(|| {
            if r.hero_apps.is_empty() {
                "把屏幕亮起的时刻收好"
            } else {
                "常开的窗口与偏爱的主角"
            }
            .into()
        });
    let hero_aside = if r.hero_apps.is_empty() {
        "我在桌边守着亮光，顺手把屏幕亮着的日子夹进手账。"
    } else if r.base_apps.is_empty() || r.hero_apps.first().is_some_and(|hero| hero.is_base) {
        "常开的和最常动手的，有时就是同一扇窗。我坐久了，连窗框上的旧划痕都认得。"
    } else {
        "熟面孔把日常托住，偏爱的窗口接走了专注。我在窗口间来回走，熟路总会走得轻一点。"
    };
    let mut monthly_heroes = r
        .months
        .iter()
        .filter_map(|month| month.heroes.first().map(|hero| &hero.app.bundle_id));
    let monthly_changes = monthly_heroes
        .next()
        .is_some_and(|first| monthly_heroes.any(|hero| hero != first));
    let month_aside = if monthly_changes {
        format!(
            "胶片里有{}个月留下操作痕迹。我待在桌角，看窗里的熟面孔轮流走进镜头。",
            n("active_months")
        )
    } else {
        format!(
            "胶片里有{}个月留下操作痕迹。桌角的位置我留着，日历换页时顺手替你抚平。",
            n("active_months")
        )
    };

    let peak_title = facts
        .get("peak_date")
        .map(|_| format!("{}，最热烈的那一页", n("peak_date")))
        .unwrap_or_else(|| "把热烈的一天留在纸上".into());
    let peak_lead = if facts.contains_key("peak_app_active") {
        let app = mark_app("peak_app", 24).unwrap_or_else(|| "这天最活跃的窗口".into());
        format!(
            "那天的操作累计{}，其中{app}留下了{}的活跃记录。",
            n("peak_active"),
            n("peak_app_active")
        )
    } else if r.peak_day.is_some() {
        format!(
            "那天的操作累计{}，在年历上留下了最忙碌的一页。",
            n("peak_active")
        )
    } else {
        "年历上留了一页，给那些手在桌前忙到顾不上抬头的时刻。".into()
    };
    let peak_aside = match (
        r.directions.next_day.as_str(),
        facts.contains_key("next_day_active"),
    ) {
        ("drop", true) => format!(
            "第二天的操作回落到{}。我往桌沿挪了挪，窗边还留着昨天的热乎气。",
            n("next_day_active")
        ),
        ("rise", true) => format!(
            "第二天的操作到了{}，接住了那天的热度。我都把位置让好了，你还没打算散场。",
            n("next_day_active")
        ),
        ("flat", true) => format!(
            "第二天还有{}的操作。我趴回原地，昨天的余温还够焐一会儿爪子。",
            n("next_day_active")
        ),
        _ => "书签暂且停在这一页，我会替你压住纸角。留点空隙，给下一册轻轻翻过来。".into(),
    };

    let night_title = if r.night.latest.is_some() {
        format!("夜里的最后一盏灯留到{}", n("latest_time"))
    } else {
        "把时钟拨回屏幕亮着的时候".into()
    };
    let mut night_aside = if r.directions.has_late_nights {
        format!("有{}个夜晚，零点后还落着操作。", n("late_nights"))
    } else if r.active_days > 0 {
        format!("这一年，{}所在的钟点积下最多操作。", n("peak_hour"))
    } else {
        "时钟滴答走过，桌角也替它留着位置。".into()
    };
    match r.directions.rhythm.as_str() {
        "weekend_heavy" => night_aside.push_str("周末的手更忙些，我在桌边刚趴下就听见动静。"),
        "weekday_heavy" => night_aside.push_str("平日的手更忙些，我在桌角给你留着老位置。"),
        "even" => night_aside.push_str("平日和周末的节拍挨得近，我照旧在桌上找暖处。"),
        _ => night_aside.push_str("我只管躺在桌角，看时钟的光移过来又移走。"),
    }

    let key_title = if facts.contains_key("key_1") {
        format!("最熟悉的键帽上写着{}", n("key_1"))
    } else {
        "留一页给桌上的这把键盘".into()
    };
    let key_aside = if r.keyboard.key_total > 0 {
        format!(
            "键位明细留下{}次敲击，全年长按{}。我看手指起起落落，信它们早就把键盘背熟了。",
            n("key_total"),
            n("long_press")
        )
    } else {
        "我把键盘旁的位置腾出来了。灯光照在键帽上，安静的时候也挺适合用来搁爪子。".into()
    };
    let mouse_title = if r.mouse.screens_1080p > 0 {
        format!("光标滑过{}块屏幕的宽度", n("mouse_screens"))
    } else {
        "桌面也有属于鼠标的节拍".into()
    };
    let mouse_aside = format!(
        "左键点了{}次，右键点了{}次。光标要真能留下脚印，我已经顺着它的路线巡过桌面了。",
        n("mouse_left"),
        n("mouse_right")
    );

    let a08 = fragments_copy(
        r,
        &facts,
        mark_app("focus_app", 20),
        mark_app("silent_app", 20),
    );
    let absence_tag = if r.directions.zero_absence {
        "一路有记录".to_owned()
    } else {
        format!("缺勤{}天", fact("missing_days"))
    };
    let pace_tag = match r.directions.rhythm.as_str() {
        "weekend_heavy" => "周末火力",
        "weekday_heavy" => "平日火力",
        "even" => "节奏均匀",
        _ => "自有节拍",
    };
    let hour_tag = match r.directions.chronotype.as_str() {
        "night" => "夜间活跃",
        "evening" => "暮色上场",
        "early" => "晨光上场",
        _ => "白昼活跃",
    };
    let closing_image = if r.directions.has_late_nights {
        "零点之后的灯光"
    } else {
        "那些熟悉的钟点"
    };
    let summary = format!("翻完{}这一册，共有{}天在屏幕上留下记录。屏幕亮了{}，双手留下{}的有效操作。常开的窗口和{closing_image}，沿着日历重新排成了你桌前的模样。", n("year"), n("recorded_days"), n("foreground"), n("active"));
    let monologue = format!("{}天的手账，我终于给你折到最后一页。你以后大概想不起多数寻常的下午，没关系，那些光亮过，我正好在窗边，全看见了。", n("recorded_days"));
    let quote = format!(
        "我把{}天的记录夹进书里了。下回你翻到这页，手上的事先搁一会儿，给当时的自己留个座。",
        n("recorded_days")
    );

    json!({
        "a01": {"title": first_title, "lead": first_lead, "aside": first_aside},
        "a02": {"title": "屏幕亮着，双手也留过痕", "aside": format!("屏幕亮了{}，你真动手的时间是{}。我在窗边照样看得入神，猜桌上的人也差不多。", n("foreground"), n("active"))},
        "a03": {"title": hero_title, "aside": hero_aside},
        "a04": {"title": "日历翻页，窗口各有自己的时节", "aside": month_aside},
        "a05": {"title": peak_title, "lead": peak_lead, "aside": peak_aside},
        "a06": {"title": night_title, "aside": night_aside},
        "a07": {"title": key_title, "aside": key_aside},
        "a07b": {"title": mouse_title, "aside": mouse_aside},
        "a08": a08,
        "a09": {
            "tags": [hour_tag.to_owned(), pace_tag.to_owned(), format!("{}天留痕", fact("recorded_days")), absence_tag],
            "title": annual_title(&r.directions.rhythm, &r.directions.chronotype, &r.directions.domain),
            "summary": summary, "monologue": monologue,
        },
        "a10": {"quote": quote},
    })
}

fn fragments_copy(
    r: &AnnualReport,
    facts: &BTreeMap<String, String>,
    focus_app: Option<String>,
    silent_app: Option<String>,
) -> Value {
    let n = |key: &str| format!("{{{{n:{}}}}}", facts[key]);
    let switches = if r.fragments.max_switch_day.is_some() {
        format!(
            "{}切了{}次窗口。我一路跟着光标来回找，差点以为你在给我换座位。",
            n("switch_date"),
            n("switches")
        )
    } else {
        "这张便签先夹着，等熟悉的窗口在桌面上来回登场，我再悄悄把它们记下来。".into()
    };
    let focus = if let Some(focus) = &r.fragments.longest_focus {
        let companion = match (&focus.app, focus_app.as_deref()) {
            (_, Some(app)) => format!("，{app}陪得最久"),
            (Some(_), None) => "，有扇窗陪得最久".into(),
            (None, None) => String::new(),
        };
        format!(
            "{}起的专注延续了{}{companion}。我连呼噜都压低了些，好让你接着做。",
            n("focus_time"),
            n("focus_duration")
        )
    } else {
        "我挪出一截桌沿，等时钟安静下来的时候，给专心做事的人留个不会碰到的角落。".into()
    };
    let idle = if r.fragments.idle_day.is_some() {
        format!(
            "{}的窗口亮了{}，只落下{}的操作。我看着屏幕，顺手给它值了一班。",
            n("idle_date"),
            n("idle_foreground"),
            n("idle_active")
        )
    } else {
        "这格留给屏幕久亮又安静的日子。我先把窗台占着，等安静攒够了再写进来。".into()
    };
    let mut beats = json!({
        "switch": {"headline": "窗与窗之间不停转场", "body": switches},
        "focus": {"headline": "一口气留在同一段时间里", "body": focus},
        "idle": {"headline": "亮着屏幕等一场安静", "body": idle},
    });
    if r.fragments.silent_companion.is_some() {
        let app = silent_app.as_deref().unwrap_or("那扇窗口");
        beats["silent"] = json!({
            "headline": "总有一扇窗陪着发亮",
            "body": format!("{app}在前台亮了{}，只落下{}的操作。论安静作伴，我还真比不过它。", n("silent_foreground"), n("silent_active")),
        });
    }
    json!({
        "title": "桌角还留着散落的碎片",
        "aside": "我把窗口、光标和纸页底下那些零碎都捡过来了，省得你年底又找不着。",
        "beats": beats,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::report::annual::{
        compute_annual_report,
        tests::{full_year_cutoff, insert_bucket, test_db},
    };

    const EDITOR_ID: &str = r"C:\Program Files\Editor\editor.exe";

    fn fixture(silent: bool, keyboard: bool) -> AnnualReport {
        let conn = test_db();
        for day in 1..=14 {
            let date = format!("2026-07-{day:02}");
            let id = insert_bucket(&conn, &date, "12:00:00", (EDITOR_ID, "编辑器"), 5000, 1);
            if silent && day <= 7 {
                insert_bucket(
                    &conn,
                    &date,
                    "08:00:00",
                    ("companion", "陪伴窗口"),
                    7_200_000,
                    0,
                );
            }
            if keyboard && day == 1 {
                conn.execute("INSERT INTO key_details VALUES (?1, 'KeyA', 1)", [id])
                    .unwrap();
            }
        }
        compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap()
    }

    fn assert_full_copy(r: &AnnualReport, copy: &Value) {
        let names = app_names_by_id(r);
        assert_eq!(copy.as_object().unwrap().len(), 11);
        assert_eq!(
            copy["a08"]["beats"].get("silent").is_some(),
            r.fragments.silent_companion.is_some()
        );
        for &field in COPY_FIELDS {
            if field.pointer.starts_with("/light/")
                || (field.pointer.contains("/silent/") && r.fragments.silent_companion.is_none())
            {
                continue;
            }
            let text = copy
                .pointer(field.pointer)
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("{} missing", field.pointer));
            assert!(
                field.fits(text, &names),
                "{} out of range: {text:?}",
                field.pointer
            );
            assert!(!text.contains('猫'), "{}: {text:?}", field.pointer);
            if field.pointer.ends_with("/aside")
                || field.pointer.ends_with("/monologue")
                || field.pointer.ends_with("/quote")
                || field.pointer.ends_with("/body")
            {
                assert!(text.contains('我'), "{}: {text:?}", field.pointer);
            }
        }
        let tags = copy.pointer(TAG_FIELD.pointer).unwrap().as_array().unwrap();
        assert!((TAG_COUNT.0..=TAG_COUNT.1).contains(&tags.len()));
        for tag in tags {
            let text = tag.as_str().unwrap();
            assert!(!text.contains(['{', '}']));
            assert!(TAG_FIELD.fits(text, &names));
        }
        assert!(!copy.to_string().contains("[["));
    }

    #[test]
    fn template_populates_every_copy_field_within_spec() {
        let full = fixture(true, true);
        let copy = template_copy(&full, false);
        assert!(copy["a03"]["title"]
            .as_str()
            .unwrap()
            .contains(&format!("{{{{app:{EDITOR_ID}}}}}")));
        assert_full_copy(&full, &copy);

        let mut sparse = fixture(false, false);
        sparse.hero_apps[0].app.name = "加".repeat(150);
        let copy = template_copy(&sparse, false);
        assert!(sparse.fragments.idle_day.is_none());
        assert!(!copy["a03"]["title"].as_str().unwrap().contains("{{app:"));
        assert_full_copy(&sparse, &copy);
    }

    #[test]
    fn too_little_only_emits_light_copy() {
        let conn = test_db();
        let r = compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap();
        let copy = template_copy(&r, true);
        assert_eq!(
            copy.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["light"]
        );
        for &field in COPY_FIELDS
            .iter()
            .filter(|field| field.pointer.starts_with("/light/"))
        {
            let text = copy.pointer(field.pointer).unwrap().as_str().unwrap();
            assert!(field.fits(text, &BTreeMap::new()));
            assert!(!text.contains("[["));
            assert!(!text.contains('猫'));
            if field.pointer == "/light/body" {
                assert!(text.contains('我'));
            }
        }
    }

    #[test]
    fn large_counts_and_durations_are_compact_only_in_copy() {
        for (value, expected) in [
            (9_999, "9999"),
            (10_000, "1万"),
            (1_658_000, "165.8万"),
            (100_000_000, "1亿"),
            (370_000_000, "3.7亿"),
        ] {
            assert_eq!(count(value), expected);
        }
        let hour = 3_600_000;
        assert_eq!(duration(100 * hour - 60_000), "99小时59分");
        assert_eq!(duration(100 * hour), "100小时");

        let mut report = fixture(true, true);
        report.totals.foreground_ms = 1639 * hour + 3 * 60_000;
        report.keyboard.key_total = 1_658_000;
        report.mouse.move_px = 370_000_000;
        report.mouse.screens_1080p = 192_708;
        let placeholders = placeholders_annual(&report);
        assert_eq!(placeholders["foreground"], "1639小时");
        assert_eq!(placeholders["key_total"], "165.8万");
        assert_eq!(placeholders["mouse_move_px"], "3.7亿");
        assert_eq!(placeholders["mouse_screens"], "19.3万");
        assert_eq!(report.totals.foreground_ms, 5_900_580_000);
        assert_eq!(report.keyboard.key_total, 1_658_000);
        assert_eq!(report.mouse.move_px, 370_000_000);
        assert_full_copy(&report, &template_copy(&report, false));
    }

    #[test]
    fn copy_keeps_peak_and_focus_without_app_attribution() {
        let conn = test_db();
        for day in 1..=14 {
            insert_bucket(
                &conn,
                &format!("2026-07-{day:02}"),
                "01:00:00",
                ("unknown.bundle.id", "Unknown"),
                5000,
                1,
            );
        }
        let report = compute_annual_report(&conn, 2026, full_year_cutoff(&conn, 2026)).unwrap();
        assert_eq!(report.active_days, 14);
        assert!(report.peak_day.is_some());
        assert!(report.night.latest.is_some());
        assert!(report.fragments.longest_focus.is_some());
        let apps = app_placeholders(&report);
        for key in ["peak_app", "latest_app", "focus_app"] {
            assert!(!apps.contains_key(key));
        }
        assert!(!placeholders_annual(&report).contains_key("peak_app_active"));
        let copy = template_copy(&report, false);
        assert!(!copy["a05"]["lead"].as_str().unwrap().contains("窗口"));
        assert!(!copy["a08"]["beats"]["focus"]["body"]
            .as_str()
            .unwrap()
            .contains("陪得最久"));
        assert_full_copy(&report, &copy);
    }

    #[test]
    fn all_title_combinations_fit_the_title_spec() {
        let field = COPY_FIELDS
            .iter()
            .find(|field| field.pointer == "/a09/title")
            .unwrap();
        for rhythm in ["weekend_heavy", "weekday_heavy", "even", "unknown"] {
            for chronotype in ["night", "evening", "day", "early"] {
                for domain in [
                    "development",
                    "design",
                    "entertainment",
                    "document",
                    "communication",
                    "browsing",
                    "remote",
                    "download",
                    "ai_assistant",
                    "",
                ] {
                    let title = annual_title(rhythm, chronotype, domain);
                    assert!(field.fits(&title, &BTreeMap::new()), "{title}");
                    assert!(!title.contains('猫'));
                }
            }
        }
    }
}
