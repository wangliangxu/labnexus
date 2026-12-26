//! Native Google Colab OAuth 2.0 (PKCE) authentication and runtime control plane.
//!
//! Handles:
//! - Google OAuth Desktop App loopback login & OS Keychain persistence
//! - Colab runtime assignment (`/tun/m/assign`), listing (`/tun/m/assignments`),
//!   keep-alive (`/tun/m/{endpoint}/keep-alive/`), and release (`/tun/m/unassign/{endpoint}`)
//! - Short-lived `X-Colab-Runtime-Proxy-Token` refresh via `colab.googleapis.com/v1/runtime-proxy-token`

use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};
use tokio::task::AbortHandle;
use url::Url;

use crate::error::AppError;
use crate::jupyter::client::{build_http_client, DynamicHeaders};
use crate::jupyter::ssh::SshTunnel;
use crate::jupyter::types::{ColabServerConfig, JupyterServerConfig, ProxyConfig};

pub const SERVER_ID_PREFIX: &str = "labnexus-colab-";
pub const COLAB_RUNTIME_TOKEN_HEADER: &str = "X-Colab-Runtime-Proxy-Token";
pub const COLAB_CLIENT_AGENT_HEADER: &str = "X-Colab-Client-Agent";
pub const COLAB_CLIENT_AGENT_VALUE: &str = "vscode";

const COLAB_KEYCHAIN_SERVICE: &str = "com.labnexus.colab";
const COLAB_OAUTH_ACCOUNT: &str = "oauth_session";
const COLAB_CLIENT_CONFIG_ACCOUNT: &str = "oauth_client";

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const COLAB_DOMAIN: &str = "https://colab.research.google.com";
const COLAB_API_DOMAIN: &str = "https://colab.googleapis.com";
const COLAB_SCOPES: &str = "openid email profile https://www.googleapis.com/auth/colaboratory";
const COLAB_TUNNEL_HEADER_NAME: &str = "X-Colab-Tunnel";
const COLAB_TUNNEL_HEADER_VALUE: &str = "Google";
const XSRF_HEADER_NAME: &str = "X-Goog-Colab-Token";

const OAUTH_TIMEOUT: Duration = Duration::from_secs(300);
const KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(300);
const DEFAULT_PROXY_TOKEN_TTL_SECS: u64 = 3600;
const MIN_REFRESH_DELAY_SECS: u64 = 60;

static STORE_LOCK: Mutex<()> = Mutex::const_new(());
static LOGIN_STATE: Mutex<LoginState> = Mutex::const_new(LoginState {
    cancel: None,
    error: None,
});

struct LoginState {
    cancel: Option<oneshot::Sender<()>>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColabClientConfig {
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ColabOAuthSession {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: i64,
    email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColabAuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    pub has_client_config: bool,
    pub client_id_preview: Option<String>,
    pub pending: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColabAssignment {
    pub endpoint: String,
    pub variant: String,
    pub accelerator: Option<String>,
    pub proxy_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColabConnectRequest {
    #[serde(default)]
    pub server_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default = "default_variant")]
    pub variant: String,
    #[serde(default)]
    pub accelerator: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub notebook_hash: Option<String>,
    #[serde(default)]
    pub proxy: Option<ProxyConfig>,
}

fn default_variant() -> String {
    "DEFAULT".to_string()
}

#[derive(Debug, Clone)]
pub struct AssignedRuntime {
    pub endpoint: String,
    pub proxy_url: String,
    pub proxy_token: String,
    pub token_expires_in_secs: u64,
    pub variant: String,
    pub accelerator: Option<String>,
    pub notebook_hash: String,
}

/// Live Colab runtime background keeper (refreshes proxy token and sends keep-alive pings).
pub struct ColabRuntimeSession {
    pub endpoint: String,
    keeper_abort: AbortHandle,
}

impl Drop for ColabRuntimeSession {
    fn drop(&mut self) {
        self.keeper_abort.abort();
    }
}

pub fn is_managed(server_id: &str) -> bool {
    server_id.starts_with(SERVER_ID_PREFIX)
}

pub fn server_id(notebook_hash: &str, variant: &str, accelerator: Option<&str>) -> String {
    let digest = Sha256::digest(format!(
        "{notebook_hash}\0{}\0{}",
        normalize_variant(variant),
        accelerator.unwrap_or("")
    ));
    format!("{SERVER_ID_PREFIX}{digest:x}")
}

pub fn normalize_variant(raw: &str) -> String {
    match raw.trim().to_ascii_uppercase().as_str() {
        "GPU" => "GPU".to_string(),
        "TPU" => "TPU".to_string(),
        _ => "DEFAULT".to_string(),
    }
}

pub fn normalize_accelerator(variant: &str, raw: Option<&str>) -> Option<String> {
    let variant = normalize_variant(variant);
    if variant == "DEFAULT" {
        return None;
    }
    raw.map(str::trim)
        .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("auto"))
        .map(|value| value.to_ascii_uppercase())
}

pub fn display_name(variant: &str, accelerator: Option<&str>) -> String {
    match (normalize_variant(variant).as_str(), accelerator) {
        ("GPU", Some(acc)) => format!("Google Colab (GPU · {acc})"),
        ("GPU", None) => "Google Colab (GPU)".to_string(),
        ("TPU", Some(acc)) => format!("Google Colab (TPU · {acc})"),
        ("TPU", None) => "Google Colab (TPU)".to_string(),
        _ => "Google Colab (CPU)".to_string(),
    }
}

pub fn build_runtime_headers(proxy_token: &str) -> Vec<(String, String)> {
    vec![
        (
            COLAB_RUNTIME_TOKEN_HEADER.to_string(),
            proxy_token.to_string(),
        ),
        (
            COLAB_CLIENT_AGENT_HEADER.to_string(),
            COLAB_CLIENT_AGENT_VALUE.to_string(),
        ),
    ]
}

fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

fn random_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn mask_client_id(client_id: &str) -> String {
    let trimmed = client_id.trim();
    if trimmed.len() <= 16 {
        return trimmed.to_string();
    }
    format!("{}…{}", &trimmed[..8], &trimmed[trimmed.len() - 8..])
}

/// Strip Google's XSSI protection prefix (`)]}'\n`) before JSON parsing.
pub fn strip_xssi_prefix(body: &str) -> &str {
    let trimmed = body.trim_start();
    if let Some(rest) = trimmed.strip_prefix(")]}'") {
        rest.trim_start_matches(['\r', '\n'])
    } else {
        trimmed
    }
}

/// Parse Google Cloud Console `client_secret_*.json` (Desktop app / Web app format).
pub fn parse_client_credentials_json(raw: &str) -> Result<ColabClientConfig, AppError> {
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|e| AppError::JupyterAuth(format!("Invalid OAuth client JSON: {e}")))?;
    let container = parsed
        .get("installed")
        .or_else(|| parsed.get("web"))
        .unwrap_or(&parsed);
    let client_id = container
        .get("client_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| AppError::JupyterAuth("OAuth JSON is missing client_id.".into()))?;
    let client_secret = container
        .get("client_secret")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| AppError::JupyterAuth("OAuth JSON is missing client_secret.".into()))?;
    Ok(ColabClientConfig {
        client_id: client_id.to_string(),
        client_secret: client_secret.to_string(),
    })
}

fn load_saved_client_config() -> Result<Option<ColabClientConfig>, String> {
    if let Some(raw) =
        crate::secrets::load_secret(COLAB_KEYCHAIN_SERVICE, COLAB_CLIENT_CONFIG_ACCOUNT)?
    {
        let config: ColabClientConfig = serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupted Colab OAuth client config: {e}"))?;
        if !config.client_id.trim().is_empty() && !config.client_secret.trim().is_empty() {
            return Ok(Some(config));
        }
    }
    Ok(None)
}

pub fn resolve_client_config() -> Result<Option<ColabClientConfig>, AppError> {
    if let Some(saved) = load_saved_client_config().map_err(AppError::JupyterAuth)? {
        return Ok(Some(saved));
    }
    if let (Ok(id), Ok(secret)) = (
        std::env::var("LABNEXUS_COLAB_CLIENT_ID"),
        std::env::var("LABNEXUS_COLAB_CLIENT_SECRET"),
    ) {
        if !id.trim().is_empty() && !secret.trim().is_empty() {
            return Ok(Some(ColabClientConfig {
                client_id: id.trim().to_string(),
                client_secret: secret.trim().to_string(),
            }));
        }
    }
    if let (Some(id), Some(secret)) = (
        option_env!("LABNEXUS_COLAB_CLIENT_ID"),
        option_env!("LABNEXUS_COLAB_CLIENT_SECRET"),
    ) {
        if !id.trim().is_empty() && !secret.trim().is_empty() {
            return Ok(Some(ColabClientConfig {
                client_id: id.trim().to_string(),
                client_secret: secret.trim().to_string(),
            }));
        }
    }
    Ok(None)
}

pub async fn save_client_config(
    client_id: Option<String>,
    client_secret: Option<String>,
    credentials_json: Option<String>,
) -> Result<ColabAuthStatus, AppError> {
    let config = if let Some(raw_json) = credentials_json.filter(|s| !s.trim().is_empty()) {
        parse_client_credentials_json(&raw_json)?
    } else {
        let id = client_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::JupyterAuth("Google OAuth Client ID is required.".into()))?;
        let secret = client_secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::JupyterAuth("Google OAuth Client Secret is required.".into())
            })?;
        ColabClientConfig {
            client_id: id.to_string(),
            client_secret: secret.to_string(),
        }
    };

    let _guard = STORE_LOCK.lock().await;
    let payload = serde_json::to_string(&config)
        .map_err(|e| AppError::Serialization(format!("Failed to serialize OAuth client: {e}")))?;
    crate::secrets::save_secret(
        COLAB_KEYCHAIN_SERVICE,
        COLAB_CLIENT_CONFIG_ACCOUNT,
        &payload,
    )
    .map_err(AppError::JupyterAuth)?;
    drop(_guard);

    auth_status().await
}

fn load_oauth_session() -> Result<Option<ColabOAuthSession>, String> {
    if let Some(raw) = crate::secrets::load_secret(COLAB_KEYCHAIN_SERVICE, COLAB_OAUTH_ACCOUNT)? {
        let session: ColabOAuthSession = serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupted Colab OAuth session: {e}"))?;
        return Ok(Some(session));
    }
    Ok(None)
}

fn save_oauth_session(session: &ColabOAuthSession) -> Result<(), String> {
    let raw = serde_json::to_string(session).map_err(|e| e.to_string())?;
    crate::secrets::save_secret(COLAB_KEYCHAIN_SERVICE, COLAB_OAUTH_ACCOUNT, &raw)
}

pub async fn auth_status() -> Result<ColabAuthStatus, AppError> {
    let client_config = resolve_client_config()?;
    let session = {
        let _guard = STORE_LOCK.lock().await;
        load_oauth_session().map_err(AppError::JupyterAuth)?
    };
    let login = LOGIN_STATE.lock().await;
    Ok(ColabAuthStatus {
        signed_in: session.is_some(),
        email: session.and_then(|s| s.email),
        has_client_config: client_config.is_some(),
        client_id_preview: client_config.map(|c| mask_client_id(&c.client_id)),
        pending: login.cancel.is_some(),
        error: login.error.clone(),
    })
}

pub async fn logout() -> Result<ColabAuthStatus, AppError> {
    cancel_login().await;
    {
        let _guard = STORE_LOCK.lock().await;
        crate::secrets::save_secret(COLAB_KEYCHAIN_SERVICE, COLAB_OAUTH_ACCOUNT, "")
            .map_err(AppError::JupyterAuth)?;
    }
    {
        let mut login = LOGIN_STATE.lock().await;
        login.error = None;
    }
    auth_status().await
}

pub async fn cancel_login() {
    let mut login = LOGIN_STATE.lock().await;
    if let Some(cancel) = login.cancel.take() {
        let _ = cancel.send(());
    }
}

/// Start a Google OAuth 2.0 PKCE loopback login flow and return the authorization URL to open.
pub async fn start_login(app: AppHandle, proxy: Option<ProxyConfig>) -> Result<String, AppError> {
    let client_config = resolve_client_config()?.ok_or_else(|| {
        AppError::JupyterAuth(
            "Configure a Google OAuth Desktop App Client ID and Secret before signing in to Colab."
                .into(),
        )
    })?;

    let ssh = SshTunnel::for_proxy(proxy.as_ref()).await?;
    let http = build_http_client(proxy.as_ref(), ssh.as_deref())?;

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| {
        AppError::JupyterAuth(format!("Failed to bind local OAuth callback port: {e}"))
    })?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::JupyterAuth(format!("Failed to read OAuth callback port: {e}")))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let state = random_token();
    let verifier = random_token();
    let challenge = pkce_challenge(&verifier);

    let mut auth_url = Url::parse(GOOGLE_AUTH_URL)
        .map_err(|e| AppError::JupyterAuth(format!("Invalid Google auth URL: {e}")))?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &client_config.client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", COLAB_SCOPES)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");

    let (cancel_tx, cancel_rx) = oneshot::channel();
    {
        let mut login = LOGIN_STATE.lock().await;
        if let Some(previous) = login.cancel.take() {
            let _ = previous.send(());
        }
        login.cancel = Some(cancel_tx);
        login.error = None;
    }

    let _ = app.emit(
        "jupyter:colab_auth",
        serde_json::json!({ "status": "pending" }),
    );

    tokio::spawn(async move {
        let _keep_ssh_alive = ssh;
        let result = complete_oauth_login(
            listener,
            cancel_rx,
            http,
            client_config,
            redirect_uri,
            state,
            verifier,
        )
        .await;

        let mut login = LOGIN_STATE.lock().await;
        login.cancel = None;
        match result {
            Ok(email) => {
                login.error = None;
                drop(login);
                let _ = app.emit(
                    "jupyter:colab_auth",
                    serde_json::json!({ "status": "signed_in", "email": email }),
                );
            }
            Err(error) => {
                let message = error.to_string();
                login.error = Some(message.clone());
                drop(login);
                let _ = app.emit(
                    "jupyter:colab_auth",
                    serde_json::json!({ "status": "error", "message": message }),
                );
            }
        }
    });

    Ok(auth_url.to_string())
}

#[derive(Deserialize)]
struct GoogleTokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: i64,
}

#[derive(Deserialize)]
struct GoogleUserInfo {
    email: Option<String>,
}

async fn complete_oauth_login(
    listener: TcpListener,
    mut cancel_rx: oneshot::Receiver<()>,
    http: Client,
    client_config: ColabClientConfig,
    redirect_uri: String,
    expected_state: String,
    verifier: String,
) -> Result<Option<String>, AppError> {
    let code = tokio::select! {
        _ = &mut cancel_rx => {
            return Err(AppError::JupyterAuth("Google Colab sign-in was cancelled.".into()));
        }
        result = tokio::time::timeout(OAUTH_TIMEOUT, wait_for_oauth_callback(listener, &expected_state)) => {
            match result {
                Ok(inner) => inner?,
                Err(_) => return Err(AppError::JupyterAuth("Timed out waiting for Google sign-in callback.".into())),
            }
        }
    };

    let response = http
        .post(GOOGLE_TOKEN_URL)
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("client_id", client_config.client_id.as_str()),
            ("client_secret", client_config.client_secret.as_str()),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| AppError::JupyterAuth(format!("Failed to exchange Google OAuth code: {e}")))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::JupyterAuth(format!(
            "Google OAuth token exchange failed (HTTP {status}): {body}"
        )));
    }

    let token_data: GoogleTokenResponse = response
        .json()
        .await
        .map_err(|e| AppError::Serialization(format!("Invalid Google token response: {e}")))?;

    let email = fetch_user_email(&http, &token_data.access_token).await;
    let expires_in = if token_data.expires_in > 0 {
        token_data.expires_in
    } else {
        3600
    };

    let session = ColabOAuthSession {
        access_token: token_data.access_token,
        refresh_token: token_data.refresh_token,
        expires_at: now_ts() + expires_in,
        email: email.clone(),
    };

    let _guard = STORE_LOCK.lock().await;
    save_oauth_session(&session).map_err(AppError::JupyterAuth)?;
    Ok(email)
}

async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String, AppError> {
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|e| AppError::JupyterAuth(format!("OAuth callback accept failed: {e}")))?;
        let mut buffer = [0u8; 8192];
        let read = stream.read(&mut buffer).await.unwrap_or(0);
        if read == 0 {
            continue;
        }
        let request = String::from_utf8_lossy(&buffer[..read]);
        let first_line = request.lines().next().unwrap_or("");
        let target = first_line.split_whitespace().nth(1).unwrap_or("/");
        if !target.starts_with("/callback") {
            let _ = write_http_response(
                &mut stream,
                "404 Not Found",
                "Waiting for Google OAuth callback...",
            )
            .await;
            continue;
        }

        let callback_url = Url::parse(&format!("http://127.0.0.1{target}"))
            .map_err(|e| AppError::JupyterAuth(format!("Invalid callback URL: {e}")))?;

        let mut code = None;
        let mut state = None;
        let mut oauth_error = None;
        for (key, value) in callback_url.query_pairs() {
            match key.as_ref() {
                "code" => code = Some(value.into_owned()),
                "state" => state = Some(value.into_owned()),
                "error" => oauth_error = Some(value.into_owned()),
                _ => {}
            }
        }

        if let Some(error) = oauth_error {
            let _ = write_http_response(
                &mut stream,
                "400 Bad Request",
                "Google sign-in failed. You may close this window and return to LabNexus.",
            )
            .await;
            return Err(AppError::JupyterAuth(format!(
                "Google OAuth returned an error: {error}"
            )));
        }

        if state.as_deref() != Some(expected_state) {
            let _ = write_http_response(
                &mut stream,
                "400 Bad Request",
                "Invalid OAuth state. Please retry sign-in from LabNexus.",
            )
            .await;
            return Err(AppError::JupyterAuth("Google OAuth state mismatch.".into()));
        }

        let Some(code) = code.filter(|value| !value.is_empty()) else {
            let _ = write_http_response(
                &mut stream,
                "400 Bad Request",
                "Missing authorization code. Please retry sign-in from LabNexus.",
            )
            .await;
            return Err(AppError::JupyterAuth(
                "Google OAuth callback did not include an authorization code.".into(),
            ));
        };

        let _ = write_http_response(
            &mut stream,
            "200 OK",
            "Signed in to Google Colab. You can close this tab and return to LabNexus.",
        )
        .await;
        return Ok(code);
    }
}

async fn write_http_response(
    stream: &mut tokio::net::TcpStream,
    status: &str,
    message: &str,
) -> std::io::Result<()> {
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>LabNexus Colab</title></head>\
         <body style=\"font-family:system-ui,-apple-system,sans-serif;padding:2rem;text-align:center;\">\
         <h2>LabNexus</h2><p>{message}</p></body></html>"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    stream.write_all(response.as_bytes()).await
}

async fn fetch_user_email(http: &Client, access_token: &str) -> Option<String> {
    let response = http
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response
        .json::<GoogleUserInfo>()
        .await
        .ok()
        .and_then(|info| info.email)
}

/// Return a valid Google OAuth access token, refreshing it automatically if near expiry.
pub async fn get_valid_access_token(http: &Client) -> Result<String, AppError> {
    let _guard = STORE_LOCK.lock().await;
    let mut session = load_oauth_session()
        .map_err(AppError::JupyterAuth)?
        .ok_or_else(|| {
            AppError::JupyterAuth("Not signed in to Google Colab. Please sign in first.".into())
        })?;

    if session.expires_at > now_ts() + 60 {
        return Ok(session.access_token);
    }

    let refresh_token = session.refresh_token.clone().ok_or_else(|| {
        AppError::JupyterAuth("Google Colab session expired. Please sign in again.".into())
    })?;
    let client_config = resolve_client_config()?.ok_or_else(|| {
        AppError::JupyterAuth("Google OAuth client credentials are not configured.".into())
    })?;

    let response = http
        .post(GOOGLE_TOKEN_URL)
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.as_str()),
            ("client_id", client_config.client_id.as_str()),
            ("client_secret", client_config.client_secret.as_str()),
        ])
        .send()
        .await
        .map_err(|e| AppError::JupyterAuth(format!("Failed to refresh Google OAuth token: {e}")))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::JupyterAuth(format!(
            "Google OAuth token refresh failed (HTTP {status}): {body}"
        )));
    }

    let refreshed: GoogleTokenResponse = response
        .json()
        .await
        .map_err(|e| AppError::Serialization(format!("Invalid token refresh response: {e}")))?;

    let expires_in = if refreshed.expires_in > 0 {
        refreshed.expires_in
    } else {
        3600
    };
    session.access_token = refreshed.access_token.clone();
    if let Some(new_refresh) = refreshed.refresh_token {
        session.refresh_token = Some(new_refresh);
    }
    session.expires_at = now_ts() + expires_in;
    save_oauth_session(&session).map_err(AppError::JupyterAuth)?;

    Ok(session.access_token)
}

// ─── Colab Control Plane ───────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct AssignmentsEnvelope {
    #[serde(default)]
    assignments: Vec<RawAssignment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAssignment {
    endpoint: String,
    #[serde(default)]
    variant: Option<String>,
    #[serde(default)]
    accelerator: Option<String>,
    #[serde(default)]
    runtime_proxy_info: Option<RawRuntimeProxyInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAssignResponse {
    #[serde(default)]
    endpoint: Option<String>,
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    variant: Option<String>,
    #[serde(default)]
    accelerator: Option<String>,
    #[serde(default)]
    runtime_proxy_info: Option<RawRuntimeProxyInfo>,
    #[serde(default)]
    outcome: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRuntimeProxyInfo {
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    token_expires_in_seconds: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProxyTokenResponse {
    token: String,
    #[serde(default)]
    token_expires_in_seconds: Option<u64>,
    #[serde(default)]
    url: Option<String>,
}

fn parse_colab_json<T: serde::de::DeserializeOwned>(body: &str) -> Result<T, AppError> {
    let cleaned = strip_xssi_prefix(body);
    serde_json::from_str::<T>(cleaned)
        .map_err(|e| AppError::Serialization(format!("Failed to parse Colab API response: {e}")))
}

pub async fn list_assignments(
    proxy: Option<&ProxyConfig>,
) -> Result<Vec<ColabAssignment>, AppError> {
    let ssh = SshTunnel::for_proxy(proxy).await?;
    let http = build_http_client(proxy, ssh.as_deref())?;
    let access_token = get_valid_access_token(&http).await?;

    let url = format!("{COLAB_DOMAIN}/tun/m/assignments?authuser=0");
    let response = http
        .get(&url)
        .bearer_auth(&access_token)
        .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::JupyterConnection(format!("Failed to list Colab runtimes: {e}")))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::JupyterApi {
            status,
            message: format!("Failed to list Colab runtimes: {body}"),
        });
    }

    let body = response.text().await.unwrap_or_default();
    let envelope: AssignmentsEnvelope = parse_colab_json(&body)?;
    Ok(envelope
        .assignments
        .into_iter()
        .map(|item| ColabAssignment {
            endpoint: item.endpoint,
            variant: item
                .variant
                .map(|v| normalize_variant(&v))
                .unwrap_or_else(|| "DEFAULT".to_string()),
            accelerator: item.accelerator.filter(|a| !a.is_empty()),
            proxy_url: item.runtime_proxy_info.and_then(|info| info.url),
        })
        .collect())
}

fn build_assign_url(nbh: &str, variant: &str, accelerator: Option<&str>) -> Result<Url, AppError> {
    let mut url = Url::parse(&format!("{COLAB_DOMAIN}/tun/m/assign"))
        .map_err(|e| AppError::JupyterConnection(format!("Invalid Colab assign URL: {e}")))?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("nbh", nbh);
        query.append_pair("authuser", "0");
        if variant != "DEFAULT" {
            query.append_pair("variant", variant);
            if let Some(acc) = accelerator {
                query.append_pair("accelerator", acc);
            }
        }
    }
    Ok(url)
}

pub async fn assign_or_attach_runtime(
    http: &Client,
    req: &ColabConnectRequest,
) -> Result<AssignedRuntime, AppError> {
    let access_token = get_valid_access_token(http).await?;
    let variant = normalize_variant(&req.variant);
    let accelerator = normalize_accelerator(&variant, req.accelerator.as_deref());
    let notebook_hash = req
        .notebook_hash
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());

    // If attaching directly to an existing endpoint, fetch a fresh proxy token and URL.
    if let Some(endpoint) = req
        .endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let token_info = refresh_proxy_token(http, &access_token, endpoint).await?;
        let proxy_url = if let Some(url) = token_info.url {
            url
        } else {
            // Fall back to looking up the assignment's proxy URL.
            let assignments_url = format!("{COLAB_DOMAIN}/tun/m/assignments?authuser=0");
            let response = http
                .get(&assignments_url)
                .bearer_auth(&access_token)
                .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| {
                    AppError::JupyterConnection(format!("Failed to inspect Colab runtime: {e}"))
                })?;
            let body = response.text().await.unwrap_or_default();
            let envelope: AssignmentsEnvelope = parse_colab_json(&body)?;
            envelope
                .assignments
                .into_iter()
                .find(|a| a.endpoint == endpoint)
                .and_then(|a| a.runtime_proxy_info.and_then(|info| info.url))
                .ok_or_else(|| {
                    AppError::JupyterConnection(format!(
                        "Could not find proxy URL for Colab runtime '{endpoint}'."
                    ))
                })?
        };
        return Ok(AssignedRuntime {
            endpoint: endpoint.to_string(),
            proxy_url,
            proxy_token: token_info.token,
            token_expires_in_secs: token_info
                .token_expires_in_seconds
                .unwrap_or(DEFAULT_PROXY_TOKEN_TTL_SECS),
            variant,
            accelerator,
            notebook_hash,
        });
    }

    let assign_url = build_assign_url(&notebook_hash, &variant, accelerator.as_deref())?;

    // Step 1: GET /tun/m/assign to check existing assignment or obtain XSRF token.
    let get_res = http
        .get(assign_url.clone())
        .bearer_auth(&access_token)
        .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::JupyterConnection(format!("Colab assign GET failed: {e}")))?;

    if !get_res.status().is_success() {
        let status = get_res.status().as_u16();
        let body = get_res.text().await.unwrap_or_default();
        return Err(AppError::JupyterApi {
            status,
            message: format!("Colab runtime assignment check failed: {body}"),
        });
    }

    let get_body = get_res.text().await.unwrap_or_default();
    let initial: RawAssignResponse = parse_colab_json(&get_body)?;

    let final_assign = if initial.endpoint.is_some() && initial.runtime_proxy_info.is_some() {
        initial
    } else {
        let xsrf_token = initial.token.ok_or_else(|| {
            AppError::JupyterConnection(
                "Colab assign response did not return a runtime or XSRF token.".into(),
            )
        })?;

        // Step 2: POST /tun/m/assign with X-Goog-Colab-Token to allocate the runtime.
        let post_res = http
            .post(assign_url)
            .bearer_auth(&access_token)
            .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
            .header(XSRF_HEADER_NAME, xsrf_token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| AppError::JupyterConnection(format!("Colab assign POST failed: {e}")))?;

        if !post_res.status().is_success() {
            let status = post_res.status().as_u16();
            let body = post_res.text().await.unwrap_or_default();
            return Err(AppError::JupyterApi {
                status,
                message: format!("Colab runtime allocation failed: {body}"),
            });
        }

        let post_body = post_res.text().await.unwrap_or_default();
        parse_colab_json(&post_body)?
    };

    if matches!(final_assign.outcome, Some(2) | Some(4) | Some(5)) {
        return Err(AppError::JupyterConnection(
            "Google Colab could not allocate the requested runtime (quota exceeded or unavailable)."
                .into(),
        ));
    }

    let endpoint = final_assign.endpoint.ok_or_else(|| {
        AppError::JupyterConnection("Colab response missing runtime endpoint.".into())
    })?;
    let proxy_info = final_assign.runtime_proxy_info.ok_or_else(|| {
        AppError::JupyterConnection("Colab response missing runtime proxy info.".into())
    })?;
    let proxy_url = proxy_info.url.ok_or_else(|| {
        AppError::JupyterConnection("Colab response missing runtime proxy URL.".into())
    })?;
    let proxy_token = match proxy_info.token {
        Some(token) if !token.is_empty() => token,
        _ => {
            refresh_proxy_token(http, &access_token, &endpoint)
                .await?
                .token
        }
    };

    Ok(AssignedRuntime {
        endpoint,
        proxy_url,
        proxy_token,
        token_expires_in_secs: proxy_info
            .token_expires_in_seconds
            .unwrap_or(DEFAULT_PROXY_TOKEN_TTL_SECS),
        variant: final_assign
            .variant
            .map(|v| normalize_variant(&v))
            .unwrap_or(variant),
        accelerator: final_assign
            .accelerator
            .filter(|a| !a.is_empty())
            .or(accelerator),
        notebook_hash,
    })
}

async fn refresh_proxy_token(
    http: &Client,
    access_token: &str,
    endpoint: &str,
) -> Result<RawProxyTokenResponse, AppError> {
    let mut url = Url::parse(&format!("{COLAB_API_DOMAIN}/v1/runtime-proxy-token"))
        .map_err(|e| AppError::JupyterConnection(format!("Invalid proxy token URL: {e}")))?;
    url.query_pairs_mut()
        .append_pair("endpoint", endpoint)
        .append_pair("port", "8080");

    let response = http
        .get(url)
        .bearer_auth(access_token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| {
            AppError::JupyterConnection(format!("Failed to refresh Colab proxy token: {e}"))
        })?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::JupyterApi {
            status,
            message: format!("Failed to refresh Colab proxy token: {body}"),
        });
    }

    let body = response.text().await.unwrap_or_default();
    parse_colab_json(&body)
}

pub async fn keep_alive(http: &Client, access_token: &str, endpoint: &str) -> Result<(), AppError> {
    let url = format!("{COLAB_DOMAIN}/tun/m/{endpoint}/keep-alive/?authuser=0");
    let response = http
        .get(&url)
        .bearer_auth(access_token)
        .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
        .send()
        .await
        .map_err(|e| AppError::JupyterConnection(format!("Colab keep-alive failed: {e}")))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::JupyterApi {
            status,
            message: format!("Colab keep-alive rejected: {body}"),
        });
    }
    Ok(())
}

pub async fn unassign_runtime(endpoint: &str, proxy: Option<&ProxyConfig>) -> Result<(), AppError> {
    let ssh = SshTunnel::for_proxy(proxy).await?;
    let http = build_http_client(proxy, ssh.as_deref())?;
    let access_token = get_valid_access_token(&http).await?;
    let url = format!("{COLAB_DOMAIN}/tun/m/unassign/{endpoint}?authuser=0");

    let get_res = http
        .get(&url)
        .bearer_auth(&access_token)
        .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| AppError::JupyterConnection(format!("Colab unassign GET failed: {e}")))?;

    if !get_res.status().is_success() {
        let status = get_res.status().as_u16();
        let body = get_res.text().await.unwrap_or_default();
        return Err(AppError::JupyterApi {
            status,
            message: format!("Colab unassign failed: {body}"),
        });
    }

    let get_body = get_res.text().await.unwrap_or_default();
    let parsed: RawAssignResponse = parse_colab_json(&get_body)?;
    if let Some(xsrf_token) = parsed.token {
        let post_res = http
            .post(&url)
            .bearer_auth(&access_token)
            .header(COLAB_TUNNEL_HEADER_NAME, COLAB_TUNNEL_HEADER_VALUE)
            .header(XSRF_HEADER_NAME, xsrf_token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| AppError::JupyterConnection(format!("Colab unassign POST failed: {e}")))?;
        if !post_res.status().is_success() {
            let status = post_res.status().as_u16();
            let body = post_res.text().await.unwrap_or_default();
            return Err(AppError::JupyterApi {
                status,
                message: format!("Colab unassign POST failed: {body}"),
            });
        }
    }
    Ok(())
}

pub fn build_server_config(
    id: String,
    name: Option<String>,
    runtime: &AssignedRuntime,
    proxy: Option<ProxyConfig>,
) -> JupyterServerConfig {
    let resolved_name = name
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| display_name(&runtime.variant, runtime.accelerator.as_deref()));

    JupyterServerConfig {
        id,
        name: resolved_name,
        base_url: runtime.proxy_url.trim_end_matches('/').to_string(),
        token: None,
        proxy,
        remote_launch: None,
        colab: Some(ColabServerConfig {
            variant: runtime.variant.clone(),
            accelerator: runtime.accelerator.clone(),
            endpoint: Some(runtime.endpoint.clone()),
            notebook_hash: Some(runtime.notebook_hash.clone()),
        }),
    }
}

/// Start background keep-alive and proxy-token refresh tasks for an active Colab runtime.
pub fn start_runtime_session(
    endpoint: String,
    initial_ttl_secs: u64,
    headers: DynamicHeaders,
    proxy: Option<ProxyConfig>,
    ssh: Option<Arc<SshTunnel>>,
) -> ColabRuntimeSession {
    let task_endpoint = endpoint.clone();
    let task = tokio::spawn(async move {
        let _keep_ssh = ssh.clone();
        let Ok(http) = build_http_client(proxy.as_ref(), ssh.as_deref()) else {
            log::warn!("[Colab] Failed to create HTTP client for background keeper");
            return;
        };

        let mut keep_alive_tick = tokio::time::interval(KEEP_ALIVE_INTERVAL);
        keep_alive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // Consume the immediate first tick.
        keep_alive_tick.tick().await;

        let refresh_delay = |ttl_secs: u64| {
            let target = ttl_secs.saturating_mul(4) / 5;
            Duration::from_secs(target.max(MIN_REFRESH_DELAY_SECS))
        };
        let mut next_refresh = tokio::time::Instant::now() + refresh_delay(initial_ttl_secs);

        loop {
            tokio::select! {
                _ = keep_alive_tick.tick() => {
                    match get_valid_access_token(&http).await {
                        Ok(access_token) => {
                            if let Err(err) = keep_alive(&http, &access_token, &task_endpoint).await {
                                log::warn!("[Colab] Keep-alive failed for {task_endpoint}: {err}");
                            }
                        }
                        Err(err) => {
                            log::warn!("[Colab] Failed to get access token for keep-alive: {err}");
                        }
                    }
                }
                _ = tokio::time::sleep_until(next_refresh) => {
                    match get_valid_access_token(&http).await {
                        Ok(access_token) => {
                            match refresh_proxy_token(&http, &access_token, &task_endpoint).await {
                                Ok(refreshed) => {
                                    if let Ok(mut guard) = headers.write() {
                                        *guard = build_runtime_headers(&refreshed.token);
                                    }
                                    let ttl = refreshed
                                        .token_expires_in_seconds
                                        .unwrap_or(DEFAULT_PROXY_TOKEN_TTL_SECS);
                                    next_refresh = tokio::time::Instant::now() + refresh_delay(ttl);
                                    log::info!("[Colab] Refreshed proxy token for {task_endpoint}");
                                }
                                Err(err) => {
                                    log::warn!("[Colab] Proxy token refresh failed for {task_endpoint}: {err}");
                                    next_refresh = tokio::time::Instant::now() + Duration::from_secs(MIN_REFRESH_DELAY_SECS);
                                }
                            }
                        }
                        Err(err) => {
                            log::warn!("[Colab] OAuth refresh failed during proxy renewal: {err}");
                            next_refresh = tokio::time::Instant::now() + Duration::from_secs(MIN_REFRESH_DELAY_SECS);
                        }
                    }
                }
            }
        }
    });

    ColabRuntimeSession {
        endpoint,
        keeper_abort: task.abort_handle(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_xssi_prefix_handles_google_guard() {
        assert_eq!(strip_xssi_prefix(")]}'\n{\"ok\":true}"), "{\"ok\":true}");
        assert_eq!(strip_xssi_prefix(")]}'\r\n{\"ok\":true}"), "{\"ok\":true}");
        assert_eq!(strip_xssi_prefix("  {\"ok\":true}"), "{\"ok\":true}");
    }

    #[test]
    fn parse_client_credentials_json_supports_installed_and_flat_formats() {
        let installed = r#"{
            "installed": {
                "client_id": "123.apps.googleusercontent.com",
                "client_secret": "GOCSPX-secret"
            }
        }"#;
        let parsed = parse_client_credentials_json(installed).unwrap();
        assert_eq!(parsed.client_id, "123.apps.googleusercontent.com");
        assert_eq!(parsed.client_secret, "GOCSPX-secret");

        let flat = r#"{"client_id": "abc", "client_secret": "xyz"}"#;
        let parsed_flat = parse_client_credentials_json(flat).unwrap();
        assert_eq!(parsed_flat.client_id, "abc");
        assert_eq!(parsed_flat.client_secret, "xyz");
    }

    #[test]
    fn build_assign_url_omits_variant_for_default_cpu() {
        let cpu = build_assign_url("hash123", "DEFAULT", None).unwrap();
        assert_eq!(
            cpu.as_str(),
            "https://colab.research.google.com/tun/m/assign?nbh=hash123&authuser=0"
        );

        let gpu = build_assign_url("hash123", "GPU", Some("T4")).unwrap();
        assert_eq!(
            gpu.as_str(),
            "https://colab.research.google.com/tun/m/assign?nbh=hash123&authuser=0&variant=GPU&accelerator=T4"
        );
    }

    #[test]
    fn managed_server_id_is_deterministic_and_prefixed() {
        let id1 = server_id("nb1", "gpu", Some("T4"));
        let id2 = server_id("nb1", "GPU", Some("T4"));
        assert_eq!(id1, id2);
        assert!(is_managed(&id1));
        assert!(!is_managed("custom-server-id"));
    }

    #[test]
    fn build_runtime_headers_sets_colab_proxy_headers() {
        let headers = build_runtime_headers("jwt-proxy-token");
        assert_eq!(
            headers,
            vec![
                (
                    "X-Colab-Runtime-Proxy-Token".to_string(),
                    "jwt-proxy-token".to_string()
                ),
                ("X-Colab-Client-Agent".to_string(), "vscode".to_string()),
            ]
        );
    }
}
