use reqwest::Client;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::core::{
    generate_thumb, load_settings, probe_media_meta, project_work_dir,
};
use crate::projects::MediaItem;

const VIDEO_EXTS: &[&str] = &["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts"];
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"];
const AUDIO_EXTS: &[&str] = &["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"];

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "from", "this", "that", "clip", "video", "image", "img",
    "audio", "sound", "sfx", "stock", "hd", "4k", "1080p", "720p", "final", "copy", "para",
    "com", "sem", "das", "dos", "uma", "uns", "por", "que", "de", "da", "do", "em", "na", "no",
];

pub fn kind_of_path(p: &Path) -> Option<&'static str> {
    let ext = p.extension()?.to_str()?.to_ascii_lowercase();
    if VIDEO_EXTS.contains(&ext.as_str()) {
        Some("video")
    } else if IMAGE_EXTS.contains(&ext.as_str()) {
        Some("image")
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        Some("audio")
    } else {
        None
    }
}

pub fn norm_ascii(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.to_lowercase().chars() {
        let rep = match ch {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            _ => ch,
        };
        out.push(rep);
    }
    out
}

fn tokenize_text(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for part in norm_ascii(raw).split(|c: char| !c.is_alphanumeric()) {
        let p = part.trim();
        if p.len() < 2 || p.len() > 28 {
            continue;
        }
        if p.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if STOPWORDS.contains(&p) {
            continue;
        }
        if seen.insert(p.to_string()) {
            out.push(p.to_string());
        }
    }
    out
}

fn folder_tokens_for(file_path: &Path, root_path: Option<&Path>) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = file_path.parent();
    let mut depth = 0u8;
    while let Some(dir) = cur {
        if depth >= 3 {
            break;
        }
        if let Some(name) = dir.file_name().and_then(|s| s.to_str()) {
            for t in tokenize_text(name) {
                if !out.contains(&t) {
                    out.push(t);
                }
            }
        }
        if let Some(root) = root_path {
            if dir == root {
                break;
            }
        }
        depth += 1;
        cur = dir.parent();
    }
    out
}

fn clean_path(p: &Path) -> Result<PathBuf, String> {
    let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    #[cfg(windows)]
    {
        let s = abs.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(abs)
}

fn path_key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

pub fn allow_library_scopes(app: &AppHandle) {
    let scope = app.asset_protocol_scope();
    let cfg = load_settings(app);
    let _ = scope.allow_directory(&PathBuf::from(&cfg.cache_dir), true);
    let _ = scope.allow_directory(&PathBuf::from(&cfg.storage_dir), true);
    let Ok(conn) = crate::db::open_db(app) else {
        return;
    };
    if let Ok(mut st) = conn.prepare("SELECT path FROM lib_roots") {
        if let Ok(rows) = st.query_map([], |r| r.get::<_, String>(0)) {
            for p in rows.flatten() {
                let pb = PathBuf::from(p);
                if pb.is_dir() {
                    let _ = scope.allow_directory(&pb, true);
                }
            }
        }
    }
    if let Ok(mut st) = conn.prepare("SELECT DISTINCT path FROM lib_items WHERE missing = 0") {
        if let Ok(rows) = st.query_map([], |r| r.get::<_, String>(0)) {
            let mut dirs = HashSet::new();
            for p in rows.flatten() {
                if let Some(parent) = Path::new(&p).parent() {
                    if parent.is_dir() {
                        dirs.insert(parent.to_path_buf());
                    }
                }
            }
            for d in dirs {
                let _ = scope.allow_directory(&d, false);
            }
        }
    };
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibRoot {
    pub id: String,
    pub path: String,
    pub recursive: bool,
    pub added_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibScanOut {
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibItem {
    pub id: String,
    pub root_id: Option<String>,
    pub source_type: String,
    pub remote_url: Option<String>,
    pub license: Option<String>,
    pub path: String,
    pub kind: String,
    pub name: String,
    pub dur: f64,
    pub w: i64,
    pub h: i64,
    pub fps: f64,
    pub has_audio: bool,
    pub thumb: Option<String>,
    pub size_bytes: i64,
    pub mtime: i64,
    pub meta_ok: bool,
    pub missing: bool,
    pub uses: i64,
    pub rating: i64,
    pub last_used: Option<String>,
    pub tags: Vec<String>,
    pub auto_tags: Vec<String>,
    pub folder_tags: Vec<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibFilter {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub source_type: Option<String>,
    pub tags: Option<Vec<String>>,
    pub missing: Option<bool>,
    pub no_tags: Option<bool>,
    pub sort: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

fn scan_dir(dir: &Path, depth: u8, recursive: bool, out: &mut Vec<PathBuf>) {
    if depth > 10 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for ent in rd.flatten() {
        let Ok(ft) = ent.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.starts_with('$') {
            continue;
        }
        let p = ent.path();
        if ft.is_dir() {
            if recursive {
                scan_dir(&p, depth + 1, true, out);
            }
        } else if kind_of_path(&p).is_some() {
            out.push(p);
        }
    }
}

fn insert_tags(conn: &Connection, item_id: &str, tags: &[String], source: &str, weight: f64) {
    for t in tags {
        let clean = t.trim().to_lowercase();
        if clean.is_empty() || clean.chars().count() > 36 {
            continue;
        }
        let _ = conn.execute(
            "INSERT INTO lib_tags(item_id, tag, source, weight) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(item_id, tag) DO UPDATE SET
               source = CASE WHEN excluded.source = 'user' THEN 'user' ELSE lib_tags.source END,
               weight = MAX(lib_tags.weight, excluded.weight)",
            rusqlite::params![item_id, clean, source, weight],
        );
    }
}

fn upsert_local_files(
    app: &AppHandle,
    files: &[PathBuf],
    root_id: Option<&str>,
    root_path: Option<&Path>,
) -> Result<LibScanOut, String> {
    let mut conn = crate::db::open_db(app)?;
    let cfg = load_settings(app);
    let thumbs_dir = PathBuf::from(&cfg.cache_dir).join("libthumbs");
    let _ = std::fs::create_dir_all(&thumbs_dir);

    let mut out = LibScanOut {
        added: 0,
        updated: 0,
        skipped: 0,
    };

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for f in files {
        let Some(kind) = kind_of_path(f) else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(f) else {
            continue;
        };
        let size = meta.len() as i64;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let p_str = f.to_string_lossy().to_string();
        let p_key = path_key(f);
        let name = f
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("arquivo")
            .to_string();

        let existing: Option<(String, i64, i64, i64)> = tx
            .query_row(
                "SELECT id, size_bytes, mtime, meta_ok FROM lib_items WHERE path_key = ?1",
                rusqlite::params![p_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((id, old_size, old_mtime, meta_ok)) = existing {
            if old_size == size && old_mtime == mtime && meta_ok == 1 {
                let _ = tx.execute(
                    "UPDATE lib_items SET missing = 0, root_id = COALESCE(root_id, ?1) WHERE id = ?2",
                    rusqlite::params![root_id, id],
                );
                out.skipped += 1;
                continue;
            }
            let (dur, w, h, fps, has_audio) = if kind == "image" {
                let (_, pw, ph, _, _) = probe_media_meta(f);
                (5.0, pw, ph, 0.0, false)
            } else {
                probe_media_meta(f)
            };
            let _ = tx.execute(
                "UPDATE lib_items SET size_bytes = ?1, mtime = ?2, dur = ?3, w = ?4, h = ?5, fps = ?6, has_audio = ?7, meta_ok = 1, missing = 0
                 WHERE id = ?8",
                rusqlite::params![size, mtime, dur, w, h, fps, if has_audio { 1 } else { 0 }, id],
            );
            out.updated += 1;
        } else {
            let id = Uuid::new_v4().to_string();
            let (dur, w, h, fps, has_audio) = if kind == "image" {
                let (_, pw, ph, _, _) = probe_media_meta(f);
                (5.0, pw, ph, 0.0, false)
            } else {
                probe_media_meta(f)
            };
            let thumb_path = thumbs_dir.join(format!("{id}.jpg"));
            let thumb_str = if kind != "audio" && generate_thumb(f, &thumb_path, if kind == "image" { 0.0 } else { 0.5 }) {
                Some(thumb_path.to_string_lossy().to_string())
            } else {
                None
            };
            tx.execute(
                "INSERT INTO lib_items(id, root_id, source_type, path, path_key, kind, name, dur, w, h, fps, has_audio, thumb, size_bytes, mtime, meta_ok, missing)
                 VALUES (?1, ?2, 'local', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 1, 0)",
                rusqlite::params![
                    id,
                    root_id,
                    p_str,
                    p_key,
                    kind,
                    name,
                    dur,
                    w,
                    h,
                    fps,
                    if has_audio { 1 } else { 0 },
                    thumb_str,
                    size,
                    mtime
                ],
            )
            .map_err(|e| format!("Falha ao registrar item na biblioteca: {e}"))?;

            let stem = f.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let auto = tokenize_text(stem);
            let folder = folder_tokens_for(f, root_path);
            insert_tags(&tx, &id, &auto, "auto", 1.0);
            insert_tags(&tx, &id, &folder, "folder", 0.8);
            out.added += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    allow_library_scopes(app);
    Ok(out)
}

#[tauri::command]
pub fn lib_roots_list(app: AppHandle) -> Result<Vec<LibRoot>, String> {
    let conn = crate::db::open_db(&app)?;
    let mut st = conn
        .prepare("SELECT id, path, COALESCE(recursive, 1), added_at FROM lib_roots ORDER BY path ASC")
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map([], |r| {
            let rec: i64 = r.get(2)?;
            Ok(LibRoot {
                id: r.get(0)?,
                path: r.get(1)?,
                recursive: rec != 0,
                added_at: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn lib_root_add(
    app: AppHandle,
    path: String,
    recursive: Option<bool>,
) -> Result<LibScanOut, String> {
    let rec = recursive.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let clean = clean_path(Path::new(path.trim()))?;
        if !clean.is_dir() {
            return Err("Pasta não encontrada.".to_string());
        }
        let path_str = clean.to_string_lossy().to_string();
        let root_id: String = {
            let conn = crate::db::open_db(&app)?;
            let existing: Option<String> = conn
                .query_row(
                    "SELECT id FROM lib_roots WHERE LOWER(path) = LOWER(?1)",
                    rusqlite::params![path_str],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                conn.execute(
                    "UPDATE lib_roots SET recursive = ?1 WHERE id = ?2",
                    rusqlite::params![if rec { 1 } else { 0 }, id],
                )
                .map_err(|e| e.to_string())?;
                id
            } else {
                let id = Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO lib_roots(id, path, recursive) VALUES (?1, ?2, ?3)",
                    rusqlite::params![id, path_str, if rec { 1 } else { 0 }],
                )
                .map_err(|e| e.to_string())?;
                id
            }
        };
        let mut files = Vec::new();
        scan_dir(&clean, 0, rec, &mut files);
        upsert_local_files(&app, &files, Some(&root_id), Some(&clean))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lib_root_remove(app: AppHandle, id: String) -> Result<(), String> {
    let mut conn = crate::db::open_db(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM lib_items WHERE root_id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM lib_roots WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn lib_rescan(app: AppHandle, root_id: Option<String>) -> Result<LibScanOut, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots: Vec<(String, String, bool)> = {
            let conn = crate::db::open_db(&app)?;
            if let Some(ref rid) = root_id {
                let row: Option<(String, String, i64)> = conn
                    .query_row(
                        "SELECT id, path, COALESCE(recursive, 1) FROM lib_roots WHERE id = ?1",
                        rusqlite::params![rid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                row.into_iter().map(|(a, b, c)| (a, b, c != 0)).collect()
            } else {
                let mut st = conn
                    .prepare("SELECT id, path, COALESCE(recursive, 1) FROM lib_roots")
                    .map_err(|e| e.to_string())?;
                let rows = st
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0)))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
                rows
            }
        };

        let mut total = LibScanOut {
            added: 0,
            updated: 0,
            skipped: 0,
        };
        for (rid, rpath, rec) in &roots {
            let rp = Path::new(rpath);
            if rp.is_dir() {
                let mut files = Vec::new();
                scan_dir(rp, 0, *rec, &mut files);
                let res = upsert_local_files(&app, &files, Some(rid), Some(rp))?;
                total.added += res.added;
                total.updated += res.updated;
                total.skipped += res.skipped;
            }
        }

        // Atualiza status missing para itens existentes
        let conn = crate::db::open_db(&app)?;
        let mut st = conn
            .prepare("SELECT id, path, root_id FROM lib_items")
            .map_err(|e| e.to_string())?;
        let rows: Vec<(String, String, Option<String>)> = st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        for (id, p, rid) in rows {
            if let Some(ref f_rid) = root_id {
                if rid.as_deref() != Some(f_rid.as_str()) {
                    continue;
                }
            }
            let ok = Path::new(&p).is_file();
            let _ = conn.execute(
                "UPDATE lib_items SET missing = ?1 WHERE id = ?2",
                rusqlite::params![if ok { 0 } else { 1 }, id],
            );
        }
        Ok(total)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lib_add_files(app: AppHandle, paths: Vec<String>) -> Result<LibScanOut, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut clean = Vec::new();
        for p in paths {
            if let Ok(c) = clean_path(Path::new(p.trim())) {
                if c.is_file() {
                    clean.push(c);
                }
            }
        }
        upsert_local_files(&app, &clean, None, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn load_tags_map(conn: &Connection) -> HashMap<String, (Vec<String>, Vec<String>, Vec<String>)> {
    let mut map: HashMap<String, (Vec<String>, Vec<String>, Vec<String>)> = HashMap::new();
    let Ok(mut st) = conn.prepare("SELECT item_id, tag, source FROM lib_tags ORDER BY weight DESC, tag ASC") else {
        return map;
    };
    let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) else {
        return map;
    };
    for (id, tag, src) in rows.flatten() {
        let ent = map.entry(id).or_insert_with(|| (Vec::new(), Vec::new(), Vec::new()));
        if src == "folder" {
            ent.2.push(tag);
        } else if src == "auto" {
            ent.1.push(tag);
        } else {
            ent.0.push(tag);
        }
    }
    map
}

#[tauri::command]
pub fn lib_list(app: AppHandle, filter: Option<LibFilter>) -> Result<Vec<LibItem>, String> {
    let f = filter.unwrap_or_default();
    let conn = crate::db::open_db(&app)?;
    let tags_map = load_tags_map(&conn);

    let order = match f.sort.as_deref() {
        Some("uses") => "uses DESC, name COLLATE NOCASE ASC",
        Some("rating") => "rating DESC, name COLLATE NOCASE ASC",
        Some("recent") => "COALESCE(last_used, '') DESC, mtime DESC",
        _ => "name COLLATE NOCASE ASC",
    };

    let sql = format!(
        "SELECT id, root_id, source_type, remote_url, license, path, kind, name, dur, w, h, fps, has_audio,
                thumb, size_bytes, mtime, meta_ok, missing, uses, rating, last_used
         FROM lib_items ORDER BY {order}"
    );
    let mut st = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let all = st
        .query_map([], |r| {
            let id: String = r.get(0)?;
            let ha: i64 = r.get(12)?;
            let mok: i64 = r.get(16)?;
            let miss: i64 = r.get(17)?;
            let (tags, auto_tags, folder_tags) = tags_map.get(&id).cloned().unwrap_or_default();
            Ok(LibItem {
                id,
                root_id: r.get(1)?,
                source_type: r.get(2)?,
                remote_url: r.get(3)?,
                license: r.get(4)?,
                path: r.get(5)?,
                kind: r.get(6)?,
                name: r.get(7)?,
                dur: r.get(8)?,
                w: r.get(9)?,
                h: r.get(10)?,
                fps: r.get(11)?,
                has_audio: ha != 0,
                thumb: r.get(13)?,
                size_bytes: r.get(14)?,
                mtime: r.get(15)?,
                meta_ok: mok != 0,
                missing: miss != 0,
                uses: r.get(18)?,
                rating: r.get(19)?,
                last_used: r.get(20)?,
                tags,
                auto_tags,
                folder_tags,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let q_norm = f
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(norm_ascii);
    let req_tags: Vec<String> = f
        .tags
        .unwrap_or_default()
        .into_iter()
        .map(|t| norm_ascii(&t))
        .filter(|s| !s.is_empty())
        .collect();

    let mut filtered: Vec<LibItem> = all
        .into_iter()
        .filter(|it| {
            if let Some(ref k) = f.kind {
                if !k.is_empty() && k != "all" && &it.kind != k {
                    return false;
                }
            }
            if let Some(ref stype) = f.source_type {
                if !stype.is_empty() && stype != "all" && &it.source_type != stype {
                    return false;
                }
            }
            if let Some(m) = f.missing {
                if it.missing != m {
                    return false;
                }
            }
            if f.no_tags == Some(true) && !it.tags.is_empty() {
                return false;
            }
            if !req_tags.is_empty() {
                let all_item_tags: Vec<String> = it
                    .tags
                    .iter()
                    .chain(it.auto_tags.iter())
                    .chain(it.folder_tags.iter())
                    .map(|t| norm_ascii(t))
                    .collect();
                if !req_tags.iter().all(|rt| all_item_tags.contains(rt)) {
                    return false;
                }
            }
            if let Some(ref q) = q_norm {
                let hay = format!(
                    "{} {} {} {}",
                    norm_ascii(&it.name),
                    it.tags.iter().map(|t| norm_ascii(t)).collect::<Vec<_>>().join(" "),
                    it.auto_tags.iter().map(|t| norm_ascii(t)).collect::<Vec<_>>().join(" "),
                    it.folder_tags.iter().map(|t| norm_ascii(t)).collect::<Vec<_>>().join(" "),
                );
                if !q.split_whitespace().all(|tok| hay.contains(tok)) {
                    return false;
                }
            }
            true
        })
        .collect();

    let off = f.offset.unwrap_or(0);
    let lim = f.limit.unwrap_or(1000).min(4000);
    if off >= filtered.len() {
        return Ok(Vec::new());
    }
    let end = (off + lim).min(filtered.len());
    Ok(filtered.drain(off..end).collect())
}

#[tauri::command]
pub fn lib_tags_set(
    app: AppHandle,
    ids: Vec<String>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<(), String> {
    let clean_add: Vec<String> = add
        .into_iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty() && s.chars().count() <= 36)
        .collect();
    let clean_rem: Vec<String> = remove
        .into_iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let mut conn = crate::db::open_db(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for id in ids {
        for r in &clean_rem {
            let _ = tx.execute(
                "DELETE FROM lib_tags WHERE item_id = ?1 AND LOWER(tag) = ?2",
                rusqlite::params![id, r],
            );
        }
        insert_tags(&tx, &id, &clean_add, "user", 1.5);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn lib_set_rating(app: AppHandle, id: String, rating: i64) -> Result<(), String> {
    let clamped = rating.clamp(0, 5);
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "UPDATE lib_items SET rating = ?1 WHERE id = ?2",
        rusqlite::params![clamped, id],
    )
    .map_err(|e| format!("Falha ao atualizar avaliação: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn lib_delete_items(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let mut conn = crate::db::open_db(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for id in ids {
        tx.execute("DELETE FROM lib_items WHERE id = ?1", rusqlite::params![id])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn lib_relink(app: AppHandle, id: String, new_path: String) -> Result<LibItem, String> {
    let clean = clean_path(Path::new(new_path.trim()))?;
    if !clean.is_file() {
        return Err("Arquivo selecionado não existe.".to_string());
    }
    let kind = kind_of_path(&clean).unwrap_or("video").to_string();
    let name = clean
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("arquivo")
        .to_string();
    let (dur, w, h, fps, has_audio) = if kind == "image" {
        let (_, pw, ph, _, _) = probe_media_meta(&clean);
        (5.0, pw, ph, 0.0, false)
    } else {
        probe_media_meta(&clean)
    };
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "UPDATE lib_items SET path = ?1, path_key = ?2, kind = ?3, name = ?4, dur = ?5, w = ?6, h = ?7, fps = ?8, has_audio = ?9, meta_ok = 1, missing = 0
         WHERE id = ?10",
        rusqlite::params![
            clean.to_string_lossy().to_string(),
            path_key(&clean),
            kind,
            name,
            dur,
            w,
            h,
            fps,
            if has_audio { 1 } else { 0 },
            id
        ],
    )
    .map_err(|e| format!("Falha ao religar item: {e}"))?;
    allow_library_scopes(&app);
    let items = lib_list(app, None)?;
    items
        .into_iter()
        .find(|x| x.id == id)
        .ok_or_else(|| "Item não encontrado após religar.".to_string())
}

#[tauri::command]
pub fn lib_materialize_to_project(
    app: AppHandle,
    project_id: String,
    item_id: String,
    bin_id: Option<String>,
) -> Result<MediaItem, String> {
    let items = lib_list(app.clone(), None)?;
    let item = items
        .into_iter()
        .find(|x| x.id == item_id)
        .ok_or_else(|| "Item da biblioteca não encontrado.".to_string())?;
    let src = Path::new(&item.path);
    if !src.is_file() {
        return Err(format!("Arquivo local ausente: {}", item.name));
    }

    let work = project_work_dir(&app, &project_id)?;
    let dst_dir = work.join("library_media");
    std::fs::create_dir_all(&dst_dir).map_err(|e| e.to_string())?;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("bin");
    let dst = dst_dir.join(format!("{}.{}", Uuid::new_v4(), ext));
    if std::fs::hard_link(src, &dst).is_err() {
        std::fs::copy(src, &dst).map_err(|e| format!("Falha ao copiar para o projeto: {e}"))?;
    }

    let mid = Uuid::new_v4().to_string();
    let dst_str = dst.to_string_lossy().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "INSERT INTO media(id, project_id, kind, name, path, orig_path, dur, w, h, fps, has_audio, bin_id, thumb, size_bytes, lib_item_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        rusqlite::params![
            mid,
            project_id,
            item.kind,
            item.name,
            dst_str,
            item.path,
            item.dur,
            item.w,
            item.h,
            item.fps,
            if item.has_audio { 1 } else { 0 },
            bin_id,
            item.thumb,
            item.size_bytes,
            item.id
        ],
    )
    .map_err(|e| format!("Falha ao adicionar mídia no projeto: {e}"))?;

    let _ = conn.execute(
        "UPDATE lib_items SET uses = uses + 1, last_used = ?1 WHERE id = ?2",
        rusqlite::params![now, item.id],
    );
    allow_library_scopes(&app);

    Ok(MediaItem {
        id: mid,
        project_id,
        kind: item.kind,
        name: item.name,
        path: dst_str,
        dur: item.dur,
        w: item.w,
        h: item.h,
        fps: item.fps,
        has_audio: item.has_audio,
        bin_id,
        thumb: item.thumb,
        size_bytes: item.size_bytes,
    })
}

// ---------------- Repositório Online (Wikimedia / Pexels / Pixabay / Unsplash / Custom JSON) ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineMediaResult {
    pub id: String,
    pub provider: String,
    pub kind: String, // "image" | "video"
    pub title: String,
    pub preview_url: String,
    pub download_url: String,
    pub author: String,
    pub license: String,
    pub w: i64,
    pub h: i64,
    pub dur: f64,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSearchOut {
    pub items: Vec<OnlineMediaResult>,
    pub providers_used: Vec<String>,
    pub warnings: Vec<String>,
}

fn http_client() -> Result<Client, String> {
    http_client_with(Duration::from_secs(20))
}

fn http_client_with(timeout: Duration) -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(timeout)
        .user_agent("DashClipper/0.2 (https://dashdynamics.local)")
        .build()
        .map_err(|e| format!("Erro ao inicializar cliente HTTP: {e}"))
}

/// Lê o JSON do provedor e transforma erro (chave inválida, limite, sobrecarga) em aviso visível.
async fn provider_json(resp: reqwest::Response, provider: &str) -> Result<Value, String> {
    let status = resp.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => format!("{provider}: chave recusada (HTTP {}).", status.as_u16()),
            429 => format!("{provider}: limite de buscas atingido. Tente mais tarde."),
            code => format!("{provider}: o servidor respondeu HTTP {code}."),
        });
    }
    let body: Value = resp.json().await.map_err(|e| format!("{provider}: resposta inválida ({e})"))?;
    if let Some(err) = body.get("error") {
        let code = err.get("code").and_then(|v| v.as_str()).unwrap_or("");
        if code.contains("too-busy") {
            return Err(format!("{provider}: a busca está sobrecarregada agora. Tente de novo em instantes."));
        }
        let info = err.get("info").and_then(|v| v.as_str()).unwrap_or("erro desconhecido");
        return Err(format!("{provider}: {info}"));
    }
    Ok(body)
}

async fn search_wikimedia(client: &Client, query: &str, kind: &str, page: u32) -> Result<Vec<OnlineMediaResult>, String> {
    let offset = (page.saturating_sub(1)) * 15;
    // pede o tipo na própria busca: filtrar depois zerava os vídeos
    let search = match kind {
        "video" => format!("{query} filetype:video"),
        "image" => format!("{query} filetype:bitmap"),
        _ => query.to_string(),
    };
    let url = "https://commons.wikimedia.org/w/api.php";
    let resp = client
        .get(url)
        .query(&[
            ("action", "query"),
            ("generator", "search"),
            ("gsrnamespace", "6"),
            ("gsrsearch", search.as_str()),
            ("gsrlimit", "15"),
            ("gsroffset", &offset.to_string()),
            ("prop", "imageinfo"),
            ("iiprop", "url|size|mime|extmetadata"),
            ("iiurlwidth", "480"),
            ("format", "json"),
        ])
        .send()
        .await
        .map_err(|e| format!("Wikimedia: {e}"))?;

    let body = provider_json(resp, "Wikimedia").await?;
    let mut out = Vec::new();
    if let Some(pages) = body.pointer("/query/pages").and_then(|v| v.as_object()) {
        // o objeto vem fora de ordem; "index" guarda a relevância da busca
        let mut pages: Vec<_> = pages.iter().collect();
        pages.sort_by_key(|(_, p)| p.get("index").and_then(|v| v.as_i64()).unwrap_or(i64::MAX));
        for (pid, p) in pages {
            let Some(ii) = p.get("imageinfo").and_then(|a| a.as_array()).and_then(|a| a.first()) else {
                continue;
            };
            let mime = ii.get("mime").and_then(|v| v.as_str()).unwrap_or("");
            let item_kind = if mime.starts_with("video/") {
                "video"
            } else if matches!(mime, "image/jpeg" | "image/png" | "image/webp" | "image/gif") {
                "image" // SVG, TIFF e PDF não abrem no editor nem no render
            } else {
                continue;
            };
            if kind != "all" && kind != item_kind {
                continue;
            }
            let download_url = ii.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if download_url.is_empty() {
                continue;
            }
            let preview_url = ii
                .get("thumburl")
                .and_then(|v| v.as_str())
                .unwrap_or(if item_kind == "image" { &download_url } else { "" })
                .to_string();
            let raw_title = p.get("title").and_then(|v| v.as_str()).unwrap_or("Wikimedia");
            let clean_title = raw_title.trim_start_matches("File:").replace('_', " ");
            let lic = ii
                .pointer("/extmetadata/LicenseShortName/value")
                .and_then(|v| v.as_str())
                .unwrap_or("CC / Domínio Público")
                .to_string();
            let w = ii.get("width").and_then(|v| v.as_i64()).unwrap_or(0);
            let h = ii.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
            out.push(OnlineMediaResult {
                id: format!("wm:{pid}"),
                provider: "wikimedia".to_string(),
                kind: item_kind.to_string(),
                title: clean_title.clone(),
                preview_url,
                download_url,
                author: "Wikimedia Commons".to_string(),
                license: lic,
                w,
                h,
                dur: if item_kind == "video" { 10.0 } else { 5.0 },
                tags: tokenize_text(&format!("{query} {clean_title}")),
            });
        }
    }
    Ok(out)
}

async fn search_pexels(client: &Client, key: &str, query: &str, kind: &str, page: u32) -> Result<Vec<OnlineMediaResult>, String> {
    let mut out = Vec::new();
    if kind == "all" || kind == "image" {
        let resp = client
            .get("https://api.pexels.com/v1/search")
            .header("Authorization", key)
            .query(&[("query", query), ("per_page", "12"), ("page", &page.to_string())])
            .send()
            .await
            .map_err(|e| format!("Pexels fotos: {e}"))?;
        let val = provider_json(resp, "Pexels").await?;
        if let Some(arr) = val.get("photos").and_then(|v| v.as_array()) {
            for ph in arr {
                let id = ph.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let dl = ph
                    .pointer("/src/large2x")
                    .or_else(|| ph.pointer("/src/original"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let pv = ph.pointer("/src/medium").and_then(|v| v.as_str()).unwrap_or(&dl).to_string();
                if dl.is_empty() {
                    continue;
                }
                let alt = ph.get("alt").and_then(|v| v.as_str()).unwrap_or(query);
                out.push(OnlineMediaResult {
                    id: format!("pxi:{id}"),
                    provider: "pexels".to_string(),
                    kind: "image".to_string(),
                    title: if alt.is_empty() { format!("Pexels #{id}") } else { alt.to_string() },
                    preview_url: pv,
                    download_url: dl,
                    author: ph.get("photographer").and_then(|v| v.as_str()).unwrap_or("Pexels").to_string(),
                    license: "Pexels Free".to_string(),
                    w: ph.get("width").and_then(|v| v.as_i64()).unwrap_or(0),
                    h: ph.get("height").and_then(|v| v.as_i64()).unwrap_or(0),
                    dur: 5.0,
                    tags: tokenize_text(&format!("{query} {alt}")),
                });
            }
        }
    }
    if kind == "all" || kind == "video" {
        let resp = client
            .get("https://api.pexels.com/videos/search")
            .header("Authorization", key)
            .query(&[("query", query), ("per_page", "10"), ("page", &page.to_string())])
            .send()
            .await
            .map_err(|e| format!("Pexels vídeos: {e}"))?;
        let val = provider_json(resp, "Pexels").await?;
        if let Some(arr) = val.get("videos").and_then(|v| v.as_array()) {
            for vd in arr {
                let id = vd.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let pv = vd.get("image").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let best_file = vd
                    .get("video_files")
                    .and_then(|v| v.as_array())
                    .and_then(|files| {
                        files
                            .iter()
                            .filter(|f| f.get("file_type").and_then(|t| t.as_str()) == Some("video/mp4"))
                            .max_by_key(|f| f.get("width").and_then(|w| w.as_i64()).unwrap_or(0))
                    });
                let Some(bf) = best_file else { continue };
                let dl = bf.get("link").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if dl.is_empty() {
                    continue;
                }
                out.push(OnlineMediaResult {
                    id: format!("pxv:{id}"),
                    provider: "pexels".to_string(),
                    kind: "video".to_string(),
                    title: format!("Pexels Vídeo #{id}"),
                    preview_url: pv,
                    download_url: dl,
                    author: vd.pointer("/user/name").and_then(|v| v.as_str()).unwrap_or("Pexels").to_string(),
                    license: "Pexels Free".to_string(),
                    w: bf.get("width").and_then(|v| v.as_i64()).unwrap_or(0),
                    h: bf.get("height").and_then(|v| v.as_i64()).unwrap_or(0),
                    dur: vd.get("duration").and_then(|v| v.as_f64()).unwrap_or(10.0),
                    tags: tokenize_text(query),
                });
            }
        }
    }
    Ok(out)
}

async fn search_pixabay(client: &Client, key: &str, query: &str, kind: &str, page: u32) -> Result<Vec<OnlineMediaResult>, String> {
    let mut out = Vec::new();
    if kind == "all" || kind == "image" {
        let resp = client
            .get("https://pixabay.com/api/")
            .query(&[("key", key), ("q", query), ("per_page", "12"), ("page", &page.to_string()), ("safesearch", "true")])
            .send()
            .await
            .map_err(|e| format!("Pixabay fotos: {e}"))?;
        let val = provider_json(resp, "Pixabay").await?;
        if let Some(arr) = val.get("hits").and_then(|v| v.as_array()) {
            for h in arr {
                let id = h.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let dl = h.get("largeImageURL").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let pv = h.get("webformatURL").and_then(|v| v.as_str()).unwrap_or(&dl).to_string();
                let tag_s = h.get("tags").and_then(|v| v.as_str()).unwrap_or("");
                if dl.is_empty() {
                    continue;
                }
                out.push(OnlineMediaResult {
                    id: format!("pbi:{id}"),
                    provider: "pixabay".to_string(),
                    kind: "image".to_string(),
                    title: if tag_s.is_empty() { format!("Pixabay #{id}") } else { tag_s.to_string() },
                    preview_url: pv,
                    download_url: dl,
                    author: h.get("user").and_then(|v| v.as_str()).unwrap_or("Pixabay").to_string(),
                    license: "Pixabay Free".to_string(),
                    w: h.get("imageWidth").and_then(|v| v.as_i64()).unwrap_or(0),
                    h: h.get("imageHeight").and_then(|v| v.as_i64()).unwrap_or(0),
                    dur: 5.0,
                    tags: tokenize_text(&format!("{query} {tag_s}")),
                });
            }
        }
    }
    if kind == "all" || kind == "video" {
        let resp = client
            .get("https://pixabay.com/api/videos/")
            .query(&[("key", key), ("q", query), ("per_page", "10"), ("page", &page.to_string())])
            .send()
            .await
            .map_err(|e| format!("Pixabay vídeos: {e}"))?;
        let val = provider_json(resp, "Pixabay").await?;
        if let Some(arr) = val.get("hits").and_then(|v| v.as_array()) {
            for h in arr {
                let id = h.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let vobj = h.pointer("/videos/medium").or_else(|| h.pointer("/videos/large"));
                let Some(vo) = vobj else { continue };
                let dl = vo.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let pv = vo.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let tag_s = h.get("tags").and_then(|v| v.as_str()).unwrap_or("");
                if dl.is_empty() {
                    continue;
                }
                out.push(OnlineMediaResult {
                    id: format!("pbv:{id}"),
                    provider: "pixabay".to_string(),
                    kind: "video".to_string(),
                    title: if tag_s.is_empty() { format!("Pixabay Vídeo #{id}") } else { tag_s.to_string() },
                    preview_url: pv,
                    download_url: dl,
                    author: h.get("user").and_then(|v| v.as_str()).unwrap_or("Pixabay").to_string(),
                    license: "Pixabay Free".to_string(),
                    w: vo.get("width").and_then(|v| v.as_i64()).unwrap_or(0),
                    h: vo.get("height").and_then(|v| v.as_i64()).unwrap_or(0),
                    dur: h.get("duration").and_then(|v| v.as_f64()).unwrap_or(10.0),
                    tags: tokenize_text(&format!("{query} {tag_s}")),
                });
            }
        }
    }
    Ok(out)
}

async fn search_unsplash(client: &Client, key: &str, query: &str, page: u32) -> Result<Vec<OnlineMediaResult>, String> {
    let resp = client
        .get("https://api.unsplash.com/search/photos")
        .header("Authorization", format!("Client-ID {key}"))
        .query(&[("query", query), ("per_page", "12"), ("page", &page.to_string())])
        .send()
        .await
        .map_err(|e| format!("Unsplash: {e}"))?;
    let val = provider_json(resp, "Unsplash").await?;
    let mut out = Vec::new();
    if let Some(arr) = val.get("results").and_then(|v| v.as_array()) {
        for r in arr {
            let id = r.get("id").and_then(|v| v.as_str()).unwrap_or("0");
            let dl = r.pointer("/urls/regular").or_else(|| r.pointer("/urls/full")).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let pv = r.pointer("/urls/small").and_then(|v| v.as_str()).unwrap_or(&dl).to_string();
            if dl.is_empty() {
                continue;
            }
            let alt = r.get("alt_description").and_then(|v| v.as_str()).unwrap_or(query);
            out.push(OnlineMediaResult {
                id: format!("uns:{id}"),
                provider: "unsplash".to_string(),
                kind: "image".to_string(),
                title: alt.to_string(),
                preview_url: pv,
                download_url: dl,
                author: r.pointer("/user/name").and_then(|v| v.as_str()).unwrap_or("Unsplash").to_string(),
                license: "Unsplash License".to_string(),
                w: r.get("width").and_then(|v| v.as_i64()).unwrap_or(0),
                h: r.get("height").and_then(|v| v.as_i64()).unwrap_or(0),
                dur: 5.0,
                tags: tokenize_text(&format!("{query} {alt}")),
            });
        }
    }
    Ok(out)
}

async fn search_custom_repo(client: &Client, repo_url: &str, query: &str, kind: &str) -> Result<Vec<OnlineMediaResult>, String> {
    let resp = client.get(repo_url).send().await.map_err(|e| format!("Repo customizado: {e}"))?;
    let val: Value = resp.json().await.map_err(|e| format!("Repo JSON inválido: {e}"))?;
    let arr = val
        .as_array()
        .or_else(|| val.get("items").and_then(|v| v.as_array()))
        .ok_or_else(|| "Repo JSON deve retornar um array ou { items: [...] }".to_string())?;
    let q_norm = norm_ascii(query);
    let mut out = Vec::new();
    for (idx, it) in arr.iter().enumerate() {
        let dl = it.get("url").or_else(|| it.get("downloadUrl")).and_then(|v| v.as_str()).unwrap_or("").to_string();
        if dl.is_empty() {
            continue;
        }
        let ikind = it.get("kind").and_then(|v| v.as_str()).unwrap_or("image");
        if kind != "all" && kind != ikind {
            continue;
        }
        let title = it.get("title").or_else(|| it.get("name")).and_then(|v| v.as_str()).unwrap_or("Asset").to_string();
        let tags: Vec<String> = it
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(ToString::to_string)).collect())
            .unwrap_or_else(|| tokenize_text(&title));
        let hay = norm_ascii(&format!("{title} {}", tags.join(" ")));
        if !q_norm.split_whitespace().all(|tok| hay.contains(tok)) {
            continue;
        }
        out.push(OnlineMediaResult {
            id: it.get("id").and_then(|v| v.as_str()).map(ToString::to_string).unwrap_or_else(|| format!("cust:{idx}")),
            provider: "custom".to_string(),
            kind: ikind.to_string(),
            title,
            preview_url: it.get("thumb").and_then(|v| v.as_str()).unwrap_or(&dl).to_string(),
            download_url: dl,
            author: it.get("author").and_then(|v| v.as_str()).unwrap_or("Repositório Próprio").to_string(),
            license: it.get("license").and_then(|v| v.as_str()).unwrap_or("Interna").to_string(),
            w: it.get("w").and_then(|v| v.as_i64()).unwrap_or(0),
            h: it.get("h").and_then(|v| v.as_i64()).unwrap_or(0),
            dur: it.get("dur").and_then(|v| v.as_f64()).unwrap_or(if ikind == "video" { 10.0 } else { 5.0 }),
            tags,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn online_search(
    app: AppHandle,
    query: String,
    kind: Option<String>,
    provider: Option<String>,
    page: Option<u32>,
) -> Result<OnlineSearchOut, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Err("Digite um termo para pesquisar no repositório online.".to_string());
    }
    let k = kind.unwrap_or_else(|| "all".to_string());
    let prov = provider.unwrap_or_else(|| "all".to_string());
    let pg = page.unwrap_or(1).max(1);
    let cfg = load_settings(&app);
    let client = http_client()?;

    let mut items = Vec::new();
    let mut providers_used = Vec::new();
    let mut warnings = Vec::new();

    if prov == "all" || prov == "wikimedia" {
        match search_wikimedia(&client, &q, &k, pg).await {
            Ok(mut v) => {
                providers_used.push("Wikimedia".to_string());
                items.append(&mut v);
            }
            Err(e) => warnings.push(e),
        }
    }

    if prov == "all" || prov == "pexels" {
        if !cfg.pexels_key.trim().is_empty() {
            match search_pexels(&client, cfg.pexels_key.trim(), &q, &k, pg).await {
                Ok(mut v) => {
                    providers_used.push("Pexels".to_string());
                    items.append(&mut v);
                }
                Err(e) => warnings.push(e),
            }
        } else if prov == "pexels" {
            warnings.push("Pexels API Key não configurada em Configurações.".to_string());
        }
    }

    if prov == "all" || prov == "pixabay" {
        if !cfg.pixabay_key.trim().is_empty() {
            match search_pixabay(&client, cfg.pixabay_key.trim(), &q, &k, pg).await {
                Ok(mut v) => {
                    providers_used.push("Pixabay".to_string());
                    items.append(&mut v);
                }
                Err(e) => warnings.push(e),
            }
        } else if prov == "pixabay" {
            warnings.push("Pixabay API Key não configurada em Configurações.".to_string());
        }
    }

    if (prov == "all" || prov == "unsplash") && (k == "all" || k == "image") {
        if !cfg.unsplash_key.trim().is_empty() {
            match search_unsplash(&client, cfg.unsplash_key.trim(), &q, pg).await {
                Ok(mut v) => {
                    providers_used.push("Unsplash".to_string());
                    items.append(&mut v);
                }
                Err(e) => warnings.push(e),
            }
        } else if prov == "unsplash" {
            warnings.push("Unsplash Access Key não configurada em Configurações.".to_string());
        }
    }

    if prov == "all" || prov == "custom" {
        if !cfg.custom_repo_url.trim().is_empty() {
            match search_custom_repo(&client, cfg.custom_repo_url.trim(), &q, &k).await {
                Ok(mut v) => {
                    providers_used.push("Repo Custom".to_string());
                    items.append(&mut v);
                }
                Err(e) => warnings.push(e),
            }
        } else if prov == "custom" {
            warnings.push("URL do Repositório Customizado não configurada em Configurações.".to_string());
        }
    }

    Ok(OnlineSearchOut {
        items,
        providers_used,
        warnings,
    })
}

fn guess_ext(url: &str, kind: &str) -> String {
    let clean = url.split('?').next().unwrap_or(url).to_lowercase();
    for ext in VIDEO_EXTS.iter().chain(IMAGE_EXTS.iter()) {
        if clean.ends_with(&format!(".{ext}")) {
            return (*ext).to_string();
        }
    }
    if kind == "video" {
        "mp4".to_string()
    } else {
        "jpg".to_string()
    }
}

#[tauri::command]
pub async fn online_save_to_library(
    app: AppHandle,
    item: OnlineMediaResult,
    extra_tags: Option<Vec<String>>,
) -> Result<LibItem, String> {
    let cfg = load_settings(&app);
    let online_dir = PathBuf::from(&cfg.storage_dir).join("library_online");
    std::fs::create_dir_all(&online_dir).map_err(|e| format!("Falha ao criar pasta online: {e}"))?;

    // vídeos passam fácil dos 20 s usados nas buscas
    let client = http_client_with(Duration::from_secs(20 * 60))?;
    let mut resp = client
        .get(&item.download_url)
        .send()
        .await
        .map_err(|e| format!("Falha ao baixar mídia: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Servidor retornou HTTP {}", resp.status().as_u16()));
    }
    let id = Uuid::new_v4().to_string();
    let ext = guess_ext(&item.download_url, &item.kind);
    let dest = online_dir.join(format!("{id}.{ext}"));
    let saved: Result<(), String> = async {
        use std::io::Write;
        let mut file = std::fs::File::create(&dest).map_err(|e| format!("Falha ao salvar mídia: {e}"))?;
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("O download foi interrompido: {e}"))? {
            file.write_all(&chunk).map_err(|e| format!("Falha ao salvar mídia: {e}"))?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = saved {
        let _ = std::fs::remove_file(&dest);
        return Err(e);
    }

    let dest_clone = dest.clone();
    let item_clone = item.clone();
    let extra = extra_tags.unwrap_or_default();

    tauri::async_runtime::spawn_blocking(move || {
        let size = std::fs::metadata(&dest_clone).map(|m| m.len() as i64).unwrap_or(0);
        let (dur, w, h, fps, has_audio) = if item_clone.kind == "image" {
            let (_, pw, ph, _, _) = probe_media_meta(&dest_clone);
            (5.0, if pw > 0 { pw } else { item_clone.w }, if ph > 0 { ph } else { item_clone.h }, 0.0, false)
        } else {
            probe_media_meta(&dest_clone)
        };
        let thumbs_dir = PathBuf::from(&cfg.cache_dir).join("libthumbs");
        let _ = std::fs::create_dir_all(&thumbs_dir);
        let thumb_path = thumbs_dir.join(format!("{id}.jpg"));
        let thumb_str = if generate_thumb(&dest_clone, &thumb_path, if item_clone.kind == "image" { 0.0 } else { 0.5 }) {
            Some(thumb_path.to_string_lossy().to_string())
        } else {
            None
        };

        let p_str = dest_clone.to_string_lossy().to_string();
        let p_key = path_key(&dest_clone);
        let safe_name = if item_clone.title.trim().is_empty() {
            format!("{}_{}.{}", item_clone.provider, &id[..8], ext)
        } else {
            item_clone.title.chars().take(64).collect::<String>()
        };

        let conn = crate::db::open_db(&app)?;
        conn.execute(
            "INSERT INTO lib_items(id, root_id, source_type, remote_url, license, path, path_key, kind, name, dur, w, h, fps, has_audio, thumb, size_bytes, mtime, meta_ok, missing)
             VALUES (?1, NULL, 'online', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, 1, 0)",
            rusqlite::params![
                id,
                item_clone.download_url,
                item_clone.license,
                p_str,
                p_key,
                item_clone.kind,
                safe_name,
                dur,
                w,
                h,
                fps,
                if has_audio { 1 } else { 0 },
                thumb_str,
                size
            ],
        )
        .map_err(|e| format!("Falha ao salvar item online no banco: {e}"))?;

        insert_tags(&conn, &id, &item_clone.tags, "online", 1.2);
        insert_tags(&conn, &id, &extra, "user", 1.5);
        allow_library_scopes(&app);

        let all = lib_list(app, None)?;
        all.into_iter()
            .find(|x| x.id == id)
            .ok_or_else(|| "Item online salvo mas não encontrado.".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
