//! Notetion backend: local SQLite storage for offline-first notes + P2P room metadata.
//! No external server or account is ever required.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::fs;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Manager, State};

struct AppState {
    db: Mutex<Connection>,
    db_path: String,
    device_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    id: String,
    parent_id: Option<String>,
    title: String,
    icon: String,
    content: String,
    ydoc: String,
    room_id: Option<String>,
    favorite: bool,
    trashed: bool,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    device_id: String,
    db_path: String,
}

type Res<T> = Result<T, String>;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

const COLS: &str =
    "id, parent_id, title, icon, content, ydoc, room_id, favorite, trashed, created_at, updated_at";

fn row_to_page(r: &Row, with_body: bool) -> rusqlite::Result<Page> {
    Ok(Page {
        id: r.get(0)?,
        parent_id: r.get(1)?,
        title: r.get(2)?,
        icon: r.get(3)?,
        content: if with_body { r.get(4)? } else { String::new() },
        ydoc: if with_body { r.get(5)? } else { String::new() },
        room_id: r.get(6)?,
        favorite: r.get::<_, i64>(7)? != 0,
        trashed: r.get::<_, i64>(8)? != 0,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

fn migrate(c: &Connection) -> rusqlite::Result<String> {
    c.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS pages (
            id TEXT PRIMARY KEY,
            parent_id TEXT,
            title TEXT NOT NULL DEFAULT '',
            icon TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '[]',
            ydoc TEXT NOT NULL DEFAULT '',
            room_id TEXT,
            favorite INTEGER NOT NULL DEFAULT 0,
            trashed INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_pages_parent ON pages(parent_id);
         CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
         );",
    )?;

    let mut stmt = c.prepare("PRAGMA table_info(pages)")?;
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .collect();
    if !cols.iter().any(|c| c == "ydoc") {
        c.execute("ALTER TABLE pages ADD COLUMN ydoc TEXT NOT NULL DEFAULT ''", [])?;
    }
    if !cols.iter().any(|c| c == "room_id") {
        c.execute("ALTER TABLE pages ADD COLUMN room_id TEXT", [])?;
    }

    let device_id: Option<String> = c
        .query_row("SELECT value FROM settings WHERE key='device_id'", [], |r| r.get(0))
        .optional()?;
    match device_id {
        Some(id) => Ok(id),
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            c.execute(
                "INSERT INTO settings (key, value) VALUES ('device_id', ?1)",
                params![id],
            )?;
            Ok(id)
        }
    }
}

#[tauri::command]
fn get_storage_info(state: State<AppState>) -> StorageInfo {
    StorageInfo {
        device_id: state.device_id.clone(),
        db_path: state.db_path.clone(),
    }
}

#[tauri::command]
fn list_pages(state: State<AppState>) -> Res<Vec<Page>> {
    let c = state.db.lock().map_err(err)?;
    let mut s = c
        .prepare(&format!("SELECT {COLS} FROM pages ORDER BY created_at"))
        .map_err(err)?;
    let rows = s.query_map([], |r| row_to_page(r, false)).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn get_page(state: State<AppState>, id: String) -> Res<Option<Page>> {
    let c = state.db.lock().map_err(err)?;
    c.query_row(
        &format!("SELECT {COLS} FROM pages WHERE id = ?1"),
        params![id],
        |r| row_to_page(r, true),
    )
    .optional()
    .map_err(err)
}

#[tauri::command]
fn create_page(state: State<AppState>, parent_id: Option<String>, ydoc: Option<String>) -> Res<Page> {
    let c = state.db.lock().map_err(err)?;
    let id = uuid::Uuid::new_v4().to_string();
    let t = now();
    let ydoc_str = ydoc.unwrap_or_default();
    c.execute(
        "INSERT INTO pages (id, parent_id, ydoc, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, parent_id, ydoc_str, t],
    )
    .map_err(err)?;
    c.query_row(
        &format!("SELECT {COLS} FROM pages WHERE id = ?1"),
        params![id],
        |r| row_to_page(r, true),
    )
    .map_err(err)
}

#[tauri::command]
fn update_page(
    state: State<AppState>,
    id: String,
    title: String,
    icon: String,
    content: String,
    ydoc: String,
) -> Res<()> {
    let c = state.db.lock().map_err(err)?;
    c.execute(
        "UPDATE pages SET title=?2, icon=?3, content=?4, ydoc=?5, updated_at=?6 WHERE id=?1",
        params![id, title, icon, content, ydoc, now()],
    )
    .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn set_favorite(state: State<AppState>, id: String, favorite: bool, ydoc: Option<String>) -> Res<()> {
    let c = state.db.lock().map_err(err)?;
    if let Some(ref y) = ydoc {
        c.execute(
            "UPDATE pages SET favorite=?2, ydoc=?3, updated_at=?4 WHERE id=?1",
            params![id, favorite as i64, y, now()],
        )
        .map_err(err)?;
    } else {
        c.execute("UPDATE pages SET favorite=?2 WHERE id=?1", params![id, favorite as i64])
            .map_err(err)?;
    }
    Ok(())
}

/// Trash / restore a page together with all its descendants.
#[tauri::command]
fn set_trashed(state: State<AppState>, id: String, trashed: bool) -> Res<()> {
    let c = state.db.lock().map_err(err)?;
    c.execute(
        "WITH RECURSIVE tree(id) AS (
            SELECT ?1 UNION ALL SELECT p.id FROM pages p JOIN tree t ON p.parent_id = t.id
         ) UPDATE pages SET trashed=?2, updated_at=?3 WHERE id IN tree",
        params![id, trashed as i64, now()],
    )
    .map_err(err)?;
    Ok(())
}

/// Permanently delete a page and all its descendants.
#[tauri::command]
fn delete_page(state: State<AppState>, id: String) -> Res<()> {
    let c = state.db.lock().map_err(err)?;
    c.execute(
        "WITH RECURSIVE tree(id) AS (
            SELECT ?1 UNION ALL SELECT p.id FROM pages p JOIN tree t ON p.parent_id = t.id
         ) DELETE FROM pages WHERE id IN tree",
        params![id],
    )
    .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn search_pages(state: State<AppState>, query: String) -> Res<Vec<Page>> {
    let c = state.db.lock().map_err(err)?;
    let q = format!("%{}%", query);
    let mut s = c
        .prepare(&format!(
            "SELECT {COLS} FROM pages WHERE trashed=0 AND (title LIKE ?1 OR content LIKE ?1)
             ORDER BY updated_at DESC LIMIT 50"
        ))
        .map_err(err)?;
    let rows = s.query_map(params![q], |r| row_to_page(r, false)).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn set_page_room(state: State<AppState>, id: String, room_id: Option<String>) -> Res<()> {
    let c = state.db.lock().map_err(err)?;
    let r = room_id.filter(|s| !s.trim().is_empty());
    c.execute("UPDATE pages SET room_id=?2 WHERE id=?1", params![id, r])
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn join_shared_page(state: State<AppState>, room_id: String) -> Res<Page> {
    let room = room_id.trim().to_string();
    if room.is_empty() {
        return Err("Room code cannot be empty".into());
    }
    let c = state.db.lock().map_err(err)?;
    if let Some(existing) = c
        .query_row(
            &format!("SELECT {COLS} FROM pages WHERE room_id = ?1 LIMIT 1"),
            params![room],
            |r| row_to_page(r, true),
        )
        .optional()
        .map_err(err)?
    {
        return Ok(existing);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let t = now();
    c.execute(
        "INSERT INTO pages (id, room_id, title, created_at, updated_at) VALUES (?1, ?2, '', ?3, ?3)",
        params![id, room, t],
    )
    .map_err(err)?;
    c.query_row(
        &format!("SELECT {COLS} FROM pages WHERE id = ?1"),
        params![id],
        |r| row_to_page(r, true),
    )
    .map_err(err)
}

fn ai_key_entry(provider: &str) -> Res<keyring::Entry> {
    let account = match provider {
        "anthropic" => "claude-api-key".to_string(), // name from when Claude was the only provider
        _ => format!("ai-key-{provider}"),
    };
    keyring::Entry::new("com.notetion.desktop", &account).map_err(err)
}

/// AI API keys, one per provider, live in the OS keychain, never in notetion.db.
#[tauri::command]
fn get_ai_key(provider: String) -> Res<Option<String>> {
    match ai_key_entry(&provider)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// Store the key; an empty string removes it.
#[tauri::command]
fn set_ai_key(provider: String, key: String) -> Res<()> {
    let entry = ai_key_entry(&provider)?;
    if !key.is_empty() {
        return entry.set_password(&key).map_err(err);
    }
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(err(e)),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init()) // opens web links in the browser
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let db_file = dir.join("notetion.db");
            let db_path = db_file.to_string_lossy().to_string();
            let conn = Connection::open(&db_file)?;
            let device_id = migrate(&conn)?;
            app.manage(AppState {
                db: Mutex::new(conn),
                db_path,
                device_id,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_storage_info,
            list_pages,
            get_page,
            create_page,
            update_page,
            set_favorite,
            set_trashed,
            delete_page,
            search_pages,
            set_page_room,
            join_shared_page,
            get_ai_key,
            set_ai_key
        ])
        .run(tauri::generate_context!())
        .expect("error while running Notetion");
}
