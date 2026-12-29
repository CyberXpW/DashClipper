use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::core::{active_pids, kill_tree, project_work_dir, run_sidecar};

static CANCELLED_TRACKS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn cancelled_tracks() -> &'static Mutex<HashSet<String>> {
    CANCELLED_TRACKS.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackRunReq {
    pub track_run_id: Option<String>,
    pub project_id: String,
    pub item_id: String,
    pub path: String,
    pub start: Option<f64>,
    pub dur: Option<f64>,
    pub kind: Option<String>,
    pub point: Option<String>,
    pub box_norm: Option<[f64; 4]>,
    pub point_norm: Option<[f64; 2]>,
    pub box_t: Option<f64>,
    pub fps: Option<u32>,
    pub mincut: Option<f64>,
    pub beta: Option<f64>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrackRecord {
    pub id: String,
    pub project_id: String,
    pub item_id: String,
    pub kind: String,
    pub point: String,
    pub params: Value,
    pub data: Value,
    pub created_at: String,
}

fn validate_id(id: &str, msg: &str) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err(msg.to_string());
    }
    Ok(trimmed.to_string())
}

fn clean_key(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

#[tauri::command]
pub async fn track_run(app: AppHandle, req: TrackRunReq) -> Result<TrackRecord, String> {
    tauri::async_runtime::spawn_blocking(move || track_run_sync(&app, req))
        .await
        .map_err(|e| format!("Falha interna no tracking: {e}"))?
}

fn track_run_sync(app: &AppHandle, req: TrackRunReq) -> Result<TrackRecord, String> {
    let project_id = validate_id(&req.project_id, "ID do projeto inválido para tracking.")?;
    let item_id = req.item_id.trim().to_string();
    if item_id.is_empty() {
        return Err("Item inválido para tracking.".to_string());
    }
    let video_path = req.path.trim().to_string();
    if !Path::new(&video_path).is_file() {
        return Err("Arquivo de vídeo do item não encontrado para o tracking.".to_string());
    }

    let kind = req.kind.clone().unwrap_or_else(|| "box".to_string());
    if !matches!(kind.as_str(), "point" | "box" | "face" | "hand") {
        return Err("Tipo de tracking inválido. Use 'point', 'box', 'face' ou 'hand'.".to_string());
    }
    // No modo ponto, a âncora é o próprio pixel escolhido.
    let point = if kind == "point" {
        "center".to_string()
    } else {
        req.point.clone().unwrap_or_else(|| "center".to_string())
    };
    if !matches!(point.as_str(), "center" | "top" | "bottom" | "palm" | "index" | "nose") {
        return Err("Ponto de ancoragem inválido para tracking.".to_string());
    }
    let fps = req.fps.unwrap_or(30);
    if !(15..=60).contains(&fps) {
        return Err("FPS do tracking deve ficar entre 15 e 60.".to_string());
    }
    let dur = req.dur.unwrap_or(5.0);
    if !dur.is_finite() || dur <= 0.15 || dur > 600.0 {
        return Err("Duração do trecho para tracking deve ficar entre 0,2s e 600s.".to_string());
    }
    let start = req.start.unwrap_or(0.0).max(0.0);
    let box_norm = if kind == "point" {
        let p = req
            .point_norm
            .or_else(|| req.box_norm.map(|b| [b[0] + b[2] * 0.5, b[1] + b[3] * 0.5]))
            .or_else(|| req.box_norm.map(|b| [b[0], b[1]]))
            .unwrap_or([0.5, 0.5]);
        if p.iter().any(|v| !v.is_finite()) {
            return Err("Ponto selecionado inválido. Clique sobre o objeto no vídeo.".to_string());
        }
        let (cx, cy) = (p[0].clamp(0.0, 1.0), p[1].clamp(0.0, 1.0));
        let half = 0.03;
        [
            (cx - half).clamp(0.0, 1.0 - 2.0 * half),
            (cy - half).clamp(0.0, 1.0 - 2.0 * half),
            2.0 * half,
            2.0 * half,
        ]
    } else {
        req.box_norm.unwrap_or([0.35, 0.30, 0.30, 0.40])
    };
    if box_norm.iter().any(|v| !v.is_finite()) || box_norm[2] <= 0.01 || box_norm[3] <= 0.01 {
        return Err("Área selecionada inválida. Desenhe uma caixa visível no vídeo.".to_string());
    }
    let box_t = req.box_t.unwrap_or(0.0).clamp(0.0, dur);
    let mincut = req.mincut.unwrap_or(1.5).clamp(0.05, 10.0);
    let beta = req.beta.unwrap_or(8.0).clamp(0.0, 50.0);

    let tracks_dir = project_work_dir(app, &project_id)?.join("tracks");
    std::fs::create_dir_all(&tracks_dir).map_err(|e| format!("Falha ao criar pasta tracks/: {e}"))?;

    let track_id = Uuid::new_v4().to_string();
    let run_key = req
        .track_run_id
        .as_deref()
        .map(clean_key)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| track_id.clone());

    let out_json = tracks_dir.join(format!("{track_id}.json"));
    let task_json = tracks_dir.join(format!("{track_id}.task.json"));

    let task_payload = json!({
        "video": video_path,
        "start": start,
        "dur": dur,
        "kind": kind,
        "point": point,
        "fps": fps,
        "detectFps": fps.min(15),
        "box": box_norm,
        "mode": kind,
        "boxT": box_t,
        "mincut": mincut,
        "beta": beta,
        "out": out_json.to_string_lossy().to_string(),
    });
    std::fs::write(&task_json, task_payload.to_string())
        .map_err(|e| format!("Falha ao gravar tarefa de tracking: {e}"))?;

    let _ = app.emit(
        "dc://track",
        json!({
            "id": run_key,
            "trackId": track_id,
            "projectId": project_id,
            "itemId": item_id,
            "pct": 1,
            "note": "Iniciando rastreamento..."
        }),
    );

    let app_cb = app.clone();
    let run_cb = run_key.clone();
    let track_cb = track_id.clone();
    let proj_cb = project_id.clone();
    let item_cb = item_id.clone();
    let res = run_sidecar(
        app,
        &run_key,
        "track.py",
        &[task_json.to_string_lossy().to_string()],
        &[],
        &mut |val| {
            if val.get("type").and_then(|v| v.as_str()) == Some("progress") {
                let _ = app_cb.emit(
                    "dc://track",
                    json!({
                        "id": run_cb,
                        "trackId": track_cb,
                        "projectId": proj_cb,
                        "itemId": item_cb,
                        "pct": val.get("pct").and_then(|v| v.as_i64()).unwrap_or(0),
                        "note": val.get("note").and_then(|v| v.as_str()).unwrap_or("")
                    }),
                );
            }
        },
    );
    let _ = std::fs::remove_file(&task_json);

    let all_keys = [run_key.clone(), track_id.clone()];
    let was_cancelled = cancelled_tracks()
        .lock()
        .map(|mut s| all_keys.iter().any(|k| s.remove(k)))
        .unwrap_or(false);
    if was_cancelled {
        let _ = std::fs::remove_file(&out_json);
        let _ = app.emit(
            "dc://track",
            json!({
                "id": run_key,
                "trackId": track_id,
                "projectId": project_id,
                "itemId": item_id,
                "pct": 0,
                "cancelled": true,
                "note": "Tracking cancelado."
            }),
        );
        return Err("Rastreamento cancelado pelo usuário.".to_string());
    }

    if let Err(msg) = res {
        let _ = std::fs::remove_file(&out_json);
        let _ = app.emit(
            "dc://track",
            json!({
                "id": run_key,
                "trackId": track_id,
                "projectId": project_id,
                "itemId": item_id,
                "pct": 0,
                "error": msg
            }),
        );
        return Err(msg);
    }

    let data_raw = std::fs::read_to_string(&out_json)
        .map_err(|e| format!("Falha ao ler curva gerada pelo tracking: {e}"))?;
    let data_val: Value = serde_json::from_str(&data_raw)
        .map_err(|e| format!("JSON de tracking inválido: {e}"))?;

    let params_val = json!({
        "box": box_norm,
        "pointNorm": [box_norm[0] + box_norm[2] * 0.5, box_norm[1] + box_norm[3] * 0.5],
        "boxT": box_t,
        "fps": fps,
        "start": start,
        "dur": dur,
        "mincut": mincut,
        "beta": beta,
    });
    let params_str = serde_json::to_string(&params_val).unwrap_or_else(|_| "{}".to_string());
    let data_path_str = out_json.to_string_lossy().to_string();

    let conn = crate::db::open_db(app)?;
    conn.execute(
        "INSERT INTO tracks(id, project_id, item_id, kind, point, params_json, data_path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))",
        rusqlite::params![
            track_id,
            project_id,
            item_id,
            kind,
            point,
            params_str,
            data_path_str,
        ],
    )
    .map_err(|e| format!("Falha ao salvar tracking no banco: {e}"))?;

    let created_at: String = conn
        .query_row(
            "SELECT COALESCE(created_at, '') FROM tracks WHERE id = ?1",
            rusqlite::params![track_id],
            |r| r.get(0),
        )
        .unwrap_or_default();

    let _ = app.emit(
        "dc://track",
        json!({
            "id": run_key,
            "trackId": track_id,
            "projectId": project_id,
            "itemId": item_id,
            "pct": 100,
            "done": true,
            "note": "Rastreamento concluído."
        }),
    );

    Ok(TrackRecord {
        id: track_id,
        project_id,
        item_id,
        kind,
        point,
        params: params_val,
        data: data_val,
        created_at,
    })
}

#[tauri::command]
pub fn track_cancel(track_id: String) -> Result<(), String> {
    let key = clean_key(&track_id);
    if key.is_empty() {
        return Err("ID de tracking inválido.".to_string());
    }
    if let Ok(mut s) = cancelled_tracks().lock() {
        s.insert(key.clone());
    }
    let pid = active_pids()
        .lock()
        .ok()
        .and_then(|m| m.get(&key).copied());
    if let Some(p) = pid {
        kill_tree(p);
    }
    Ok(())
}

fn read_track_row(
    id: String,
    project_id: String,
    item_id: String,
    kind: String,
    point: String,
    params_json: String,
    data_path: String,
    created_at: String,
) -> TrackRecord {
    let params: Value = serde_json::from_str(&params_json).unwrap_or(json!({}));
    let data: Value = std::fs::read_to_string(&data_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or(Value::Null);
    TrackRecord {
        id,
        project_id,
        item_id,
        kind,
        point,
        params,
        data,
        created_at,
    }
}

#[tauri::command]
pub fn track_list(app: AppHandle, project_id: String) -> Result<Vec<TrackRecord>, String> {
    let pid = validate_id(&project_id, "ID do projeto inválido para tracking.")?;
    let conn = crate::db::open_db(&app)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, project_id, item_id, kind, point, params_json, data_path, COALESCE(created_at, '')
             FROM tracks WHERE project_id = ?1 ORDER BY created_at DESC",
        )
        .map_err(|e| format!("Falha ao listar trackings: {e}"))?;
    let rows = stmt
        .query_map(rusqlite::params![pid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
            ))
        })
        .map_err(|e| format!("Falha ao consultar trackings: {e}"))?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        out.push(read_track_row(row.0, row.1, row.2, row.3, row.4, row.5, row.6, row.7));
    }
    Ok(out)
}

#[tauri::command]
pub fn track_get(app: AppHandle, id: String) -> Result<TrackRecord, String> {
    let tid = validate_id(&id, "ID de tracking inválido.")?;
    let conn = crate::db::open_db(&app)?;
    let row = conn
        .query_row(
            "SELECT id, project_id, item_id, kind, point, params_json, data_path, COALESCE(created_at, '')
             FROM tracks WHERE id = ?1",
            rusqlite::params![tid],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("Falha ao buscar tracking: {e}"))?
        .ok_or_else(|| "Tracking não encontrado.".to_string())?;
    Ok(read_track_row(row.0, row.1, row.2, row.3, row.4, row.5, row.6, row.7))
}

#[tauri::command]
pub fn track_delete(app: AppHandle, id: String) -> Result<(), String> {
    let tid = validate_id(&id, "ID de tracking inválido.")?;
    let conn = crate::db::open_db(&app)?;
    let data_path: Option<String> = conn
        .query_row(
            "SELECT data_path FROM tracks WHERE id = ?1",
            rusqlite::params![tid],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("Falha ao buscar arquivo de tracking: {e}"))?;
    conn.execute("DELETE FROM tracks WHERE id = ?1", rusqlite::params![tid])
        .map_err(|e| format!("Falha ao remover tracking: {e}"))?;
    if let Some(dp) = data_path {
        let p = Path::new(&dp);
        if p.is_file() {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(())
}

/// Curvas de tracking usadas na timeline: reframe de clipes e itens presos a um ponto.
pub(crate) fn load_timeline_tracks(app: &AppHandle, doc: &Value) -> Value {
    let mut needed: HashSet<String> = HashSet::new();
    if let Some(items) = doc.get("items").and_then(|v| v.as_array()) {
        for it in items {
            let rf = it.get("reframe").and_then(|v| v.as_bool()).unwrap_or(false);
            if rf {
                if let Some(tid) = it.get("reframeTrackId").and_then(|v| v.as_str()) {
                    if !tid.trim().is_empty() {
                        needed.insert(tid.trim().to_string());
                    }
                }
            }
            if let Some(tid) = it
                .get("track")
                .and_then(|t| t.get("trackId"))
                .and_then(|v| v.as_str())
            {
                if !tid.trim().is_empty() {
                    needed.insert(tid.trim().to_string());
                }
            }
        }
    }
    let mut map = serde_json::Map::new();
    if needed.is_empty() {
        return Value::Object(map);
    }
    let Ok(conn) = crate::db::open_db(app) else {
        return Value::Object(map);
    };
    for tid in needed {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT item_id, data_path FROM tracks WHERE id = ?1",
                rusqlite::params![tid],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        if let Some((item_id, data_path)) = row {
            if let Ok(raw) = std::fs::read_to_string(&data_path) {
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("itemId".to_string(), Value::String(item_id));
                    }
                    map.insert(tid, val);
                }
            }
        }
    }
    Value::Object(map)
}
