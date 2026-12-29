use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;
use uuid::Uuid;

use crate::core::{load_settings, project_work_dir, run_sidecar};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerSource {
    pub path: String,
    pub insert_id: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerOut {
    pub out_path: String,
}

/// Renderiza a prévia do mixer (WAV) com o DSP do mixgraph.py (ffmpeg): EQ, inserts e máster.
#[tauri::command]
pub async fn mixer_preview(
    app: AppHandle,
    project_id: String,
    dur: f64,
    target_lufs: f64,
    inserts: Vec<Value>,
    sources: Vec<MixerSource>,
) -> Result<MixerOut, String> {
    if sources.is_empty() {
        return Err("Nenhum áudio na timeline para o mixer.".to_string());
    }
    let cfg = load_settings(&app);
    let work = project_work_dir(&app, &project_id)?;
    let dir = std::path::PathBuf::from(&cfg.cache_dir).join("mixer").join(&project_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out = dir.join(format!("mix_{}.wav", Uuid::new_v4()));
    let out_s = out.to_string_lossy().to_string();
    let job = dir.join(format!("job_{}.json", Uuid::new_v4()));
    let dur = dur.clamp(0.5, 120.0);
    let dur_want = dur;
    let srcs: Vec<Value> = sources
        .iter()
        .map(|s| json!({ "path": s.path, "insertId": s.insert_id }))
        .collect();
    let body = json!({
        "mode": "preview",
        "out": out_s,
        "dur": dur,
        "workDir": work.to_string_lossy(),
        "mixer": { "inserts": inserts, "targetLufs": target_lufs },
        "sources": srcs,
    });
    std::fs::write(&job, body.to_string()).map_err(|e| e.to_string())?;
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = run_sidecar(
            &app,
            &format!("mixer:{}", Uuid::new_v4()),
            "mixgraph.py",
            &[job.to_string_lossy().to_string()],
            &[],
            &mut |_| {},
        );
        let _ = std::fs::remove_file(&job);
        r
    })
    .await
    .map_err(|e| e.to_string())??;
    let out_path = res
        .get("out")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or(out_s);
    let _ = dur_want;
    Ok(MixerOut { out_path })
}
