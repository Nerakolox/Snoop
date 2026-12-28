use super::{activity::COUNTERS, catalog::*, reports};
use serde_json::{json, Map, Value};

pub fn tool(name: &str) -> Map<String, Value> {
    let data = match name {
        OVERVIEW => stats(json!({
            "top_apps": array(stats(app())),
            "top_categories": array(stats(json!({"category":{"type":"string"}}))),
            "active_share": {"type":["number","null"]}, "input_gap":{"type":"boolean"}
        })),
        USAGE => page(json!({"oneOf":[
            optional(stats(app()), json!({"day":{"type":"string"}})),
            stats(json!({"day":{"type":"string"}}))
        ]})),
        SESSIONS => {
            let mut fields = app();
            fields.as_object_mut().unwrap().extend([
                ("linked".into(), json!({"type":"boolean"})),
                ("from_app_id".into(), json!({"type":["string","null"]})),
                ("start_ms".into(), json!({"type":"integer"})),
                ("end_ms".into(), json!({"type":"integer"})),
                ("foreground_ms".into(), json!({"type":"integer"})),
            ]);
            page(record(fields))
        }
        INPUTS => {
            let fields = COUNTERS
                .into_iter()
                .map(|key| (key.into(), json!({"type":"integer"})))
                .chain([("input_coverage".into(), json!({"type":["number","null"]}))])
                .collect();
            page(optional(
                record(Value::Object(fields)),
                json!({
                    "hour":{"type":"string"}, "day":{"type":"string"}
                }),
            ))
        }
        HEAT => {
            let mut grouping_fields = app();
            grouping_fields["hour"] = json!({"type":"string"});
            page(optional(
                record(json!({
                    "key_code":{"type":"string"}, "count":{"type":"integer"}
                })),
                grouping_fields,
            ))
        }
        SITES => optional(
            page(record(json!({
                "day":{"type":["string","null"]}, "domain":{"type":["string","null"]},
                "foreground_ms":{"type":"integer"}, "share":{"type":"number"}
            }))),
            json!({"foreground_ms":{"type":"integer"}}),
        ),
        LIST => page(record(report_summary())),
        REPORT => report(),
        _ => unreachable!("No output schema for {name}"),
    };

    let input = schema(name);
    let filters = ECHOED_FILTERS
        .iter()
        .filter_map(|&key| Some((key.to_owned(), input["properties"].get(key)?.clone())))
        .collect();
    let applied = optional(
        record(json!({
            "ignored_apps_excluded":{"type":"boolean"}, "ignored_domains_excluded":{"type":"boolean"},
            "imported_tai_included":{"type":"boolean"}
        })),
        Value::Object(filters),
    );
    let meta = record(json!({
        "schema_version":{"type":"string","const":"1"}, "timezone":{"type":"string"},
        "utc_offset_minutes":{"type":"integer"},
        "range_start_ms":{"type":"integer"}, "range_end_ms":{"type":"integer"},
        "day_assignment":{"type":"string","const":"bucket_start"}, "queried_at_ms":{"type":"integer"},
        "data_as_of_ms":{"type":["integer","null"]}, "input_coverage":{"type":["number","null"]},
        "applied_filters":applied, "next_cursor":{"type":["string","null"]}, "truncated":{"type":"boolean"}
    }));
    let Value::Object(schema) = record(json!({"data":data, "meta":meta})) else {
        unreachable!()
    };
    schema
}

fn record(properties: Value) -> Value {
    let required: Vec<_> = properties.as_object().unwrap().keys().collect();
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}

fn optional(mut schema: Value, properties: Value) -> Value {
    let Value::Object(properties) = properties else {
        unreachable!()
    };
    schema["properties"]
        .as_object_mut()
        .unwrap()
        .extend(properties);
    schema
}

fn array(items: Value) -> Value {
    json!({"type":"array","items":items})
}

fn page(items: Value) -> Value {
    record(json!({"items":array(items)}))
}

fn app() -> Value {
    json!({"app_id":{"type":"string"},"name":{"type":"string"},"category":{"type":"string"}})
}

fn stats(mut fields: Value) -> Value {
    for key in ["foreground_ms", "active_ms", "foreground_visits"] {
        fields[key] = json!({"type":"integer"});
    }
    fields["input_coverage"] = json!({"type":["number","null"]});
    record(fields)
}

fn report_period() -> Value {
    json!({
        "period_type":{"type":"string","enum":["daily","weekly","monthly","annual"]},
        "period_key":{"type":"string"}
    })
}

fn report_summary() -> Value {
    let mut fields = report_period();
    fields["status"] = json!({"type":"string","enum":["ok","too_little"]});
    for key in ["generated_at_ms", "active_ms", "foreground_ms"] {
        fields[key] = json!({"type":"integer"});
    }
    fields
}

fn report() -> Value {
    let numbers = |keys: &[&str]| -> Value {
        Value::Object(
            keys.iter()
                .map(|&key| (key.into(), json!({"type":"number"})))
                .collect(),
        )
    };
    let mut missing = report_period();
    missing["status"] = json!({"type":"string","const":"missing"});
    let mut saved = report_summary();
    saved["comparison"] = optional(record(json!({})), numbers(reports::COMPARISON_FIELDS));
    let mut trend = numbers(reports::TREND_FIELDS);
    trend["date"] = json!({"type":"string"});
    trend["week_start"] = json!({"type":"string"});
    let details = json!({
        "trend":array(optional(record(json!({})), trend)),
        "top_apps":array(optional(record(json!({"app_id":{"type":"string"},"name":{"type":"string"}})), numbers(reports::TOP_APP_FIELDS))),
        "narrative":{"type":["string","null"]}
    });
    json!({"oneOf":[record(missing), optional(record(saved), details)]})
}
