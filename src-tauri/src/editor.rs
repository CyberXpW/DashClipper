use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::core::{active_pids, kill_tree, load_settings, project_work_dir, run_sidecar, sidecar_dir};
use crate::projects::project_get;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineDocPayload {
    pub project_id: String,
    pub scope: String, // "main" ou clip_id
    pub doc: Value,
    /// Palavras por arquivo de origem, no tempo do próprio arquivo.
    /// O editor projeta na timeline, então a legenda acompanha cortes e movimentos.
    pub transcripts: Value,
}

fn clean_scope(scope: &str) -> String {
    scope
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

fn timeline_file_path(app: &AppHandle, project_id: &str, scope: &str) -> Result<PathBuf, String> {
    let work = project_work_dir(app, project_id)?;
    Ok(work.join(format!("timeline_{}.json", clean_scope(scope))))
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Grava em arquivo temporário e troca: uma queda no meio não corrompe o projeto.
fn write_atomic(path: &Path, body: &str) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    std::fs::write(&tmp, body).map_err(|e| format!("Falha ao gravar {}: {e}", path.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Falha ao gravar {}: {e}", path.display())
    })
}

/// Converte os segmentos do analyze.py para a lista plana usada no editor.
fn words_from_segments(raw: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for seg in raw.get("segs").and_then(|v| v.as_array()).into_iter().flatten() {
        for w in seg.get("w").and_then(|v| v.as_array()).into_iter().flatten() {
            let (Some(s), Some(e)) = (
                w.get("s").and_then(|v| v.as_f64()),
                w.get("e").and_then(|v| v.as_f64()),
            ) else {
                continue;
            };
            let txt = w.get("t").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !txt.is_empty() {
                out.push(json!({ "w": txt, "s": s, "e": e }));
            }
        }
    }
    out
}

fn load_transcripts(work: &Path, source_path: Option<&str>) -> Map<String, Value> {
    let mut map = read_json(&work.join("transcripts.json"))
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if let Some(src) = source_path {
        if !map.contains_key(src) {
            for name in ["transcript.json", "transcript_lazy.json"] {
                let words = read_json(&work.join(name))
                    .map(|v| words_from_segments(&v))
                    .unwrap_or_default();
                if !words.is_empty() {
                    map.insert(src.to_string(), Value::Array(words));
                    break;
                }
            }
        }
    }
    map
}

pub fn store_transcript(
    app: &AppHandle,
    project_id: &str,
    file_path: &str,
    words: Value,
) -> Result<(), String> {
    let path = project_work_dir(app, project_id)?.join("transcripts.json");
    let mut map = read_json(&path)
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    map.insert(file_path.to_string(), words);
    write_atomic(&path, &Value::Object(map).to_string())
}

fn default_tracks() -> Value {
    json!([
        { "id": "T1", "name": "Texto", "kind": "text", "mute": false, "locked": false, "gain": 1.0 },
        { "id": "V2", "name": "Sobreposição", "kind": "video", "mute": false, "locked": false, "gain": 1.0 },
        { "id": "V1", "name": "Vídeo", "kind": "video", "mute": false, "locked": false, "gain": 1.0 },
        { "id": "A1", "name": "Voz", "kind": "audio", "mute": false, "locked": false, "gain": 1.0 },
        { "id": "A2", "name": "Música", "kind": "audio", "mute": false, "locked": false, "gain": 0.45 }
    ])
}

#[allow(clippy::too_many_arguments)]
fn v1_item(kind: &str, name: &str, src: &str, at: f64, dur: f64, src_start: f64, max_dur: f64) -> Value {
    json!({
        "id": Uuid::new_v4().to_string(),
        "trackId": "V1",
        "type": kind,
        "name": name,
        "src": src,
        "at": at,
        "dur": dur,
        "srcStart": src_start,
        "maxDur": max_dur,
        "layout": "auto",
        "x": 0,
        "y": 0,
        "scale": 1.0,
        "gain": 1.0,
        "mute": false
    })
}

#[tauri::command]
pub fn editor_load(
    app: AppHandle,
    project_id: String,
    clip_id: Option<String>,
) -> Result<TimelineDocPayload, String> {
    let clip_id = clip_id.filter(|s| !s.is_empty());
    let scope = clip_id.clone().unwrap_or_else(|| "main".to_string());
    let work = project_work_dir(&app, &project_id)?;
    let detail = project_get(app.clone(), project_id.clone())?;
    let project = &detail.project;

    let asset = app.asset_protocol_scope();
    let _ = asset.allow_directory(&work, true);
    for m in &detail.media {
        let _ = asset.allow_file(&m.path);
    }
    if let Some(ref src) = project.source_path {
        let _ = asset.allow_file(src);
    }

    let transcripts = load_transcripts(&work, project.source_path.as_deref());
    let tl_path = timeline_file_path(&app, &project_id, &scope)?;

    if tl_path.is_file() {
        // Nunca troca em silêncio uma timeline ilegível por uma vazia.
        let doc = read_json(&tl_path)
            .ok_or_else(|| format!("A timeline salva está ilegível: {}", tl_path.display()))?;
        return Ok(TimelineDocPayload {
            project_id,
            scope,
            doc,
            transcripts: Value::Object(transcripts),
        });
    }

    let mut items: Vec<Value> = Vec::new();
    if let Some(ref cid) = clip_id {
        let clip = detail
            .clips
            .iter()
            .find(|c| &c.id == cid)
            .ok_or_else(|| "Corte não encontrado.".to_string())?;
        let src = project
            .source_path
            .as_deref()
            .ok_or_else(|| "O projeto não tem vídeo fonte.".to_string())?;
        let dur = (clip.end_s - clip.start_s).max(0.5);
        let name = clip.hook_text.as_deref().filter(|s| !s.is_empty()).unwrap_or("Corte");
        items.push(v1_item("video", name, src, 0.0, dur, clip.start_s, project.duration_s.max(clip.end_s)));
    } else if !detail.media.is_empty() {
        let mut cursor = 0.0f64;
        for m in detail.media.iter().filter(|m| m.kind == "video" || m.kind == "image") {
            let dur = if m.dur > 0.1 { m.dur } else { 5.0 };
            items.push(v1_item(&m.kind, &m.name, &m.path, cursor, dur, 0.0, dur));
            cursor += dur;
        }
    } else if let Some(src) = project.source_path.as_deref().filter(|_| project.duration_s > 0.1) {
        items.push(v1_item("video", &project.name, src, 0.0, project.duration_s, 0.0, project.duration_s));
    }

    let doc = json!({
        "tracks": default_tracks(),
        "items": items,
        "captionStyle": {
            "enabled": !transcripts.is_empty(),
            "templateId": "viral",
            "effect": "highlight",
            "fontName": "Arial Black",
            "fontSize": 76,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#FFE600",
            "uppercase": true,
            "wordsPerLine": 3,
            "y": 0.78
        }
    });

    Ok(TimelineDocPayload {
        project_id,
        scope,
        doc,
        transcripts: Value::Object(transcripts),
    })
}

#[tauri::command]
pub fn editor_save(app: AppHandle, project_id: String, scope: String, doc: Value) -> Result<(), String> {
    let tl_path = timeline_file_path(&app, &project_id, &scope)?;
    let body = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    write_atomic(&tl_path, &body)?;
    let conn = crate::db::open_db(&app)?;
    let _ = conn.execute(
        "UPDATE projects SET updated_at = datetime('now') WHERE id = ?1",
        rusqlite::params![project_id],
    );
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderReq {
    pub project_id: String,
    pub scope: String,
    pub orient: String,
    pub fps: i64,
    pub renderer: String,
    pub preview: bool,
    pub doc: Value,
    /// Palavras já no tempo da timeline.
    pub words: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOut {
    pub out_path: String,
    pub preview: bool,
    pub renderer: String,
}

fn render_key(project_id: &str, scope: &str) -> String {
    format!("render:{project_id}:{scope}")
}

#[tauri::command]
pub async fn editor_render(app: AppHandle, req: RenderReq) -> Result<RenderOut, String> {
    let key = render_key(&req.project_id, &req.scope);
    if active_pids().lock().map(|m| m.contains_key(&key)).unwrap_or(false) {
        return Err("Já existe uma exportação em andamento para este vídeo.".to_string());
    }
    editor_save(app.clone(), req.project_id.clone(), req.scope.clone(), req.doc.clone())?;

    let work = project_work_dir(&app, &req.project_id)?;
    let cfg = load_settings(&app);
    let scope = clean_scope(&req.scope);
    let cache_dir = PathBuf::from(&cfg.cache_dir)
        .join("render")
        .join(&req.project_id)
        .join(&scope);
    std::fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;

    let out_file = if req.preview {
        cache_dir.join("preview.mp4")
    } else {
        let exports = work.join("exports");
        std::fs::create_dir_all(&exports).map_err(|e| e.to_string())?;
        let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let short: String = scope.chars().take(8).collect();
        exports.join(format!("dash_{short}_{stamp}.mp4"))
    };

    let tracks = crate::track::load_timeline_tracks(&app, &req.doc);
    let motion_slots = crate::motion::resolve_timeline_motion_slots(&app, &req.project_id, &req.doc);
    let motion_dir = sidecar_dir(&app).join("motion");
    let motion_cache = PathBuf::from(&load_settings(&app).cache_dir).join("motion");
    let job_path = cache_dir.join(format!("job_{}.json", Uuid::new_v4()));
    let job_json = json!({
        "out": out_file.to_string_lossy(),
        "workDir": cache_dir.to_string_lossy(),
        "orient": req.orient,
        "fps": req.fps,
        "renderer": req.renderer,
        "preview": req.preview,
        "doc": req.doc,
        "words": req.words,
        "tracks": tracks,
        "motionSlots": motion_slots,
        "motionPacksDir": motion_dir.join("packs").to_string_lossy(),
        "motionFontsDir": motion_dir.join("fonts").to_string_lossy(),
        "motionCacheDir": motion_cache.to_string_lossy(),
        "templatesPath": sidecar_dir(&app).join("clip_templates.json").to_string_lossy(),
    });
    std::fs::write(&job_path, job_json.to_string())
        .map_err(|e| format!("Falha ao gravar job.json: {e}"))?;

    let app_clone = app.clone();
    let pid = req.project_id.clone();
    let req_scope = req.scope.clone();
    let preview = req.preview;
    let part = PathBuf::from(format!("{}.part.mp4", out_file.to_string_lossy()));

    let res = tauri::async_runtime::spawn_blocking(move || {
        let out = run_sidecar(
            &app_clone,
            &key,
            "engine.py",
            &[job_path.to_string_lossy().to_string()],
            &[],
            &mut |msg| {
                if msg.get("type").and_then(|v| v.as_str()) == Some("progress") {
                    let pct = msg.get("pct").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let note = msg.get("note").and_then(|v| v.as_str()).unwrap_or("");
                    let _ = app_clone.emit(
                        "dc://render-progress",
                        json!({ "projectId": pid, "scope": req_scope, "preview": preview, "pct": pct, "note": note }),
                    );
                }
            },
        );
        let _ = std::fs::remove_file(&job_path);
        let _ = std::fs::remove_file(&part);
        out
    })
    .await
    .map_err(|e| e.to_string())??;

    let out_path = out_file.to_string_lossy().to_string();
    let renderer = res
        .get("renderer")
        .and_then(|v| v.as_str())
        .unwrap_or("cpu")
        .to_string();

    if !req.preview {
        let conn = crate::db::open_db(&app)?;
        let _ = conn.execute(
            "UPDATE projects SET out_file = ?1, updated_at = datetime('now') WHERE id = ?2",
            rusqlite::params![out_path, req.project_id],
        );
        let _ = conn.execute(
            "UPDATE clips SET out_file = ?1 WHERE id = ?2",
            rusqlite::params![out_path, req.scope],
        );
    }

    Ok(RenderOut {
        out_path,
        preview: req.preview,
        renderer,
    })
}

#[tauri::command]
pub fn editor_render_cancel(project_id: String, scope: String) -> Result<(), String> {
    let pid = active_pids()
        .lock()
        .ok()
        .and_then(|m| m.get(&render_key(&project_id, &scope)).copied());
    if let Some(pid) = pid {
        kill_tree(pid);
    }
    Ok(())
}

/// Picos (0-100, 50 por segundo) de um trecho do arquivo de origem.
#[tauri::command]
pub async fn editor_waveform(app: AppHandle, path: String, start: f64, end: f64) -> Result<Vec<f64>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = [path, format!("{start:.3}"), format!("{end:.3}")];
        let v = run_sidecar(&app, &format!("waveform:{}", Uuid::new_v4()), "waveform.py", &args, &[], &mut |_| {})?;
        Ok(v.get("peaks")
            .and_then(|p| p.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_f64()).collect())
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}
