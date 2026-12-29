use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::AppHandle;

use crate::core::{load_settings, AppSettings};

fn base_url(cfg: &AppSettings) -> String {
    let raw = cfg.llm_base_url.trim().trim_end_matches('/').to_string();
    if raw.is_empty() {
        "https://api.openai.com/v1".to_string()
    } else {
        raw
    }
}

fn model_name(cfg: &AppSettings) -> String {
    let m = cfg.llm_model.trim();
    if m.is_empty() {
        "gpt-4o-mini".to_string()
    } else {
        m.to_string()
    }
}

fn friendly_err(status: u16, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let msg = v
        .pointer("/error/message")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let code = v
        .pointer("/error/code")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let low = msg.to_lowercase();
    if status == 401 {
        return "Chave de API inválida ou revogada (401).".to_string();
    }
    if status == 429 && (code == "insufficient_quota" || low.contains("credit") || low.contains("quota")) {
        return format!(
            "Chave aceita, mas a conta está sem créditos na API ({status}). Adicione saldo em platform.openai.com/settings/organization/billing."
        );
    }
    if status == 429 {
        return format!("Limite de requisições atingido (429): {msg}");
    }
    if status == 404 {
        return format!("Modelo ou URL não encontrado (404): {msg}");
    }
    if !msg.is_empty() {
        return format!("Erro da API ({status}): {msg}");
    }
    format!(
        "Erro da API ({status}): {}",
        body.chars().take(200).collect::<String>()
    )
}

/// Chamada compatível com OpenAI (`/chat/completions`). Devolve (resposta, modelo usado).
async fn chat(
    cfg: &AppSettings,
    system: Option<&str>,
    user: &str,
    max_tokens: u32,
) -> Result<(String, String), String> {
    let key = cfg.llm_api_key.trim();
    if key.is_empty() {
        return Err("Chave de API de IA não configurada em Configurações.".to_string());
    }
    let model = model_name(cfg);
    let url = format!("{}/chat/completions", base_url(cfg));
    let mut messages = Vec::new();
    if let Some(s) = system {
        messages.push(json!({ "role": "system", "content": s }));
    }
    messages.push(json!({ "role": "user", "content": user }));
    let body = json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.4
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Falha ao preparar cliente HTTP: {e}"))?;
    let resp = client
        .post(&url)
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Sem conexão com a API de IA ({url}): {e}"))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !(200..300).contains(&status) {
        return Err(friendly_err(status, &text));
    }
    let v: Value =
        serde_json::from_str(&text).map_err(|e| format!("Resposta inválida da API: {e}"))?;
    let reply = v
        .pointer("/choices/0/message/content")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let served = v
        .get("model")
        .and_then(|x| x.as_str())
        .unwrap_or(&model)
        .to_string();
    Ok((reply, served))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTestOut {
    pub ok: bool,
    pub model: String,
    pub reply: String,
    pub ms: u64,
    pub base_url: String,
}

/// Testa a chave/modelo do formulário de Configurações sem gravar nada.
#[tauri::command]
pub async fn llm_test(cfg: AppSettings) -> Result<LlmTestOut, String> {
    let t0 = Instant::now();
    let (reply, model) = chat(&cfg, None, "Responda apenas: OK", 8).await?;
    Ok(LlmTestOut {
        ok: true,
        model,
        reply,
        ms: t0.elapsed().as_millis() as u64,
        base_url: base_url(&cfg),
    })
}

fn parse_title(reply: &str) -> Result<String, String> {
    let trim = reply
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let mut out = String::new();
    if let Ok(v) = serde_json::from_str::<Value>(trim) {
        if let Some(t) = v.get("title").and_then(|x| x.as_str()) {
            out = t.trim().to_string();
        }
    }
    if out.is_empty() {
        if let (Some(a), Some(b)) = (trim.find('{'), trim.rfind('}')) {
            if b > a {
                if let Ok(v) = serde_json::from_str::<Value>(&trim[a..=b]) {
                    if let Some(t) = v.get("title").and_then(|x| x.as_str()) {
                        out = t.trim().to_string();
                    }
                }
            }
        }
    }
    if out.is_empty() {
        out = trim
            .lines()
            .map(|l| l.trim().trim_matches('"'))
            .find(|l| !l.is_empty())
            .unwrap_or("")
            .to_string();
    }
    let out: String = out.chars().take(90).collect();
    if out.is_empty() {
        return Err("A IA não devolveu um título.".to_string());
    }
    Ok(out)
}

fn parse_json_obj(reply: &str) -> Option<Value> {
    let trim = reply
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    if let Ok(v) = serde_json::from_str::<Value>(trim) {
        return Some(v);
    }
    let a = trim.find('{')?;
    let b = trim.rfind('}')?;
    if b > a {
        return serde_json::from_str::<Value>(&trim[a..=b]).ok();
    }
    None
}

/// Nota de IA (0-100) e título para cada corte do projeto. Usa o texto transcrito do corte.
#[tauri::command]
pub async fn clips_ai_score(app: AppHandle, project_id: String) -> Result<Vec<Value>, String> {
    let cfg = load_settings(&app);
    let clips: Vec<(String, Option<String>, f64)> = {
        let conn = crate::db::open_db(&app)?;
        let mut stmt = conn
            .prepare("SELECT id, hook_text, COALESCE(score, 0) FROM clips WHERE project_id = ?1 ORDER BY score DESC, start_s ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        rows
    };
    if clips.is_empty() {
        return Err("Este projeto não tem cortes para avaliar.".to_string());
    }
    let system = "Você avalia trechos de vídeo para Reels/TikTok/Shorts. Responda SOMENTE JSON: \
{\"hook\":0-10,\"clarity\":0-10,\"emotion\":0-10,\"pacing\":0-10,\"standalone\":0-10,\"title\":\"até 8 palavras\"}. \
Hook = os primeiros 3 segundos prendem? Standalone = faz sentido sozinho? Seja crítico: a média esperada é 5. \
Escreva title no mesmo idioma do trecho.";
    let mut out = Vec::new();
    let mut pending: Vec<(f64, String, String)> = Vec::new();
    for (id, hook, base_score) in clips {
        let text = hook.unwrap_or_default().trim().to_string();
        if text.is_empty() {
            continue;
        }
        let user = format!(
            "Duração: {:.0}s\nTexto do trecho:\n{}",
            text.split_whitespace().count() as f64 * 0.45,
            text.chars().take(1500).collect::<String>()
        );
        let (reply, _) = chat(&cfg, Some(system), &user, 220).await?;
        let Some(v) = parse_json_obj(&reply) else {
            return Err(format!("A IA respondeu algo inválido: {}", reply.chars().take(120).collect::<String>()));
        };
        let g = |k: &str| v.get(k).and_then(|x| x.as_f64()).unwrap_or(5.0).clamp(0.0, 10.0);
        let ai = 10.0
            * (0.30 * g("hook")
                + 0.20 * g("emotion")
                + 0.20 * g("standalone")
                + 0.15 * g("clarity")
                + 0.15 * g("pacing"));
        let pred = 0.6 * ai + 0.4 * base_score;
        let ai_score = (pred * 10.0).round() / 10.0;
        let title = v
            .get("title")
            .and_then(|x| x.as_str())
            .map(|s| s.trim().chars().take(90).collect::<String>())
            .unwrap_or_default();
        pending.push((ai_score, title.clone(), id.clone()));
        out.push(json!({
            "id": id,
            "aiScore": ai_score,
            "title": title,
            "hook": g("hook"),
            "clarity": g("clarity"),
            "emotion": g("emotion"),
            "pacing": g("pacing"),
            "standalone": g("standalone"),
        }));
    }
    if out.is_empty() {
        return Err("Nenhum corte tem texto transcrito para a IA avaliar.".to_string());
    }
    let conn = crate::db::open_db(&app)?;
    for (ai_score, title, id) in pending {
        conn.execute(
            "UPDATE clips SET ai_score = ?1, ai_title = COALESCE(NULLIF(?2, ''), ai_title) WHERE id = ?3",
            rusqlite::params![ai_score, title, id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// Legenda + hashtags de IA para um post, a partir do texto do corte.
#[tauri::command]
pub async fn post_ai_caption(
    app: AppHandle,
    clip_id: String,
    platform: String,
) -> Result<Value, String> {
    let cfg = load_settings(&app);
    let conn = crate::db::open_db(&app)?;
    let hook: Option<String> = conn
        .query_row(
            "SELECT hook_text FROM clips WHERE id = ?1",
            rusqlite::params![clip_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    drop(conn);
    let text = hook.unwrap_or_default().trim().to_string();
    if text.is_empty() {
        return Err("Este corte não tem texto transcrito para a IA usar.".to_string());
    }
    let (lim, tags, note) = match platform.as_str() {
        "tiktok" => (150usize, 4usize, "legenda curta com gancho na 1ª frase"),
        "youtube" => (100, 3, "TÍTULO chamativo (não descrição); inclua a hashtag shorts"),
        "x" => (200, 2, "uma frase forte; caption + hashtags somam no máximo 280 caracteres"),
        "facebook" => (250, 3, "tom conversacional, pode terminar com pergunta"),
        "kick" => (120, 3, "tom de comunidade de live, direto"),
        _ => (300, 5, "legenda com gancho e uma frase de contexto"),
    };
    let system = "Você escreve legendas para vídeos curtos. Responda SOMENTE JSON: \
{\"caption\":\"texto sem hashtags\",\"hashtags\":[\"sem\",\"o\",\"simbolo\"]}. \
Escreva no mesmo idioma do trecho. Não invente fatos. No máximo 1 emoji. Sem clickbait falso.";
    let user = format!(
        "Plataforma: {platform}. {note}.\nLimite da legenda: {lim} caracteres. Hashtags: {tags} no máximo.\nTexto do trecho:\n{}",
        text.chars().take(1200).collect::<String>()
    );
    let (reply, _) = chat(&cfg, Some(system), &user, 260).await?;
    let Some(v) = parse_json_obj(&reply) else {
        return Err("A IA não devolveu a legenda em JSON.".to_string());
    };
    let cap = v.get("caption").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let mut cap: String = cap.chars().take(lim).collect();
    if cap.is_empty() {
        return Err("A IA não devolveu a legenda.".to_string());
    }
    let mut out_tags: Vec<String> = Vec::new();
    for t in v.get("hashtags").and_then(|x| x.as_array()).into_iter().flatten() {
        let s = t
            .as_str()
            .unwrap_or("")
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_')
            .collect::<String>();
        if !s.is_empty() && !out_tags.iter().any(|x| x.eq_ignore_ascii_case(&s)) {
            out_tags.push(s);
        }
    }
    out_tags.truncate(tags);
    if platform == "youtube" && !out_tags.iter().any(|t| t.eq_ignore_ascii_case("shorts")) {
        if out_tags.len() >= tags {
            out_tags.pop();
        }
        out_tags.push("shorts".to_string());
    }
    if platform == "x" {
        while !out_tags.is_empty() && cap.len() + 1 + out_tags.iter().map(|t| t.len() + 2).sum::<usize>() > 280 {
            out_tags.pop();
        }
    }
    let tagline = out_tags.iter().map(|t| format!("#{t}")).collect::<Vec<_>>().join(" ");
    Ok(json!({ "caption": cap, "hashtags": tagline }))
}

/// Gera um título curto com IA a partir do texto transcrito do corte.
#[tauri::command]
pub async fn clip_ai_title(app: AppHandle, clip_id: String) -> Result<String, String> {
    let cfg = load_settings(&app);
    let conn = crate::db::open_db(&app)?;
    let hook: Option<String> = conn
        .query_row(
            "SELECT hook_text FROM clips WHERE id = ?1",
            rusqlite::params![clip_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    drop(conn);
    let text = hook.unwrap_or_default().trim().to_string();
    if text.is_empty() {
        return Err("Este corte não tem texto transcrito para a IA usar.".to_string());
    }
    let system = "Você cria títulos curtos para cortes de vídeo viral em português do Brasil. \
Responda SOMENTE JSON: {\"title\":\"até 8 palavras, com gancho\"}. Sem hashtags.";
    let user = format!(
        "Texto do corte:\n{}",
        text.chars().take(1500).collect::<String>()
    );
    let (reply, _) = chat(&cfg, Some(system), &user, 120).await?;
    let title = parse_title(&reply)?;
    let conn = crate::db::open_db(&app)?;
    conn.execute(
        "UPDATE clips SET ai_title = ?1 WHERE id = ?2",
        rusqlite::params![title, clip_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(title)
}
