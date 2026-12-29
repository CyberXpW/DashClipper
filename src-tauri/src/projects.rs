use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::core::{
    active_pids, generate_thumb, kill_tree, load_settings, probe_media_meta, project_work_dir,
    run_sidecar, CREATE_NO_WINDOW,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub kind: String, // "short" | "long" | "live"
    pub mode: String,
    pub orient: String, // "v" | "h"
    pub fps: i64,
    pub transition: String,
    pub renderer: String,
    pub status: String, // "draft" | "downloading" | "analyzing" | "ready" | "error" | "rendering"
    pub source_url: Option<String>,
    pub source_path: Option<String>,
    pub work_dir: Option<String>,
    pub duration_s: f64,
    pub out_file: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub clip_count: i64,
    pub media_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectClip {
    pub id: String,
    pub project_id: String,
    pub start_s: f64,
    pub end_s: f64,
    pub score: f64,
    pub hook_text: Option<String>,
    pub ai_title: Option<String>,
    pub ai_score: f64,
    pub review: String, // "pending" | "approved" | "rejected"
    pub selected: bool,
    pub out_file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaBin {
    pub id: String,
    pub project_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub name: String,
    pub path: String,
    pub dur: f64,
    pub w: i64,
    pub h: i64,
    pub fps: f64,
    pub has_audio: bool,
    pub bin_id: Option<String>,
    pub thumb: Option<String>,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDetail {
    pub project: Project,
    pub clips: Vec<ProjectClip>,
    pub media: Vec<MediaItem>,
    pub bins: Vec<MediaBin>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectReq {
    pub name: Option<String>,
    pub kind: String, // "short" | "long" | "live"
    pub orient: Option<String>,
    pub source: Option<String>, // URL ou caminho local
    pub preset: Option<String>,
    pub count: Option<i64>, // None = auto
    pub asr_mode: Option<String>,
    pub initial_files: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeOpts {
    pub preset: Option<String>,
    pub count: Option<i64>,
    pub asr_mode: Option<String>,
    pub min_s: Option<f64>,
    pub max_s: Option<f64>,
    pub part_start: Option<f64>,
    pub part_end: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPatch {
    pub name: Option<String>,
    pub orient: Option<String>,
    pub fps: Option<i64>,
    pub transition: Option<String>,
    pub renderer: Option<String>,
}

static CANCELLED_PROJECTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn cancelled_set() -> &'static Mutex<HashSet<String>> {
    CANCELLED_PROJECTS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct LiveClipMem {
    id: String,
    path: String,
    name: String,
    dur_s: f64,
    has_audio: bool,
}

struct LiveSessionMem {
    dir: String,
    title: String,
    url: String,
    pid: u32,
    capture_start: Arc<AtomicU64>,
    finishing: Arc<AtomicBool>,
    stop_flag: Arc<AtomicBool>,
    clips: Vec<LiveClipMem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveClipOut {
    pub id: String,
    pub path: String,
    pub name: String,
    pub dur_s: f64,
    pub has_audio: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveInfoOut {
    pub id: String,
    pub dir: String,
    pub title: String,
    pub url: String,
    pub capture_start_ms: Option<u64>,
    pub clips: Vec<LiveClipOut>,
}

static LIVE_SESSIONS: OnceLock<Mutex<HashMap<String, LiveSessionMem>>> = OnceLock::new();

fn live_map() -> &'static Mutex<HashMap<String, LiveSessionMem>> {
    LIVE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn file_ms(path: &Path) -> Option<u128> {
    std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis())
}

fn kind_of_file(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "mp3" | "wav" | "aac" | "ogg" | "flac" | "m4a" => "audio",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => "image",
        _ => "video",
    }
}

fn emit_proj_status(app: &AppHandle, project_id: &str, status: &str, error: Option<&str>) {
    let _ = app.emit(
        "dc://project-status",
        json!({ "projectId": project_id, "status": status, "error": error }),
    );
}

fn emit_proj_progress(app: &AppHandle, project_id: &str, stage: &str, pct: i64, note: Option<&str>) {
    let _ = app.emit(
        "dc://project-progress",
        json!({ "projectId": project_id, "stage": stage, "pct": pct, "note": note }),
    );
}

fn fetch_project_row(conn: &rusqlite::Connection, id: &str) -> Result<Option<Project>, String> {
    conn.query_row(
        "SELECT p.id, p.name, p.kind, p.mode, p.orient, p.fps, p.transition, p.renderer,
                p.status, p.source_url, p.source_path, p.work_dir, COALESCE(p.duration_s, 0.0),
                p.out_file, p.error, p.created_at, p.updated_at,
                (SELECT COUNT(*) FROM clips c WHERE c.project_id = p.id),
                (SELECT COUNT(*) FROM media m WHERE m.project_id = p.id)
         FROM projects p WHERE p.id = ?1",
        rusqlite::params![id],
        |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                mode: r.get(3)?,
                orient: r.get(4)?,
                fps: r.get(5)?,
                transition: r.get(6)?,
                renderer: r.get(7)?,
                status: r.get(8)?,
                source_url: r.get(9)?,
                source_path: r.get(10)?,
                work_dir: r.get(11)?,
                duration_s: r.get(12)?,
                out_file: r.get(13)?,
                error: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
                clip_count: r.get(17)?,
                media_count: r.get(18)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("Falha ao consultar projeto: {e}"))
}

fn import_media_into_project(
    app: &AppHandle,
    project_id: &str,
    paths: &[String],
    bin_id: Option<&str>,
) -> Result<Vec<MediaItem>, String> {
    let work = project_work_dir(app, project_id)?;
    let thumbs_dir = work.join("thumbs");
    let conn = crate::db::open_db(app)?;
    let mut out = Vec::new();
    for raw in paths {
        let p = Path::new(raw.trim());
        if !p.is_file() {
            continue;
        }
        let id = Uuid::new_v4().to_string();
        let kind = kind_of_file(p).to_string();
        let name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("mídia")
            .to_string();
        let size_bytes = std::fs::metadata(p).map(|m| m.len() as i64).unwrap_or(0);
        let (dur, w, h, fps, has_audio) = if kind == "image" {
            let (_, iw, ih, _, _) = probe_media_meta(p);
            (5.0, iw, ih, 30.0, false)
        } else {
            probe_media_meta(p)
        };
        let thumb_path = thumbs_dir.join(format!("{id}.jpg"));
        let thumb = if kind != "audio" && generate_thumb(p, &thumb_path, if kind == "image" { 0.0 } else { (dur * 0.2).min(2.0) }) {
            Some(thumb_path.to_string_lossy().to_string())
        } else {
            None
        };
        let p_str = p.to_string_lossy().to_string();
        conn.execute(
            "INSERT INTO media(id, project_id, kind, name, path, orig_path, dur, w, h, fps, has_audio, bin_id, thumb, size_bytes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![
                id,
                project_id,
                kind,
                name,
                p_str,
                dur,
                w,
                h,
                fps,
                if has_audio { 1 } else { 0 },
                bin_id,
                thumb,
                size_bytes,
            ],
        )
        .map_err(|e| format!("Falha ao registrar mídia: {e}"))?;
        out.push(MediaItem {
            id,
            project_id: project_id.to_string(),
            kind,
            name,
            path: p_str,
            dur,
            w,
            h,
            fps,
            has_audio,
            bin_id: bin_id.map(ToString::to_string),
            thumb,
            size_bytes,
        });
    }
    let _ = conn.execute(
        "UPDATE projects SET updated_at = datetime('now') WHERE id = ?1",
        rusqlite::params![project_id],
    );
    Ok(out)
}

#[tauri::command]
pub fn project_list(app: AppHandle) -> Result<Vec<Project>, String> {
    let conn = crate::db::open_db(&app)?;
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.name, p.kind, p.mode, p.orient, p.fps, p.transition, p.renderer,
                    p.status, p.source_url, p.source_path, p.work_dir, COALESCE(p.duration_s, 0.0),
                    p.out_file, p.error, p.created_at, p.updated_at,
                    (SELECT COUNT(*) FROM clips c WHERE c.project_id = p.id),
                    (SELECT COUNT(*) FROM media m WHERE m.project_id = p.id)
             FROM projects p
             ORDER BY p.updated_at DESC, p.created_at DESC",
        )
        .map_err(|e| format!("Falha ao listar projetos: {e}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                mode: r.get(3)?,
                orient: r.get(4)?,
                fps: r.get(5)?,
                transition: r.get(6)?,
                renderer: r.get(7)?,
                status: r.get(8)?,
                source_url: r.get(9)?,
                source_path: r.get(10)?,
                work_dir: r.get(11)?,
                duration_s: r.get(12)?,
                out_file: r.get(13)?,
                error: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
                clip_count: r.get(17)?,
                media_count: r.get(18)?,
            })
        })
        .map_err(|e| format!("Falha ao mapear projetos: {e}"))?;
    Ok(rows.flatten().collect())
}

#[tauri::command]
pub fn project_get(app: AppHandle, id: String) -> Result<ProjectDetail, String> {
    let conn = crate::db::open_db(&app)?;
    let project = fetch_project_row(&conn, &id)?
        .ok_or_else(|| "Projeto não encontrado.".to_string())?;

    let mut cstmt = conn
        .prepare(
            "SELECT id, project_id, start_s, end_s, COALESCE(score, 0), hook_text, ai_title, COALESCE(ai_score, 0), COALESCE(review, 'pending'), COALESCE(selected, 0), out_file
             FROM clips WHERE project_id = ?1 ORDER BY score DESC, start_s ASC",
        )
        .map_err(|e| e.to_string())?;
    let clips = cstmt
        .query_map(rusqlite::params![id], |r| {
            Ok(ProjectClip {
                id: r.get(0)?,
                project_id: r.get(1)?,
                start_s: r.get(2)?,
                end_s: r.get(3)?,
                score: r.get(4)?,
                hook_text: r.get(5)?,
                ai_title: r.get(6)?,
                ai_score: r.get(7)?,
                review: r.get(8)?,
                selected: r.get::<_, i64>(9)? != 0,
                out_file: r.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    let mut mstmt = conn
        .prepare(
            "SELECT id, project_id, kind, name, path, COALESCE(dur,0), COALESCE(w,0), COALESCE(h,0), COALESCE(fps,30), COALESCE(has_audio,0), bin_id, thumb, COALESCE(size_bytes,0)
             FROM media WHERE project_id = ?1 ORDER BY created_at ASC, rowid ASC",
        )
        .map_err(|e| e.to_string())?;
    let media = mstmt
        .query_map(rusqlite::params![id], |r| {
            Ok(MediaItem {
                id: r.get(0)?,
                project_id: r.get(1)?,
                kind: r.get(2)?,
                name: r.get(3)?,
                path: r.get(4)?,
                dur: r.get(5)?,
                w: r.get(6)?,
                h: r.get(7)?,
                fps: r.get(8)?,
                has_audio: r.get::<_, i64>(9)? != 0,
                bin_id: r.get(10)?,
                thumb: r.get(11)?,
                size_bytes: r.get(12)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    let mut bstmt = conn
        .prepare("SELECT id, project_id, name FROM media_bins WHERE project_id = ?1 ORDER BY name ASC")
        .map_err(|e| e.to_string())?;
    let bins = bstmt
        .query_map(rusqlite::params![id], |r| {
            Ok(MediaBin {
                id: r.get(0)?,
                project_id: r.get(1)?,
                name: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    Ok(ProjectDetail {
        project,
        clips,
        media,
        bins,
    })
}

#[tauri::command]
pub async fn project_probe(app: AppHandle, source: String) -> Result<Value, String> {
    let clean = source.trim().to_string();
    if clean.is_empty() {
        return Err("Informe uma URL ou arquivo de vídeo.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        run_sidecar(
            &app,
            &format!("probe:{}", Uuid::new_v4()),
            "probe.py",
            &[clean],
            &[],
            &mut |_| {},
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn spawn_short_pipeline(
    app: AppHandle,
    project_id: String,
    source: String,
    preset: String,
    count: Option<i64>,
    asr_mode: Option<String>,
    min_s: f64,
    max_s: f64,
    skip_ingest: bool,
) {
    // Um cancelamento antigo não pode derrubar a execução nova.
    if let Ok(mut s) = cancelled_set().lock() {
        s.remove(&project_id);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let work = match project_work_dir(&app, &project_id) {
            Ok(w) => w,
            Err(e) => {
                emit_proj_status(&app, &project_id, "error", Some(&e));
                return;
            }
        };
        let work_str = work.to_string_lossy().to_string();
        let src_mp4 = work.join("source.mp4");
        let is_cancelled = || {
            cancelled_set()
                .lock()
                .map(|s| s.contains(&project_id))
                .unwrap_or(false)
        };

        let set_err = |msg: &str| {
            if let Ok(conn) = crate::db::open_db(&app) {
                let _ = conn.execute(
                    "UPDATE projects SET status = 'error', error = ?1, updated_at = datetime('now') WHERE id = ?2",
                    rusqlite::params![msg, project_id],
                );
            }
            emit_proj_status(&app, &project_id, "error", Some(msg));
        };

        if !skip_ingest || !src_mp4.is_file() {
            if let Ok(conn) = crate::db::open_db(&app) {
                let _ = conn.execute(
                    "UPDATE projects SET status = 'downloading', error = NULL, updated_at = datetime('now') WHERE id = ?1",
                    rusqlite::params![project_id],
                );
            }
            emit_proj_status(&app, &project_id, "downloading", None);
            let res = run_sidecar(
                &app,
                &project_id,
                "ingest.py",
                &[source.clone(), work_str.clone(), "1080".to_string()],
                &[],
                &mut |msg| {
                    if msg.get("type").and_then(|v| v.as_str()) == Some("progress") {
                        let pct = msg.get("pct").and_then(|v| v.as_i64()).unwrap_or(0);
                        let note = msg.get("note").and_then(|v| v.as_str()).or_else(|| msg.get("speed").and_then(|v| v.as_str()));
                        emit_proj_progress(&app, &project_id, "downloading", pct, note);
                    }
                },
            );
            if is_cancelled() {
                if let Ok(mut s) = cancelled_set().lock() {
                    s.remove(&project_id);
                }
                set_err("Cancelado pelo usuário.");
                return;
            }
            match res {
                Ok(v) => {
                    let dur = v.get("duration").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let ttl = v.get("title").and_then(|x| x.as_str());
                    if let Ok(conn) = crate::db::open_db(&app) {
                        if let Some(t) = ttl.filter(|s| !s.trim().is_empty()) {
                            let _ = conn.execute(
                                "UPDATE projects SET duration_s = ?1, source_path = ?2, name = CASE WHEN name = 'Novo Corte' THEN ?3 ELSE name END WHERE id = ?4",
                                rusqlite::params![dur, src_mp4.to_string_lossy().to_string(), t, project_id],
                            );
                        } else {
                            let _ = conn.execute(
                                "UPDATE projects SET duration_s = ?1, source_path = ?2 WHERE id = ?3",
                                rusqlite::params![dur, src_mp4.to_string_lossy().to_string(), project_id],
                            );
                        }
                    }
                }
                Err(e) => {
                    set_err(&e);
                    return;
                }
            }
        }

        if is_cancelled() {
            if let Ok(mut s) = cancelled_set().lock() {
                s.remove(&project_id);
            }
            set_err("Cancelado pelo usuário.");
            return;
        }

        if let Ok(conn) = crate::db::open_db(&app) {
            let _ = conn.execute(
                "UPDATE projects SET status = 'analyzing', error = NULL, updated_at = datetime('now') WHERE id = ?1",
                rusqlite::params![project_id],
            );
        }
        emit_proj_status(&app, &project_id, "analyzing", None);

        // O analyze.py só conhece estes motores; os demais presets são conteúdo falado.
        let engine = match preset.as_str() {
            "gaming" | "gameplay" => "gameplay",
            "engracado" => "engracado",
            _ => "fala",
        };
        // Fala precisa da transcrição inteira para pontuar; nos outros basta legendar os cortes.
        let asr_mode = asr_mode.unwrap_or_else(|| {
            if engine == "fala" { "full" } else { "lazy" }.to_string()
        });
        let count_arg = count
            .filter(|n| *n > 0)
            .map(|n| n.to_string())
            .unwrap_or_else(|| "auto".to_string());
        let args = vec![
            src_mp4.to_string_lossy().to_string(),
            work_str.clone(),
            count_arg,
            format!("{min_s:.0}"),
            format!("{max_s:.0}"),
            "fast".to_string(),
            "pt".to_string(),
            engine.to_string(),
            String::new(), // início da parte
            String::new(), // fim da parte
            String::new(), // peso de cortes (padrão do script)
            asr_mode,
        ];
        let ares = run_sidecar(&app, &project_id, "analyze.py", &args, &[], &mut |msg| {
            if msg.get("type").and_then(|v| v.as_str()) == Some("progress") {
                let stage = msg.get("stage").and_then(|v| v.as_str()).unwrap_or("analyzing");
                let pct = msg.get("pct").and_then(|v| v.as_i64()).unwrap_or(0);
                let note = msg.get("note").and_then(|v| v.as_str());
                emit_proj_progress(&app, &project_id, stage, pct, note);
            }
        });
        if is_cancelled() {
            if let Ok(mut s) = cancelled_set().lock() {
                s.remove(&project_id);
            }
            set_err("Cancelado pelo usuário.");
            return;
        }
        if let Err(e) = ares {
            set_err(&e);
            return;
        }

        let analysis_path = work.join("analysis.json");
        let parsed: Value = std::fs::read_to_string(&analysis_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(Value::Null);
        let arr = parsed
            .get("clips")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if let Ok(mut conn) = crate::db::open_db(&app) {
            if let Ok(tx) = conn.transaction() {
                let _ = tx.execute("DELETE FROM clips WHERE project_id = ?1", rusqlite::params![project_id]);
                for item in arr {
                    let st = item.get("start").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let en = item.get("end").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let sc = item.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let hk = item.get("hook_text").and_then(|v| v.as_str()).unwrap_or("");
                    if en > st + 0.5 {
                        let cid = Uuid::new_v4().to_string();
                        let _ = tx.execute(
                            "INSERT INTO clips(id, project_id, start_s, end_s, score, hook_text, review, selected)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 1)",
                            rusqlite::params![cid, project_id, st, en, sc, hk],
                        );
                    }
                }
                let _ = tx.execute(
                    "UPDATE projects SET status = 'ready', error = NULL, updated_at = datetime('now') WHERE id = ?1",
                    rusqlite::params![project_id],
                );
                let _ = tx.commit();
            }
        }
        emit_proj_progress(&app, &project_id, "ready", 100, Some("Cortes prontos"));
        emit_proj_status(&app, &project_id, "ready", None);
    });
}

#[tauri::command]
pub async fn project_create(app: AppHandle, req: CreateProjectReq) -> Result<ProjectDetail, String> {
    let kind = req.kind.trim().to_string();
    if !matches!(kind.as_str(), "short" | "long" | "live") {
        return Err("Tipo de projeto inválido. Use 'short', 'long' ou 'live'.".to_string());
    }
    let orient = req
        .orient
        .as_deref()
        .filter(|s| matches!(*s, "h" | "v"))
        .unwrap_or(if kind == "long" { "h" } else { "v" })
        .to_string();

    let id = Uuid::new_v4().to_string();
    let work = project_work_dir(&app, &id)?;
    let work_str = work.to_string_lossy().to_string();
    let default_name = match kind.as_str() {
        "short" => "Novo Corte".to_string(),
        "live" => "Captura Ao Vivo".to_string(),
        _ => "Novo Projeto Longo".to_string(),
    };
    let name = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(default_name);

    let source_clean = req
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let is_local_file = source_clean
        .as_deref()
        .map(|s| Path::new(s).is_file())
        .unwrap_or(false);
    let initial_status = if kind == "short" && source_clean.is_some() {
        "downloading"
    } else {
        "ready"
    };
    let mode = if req.count.filter(|n| *n > 0).is_some() {
        "count"
    } else {
        "auto"
    };

    {
        let conn = crate::db::open_db(&app)?;
        conn.execute(
            "INSERT INTO projects(id, name, kind, mode, orient, fps, transition, renderer, status, source_url, source_path, work_dir)
             VALUES (?1, ?2, ?3, ?4, ?5, 30, 'cut', 'gpu', ?6, ?7, ?8, ?9)",
            rusqlite::params![
                id,
                name,
                kind,
                mode,
                orient,
                initial_status,
                if !is_local_file { source_clean.clone() } else { None },
                if is_local_file { source_clean.clone() } else { None },
                work_str,
            ],
        )
        .map_err(|e| format!("Falha ao criar projeto: {e}"))?;
    }

    if let Some(files) = req.initial_files.as_ref().filter(|v| !v.is_empty()) {
        let _ = import_media_into_project(&app, &id, files, None);
    }

    if kind == "short" {
        if let Some(src) = source_clean {
            spawn_short_pipeline(
                app.clone(),
                id.clone(),
                src,
                req.preset.unwrap_or_else(|| "auto".to_string()),
                req.count,
                req.asr_mode,
                15.0,
                55.0,
                false,
            );
        }
    }

    project_get(app, id)
}

#[tauri::command]
pub fn project_reanalyze(app: AppHandle, project_id: String, opts: AnalyzeOpts) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    let proj = fetch_project_row(&conn, &project_id)?
        .ok_or_else(|| "Projeto não encontrado.".to_string())?;
    let src = proj
        .source_path
        .or(proj.source_url)
        .ok_or_else(|| "Projeto sem vídeo fonte para reanalisar.".to_string())?;
    spawn_short_pipeline(
        app,
        project_id,
        src,
        opts.preset.unwrap_or_else(|| "auto".to_string()),
        opts.count,
        opts.asr_mode,
        opts.min_s.unwrap_or(15.0),
        opts.max_s.unwrap_or(55.0),
        true,
    );
    Ok(())
}

#[tauri::command]
pub fn project_cancel(project_id: String) -> Result<(), String> {
    if let Ok(mut s) = cancelled_set().lock() {
        s.insert(project_id.clone());
    }
    if let Ok(map) = active_pids().lock() {
        if let Some(&pid) = map.get(&project_id) {
            kill_tree(pid);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn project_update(app: AppHandle, id: String, patch: ProjectPatch) -> Result<Project, String> {
    let conn = crate::db::open_db(&app)?;
    let cur = fetch_project_row(&conn, &id)?.ok_or_else(|| "Projeto não encontrado.".to_string())?;
    let name = patch.name.unwrap_or(cur.name);
    let orient = patch.orient.unwrap_or(cur.orient);
    let fps = patch.fps.unwrap_or(cur.fps).clamp(15, 60);
    let transition = patch.transition.unwrap_or(cur.transition);
    let renderer = patch.renderer.unwrap_or(cur.renderer);

    conn.execute(
        "UPDATE projects SET name = ?1, orient = ?2, fps = ?3, transition = ?4, renderer = ?5, updated_at = datetime('now') WHERE id = ?6",
        rusqlite::params![name, orient, fps, transition, renderer, id],
    )
    .map_err(|e| format!("Falha ao atualizar projeto: {e}"))?;
    fetch_project_row(&conn, &id)?.ok_or_else(|| "Projeto não encontrado.".to_string())
}

#[tauri::command]
pub fn project_delete(app: AppHandle, id: String) -> Result<(), String> {
    let _ = project_cancel(id.clone());
    let work_dir: Option<String> = {
        let conn = crate::db::open_db(&app)?;
        let w = conn
            .query_row(
                "SELECT work_dir FROM projects WHERE id = ?1",
                rusqlite::params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .ok()
            .flatten()
            .flatten();
        conn.execute("DELETE FROM projects WHERE id = ?1", rusqlite::params![id])
            .map_err(|e| format!("Falha ao excluir projeto: {e}"))?;
        w
    };
    if let Some(wd) = work_dir {
        let p = PathBuf::from(&wd);
        let root = PathBuf::from(&load_settings(&app).storage_dir);
        if p.starts_with(&root) && p != root && p.is_dir() {
            let _ = std::fs::remove_dir_all(&p);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn clip_set_review(app: AppHandle, clip_id: String, review: String) -> Result<(), String> {
    if !matches!(review.as_str(), "pending" | "approved" | "rejected") {
        return Err("Status de revisão inválido.".to_string());
    }
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "UPDATE clips SET review = ?1, selected = ?2 WHERE id = ?3",
        rusqlite::params![review, if review == "rejected" { 0 } else { 1 }, clip_id],
    )
    .map_err(|e| format!("Falha ao atualizar corte: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn clip_delete(app: AppHandle, clip_id: String) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    conn.execute("DELETE FROM clips WHERE id = ?1", rusqlite::params![clip_id])
        .map_err(|e| format!("Falha ao remover corte: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn media_import(
    app: AppHandle,
    project_id: String,
    paths: Vec<String>,
    bin_id: Option<String>,
) -> Result<Vec<MediaItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        import_media_into_project(&app, &project_id, &paths, bin_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_bin_create(app: AppHandle, project_id: String, name: String) -> Result<MediaBin, String> {
    let clean = name.trim().to_string();
    if clean.is_empty() {
        return Err("Informe um nome para a pasta.".to_string());
    }
    let id = Uuid::new_v4().to_string();
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "INSERT INTO media_bins(id, project_id, name) VALUES (?1, ?2, ?3)",
        rusqlite::params![id, project_id, clean],
    )
    .map_err(|e| format!("Falha ao criar pasta de mídia: {e}"))?;
    Ok(MediaBin {
        id,
        project_id,
        name: clean,
    })
}

#[tauri::command]
pub fn media_delete(app: AppHandle, id: String) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    conn.execute("DELETE FROM media WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| format!("Falha ao excluir mídia: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn project_transcribe_narration(
    app: AppHandle,
    project_id: String,
    file_path: String,
) -> Result<Value, String> {
    let work = project_work_dir(&app, &project_id)?;
    let run = Uuid::new_v4();
    let out_json = work.join(format!("asr_{run}.json"));
    let task_json = work.join(format!("asr_task_{run}.json"));
    std::fs::write(
        &task_json,
        serde_json::to_string(&json!({
            "file": file_path,
            "srcStart": 0.0,
            "tlStart": 0.0,
            "out": out_json.to_string_lossy().to_string()
        }))
        .unwrap_or_default(),
    )
    .map_err(|e| format!("Falha ao criar tarefa ASR: {e}"))?;
    let arg = task_json.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let res = run_sidecar(&app, &format!("asr:{project_id}"), "narr_asr.py", &[arg], &[], &mut |_| {});
        let _ = std::fs::remove_file(&task_json);
        let _ = std::fs::remove_file(&out_json);
        let val = res?;
        // Guarda por arquivo de origem: a legenda acompanha o clipe onde ele for usado.
        let words = val.get("words").cloned().unwrap_or_else(|| json!([]));
        crate::editor::store_transcript(&app, &project_id, &file_path, words)?;
        Ok(val)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------- Live Capture Unificada ----------------

#[tauri::command]
pub async fn live_start(app: AppHandle, url: String) -> Result<LiveInfoOut, String> {
    let clean = url.trim().to_string();
    if !clean.starts_with("https://") {
        return Err("Informe um link HTTPS válido da transmissão ao vivo.".to_string());
    }
    let app_c = app.clone();
    let url_c = clean.clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        run_sidecar(
            &app_c,
            &format!("live_probe:{}", Uuid::new_v4()),
            "live.py",
            &[url_c],
            &[],
            &mut |_| {},
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    let stream = info
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Stream da live não encontrado.".to_string())?
        .to_string();
    let audio_url = info
        .get("audioUrl")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let title = info
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Live")
        .chars()
        .take(70)
        .collect::<String>();

    let id = Uuid::new_v4().to_string();
    let cfg = load_settings(&app);
    let dir = PathBuf::from(&cfg.storage_dir).join("live").join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Falha ao criar pasta da live: {e}"))?;
    let pattern = dir.join("seg_%Y%m%d%H%M%S.ts");

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i", &stream]);
    if let Some(ref a) = audio_url {
        cmd.args(["-i", a, "-map", "0:v:0", "-map", "1:a:0?"]);
    }
    cmd.args(["-c", "copy", "-f", "segment", "-segment_time", "2", "-reset_timestamps", "1", "-strftime", "1"])
        .arg(pattern)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd.spawn().map_err(|e| format!("Falha ao iniciar captura ffmpeg: {e}"))?;
    let pid = child.id();

    let capture_start = Arc::new(AtomicU64::new(0));
    let stop_flag = Arc::new(AtomicBool::new(false));
    let dir_str = dir.to_string_lossy().to_string();

    {
        let td = dir_str.clone();
        let cs = capture_start.clone();
        let sf = stop_flag.clone();
        std::thread::spawn(move || {
            while !sf.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_secs(2));
                if sf.load(Ordering::SeqCst) {
                    break;
                }
                let now = now_ms();
                let cap = cs.load(Ordering::SeqCst) as u128;
                let keep_from = if cap > 0 { cap.saturating_sub(2_000) } else { now.saturating_sub(60_000) };
                if let Ok(rd) = std::fs::read_dir(&td) {
                    for ent in rd.flatten() {
                        let p = ent.path();
                        if p.extension().and_then(|e| e.to_str()) == Some("ts") {
                            if let Some(ms) = file_ms(&p) {
                                if ms < keep_from {
                                    let _ = std::fs::remove_file(&p);
                                }
                            }
                        }
                    }
                }
            }
        });
    }

    if let Ok(mut map) = live_map().lock() {
        map.insert(
            id.clone(),
            LiveSessionMem {
                dir: dir_str.clone(),
                title: title.clone(),
                url: clean.clone(),
                pid,
                capture_start,
                finishing: Arc::new(AtomicBool::new(false)),
                stop_flag,
                clips: Vec::new(),
            },
        );
    }

    Ok(LiveInfoOut {
        id,
        dir: dir_str,
        title,
        url: clean,
        capture_start_ms: None,
        clips: Vec::new(),
    })
}

#[tauri::command]
pub fn live_clip(session_id: String) -> Result<u64, String> {
    let map = live_map().lock().map_err(|_| "estado indisponível".to_string())?;
    let s = map
        .get(&session_id)
        .ok_or_else(|| "Sessão ao vivo não encontrada.".to_string())?;
    if s.capture_start.load(Ordering::SeqCst) != 0 {
        return Err("Já existe marcação em andamento.".to_string());
    }
    let st = now_ms().saturating_sub(10_000) as u64;
    s.capture_start.store(st, Ordering::SeqCst);
    Ok(st)
}

#[tauri::command]
pub async fn live_finish(app: AppHandle, session_id: String) -> Result<ProjectDetail, String> {
    let (start_ms, dir_str, title, url) = {
        let map = live_map().lock().map_err(|_| "estado indisponível".to_string())?;
        let s = map
            .get(&session_id)
            .ok_or_else(|| "Sessão ao vivo não encontrada.".to_string())?;
        if s.finishing.swap(true, Ordering::SeqCst) {
            return Err("Já está finalizando este clipe.".to_string());
        }
        let st = s.capture_start.load(Ordering::SeqCst);
        if st == 0 {
            s.finishing.store(false, Ordering::SeqCst);
            return Err("Clique em 'Marcar clipe' antes de finalizar.".to_string());
        }
        (st as u128, s.dir.clone(), s.title.clone(), s.url.clone())
    };

    let res = tauri::async_runtime::spawn_blocking(move || -> Result<(String, String, f64, bool), String> {
        let end_ms = now_ms();
        std::thread::sleep(Duration::from_millis(2400));
        let dir = Path::new(&dir_str);
        let mut segs: Vec<(u128, PathBuf)> = std::fs::read_dir(dir)
            .map_err(|e| format!("Falha ao ler segmentos: {e}"))?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("ts"))
            .filter_map(|p| file_ms(&p).map(|ms| (ms, p)))
            .filter(|(ms, _)| *ms >= start_ms.saturating_sub(1_500) && *ms <= end_ms.saturating_add(2_500))
            .collect();
        if segs.is_empty() {
            return Err("Nenhum segmento gravado encontrado.".to_string());
        }
        segs.sort_by_key(|(ms, _)| *ms);
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let name = format!("{} {stamp}.mp4", title.chars().take(36).collect::<String>().trim());
        let out_mp4 = dir.join(&name);
        let list_txt = dir.join(format!("concat_{}.txt", Uuid::new_v4()));
        let mut body = String::new();
        for (_, p) in &segs {
            body.push_str(&format!("file '{}'\n", p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''")));
        }
        std::fs::write(&list_txt, body).map_err(|e| e.to_string())?;
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i"])
            .arg(&list_txt)
            .args(["-c", "copy", "-movflags", "+faststart"])
            .arg(&out_mp4)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let out = cmd.output().map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&list_txt);
        if !out.status.success() || !out_mp4.is_file() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
        let (dur, _, _, _, has_a) = probe_media_meta(&out_mp4);
        Ok((out_mp4.to_string_lossy().to_string(), name, dur, has_a))
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Ok(mut map) = live_map().lock() {
        if let Some(s) = map.get_mut(&session_id) {
            s.finishing.store(false, Ordering::SeqCst);
            s.capture_start.store(0, Ordering::SeqCst);
        }
    }

    let (mp4_path, name, dur_s, has_a) = res?;
    if let Ok(mut map) = live_map().lock() {
        if let Some(s) = map.get_mut(&session_id) {
            s.clips.push(LiveClipMem {
                id: Uuid::new_v4().to_string(),
                path: mp4_path.clone(),
                name: name.clone(),
                dur_s,
                has_audio: has_a,
            });
        }
    }

    // Cria automaticamente um projeto unificado do tipo "live" já pronto com a gravação importada
    let proj_id = Uuid::new_v4().to_string();
    let work = project_work_dir(&app, &proj_id)?;
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "INSERT INTO projects(id, name, kind, mode, orient, fps, transition, renderer, status, source_url, source_path, work_dir, duration_s)
         VALUES (?1, ?2, 'live', 'auto', 'v', 30, 'cut', 'gpu', 'ready', ?3, ?4, ?5, ?6)",
        rusqlite::params![proj_id, name, url, mp4_path, work.to_string_lossy().to_string(), dur_s],
    )
    .map_err(|e| format!("Falha ao registrar projeto ao vivo: {e}"))?;
    let _ = import_media_into_project(&app, &proj_id, &[mp4_path], None);
    project_get(app, proj_id)
}

#[tauri::command]
pub fn live_end(session_id: String) -> Result<(), String> {
    let mut map = live_map().lock().map_err(|_| "estado indisponível".to_string())?;
    if let Some(s) = map.remove(&session_id) {
        s.stop_flag.store(true, Ordering::SeqCst);
        kill_tree(s.pid);
    }
    Ok(())
}
