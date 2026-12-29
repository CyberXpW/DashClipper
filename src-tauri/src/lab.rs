use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;
use uuid::Uuid;

use crate::core::{load_settings, project_work_dir, run_sidecar};

/// Amostra trechos do projeto para rotular (usa o lab.py e os sinais já analisados).
#[tauri::command]
pub async fn lab_sample(
    app: AppHandle,
    project_id: String,
    n: Option<i64>,
    mn: Option<f64>,
    mx: Option<f64>,
) -> Result<Value, String> {
    let work = project_work_dir(&app, &project_id)?;
    if !work.join("sig1.npz").is_file() {
        return Err("Este projeto não tem sinais analisados (sig1.npz) para o Lab.".to_string());
    }
    let cfg = load_settings(&app);
    let dir = std::path::PathBuf::from(&cfg.cache_dir).join("lab");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let task = dir.join(format!("sample_{}.json", Uuid::new_v4()));
    let body = json!({
        "task": "sample",
        "work": work.to_string_lossy(),
        "n": n.unwrap_or(45),
        "mn": mn.unwrap_or(8.0),
        "mx": mx.unwrap_or(20.0),
    });
    std::fs::write(&task, body.to_string()).map_err(|e| e.to_string())?;
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = run_sidecar(
            &app,
            &format!("lab:{}", Uuid::new_v4()),
            "lab.py",
            &[task.to_string_lossy().to_string()],
            &[],
            &mut |_| {},
        );
        let _ = std::fs::remove_file(&task);
        r
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(res.get("items").cloned().unwrap_or(Value::Array(vec![])))
}

#[tauri::command]
pub fn lab_labels_list(app: AppHandle, project_id: String) -> Result<Vec<Value>, String> {
    let conn = crate::db::open_db(&app)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, start_s, end_s, cat, quality, hook FROM lab_labels WHERE project_id = ?1 ORDER BY start_s ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![project_id], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "startS": r.get::<_, f64>(1)?,
                "endS": r.get::<_, f64>(2)?,
                "cat": r.get::<_, String>(3)?,
                "quality": r.get::<_, i64>(4)?,
                "hook": r.get::<_, i64>(5)?,
            }))
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    Ok(rows)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabLabelReq {
    pub project_id: String,
    pub start_s: f64,
    pub end_s: f64,
    pub cat: String,
    pub quality: i64,
    pub hook: i64,
}

/// Grava (ou atualiza) o rótulo humano de um trecho.
#[tauri::command]
pub fn lab_label_save(app: AppHandle, req: LabLabelReq) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM lab_labels WHERE project_id = ?1 AND abs(start_s - ?2) < 0.05 AND abs(end_s - ?3) < 0.05 LIMIT 1",
            rusqlite::params![req.project_id, req.start_s, req.end_s],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let q = req.quality.clamp(1, 5);
    let h = req.hook.clamp(0, 10);
    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE lab_labels SET cat = ?1, quality = ?2, hook = ?3 WHERE id = ?4",
                rusqlite::params![req.cat, q, h, id],
            )
            .map_err(|e| e.to_string())?;
        }
        None => {
            conn.execute(
                "INSERT INTO lab_labels(id, project_id, start_s, end_s, cat, quality, hook) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![Uuid::new_v4().to_string(), req.project_id, req.start_s, req.end_s, req.cat, q, h],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lab_label_delete(app: AppHandle, id: String) -> Result<(), String> {
    let conn = crate::db::open_db(&app)?;
    conn.execute("DELETE FROM lab_labels WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn auc(pos: &[f64], neg: &[f64]) -> Option<f64> {
    if pos.is_empty() || neg.is_empty() {
        return None;
    }
    let mut wins = 0.0;
    for p in pos {
        for n in neg {
            if p > n {
                wins += 1.0;
            } else if (p - n).abs() < 1e-9 {
                wins += 0.5;
            }
        }
    }
    Some(wins / (pos.len() as f64 * neg.len() as f64))
}

/// Relatório simples: quantos rótulos, AUC da nota do corte (qualidade 3 vs 1) e distribuição de categorias.
#[tauri::command]
pub fn lab_report(app: AppHandle, project_id: String) -> Result<Value, String> {
    let conn = crate::db::open_db(&app)?;
    let mut lstmt = conn
        .prepare("SELECT start_s, end_s, cat, quality, hook FROM lab_labels WHERE project_id = ?1")
        .map_err(|e| e.to_string())?;
    let labels: Vec<(f64, f64, String, i64, i64)> = lstmt
        .query_map(rusqlite::params![project_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let mut cstmt = conn
        .prepare("SELECT start_s, end_s, COALESCE(score, 0) FROM clips WHERE project_id = ?1")
        .map_err(|e| e.to_string())?;
    let clips: Vec<(f64, f64, f64)> = cstmt
        .query_map(rusqlite::params![project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();

    let mut dist: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    let mut pos: Vec<f64> = Vec::new();
    let mut neg: Vec<f64> = Vec::new();
    for (st, en, cat, q, _h) in &labels {
        *dist.entry(cat.clone()).or_insert(0) += 1;
        let best = clips
            .iter()
            .filter_map(|(cs, ce, sc)| {
                let ov = (en.min(*ce) - st.max(*cs)).max(0.0);
                if ov > 0.0 { Some((ov, *sc)) } else { None }
            })
            .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        if let Some((_, sc)) = best {
            if *q >= 3 {
                pos.push(sc);
            } else if *q <= 1 {
                neg.push(sc);
            }
        }
    }
    let hook_avg = if labels.is_empty() {
        0.0
    } else {
        labels.iter().map(|x| x.4 as f64).sum::<f64>() / labels.len() as f64
    };
    Ok(json!({
        "n": labels.len(),
        "aucQuality": auc(&pos, &neg),
        "hookAvg": (hook_avg * 10.0).round() / 10.0,
        "dist": dist,
        "message": if labels.len() < 10 { "Poucos rótulos: o relatório ainda é fraco." } else { "" },
    }))
}
