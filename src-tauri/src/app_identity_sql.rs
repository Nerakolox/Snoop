//! 仅在读取、分组时转换 ID。写入、备份和导入去重仍使用原路径。
use crate::app_identity::canonical_id;
use rusqlite::{functions::FunctionFlags, Connection, Error, Result};
use std::{cell::RefCell, collections::HashMap};

/// 在 idx_bucket_app 上逐个跳到下一条原始路径，避免遍历所有历史桶。
pub(crate) const RAW_IDS_SQL: &str = "
    WITH RECURSIVE paths(path) AS (
        SELECT MIN(app_bundle_id) FROM activity_buckets
        UNION ALL
        SELECT (SELECT MIN(app_bundle_id) FROM activity_buckets WHERE app_bundle_id > paths.path)
        FROM paths WHERE paths.path IS NOT NULL
    )
    SELECT path FROM paths WHERE path IS NOT NULL";

pub(crate) fn raw_id<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> Result<&'a str> {
    row.get_ref(idx)?.as_str().map_err(|err| {
        Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(err))
    })
}

pub(crate) fn read_id(row: &rusqlite::Row<'_>, idx: usize) -> Result<String> {
    Ok(canonical_id(raw_id(row, idx)?).into_owned())
}

pub(crate) fn register(conn: &Connection) -> Result<()> {
    // 避免每个桶重复解析同一个安装目录。每个连接独立缓存，限制导入数据的开销。
    let ids = RefCell::new(HashMap::<String, String>::new());
    conn.create_scalar_function(
        "stable_app_id",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        move |ctx| {
            let Some(raw) = ctx
                .get_raw(0)
                .as_str_or_null()
                .map_err(|e| Error::UserFunctionError(e.into()))?
            else {
                return Ok(None);
            };
            let mut ids = ids.borrow_mut();
            if let Some(id) = ids.get(raw) {
                return Ok(Some(id.clone()));
            }
            let id = canonical_id(raw).into_owned();
            if ids.len() < 2048 && raw.len() <= 4096 {
                ids.insert(raw.to_owned(), id.clone());
            }
            Ok(Some(id))
        },
    )
}
