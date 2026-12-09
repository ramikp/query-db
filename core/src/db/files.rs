//! CSV, TSV and Parquet files, or a folder of them: each file is loaded into an in-memory SQLite table named after it,
//! so everything else treats them as SQLite. Always read-only: changes could not be saved back to the file.
// ponytail: every file is loaded into memory on each open; query it in place (DuckDB) if big files hurt.
use super::err;
use parquet::basic::{ConvertedType, Type as Physical};
use parquet::file::reader::{FileReader, SerializedFileReader};
use parquet::record::Field;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use std::{collections::HashSet, fs::File, path::{Path, PathBuf}};

enum Value {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

fn extension(path: impl AsRef<Path>) -> String {
    path.as_ref().extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase()
}

fn is_file(path: impl AsRef<Path>) -> bool {
    matches!(extension(path).as_str(), "csv" | "tsv" | "parquet")
}

/// A leading `~/` means the home folder.
pub(super) fn expand(path: &str) -> String {
    match path.strip_prefix("~/") {
        Some(rest) => format!("{}/{rest}", std::env::var("HOME").unwrap_or_default()),
        None => path.to_string(),
    }
}

/// A data file or a folder, as opposed to a SQLite database file.
pub(crate) fn is_data(path: &str) -> bool {
    let path = expand(path);
    is_file(&path) || Path::new(&path).is_dir()
}

/// The path itself, or the data files directly inside it (subfolders and hidden files are skipped).
fn data_files(path: &str) -> Result<Vec<PathBuf>, String> {
    if !Path::new(path).is_dir() {
        return Ok(vec![path.into()]);
    }
    let mut found = Vec::new();
    for entry in std::fs::read_dir(path).map_err(err)? {
        let p = entry.map_err(err)?.path();
        let hidden = p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'));
        if !hidden && p.is_file() && is_file(&p) {
            found.push(p);
        }
    }
    if found.is_empty() {
        return Err("No CSV, TSV or Parquet files in this folder".into());
    }
    found.sort();
    Ok(found)
}

/// On a blocking thread: parsing is slow, and sqlx's borrowed futures aren't `Send` enough for a command.
pub(super) async fn load(path: &str) -> Result<SqlitePool, String> {
    let path = path.to_string();
    tauri::async_runtime::spawn_blocking(move || tauri::async_runtime::block_on(read(&path))).await.map_err(err)?
}

async fn read(path: &str) -> Result<SqlitePool, String> {
    // The database lives in its one connection, so the pool must never retire it.
    let pool = SqlitePoolOptions::new()
        .min_connections(1)
        .max_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect_with(SqliteConnectOptions::new().in_memory(true).foreign_keys(false)) // links are for the diagram only
        .await
        .map_err(err)?;
    let files = data_files(path)?;
    // sales.csv beside sales.parquet becomes sales and sales_2
    let tables = unique(files.iter().map(|f| f.file_stem().unwrap_or_default().to_string_lossy().into_owned()));
    for (file, table) in files.iter().zip(&tables) {
        let loaded = match extension(file).as_str() {
            "parquet" => parquet(&pool, file, table).await,
            "tsv" => csv(&pool, file, table, b'\t').await,
            _ => csv(&pool, file, table, b',').await,
        };
        loaded.map_err(|e| format!("{}: {e}", file.file_name().unwrap_or_default().to_string_lossy()))?;
    }
    link(&pool, &tables).await?;
    sqlx::raw_sql("PRAGMA query_only = ON").execute(&pool).await.map_err(err)?;
    Ok(pool)
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// SQLite wants every column named, and differently (ignoring case).
fn unique(names: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    names
        .enumerate()
        .map(|(i, name)| {
            let base = if name.is_empty() { format!("column_{}", i + 1) } else { name };
            let mut out = base.clone();
            let mut n = 1;
            while !seen.insert(out.to_ascii_lowercase()) {
                n += 1;
                out = format!("{base}_{n}");
            }
            out
        })
        .collect()
}

async fn fill(pool: &SqlitePool, table: &str, columns: &[String], types: &[&str], rows: impl Iterator<Item = Result<Vec<Value>, String>>) -> Result<(), String> {
    let defs: Vec<String> = columns.iter().zip(types).map(|(c, t)| format!("{} {t}", quote(c))).collect();
    let mut tx = pool.begin().await.map_err(err)?;
    sqlx::raw_sql(&format!("CREATE TABLE {} ({})", quote(table), defs.join(", "))).execute(&mut *tx).await.map_err(err)?;
    let insert = format!("INSERT INTO {} VALUES ({})", quote(table), vec!["?"; columns.len()].join(", "));
    for row in rows {
        let mut q = sqlx::query(&insert);
        for v in row? {
            q = match v {
                Value::Null => q.bind(None::<String>),
                Value::Int(x) => q.bind(x),
                Value::Real(x) => q.bind(x),
                Value::Text(x) => q.bind(x),
                Value::Blob(x) => q.bind(x),
            };
        }
        q.execute(&mut *tx).await.map_err(err)?;
    }
    tx.commit().await.map_err(err)
}

/// Files declare no foreign keys, so guess them for the diagram: `user_id` points at `users.id` (or `user.id`)
/// when those ids are unique and every value in `user_id` is one of them.
async fn link(pool: &SqlitePool, tables: &[String]) -> Result<(), String> {
    let mut columns = Vec::new(); // per table: (name, type)
    for table in tables {
        let info: Vec<(String, String)> = sqlx::query_as("SELECT name, type FROM pragma_table_info(?)").bind(table).fetch_all(pool).await.map_err(err)?;
        columns.push(info);
    }
    let id_of = |i: usize| columns[i].iter().find(|(c, _)| c.eq_ignore_ascii_case("id")).map(|(c, _)| c);
    let mut links = Vec::new(); // (table, column, target table)
    for (from, table) in tables.iter().enumerate() {
        for (column, _) in &columns[from] {
            let Some(stem) = column.to_ascii_lowercase().strip_suffix("_id").map(str::to_string) else { continue };
            let mut names = vec![stem.clone(), format!("{stem}s"), format!("{stem}es")];
            if let Some(s) = stem.strip_suffix('y') {
                names.push(format!("{s}ies"));
            }
            let Some(to) = names.iter().find_map(|n| tables.iter().position(|t| t.eq_ignore_ascii_case(n))) else { continue };
            let Some(id) = id_of(to) else { continue };
            let (c, t, p, id) = (quote(column), quote(table), quote(&tables[to]), quote(id));
            let fits: bool = sqlx::query_scalar(&format!(
                "SELECT (SELECT COUNT(*) = COUNT(DISTINCT {id}) FROM {p}) \
                 AND EXISTS (SELECT 1 FROM {t} WHERE {c} IS NOT NULL) \
                 AND NOT EXISTS (SELECT {c} FROM {t} WHERE {c} IS NOT NULL EXCEPT SELECT {id} FROM {p})"
            ))
            .fetch_one(pool)
            .await
            .map_err(err)?;
            if fits {
                links.push((from, column.clone(), to));
            }
        }
    }
    // SQLite can't add a foreign key to an existing table, so each linked table is copied into one that has it.
    for (from, table) in tables.iter().enumerate() {
        let mut defs: Vec<String> = columns[from].iter().map(|(c, t)| format!("{} {t}", quote(c))).collect();
        let own = defs.len();
        for (_, column, to) in links.iter().filter(|l| l.0 == from) {
            let id = id_of(*to).map(|c| quote(c)).unwrap_or_default();
            defs.push(format!("FOREIGN KEY ({}) REFERENCES {} ({id})", quote(column), quote(&tables[*to])));
        }
        if defs.len() > own {
            let (t, tmp) = (quote(table), quote("tmp/")); // no file name has a slash
            let sql = format!("CREATE TABLE {tmp} ({}); INSERT INTO {tmp} SELECT * FROM {t}; DROP TABLE {t}; ALTER TABLE {tmp} RENAME TO {t}", defs.join(", "));
            sqlx::raw_sql(&sql).execute(pool).await.map_err(err)?;
        }
    }
    // after the copies, which would drop an index made before them
    for to in links.iter().map(|l| l.2).collect::<HashSet<_>>() {
        let id = id_of(to).map(|c| quote(c)).unwrap_or_default();
        let sql = format!("CREATE UNIQUE INDEX {} ON {} ({id})", quote(&format!("{}/id", tables[to])), quote(&tables[to]));
        sqlx::raw_sql(&sql).execute(pool).await.map_err(err)?;
    }
    Ok(())
}

/// The column type that keeps `v` as written: "007", "+1" or a 20-digit id must stay text.
fn type_of(v: &str) -> &'static str {
    if v.parse::<i64>().is_ok_and(|n| n.to_string() == v) {
        return "INTEGER";
    }
    let digits = v.strip_prefix('-').unwrap_or(v);
    match digits.split_once('.') {
        Some((a, b))
            if (a == "0" || !a.starts_with('0'))
                && !a.is_empty()
                && !b.is_empty()
                && a.len() + b.len() <= 15
                && a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit()) => "REAL",
        _ => "TEXT",
    }
}

/// First row is the header; an empty field is NULL. A row with the wrong number of fields is an error.
async fn csv(pool: &SqlitePool, path: &Path, table: &str, delimiter: u8) -> Result<(), String> {
    let open = || csv::ReaderBuilder::new().delimiter(delimiter).from_path(path).map_err(err);
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    let mut reader = open()?;
    let columns = unique(reader.byte_headers().map_err(err)?.iter().map(|h| text(h).trim_start_matches('\u{feff}').to_string()));
    if columns.is_empty() {
        return Err("The file is empty".into());
    }
    // first pass: a column is a number only if every value in it is one
    let mut seen: Vec<Option<&str>> = vec![None; columns.len()];
    for record in reader.byte_records() {
        for (t, v) in seen.iter_mut().zip(record.map_err(err)?.iter()) {
            if !v.is_empty() {
                let next = type_of(&text(v));
                *t = Some(match (*t, next) {
                    (None, n) => n,
                    (Some(a), b) if a == b => a,
                    (Some("TEXT"), _) | (_, "TEXT") => "TEXT",
                    _ => "REAL",
                });
            }
        }
    }
    let types: Vec<&str> = seen.into_iter().map(|t| t.unwrap_or("TEXT")).collect();
    let mut reader = open()?;
    let rows = reader.byte_records().map(|record| {
        let record = record.map_err(err)?;
        Ok(record.iter().map(|v| if v.is_empty() { Value::Null } else { Value::Text(text(v)) }).collect())
    });
    fill(pool, table, &columns, &types, rows).await
}

fn value(field: &Field) -> Value {
    match field {
        Field::Null => Value::Null,
        Field::Bool(x) => Value::Int(*x as i64),
        Field::Byte(x) => Value::Int((*x).into()),
        Field::Short(x) => Value::Int((*x).into()),
        Field::Int(x) => Value::Int((*x).into()),
        Field::Long(x) => Value::Int(*x),
        Field::UByte(x) => Value::Int((*x).into()),
        Field::UShort(x) => Value::Int((*x).into()),
        Field::UInt(x) => Value::Int((*x).into()),
        Field::Float(x) => Value::Text(x.to_string()), // via text, so 0.1 doesn't become 0.10000000149
        Field::Double(x) => Value::Real(*x),
        Field::Str(x) => Value::Text(x.clone()),
        Field::Bytes(x) => Value::Blob(x.data().to_vec()),
        other => Value::Text(other.to_string()), // dates, times, decimals, nested values
    }
}

async fn parquet(pool: &SqlitePool, path: &Path, table: &str) -> Result<(), String> {
    let reader = SerializedFileReader::new(File::open(path).map_err(err)?).map_err(err)?;
    let fields = reader.metadata().file_metadata().schema().get_fields();
    let columns = unique(fields.iter().map(|f| f.name().to_string()));
    let types: Vec<&str> = fields
        .iter()
        .map(|f| {
            if !f.is_primitive() || matches!(f.get_basic_info().converted_type(), ConvertedType::DECIMAL | ConvertedType::UINT_64) {
                return "TEXT";
            }
            match f.get_physical_type() {
                Physical::BOOLEAN | Physical::INT32 | Physical::INT64 => "INTEGER",
                Physical::FLOAT | Physical::DOUBLE => "REAL",
                _ => "TEXT",
            }
        })
        .collect();
    let rows = reader.get_row_iter(None).map_err(err)?.map(|row| Ok(row.map_err(err)?.get_column_iter().map(|(_, f)| value(f)).collect()));
    fill(pool, table, &columns, &types, rows).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use parquet::data_type::{ByteArray, ByteArrayType, Int64Type};
    use parquet::file::writer::SerializedFileWriter;

    fn temp(name: &str) -> String {
        std::env::temp_dir().join(format!("querydb-{}-{name}", std::process::id())).display().to_string()
    }

    async fn all(path: &str) -> (Db, Vec<Vec<Option<String>>>) {
        let db = Db::Lite(load(path).await.unwrap());
        let t = db.ident(Path::new(path).file_stem().unwrap().to_str().unwrap());
        let rows = db.query(&format!("SELECT * FROM {t}")).await.unwrap().rows;
        (db, rows)
    }

    fn row(v: &[&str]) -> Vec<Option<String>> {
        v.iter().map(|s| (!s.is_empty()).then(|| s.to_string())).collect()
    }

    #[tokio::test]
    async fn csv_keeps_values_and_is_read_only() {
        let path = temp("t.csv");
        std::fs::write(&path, "\u{feff}id,zip,price,id,\n10,007,2.5,\"a,b\",\n9,100,3,,x\n").unwrap();
        let (db, rows) = all(&path).await;
        assert_eq!(rows, [row(&["10", "007", "2.5", "a,b", ""]), row(&["9", "100", "3.0", "", "x"])]);
        let t = db.ident(Path::new(&path).file_stem().unwrap().to_str().unwrap());
        let g = db.query(&format!("SELECT * FROM {t} ORDER BY id")).await.unwrap();
        assert_eq!(g.columns, ["id", "zip", "price", "id_2", "column_5"]);
        assert_eq!(g.rows[0][0].as_deref(), Some("9"), "numbers sort as numbers");
        assert!(db.query(&format!("DELETE FROM {t}")).await.is_err());
        std::fs::write(&path, "a,b\n1\n").unwrap();
        assert!(load(&path).await.is_err(), "a short row must not be accepted");
        std::fs::remove_file(path).ok();
    }

    #[tokio::test]
    async fn folder_has_a_table_per_file() {
        let dir = PathBuf::from(temp("folder"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.display().to_string();
        assert!(load(&path).await.is_err(), "no data files");
        std::fs::write(dir.join("users.csv"), "id,name\n1,a\n").unwrap();
        std::fs::write(dir.join("Users.tsv"), "id\n2\n").unwrap();
        std::fs::write(dir.join("orders.csv"), "user_id\n1\n").unwrap();
        std::fs::write(dir.join("notes.txt"), "skipped").unwrap();
        std::fs::write(dir.join("._orders.csv"), "skipped").unwrap();
        assert!(is_data(&path));
        let db = Db::Lite(load(&path).await.unwrap());
        assert_eq!(db.objects().await.unwrap().rows.len(), 3);
        let g = db.query("SELECT name FROM users_2 JOIN orders ON user_id = id").await;
        let h = db.query("SELECT name FROM users JOIN orders ON user_id = id").await;
        // "Users" sorts first, so it keeps the name and users.csv becomes users_2
        assert_eq!(g.unwrap().rows, [row(&["a"])]);
        assert!(h.is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn folder_guesses_links() {
        let dir = PathBuf::from(temp("links"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("categories.csv"), "id,category_id\n1,\n2,1\n").unwrap();
        std::fs::write(dir.join("users.csv"), "id,category_id\n1,2\n2,1\n").unwrap();
        // shop_id: no such table; coupon_id: a value with no coupon; tag_id: ids repeat
        std::fs::write(dir.join("orders.csv"), "user_id,shop_id,coupon_id,tag_id\n1,1,9,1\n,1,1,1\n").unwrap();
        std::fs::write(dir.join("coupons.csv"), "id\n1\n").unwrap();
        std::fs::write(dir.join("tags.csv"), "id\n1\n1\n").unwrap();
        let db = Db::Lite(load(&dir.display().to_string()).await.unwrap());
        let links = db
            .query("SELECT m.name, f.\"from\", f.\"table\", f.\"to\" FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' ORDER BY 1")
            .await
            .unwrap();
        assert_eq!(links.rows, [
            row(&["categories", "category_id", "categories", "id"]),
            row(&["orders", "user_id", "users", "id"]),
            row(&["users", "category_id", "categories", "id"]),
        ]);
        assert_eq!(db.query("SELECT COUNT(*) FROM orders").await.unwrap().rows, [row(&["2"])]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn parquet_loads() {
        let path = temp("p.parquet");
        let schema = parquet::schema::parser::parse_message_type("message m { required int64 id; required binary name (UTF8); }").unwrap();
        let mut w = SerializedFileWriter::new(File::create(&path).unwrap(), schema.into(), Default::default()).unwrap();
        let mut group = w.next_row_group().unwrap();
        let mut col = group.next_column().unwrap().unwrap();
        col.typed::<Int64Type>().write_batch(&[1, 2], None, None).unwrap();
        col.close().unwrap();
        let mut col = group.next_column().unwrap().unwrap();
        col.typed::<ByteArrayType>().write_batch(&[ByteArray::from("a"), ByteArray::from("b")], None, None).unwrap();
        col.close().unwrap();
        group.close().unwrap();
        w.close().unwrap();
        assert_eq!(all(&path).await.1, [row(&["1", "a"]), row(&["2", "b"])]);
        std::fs::remove_file(path).ok();
    }
}
