use rusqlite::Connection;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Falha ao localizar app_data_dir: {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Falha ao criar pasta de dados: {e}"))?;
    Ok(dir.join("dash_clipper.db"))
}

pub fn open_db(app: &AppHandle) -> Result<Connection, String> {
    let path = db_path(app)?;
    let conn = Connection::open(&path)
        .map_err(|e| format!("Falha ao abrir banco SQLite: {e}"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
        .map_err(|e| format!("Falha ao configurar PRAGMA SQLite: {e}"))?;
    Ok(conn)
}

pub fn init_tables(app: &AppHandle) -> Result<(), String> {
    let conn = open_db(app)?;
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS app_kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'long',
          mode TEXT NOT NULL DEFAULT 'auto',
          orient TEXT NOT NULL DEFAULT 'v',
          fps INTEGER NOT NULL DEFAULT 30,
          transition TEXT NOT NULL DEFAULT 'cut',
          renderer TEXT NOT NULL DEFAULT 'gpu',
          status TEXT NOT NULL DEFAULT 'draft',
          source_url TEXT,
          source_path TEXT,
          work_dir TEXT,
          duration_s REAL DEFAULT 0,
          out_file TEXT,
          error TEXT,
          summary_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_projects_kind ON projects(kind, updated_at);

        CREATE TABLE IF NOT EXISTS clips (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          start_s REAL NOT NULL,
          end_s REAL NOT NULL,
          score REAL DEFAULT 0,
          hook_text TEXT,
          ai_title TEXT,
          ai_score REAL,
          review TEXT DEFAULT 'pending',
          selected INTEGER DEFAULT 0,
          out_file TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_clips_proj ON clips(project_id, start_s);

        CREATE TABLE IF NOT EXISTS media_bins (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS media (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'video',
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          orig_path TEXT,
          dur REAL DEFAULT 0,
          w INTEGER DEFAULT 0,
          h INTEGER DEFAULT 0,
          fps REAL DEFAULT 30,
          has_audio INTEGER DEFAULT 0,
          bin_id TEXT,
          thumb TEXT,
          size_bytes INTEGER DEFAULT 0,
          lib_item_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_media_proj ON media(project_id, kind);

        CREATE TABLE IF NOT EXISTS lib_roots (
          id TEXT PRIMARY KEY,
          path TEXT UNIQUE NOT NULL,
          recursive INTEGER NOT NULL DEFAULT 1,
          added_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS lib_items (
          id TEXT PRIMARY KEY,
          root_id TEXT,
          source_type TEXT NOT NULL DEFAULT 'local',
          remote_url TEXT,
          license TEXT,
          path TEXT NOT NULL,
          path_key TEXT UNIQUE NOT NULL,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          dur REAL DEFAULT 0,
          w INTEGER DEFAULT 0,
          h INTEGER DEFAULT 0,
          fps REAL DEFAULT 30,
          has_audio INTEGER DEFAULT 0,
          thumb TEXT,
          size_bytes INTEGER DEFAULT 0,
          mtime INTEGER DEFAULT 0,
          meta_ok INTEGER DEFAULT 0,
          missing INTEGER DEFAULT 0,
          uses INTEGER DEFAULT 0,
          rating INTEGER DEFAULT 0,
          last_used TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_lib_kind ON lib_items(kind, missing);

        CREATE TABLE IF NOT EXISTS lib_tags (
          item_id TEXT NOT NULL REFERENCES lib_items(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'auto',
          weight REAL NOT NULL DEFAULT 1.0,
          PRIMARY KEY (item_id, tag)
        );
        CREATE INDEX IF NOT EXISTS idx_lib_tags ON lib_tags(tag);

        CREATE TABLE IF NOT EXISTS tracks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          item_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          point TEXT NOT NULL,
          params_json TEXT NOT NULL,
          data_path TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_tracks_proj ON tracks(project_id, item_id);

        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          platform TEXT NOT NULL,
          handle TEXT NOT NULL,
          logo_path TEXT,
          auto_post INTEGER NOT NULL DEFAULT 0,
          yt_connected INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS posts (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
          account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
          platform TEXT NOT NULL,
          title TEXT,
          caption TEXT,
          scheduled_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled',
          upload_state TEXT,
          remote_url TEXT,
          error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_posts_sched ON posts(status, scheduled_at);

        CREATE TABLE IF NOT EXISTS lab_labels (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          start_s REAL NOT NULL,
          end_s REAL NOT NULL,
          cat TEXT NOT NULL,
          quality INTEGER NOT NULL DEFAULT 3,
          hook INTEGER NOT NULL DEFAULT 3,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        ",
    )
    .map_err(|e| format!("Falha ao inicializar tabelas do Dash Clipper: {e}"))?;
    // Bancos antigos podem não ter a coluna de título por IA.
    let _ = conn.execute("ALTER TABLE clips ADD COLUMN ai_title TEXT", []);
    let _ = conn.execute("ALTER TABLE clips ADD COLUMN ai_score REAL", []);
    Ok(())
}
