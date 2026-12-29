use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use sysinfo::System;
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

static HAS_NVENC: OnceLock<bool> = OnceLock::new();
static ACTIVE_PIDS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();

pub fn active_pids() -> &'static Mutex<HashMap<String, u32>> {
    ACTIVE_PIDS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub plan: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherSession {
    pub token: String,
    pub user: LauncherUser,
    pub endpoint: String,
    pub mode: String,
    pub signed_in_at: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub storage_dir: String,
    pub cache_dir: String,
    pub llm_base_url: String,
    pub llm_api_key: String,
    pub llm_model: String,
    pub pexels_key: String,
    pub pixabay_key: String,
    pub unsplash_key: String,
    pub custom_repo_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub version: String,
    pub db_ready: bool,
    pub session: Option<LauncherSession>,
    pub launcher_exe: Option<String>,
    pub settings: AppSettings,
    pub nvenc_available: bool,
    pub total_ram_gb: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorCheck {
    pub id: String,
    pub name: String,
    pub status: String,
    pub detail: String,
}

pub fn shared_dash_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(|b| PathBuf::from(b).join("DashDynamics"))
}

pub fn read_launcher_session() -> Option<LauncherSession> {
    if let Some(env_path) = std::env::var_os("DASH_DYNAMICS_SESSION_FILE") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&p) {
                if let Ok(s) = serde_json::from_str::<LauncherSession>(&raw) {
                    return Some(s);
                }
            }
        }
    }
    let shared = shared_dash_dir()?.join("session.json");
    if !shared.is_file() {
        return None;
    }
    let raw = std::fs::read_to_string(&shared).ok()?;
    serde_json::from_str::<LauncherSession>(&raw).ok()
}

pub fn find_launcher_exe() -> Option<String> {
    let candidates = [
        r"D:\DashDynamics\Dash Dynamics\dash-dynamics-launcher.exe",
        r"D:\DashDynamics\Dash Dynamics\src-tauri\target\release\dash-dynamics-launcher.exe",
        r"D:\DashDynamics\Dash Dynamics\src-tauri\target\debug\dash-dynamics-launcher.exe",
    ];
    for c in candidates {
        let p = Path::new(c);
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

pub fn default_storage_dir(app: &AppHandle) -> PathBuf {
    if Path::new(r"D:\DashDynamics").is_dir() {
        return PathBuf::from(r"D:\DashDynamics").join("Workspace");
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("projects")
}

pub fn default_cache_dir(app: &AppHandle) -> PathBuf {
    // Render e miniaturas ocupam bastante: ficam junto do Workspace, não no C:.
    if Path::new(r"D:\DashDynamics").is_dir() {
        return PathBuf::from(r"D:\DashDynamics").join("Workspace").join("cache");
    }
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("dash_clipper_cache")
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    let mut cfg = AppSettings {
        storage_dir: default_storage_dir(app).to_string_lossy().to_string(),
        cache_dir: default_cache_dir(app).to_string_lossy().to_string(),
        llm_model: "gpt-4o-mini".to_string(),
        ..Default::default()
    };
    if let Ok(conn) = crate::db::open_db(app) {
        if let Ok(Some(raw)) = conn
            .query_row(
                "SELECT value FROM app_kv WHERE key = 'settings'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
        {
            if let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) {
                if !parsed.storage_dir.trim().is_empty() {
                    cfg.storage_dir = parsed.storage_dir;
                }
                if !parsed.cache_dir.trim().is_empty() {
                    cfg.cache_dir = parsed.cache_dir;
                }
                cfg.llm_base_url = parsed.llm_base_url;
                cfg.llm_api_key = parsed.llm_api_key;
                if !parsed.llm_model.trim().is_empty() {
                    cfg.llm_model = parsed.llm_model;
                }
                cfg.pexels_key = parsed.pexels_key;
                cfg.pixabay_key = parsed.pixabay_key;
                cfg.unsplash_key = parsed.unsplash_key;
                cfg.custom_repo_url = parsed.custom_repo_url;
            }
        }
    }
    // A pasta de cache pode ser definida pela variável DASH_DYNAMICS_CACHE_DIR
    // (definida pelo Launcher ao iniciar o app a partir de uma instalação).
    if let Ok(v) = std::env::var("DASH_DYNAMICS_CACHE_DIR") {
        if !v.trim().is_empty() {
            cfg.cache_dir = v.trim().to_string();
        }
    }
    cfg
}

pub fn project_work_dir(app: &AppHandle, project_id: &str) -> Result<PathBuf, String> {
    let cfg = load_settings(app);
    let dir = PathBuf::from(&cfg.storage_dir).join("projects").join(project_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Falha ao criar pasta do projeto: {e}"))?;
    Ok(dir)
}

pub fn sidecar_dir(app: &AppHandle) -> PathBuf {
    if let Ok(res) = app.path().resource_dir() {
        let cand = res.join("sidecar");
        if cand.join("probe.py").is_file() {
            return cand;
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("sidecar");
    if dev.is_dir() {
        return dev;
    }
    PathBuf::from("sidecar")
}

pub fn python_bin() -> String {
    std::env::var("DASH_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "python".to_string())
}

pub fn augmented_path() -> Option<String> {
    std::env::var("PATH").ok()
}

/// Modelos do Whisper: respeita HF_HOME e reaproveita os já baixados em D:\hf-cache.
pub fn hf_home() -> Option<PathBuf> {
    if let Some(v) = std::env::var_os("HF_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(v));
    }
    Some(PathBuf::from(r"D:\hf-cache")).filter(|p| p.is_dir())
}

pub fn cuda_dlls_dir(app: &AppHandle) -> Option<String> {
    let mut candidates = Vec::new();
    if let Some(hf) = hf_home() {
        candidates.push(hf.join("cuda"));
    }
    if let Ok(ad) = app.path().app_data_dir() {
        candidates.push(ad.join("cuda"));
    }
    if let Some(shared) = shared_dash_dir() {
        candidates.push(shared.join("cuda"));
    }
    for c in candidates {
        if c.is_dir() {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/F", "/T", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
}

pub fn run_sidecar(
    app: &AppHandle,
    run_id: &str,
    script: &str,
    args: &[String],
    envs: &[(&str, &str)],
    on_msg: &mut dyn FnMut(&Value),
) -> Result<Value, String> {
    let dir = sidecar_dir(app);
    let script_path = dir.join(script);
    if !script_path.is_file() {
        return Err(format!("Script {script} não encontrado em {}", dir.display()));
    }

    let cfg = load_settings(app);
    let prof_path = PathBuf::from(&cfg.cache_dir).join("asr_profile.json");
    let _ = std::fs::create_dir_all(&cfg.cache_dir);

    let mut cmd = Command::new(python_bin());
    cmd.arg(&script_path)
        .args(args)
        .current_dir(&dir)
        .env("PYTHONIOENCODING", "utf-8")
        .env("DC_ASR_PROFILE", &prof_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(hf) = hf_home() {
        cmd.env("HF_HOME", hf);
    }
    if let Some(cuda) = cuda_dlls_dir(app) {
        cmd.env("CLIPPER_CUDA_DLLS", cuda);
    }
    if let Some(path) = augmented_path() {
        cmd.env("PATH", path);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Falha ao executar Python ({script}): {e}"))?;
    let pid = child.id();
    if let Ok(mut map) = active_pids().lock() {
        map.insert(run_id.to_string(), pid);
    }

    let stderr_buf = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let stderr_thread = child.stderr.take().map(|err| {
        let buf = stderr_buf.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(err).lines().flatten() {
                if let Ok(mut lines) = buf.lock() {
                    if lines.len() >= 20 {
                        lines.pop_front();
                    }
                    lines.push_back(line);
                }
            }
        })
    });

    let mut result: Option<Value> = None;
    let mut err_msg: Option<String> = None;
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().flatten() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                on_msg(&val);
                match val.get("type").and_then(|v| v.as_str()) {
                    Some("result") => result = Some(val),
                    Some("error") => {
                        err_msg = val
                            .get("msg")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                    }
                    _ => {}
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Falha ao aguardar {script}: {e}"))?;
    if let Some(t) = stderr_thread {
        let _ = t.join();
    }
    if let Ok(mut map) = active_pids().lock() {
        map.remove(run_id);
    }

    if let Some(em) = err_msg {
        return Err(em);
    }
    if !status.success() {
        let tail = stderr_buf
            .lock()
            .map(|q| q.iter().cloned().collect::<Vec<_>>().join(" | "))
            .unwrap_or_default();
        return Err(if tail.is_empty() {
            format!("{script} terminou com erro ({status})")
        } else {
            tail
        });
    }
    result.ok_or_else(|| format!("{script} terminou sem retornar resultado."))
}

pub fn probe_media_meta(path: &Path) -> (f64, i64, i64, f64, bool) {
    let mut cmd = Command::new("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height,r_frame_rate:format=duration",
        "-of",
        "json",
    ])
    .arg(path)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let Ok(out) = cmd.output() else {
        return (0.0, 0, 0, 30.0, false);
    };
    let parsed: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    let dur = parsed
        .pointer("/format/duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let mut w = 0i64;
    let mut h = 0i64;
    let mut fps = 30.0f64;
    let mut has_audio = false;
    if let Some(arr) = parsed.get("streams").and_then(|v| v.as_array()) {
        for s in arr {
            match s.get("codec_type").and_then(|v| v.as_str()) {
                Some("video") if w == 0 => {
                    w = s.get("width").and_then(|v| v.as_i64()).unwrap_or(0);
                    h = s.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
                    if let Some(rate) = s.get("r_frame_rate").and_then(|v| v.as_str()) {
                        let parts: Vec<&str> = rate.split('/').collect();
                        if parts.len() == 2 {
                            let a = parts[0].parse::<f64>().unwrap_or(30.0);
                            let b = parts[1].parse::<f64>().unwrap_or(1.0);
                            if b > 0.0 && a > 0.0 {
                                fps = (a / b).clamp(1.0, 120.0);
                            }
                        }
                    }
                }
                Some("audio") => has_audio = true,
                _ => {}
            }
        }
    }
    (dur, w, h, fps, has_audio)
}

pub fn generate_thumb(src: &Path, dest_jpg: &Path, at_s: f64) -> bool {
    if let Some(parent) = dest_jpg.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &format!("{:.2}", at_s.max(0.0)),
        "-i",
    ])
    .arg(src)
    .args(["-vframes", "1", "-vf", "scale=320:-2", "-q:v", "4"])
    .arg(dest_jpg)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.status().map(|s| s.success()).unwrap_or(false) && dest_jpg.is_file()
}

pub fn nvenc_available() -> bool {
    *HAS_NVENC.get_or_init(|| {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-hide_banner", "-encoders"]);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains("h264_nvenc"))
            .unwrap_or(false)
    })
}

fn run_check_cmd(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let alt = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Some(if txt.is_empty() { alt } else { txt })
}

#[tauri::command]
pub fn app_bootstrap(app: AppHandle) -> Result<BootstrapInfo, String> {
    crate::db::init_tables(&app)?;
    let settings = load_settings(&app);
    let _ = std::fs::create_dir_all(&settings.storage_dir);
    let _ = std::fs::create_dir_all(&settings.cache_dir);

    let mut sys = System::new();
    sys.refresh_memory();
    let total_ram_gb = (sys.total_memory() as f64) / (1024.0 * 1024.0 * 1024.0);

    Ok(BootstrapInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        db_ready: true,
        session: read_launcher_session(),
        launcher_exe: find_launcher_exe(),
        settings,
        nvenc_available: nvenc_available(),
        total_ram_gb: (total_ram_gb * 10.0).round() / 10.0,
    })
}

#[tauri::command]
pub fn settings_save(app: AppHandle, settings: AppSettings) -> Result<AppSettings, String> {
    let _ = std::fs::create_dir_all(&settings.storage_dir);
    let _ = std::fs::create_dir_all(&settings.cache_dir);
    let conn = crate::db::open_db(&app)?;
    let body = serde_json::to_string(&settings)
        .map_err(|e| format!("Falha ao serializar configurações: {e}"))?;
    conn.execute(
        "INSERT INTO app_kv(key, value) VALUES('settings', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![body],
    )
    .map_err(|e| format!("Falha ao salvar configurações: {e}"))?;
    Ok(settings)
}

#[tauri::command]
pub async fn system_doctor() -> Result<Vec<DoctorCheck>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut checks = Vec::new();

        let ff = run_check_cmd("ffmpeg", &["-version"]);
        checks.push(DoctorCheck {
            id: "ffmpeg".to_string(),
            name: "FFmpeg".to_string(),
            status: if ff.is_some() { "ok" } else { "err" }.to_string(),
            detail: ff
                .and_then(|s| s.lines().next().map(ToString::to_string))
                .unwrap_or_else(|| "ffmpeg não encontrado no PATH.".to_string()),
        });

        let nv = nvenc_available();
        checks.push(DoctorCheck {
            id: "nvenc".to_string(),
            name: "Aceleração GPU (NVENC)".to_string(),
            status: if nv { "ok" } else { "warn" }.to_string(),
            detail: if nv {
                "h264_nvenc disponível para prévia e exportação aceleradas.".to_string()
            } else {
                "NVENC indisponível — o render usará libx264 (CPU).".to_string()
            },
        });

        let py = run_check_cmd("python", &["--version"]);
        checks.push(DoctorCheck {
            id: "python".to_string(),
            name: "Python (Sidecar)".to_string(),
            status: if py.is_some() { "ok" } else { "err" }.to_string(),
            detail: py.unwrap_or_else(|| "Python não encontrado no PATH.".to_string()),
        });

        let py_mods = run_check_cmd(
            "python",
            &[
                "-c",
                "import PIL, cv2, numpy; print(f'Pillow {PIL.__version__} · OpenCV {cv2.__version__}')",
            ],
        );
        checks.push(DoctorCheck {
            id: "vision".to_string(),
            name: "Motor Motion & Tracking (Pillow + OpenCV)".to_string(),
            status: if py_mods.is_some() { "ok" } else { "warn" }.to_string(),
            detail: py_mods.unwrap_or_else(|| {
                "Pillow ou OpenCV contrib ausentes no ambiente Python.".to_string()
            }),
        });

        // Os scripts usam o módulo Python, não o executável do PATH.
        let yt = run_check_cmd("python", &["-m", "yt_dlp", "--version"]);
        checks.push(DoctorCheck {
            id: "ytdlp".to_string(),
            name: "yt-dlp (Downloads)".to_string(),
            status: if yt.is_some() { "ok" } else { "warn" }.to_string(),
            detail: yt
                .map(|v| format!("yt-dlp {v}"))
                .unwrap_or_else(|| "Módulo yt-dlp não instalado no Python.".to_string()),
        });

        Ok(checks)
    })
    .await
    .map_err(|e| format!("Falha ao executar diagnóstico: {e}"))?
}

#[tauri::command]
pub fn open_launcher() -> Result<(), String> {
    let exe = find_launcher_exe()
        .ok_or_else(|| "Executável do Dash Dynamics Launcher não encontrado.".to_string())?;
    let p = Path::new(&exe);
    let mut cmd = Command::new(p);
    if let Some(parent) = p.parent() {
        cmd.current_dir(parent);
    }
    cmd.spawn()
        .map_err(|e| format!("Falha ao abrir Dash Dynamics Launcher: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    let target = if p.is_file() {
        p.parent().map(|x| x.to_path_buf()).unwrap_or(p)
    } else {
        p
    };
    if !target.exists() {
        std::fs::create_dir_all(&target).map_err(|e| format!("Falha ao criar pasta: {e}"))?;
    }
    #[cfg(windows)]
    {
        Command::new("explorer")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Falha ao abrir Explorer: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn clear_cache(app: AppHandle) -> Result<Value, String> {
    let cfg = load_settings(&app);
    let cdir = PathBuf::from(&cfg.cache_dir);
    let mut removed_files = 0u64;
    if cdir.is_dir() {
        // As miniaturas da biblioteca não são recriadas sozinhas: ficam.
        let walk = walkdir::WalkDir::new(&cdir)
            .min_depth(1)
            .into_iter()
            .filter_entry(|e| e.file_name() != "libthumbs");
        for ent in walk.flatten() {
            if ent.file_type().is_file() && std::fs::remove_file(ent.path()).is_ok() {
                removed_files += 1;
            }
        }
    }
    Ok(json!({ "removedFiles": removed_files }))
}
