use base64::Engine as _;
use serde::Serialize;
use tauri::AppHandle;

use crate::core::project_work_dir;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOut {
    pub path: String,
    pub bytes: usize,
}

/// Salva uma gravação do editor (câmera/mic, webm) dentro da pasta do projeto.
#[tauri::command]
pub fn capture_save(
    app: AppHandle,
    project_id: String,
    name: String,
    mime: String,
    data_base64: String,
) -> Result<CaptureOut, String> {
    let clean: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let ext = if mime.contains("mp4") {
        "mp4"
    } else if mime.contains("ogg") {
        "ogg"
    } else {
        "webm"
    };
    let dir = project_work_dir(&app, &project_id)?.join("captures");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Falha ao criar pasta de capturas: {e}"))?;
    let base = if clean.trim().is_empty() {
        format!("captura_{}", chrono::Local::now().format("%Y%m%d_%H%M%S"))
    } else {
        clean
    };
    let st = project_work_dir(&app, &project_id)?.join("captures").join(format!("{base}.{ext}"));
    let raw = data_base64
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&data_base64)
        .trim();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("Dados da captura inválidos: {e}"))?;
    std::fs::write(&st, &bytes).map_err(|e| format!("Falha ao salvar captura: {e}"))?;
    Ok(CaptureOut {
        path: st.to_string_lossy().to_string(),
        bytes: bytes.len(),
    })
}
