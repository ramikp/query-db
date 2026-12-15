//! The AI panel's calls: POST {url}/chat/completions, the OpenAI-compatible API that Ollama, LM Studio, OpenAI and
//! others speak. The API key lives in the OS password store under "ai:<url>", so it only goes to the address it was saved for.
use crate::conn::{password, set_password};
use crate::R;
use serde_json::{json, Value};

fn account(url: &str) -> String {
    format!("ai:{}", url.trim_end_matches('/'))
}

/// Plain http would send the key and schema readably, so it is only allowed to this machine.
fn check_url(url: &str) -> R<()> {
    let u = reqwest::Url::parse(url).map_err(|e| format!("Bad server URL: {e}"))?;
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if u.scheme() == "https" || (u.scheme() == "http" && local) {
        Ok(())
    } else {
        Err("Use https. Plain http is only allowed for localhost.".into())
    }
}

/// An empty `key` removes the stored one.
#[tauri::command]
pub(crate) async fn ai_set_key(url: String, key: String) -> R<()> {
    check_url(&url)?;
    set_password(&account(&url), key).await
}

#[tauri::command]
pub(crate) async fn ai_chat(url: String, model: String, messages: Vec<Value>) -> R<String> {
    check_url(&url)?;
    let key = password(&account(&url)).await?;
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: already installed
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(180)) // local models can be slow
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .post(format!("{}/chat/completions", url.trim_end_matches('/')))
        .json(&json!({ "model": model, "messages": messages }));
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let res = req.send().await.map_err(|e| {
        if e.is_connect() {
            format!("Nothing answered at {url}. Start the AI server (Ollama, LM Studio…) or change the URL in Settings.")
        } else {
            format!("Couldn't reach the AI server: {e}")
        }
    })?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    reply(status.is_success(), &body).map_err(|e| format!("AI server ({status}): {e}"))
}

/// The answer's text, or what the server said went wrong.
fn reply(ok: bool, body: &str) -> R<String> {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    match v["choices"][0]["message"]["content"].as_str() {
        Some(s) if ok => Ok(s.to_string()),
        _ => Err(v["error"]["message"]
            .as_str()
            .or(v["error"].as_str())
            .map(str::to_string)
            .unwrap_or_else(|| body.chars().take(300).collect())),
    }
}

#[cfg(test)]
mod tests {
    use super::{check_url, reply};

    #[test]
    fn plain_http_only_to_this_machine() {
        assert!(check_url("http://localhost:11434/v1").is_ok());
        assert!(check_url("https://api.openai.com/v1").is_ok());
        assert!(check_url("http://api.openai.com/v1").is_err());
        assert!(check_url("http://localhost.evil.com/v1").is_err());
        assert!(check_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn reads_answers_and_errors() {
        assert_eq!(reply(true, r#"{"choices":[{"message":{"content":"hi"}}]}"#).unwrap(), "hi");
        assert_eq!(reply(false, r#"{"error":{"message":"bad key"}}"#).unwrap_err(), "bad key");
        assert_eq!(reply(false, r#"{"error":"model not found"}"#).unwrap_err(), "model not found");
        assert_eq!(reply(false, "nope").unwrap_err(), "nope");
    }
}
