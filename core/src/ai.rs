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

/// The model's next message: its text, or the `tool_calls` it wants run. `tools`: OpenAI-style function definitions;
/// none or empty sends a plain chat. `agent`: set when an agent makes the call; sent as the `x-agent-id` header.
#[tauri::command]
pub(crate) async fn ai_chat(url: String, model: String, messages: Vec<Value>, tools: Option<Vec<Value>>, agent: Option<String>) -> R<Value> {
    check_url(&url)?;
    let key = password(&account(&url)).await?;
    let mut body = json!({ "model": model, "messages": messages });
    if let Some(t) = tools.filter(|t| !t.is_empty()) {
        body["tools"] = Value::Array(t);
    }
    let mut req = client()?.post(endpoint(&url, "chat/completions")).json(&body);
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    if let Some(id) = agent.filter(|a| !a.is_empty()) {
        if !agent_id_ok(&id) {
            return Err("Bad agent id: use letters, digits, - and _ (up to 64).".into());
        }
        req = req.header("x-agent-id", id);
    }
    let (status, body) = send(req, &url).await?;
    message(status.is_success(), &body).map_err(|e| format!("AI server ({status}): {e}"))
}

/// The server's model names, for the settings dropdown; it also shows that the address and key work.
/// `key`: what's typed in the form; empty uses the one saved for this address.
#[tauri::command]
pub(crate) async fn ai_models(url: String, key: String) -> R<Vec<String>> {
    check_url(&url)?;
    let key = if key.is_empty() { password(&account(&url)).await? } else { key };
    let host = reqwest::Url::parse(&url).ok().and_then(|u| u.host_str().map(str::to_string));
    // GitHub Models lists its models in a catalog next to the inference address, not under it
    let list = if host.as_deref() == Some("models.github.ai") { "https://models.github.ai/catalog/models".to_string() } else { endpoint(&url, "models") };
    let mut req = client()?.get(list);
    if host.as_deref() == Some("models.github.ai") {
        req = req.header("accept", "application/vnd.github+json").header("x-github-api-version", "2022-11-28");
    }
    if host.as_deref() == Some("api.anthropic.com") {
        // its model list takes Anthropic's own headers, not a bearer token
        req = req.header("x-api-key", key).header("anthropic-version", "2023-06-01");
    } else if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let (status, body) = send(req, &url).await?;
    models(status.is_success(), &body).map_err(|e| format!("AI server ({status}): {e}"))
}

fn agent_id_ok(id: &str) -> bool {
    id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn endpoint(url: &str, path: &str) -> String {
    format!("{}/{path}", url.trim_end_matches('/'))
}

fn client() -> R<reqwest::Client> {
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: already installed
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(180)) // local models can be slow
        .build()
        .map_err(|e| e.to_string())
}

async fn send(req: reqwest::RequestBuilder, url: &str) -> R<(reqwest::StatusCode, String)> {
    let res = req.send().await.map_err(|e| {
        if e.is_connect() {
            format!("Nothing answered at {url}. Start the AI server (Ollama, LM Studio…) or change the URL in Settings.")
        } else {
            format!("Couldn't reach the AI server: {e}")
        }
    })?;
    let status = res.status();
    Ok((status, res.text().await.map_err(|e| e.to_string())?))
}

/// The answer's message (text and/or tool calls), or what the server said went wrong.
fn message(ok: bool, body: &str) -> R<Value> {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let m = &v["choices"][0]["message"];
    if ok && (m["content"].is_string() || m["tool_calls"].as_array().is_some_and(|c| !c.is_empty())) {
        Ok(m.clone())
    } else {
        Err(failure(&v, body))
    }
}

fn models(ok: bool, body: &str) -> R<Vec<String>> {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    match v["data"].as_array().or(v.as_array()) { // OpenAI: {"data": [...]}; GitHub Models: a bare array
        Some(list) if ok => {
            let mut names: Vec<String> = list.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect();
            names.sort();
            Ok(names)
        }
        _ => Err(failure(&v, body)),
    }
}

fn failure(v: &Value, body: &str) -> String {
    v["error"]["message"]
        .as_str()
        .or(v["error"].as_str())
        .map(str::to_string)
        .unwrap_or_else(|| body.chars().take(300).collect())
}

#[cfg(test)]
mod tests {
    use super::{agent_id_ok, check_url, message, models};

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
        assert_eq!(message(true, r#"{"choices":[{"message":{"content":"hi"}}]}"#).unwrap()["content"], "hi");
        assert_eq!(message(false, r#"{"error":{"message":"bad key"}}"#).unwrap_err(), "bad key");
        assert_eq!(message(false, r#"{"error":"model not found"}"#).unwrap_err(), "model not found");
        assert_eq!(message(false, "nope").unwrap_err(), "nope");
    }

    #[test]
    fn agent_ids_are_plain_header_values() {
        assert!(agent_id_ok("data-analyst"));
        assert!(!agent_id_ok("data analyst"));
        assert!(!agent_id_ok("a\r\nx-evil: 1"));
        assert!(!agent_id_ok(&"a".repeat(65)));
    }

    #[test]
    fn reads_tool_calls() {
        let body = r#"{"choices":[{"message":{"content":null,"tool_calls":[{"id":"1","function":{"name":"run_query","arguments":"{}"}}]}}]}"#;
        assert_eq!(message(true, body).unwrap()["tool_calls"][0]["function"]["name"], "run_query");
        assert!(message(true, r#"{"choices":[{"message":{"content":null,"tool_calls":[]}}]}"#).is_err());
    }

    #[test]
    fn lists_models_sorted() {
        assert_eq!(models(true, r#"{"data":[{"id":"b"},{"id":"a"}]}"#).unwrap(), ["a", "b"]);
        assert_eq!(models(false, r#"{"error":{"message":"bad key"}}"#).unwrap_err(), "bad key");
        assert_eq!(models(true, r#"[{"id":"openai/gpt-4.1"},{"id":"meta/llama"}]"#).unwrap(), ["meta/llama", "openai/gpt-4.1"]); // GitHub Models: a bare array
    }
}
