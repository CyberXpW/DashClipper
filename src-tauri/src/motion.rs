use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

use crate::core::sidecar_dir;

fn resolve_font_info(font_name: Option<&str>, pack_dir: &Path, fonts_dir: &Path) -> (bool, Option<String>) {
    if let Some(name) = font_name.filter(|s| !s.trim().is_empty()) {
        if fonts_dir.join(name).is_file()
            || pack_dir.join("fonts").join(name).is_file()
            || pack_dir.join(name).is_file()
        {
            return (false, None);
        }
    }
    for dir in [fonts_dir.to_path_buf(), pack_dir.join("fonts")] {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for ent in rd.flatten() {
                let p = ent.path();
                if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                    if matches!(ext.to_ascii_lowercase().as_str(), "ttf" | "otf") && p.is_file() {
                        return (false, None);
                    }
                }
            }
        }
    }
    for cand in [
        r"C:\Windows\Fonts\impact.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\arial.ttf",
    ] {
        let p = Path::new(cand);
        if p.is_file() {
            let label = p.file_name().and_then(|n| n.to_str()).unwrap_or("padrão");
            return (
                true,
                Some(format!(
                    "Fonte '{}' não encontrada em motion/fonts/. Usando fonte padrão do Windows ({}).",
                    font_name.unwrap_or("padrão"),
                    label
                )),
            );
        }
    }
    (
        true,
        Some("Nenhuma fonte encontrada em motion/fonts/. Usando fonte básica padrão.".to_string()),
    )
}

#[tauri::command]
pub fn motion_list_packs(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    let base = sidecar_dir(&app).join("motion");
    let packs_dir = base.join("packs");
    let fonts_dir = base.join("fonts");
    let mut packs = Vec::new();
    let Ok(rd) = std::fs::read_dir(&packs_dir) else {
        return Ok(packs);
    };
    let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort();
    for dir in dirs {
        let pj = dir.join("pack.json");
        if !pj.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&pj) else {
            continue;
        };
        let Ok(mut val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let font_name = val
            .get("kit")
            .and_then(|k| k.get("fonts"))
            .and_then(|f| f.get("title"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let (fb, warn) = resolve_font_info(font_name.as_deref(), &dir, &fonts_dir);
        if let Some(obj) = val.as_object_mut() {
            obj.insert("fontFallback".to_string(), serde_json::Value::Bool(fb));
            if let Some(w) = warn {
                obj.insert("fontWarning".to_string(), serde_json::Value::String(w));
            }
        }
        packs.push(val);
    }
    Ok(packs)
}

fn lookup_media_path(conn: &rusqlite::Connection, project_id: &str, media_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT path FROM media WHERE id = ?1 AND project_id = ?2",
        rusqlite::params![media_id, project_id],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .filter(|p| Path::new(p).is_file())
    .or_else(|| {
        conn.query_row(
            "SELECT path FROM media WHERE id = ?1",
            rusqlite::params![media_id],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .filter(|p| Path::new(p).is_file())
    })
}

fn lookup_lib_path(conn: &rusqlite::Connection, lib_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT path FROM lib_items WHERE id = ?1",
        rusqlite::params![lib_id],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .filter(|p| Path::new(p).is_file())
}

fn lookup_slot_path(
    conn: &rusqlite::Connection,
    project_id: &str,
    id: &str,
) -> Option<String> {
    lookup_media_path(conn, project_id, id).or_else(|| lookup_lib_path(conn, id))
}

/// Resolve os slots das cenas (params.slots) da timeline para caminhos de arquivo.
pub(crate) fn resolve_timeline_motion_slots(
    app: &AppHandle,
    project_id: &str,
    doc: &serde_json::Value,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(items) = doc.get("items").and_then(|v| v.as_array()) else {
        return map;
    };
    let mut pending: Vec<(String, String)> = Vec::new();
    for it in items {
        let params = it
            .get("sceneParams")
            .or_else(|| it.get("params"))
            .and_then(|v| v.as_object());
        let Some(slots) = params
            .and_then(|p| p.get("slots"))
            .and_then(|s| s.as_array())
        else {
            continue;
        };
        for sl in slots {
            if let Some(id) = sl.as_str().filter(|s| !s.is_empty()) {
                pending.push((id.to_string(), id.to_string()));
            } else if let Some(obj) = sl.as_object() {
                for key in ["mediaId", "libId"] {
                    if let Some(id) = obj.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        pending.push((id.to_string(), id.to_string()));
                    }
                }
                if let Some(lp) = obj.get("localPath").or_else(|| obj.get("path")).and_then(|v| v.as_str()) {
                    if !lp.is_empty() && Path::new(lp).is_file() {
                        map.entry(lp.to_string()).or_insert_with(|| lp.to_string());
                    }
                }
            }
        }
    }
    if pending.is_empty() {
        return map;
    }
    let Ok(conn) = crate::db::open_db(app) else {
        return map;
    };
    for (key, id) in pending {
        if map.contains_key(&key) {
            continue;
        }
        if let Some(p) = lookup_slot_path(&conn, project_id, &id) {
            map.insert(key, p);
        }
    }
    map
}
