use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::AppHandle;
use uuid::Uuid;

use crate::core::{load_settings, run_sidecar};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub platform: String,
    pub handle: String,
    pub yt_connected: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostRow {
    pub id: String,
    pub project_id: Option<String>,
    pub project_name: String,
    pub clip_id: Option<String>,
    pub platform: String,
    pub account_id: Option<String>,
    pub account_handle: String,
    pub title: Option<String>,
    pub caption: Option<String>,
    pub scheduled_at: String,
    pub status: String,
    pub error: Option<String>,
    pub remote_url: Option<String>,
}

fn token_path(app: &AppHandle) -> PathBuf {
    PathBuf::from(&load_settings(app).cache_dir).join("yt_token.json")
}

#[tauri::command]
pub fn account_list(app: AppHandle) -> Result<Vec<Account>, String> {
    let conn = crate::db::open_db(&app)?;
    let mut stmt = conn
        .prepare("SELECT id, platform, handle, COALESCE(yt_connected, 0) FROM accounts ORDER BY created_at ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Account {
                id: r.get(0)?,
                platform: r.get(1)?,
                handle: r.get(2)?,
                yt_connected: r.get::<_, i64>(3)? != 0,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn account_add(app: AppHandle, platform: String, handle: String) -> Result<Account, String> {
    let h = handle.trim().trim_start_matches('@').to_string();
    if h.is_empty() {
        return Err("Informe o nome do canal / @usuário.".to_string());
    }
    let conn = crate::db::open_db(&app)?;
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO accounts(id, platform, handle, yt_connected) VALUES(?1, ?2, ?3, 0)",
        rusqlite::params![id, platform, h],
    )
    .map_err(|e| e.to_string())?;
    Ok(Account {
        id,
        platform,
        handle: h,
        yt_connected: false,
    })
}

#[tauri::command]
pub fn account_remove(app: AppHandle, id: String) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    conn.execute("DELETE FROM accounts WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn post_list(app: AppHandle) -> Result<Vec<PostRow>, String> {
    let conn = crate::db::open_db(&app)?;
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.project_id, COALESCE(pr.name, ''), p.clip_id, p.platform, p.account_id,
                    COALESCE(a.handle, ''), p.title, p.caption, p.scheduled_at, p.status, p.error, p.remote_url
             FROM posts p
             LEFT JOIN projects pr ON pr.id = p.project_id
             LEFT JOIN accounts a ON a.id = p.account_id
             ORDER BY p.scheduled_at DESC, p.created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PostRow {
                id: r.get(0)?,
                project_id: r.get(1)?,
                project_name: r.get(2)?,
                clip_id: r.get(3)?,
                platform: r.get(4)?,
                account_id: r.get(5)?,
                account_handle: r.get(6)?,
                title: r.get(7)?,
                caption: r.get(8)?,
                scheduled_at: r.get(9)?,
                status: r.get(10)?,
                error: r.get(11)?,
                remote_url: r.get(12)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    Ok(rows)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostReq {
    pub project_id: String,
    pub clip_id: Option<String>,
    pub platform: String,
    pub account_id: String,
    pub title: Option<String>,
    pub caption: String,
    pub scheduled_at: String,
}

#[tauri::command]
pub fn post_create(app: AppHandle, req: PostReq) -> Result<String, String> {
    if req.caption.trim().is_empty() {
        return Err("A legenda/título do post está vazio.".to_string());
    }
    if req.scheduled_at.trim().is_empty() {
        return Err("Informe a data e a hora do agendamento.".to_string());
    }
    let conn = crate::db::open_db(&app)?;
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO posts(id, project_id, clip_id, account_id, platform, title, caption, scheduled_at, status)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'scheduled')",
        rusqlite::params![id, req.project_id, req.clip_id, req.account_id, req.platform, req.title, req.caption, req.scheduled_at],
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub fn post_delete(app: AppHandle, id: String) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    conn.execute("DELETE FROM posts WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Conecta a conta do YouTube (OAuth no navegador). Usa DC_YT_ID e DC_YT_SECRET do ambiente.
#[tauri::command]
pub async fn yt_auth(app: AppHandle) -> Result<(), String> {
    let tok = token_path(&app);
    if let Some(parent) = tok.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tok_s = tok.to_string_lossy().to_string();
    let res = tauri::async_runtime::spawn_blocking(move || {
        run_sidecar(
            &app,
            &format!("yt:{}", Uuid::new_v4()),
            "youtube.py",
            &["auth".to_string(), tok_s],
            &[],
            &mut |_| {},
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        Ok(())
    } else {
        Err("O navegador não concluiu a autorização do YouTube.".to_string())
    }
}

fn run_post(app: &AppHandle, post_id: &str) -> Result<Value, String> {
    let conn = crate::db::open_db(app)?;
    let row: Option<(String, Option<String>, Option<String>, String, Option<String>)> = conn
        .query_row(
            "SELECT p.platform, p.clip_id, p.project_id, COALESCE(p.caption, ''), p.title FROM posts p WHERE p.id = ?1",
            rusqlite::params![post_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (platform, clip_id, project_id, caption, title) =
        row.ok_or_else(|| "Post não encontrado.".to_string())?;
    if platform != "youtube" {
        let msg = format!("Publicação automática para {platform} ainda não está ligada; use YouTube.");
        let _ = conn.execute(
            "UPDATE posts SET status = 'error', error = ?1, upload_state = 'error' WHERE id = ?2",
            rusqlite::params![msg, post_id],
        );
        return Err(msg);
    }
    let tok = token_path(app);
    if !tok.is_file() {
        let msg = "Conecte o canal do YouTube em Agenda (OAuth) antes de publicar.".to_string();
        let _ = conn.execute(
            "UPDATE posts SET status = 'error', error = ?1 WHERE id = ?2",
            rusqlite::params![msg, post_id],
        );
        return Err(msg);
    }
    // arquivo do corte ou do projeto
    let mut video: Option<String> = None;
    if let Some(cid) = clip_id.as_deref() {
        video = conn
            .query_row("SELECT out_file FROM clips WHERE id = ?1", rusqlite::params![cid], |r| r.get::<_, Option<String>>(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
    }
    if video.as_deref().map(|s| !std::path::Path::new(s).is_file()).unwrap_or(true) {
        video = project_id
            .as_deref()
            .and_then(|pid| {
                conn.query_row("SELECT out_file FROM projects WHERE id = ?1", rusqlite::params![pid], |r| r.get::<_, Option<String>>(0))
                    .optional()
                    .ok()
                    .flatten()
                    .flatten()
            });
    }
    let video = video
        .filter(|s| std::path::Path::new(s).is_file())
        .ok_or_else(|| "Exporte o vídeo (ou o corte) antes de publicar.".to_string())?;

    let _ = conn.execute("UPDATE posts SET status = 'uploading', error = NULL WHERE id = ?1", rusqlite::params![post_id]);
    let cfg = load_settings(app);
    let dir = PathBuf::from(&cfg.cache_dir).join("scheduler");
    let _ = std::fs::create_dir_all(&dir);
    let task = dir.join(format!("upload_{}.json", Uuid::new_v4()));
    let meta_title = title.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| caption.chars().take(80).collect());
    let task_body = json!({
        "video": video,
        "token_path": tok.to_string_lossy(),
        "meta": { "caption": meta_title, "hashtags": "", "privacy": "public" },
    });
    std::fs::write(&task, task_body.to_string()).map_err(|e| e.to_string())?;
    let app2 = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = run_sidecar(
            &app2,
            &format!("ytup:{}", Uuid::new_v4()),
            "youtube.py",
            &["upload".to_string(), task.to_string_lossy().to_string()],
            &[],
            &mut |_| {},
        );
        let _ = std::fs::remove_file(&task);
        r
    });
    let out = tauri::async_runtime::block_on(res).map_err(|e| e.to_string())?;
    match out {
        Ok(v) => {
            let vid = v.get("video_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let url = format!("https://youtu.be/{vid}");
            conn.execute(
                "UPDATE posts SET status = 'posted', remote_url = ?1, error = NULL WHERE id = ?2",
                rusqlite::params![url, post_id],
            )
            .map_err(|e| e.to_string())?;
            Ok(json!({ "videoId": vid, "url": url }))
        }
        Err(e) => {
            let _ = conn.execute(
                "UPDATE posts SET status = 'error', error = ?1 WHERE id = ?2",
                rusqlite::params![e, post_id],
            );
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn post_run(app: AppHandle, id: String) -> Result<Value, String> {
    run_post(&app, &id)
}

/// Dispara os posts agendados cujo horário já chegou.
pub async fn run_due(app: AppHandle) -> Result<usize, String> {
    let conn = crate::db::open_db(&app)?;
    let now = chrono::Local::now().format("%Y-%m-%dT%H:%M").to_string();
    let mut stmt = conn
        .prepare("SELECT id FROM posts WHERE status = 'scheduled' AND scheduled_at <= ?1 ORDER BY scheduled_at ASC")
        .map_err(|e| e.to_string())?;
    let ids: Vec<String> = stmt
        .query_map(rusqlite::params![now], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    drop(stmt);
    let mut done = 0usize;
    for id in ids {
        if run_post(&app, &id).is_ok() {
            done += 1;
        }
    }
    Ok(done)
}
