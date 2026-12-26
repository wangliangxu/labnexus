//! Tauri IPC commands for Jupyter server operations.
//!
//! These commands are exposed to the frontend via Tauri's invoke mechanism.

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, State};

use crate::error::AppError;
use crate::jupyter::client::{build_http_client, DynamicHeaders, JupyterClient};
use crate::jupyter::colab::{
    self, ColabAssignment, ColabAuthStatus, ColabConnectRequest, ColabRuntimeSession,
};
use crate::jupyter::health::ConnectionMonitor;
use crate::jupyter::types::*;
use crate::jupyter::{remote, ssh::SshTunnel};
use crate::state::{AppState, ManagedConnection};

// ─── Connection Management ─────────────────────────────────────────────

const JUPYTER_KEYCHAIN_SERVICE: &str = "com.labnexus.jupyter";
const REDACTED_SECRET: &str = "••••••••";
static SERVER_CREDENTIALS: Mutex<()> = Mutex::new(());

#[derive(Default, serde::Deserialize, serde::Serialize)]
struct ServerCredentials {
    token: Option<String>,
    proxy_password: Option<String>,
}

impl ServerCredentials {
    fn load(
        server_id: &str,
        account: &str,
        keep_token: bool,
        keep_proxy: bool,
    ) -> Result<(Self, bool), String> {
        if !keep_token && !keep_proxy {
            return Ok((Self::default(), true));
        }
        if let Some(bundle) = crate::secrets::load_secret(JUPYTER_KEYCHAIN_SERVICE, account)? {
            let credentials = serde_json::from_str(&bundle).map_err(|error| error.to_string())?;
            return Ok((credentials, false));
        }

        let read_legacy = |kind| {
            crate::secrets::load_legacy_secret(
                JUPYTER_KEYCHAIN_SERVICE,
                &format!("{kind}:{server_id}"),
            )
        };
        Ok((
            Self {
                token: if keep_token {
                    read_legacy("token")?
                } else {
                    None
                },
                proxy_password: if keep_proxy {
                    read_legacy("proxy")?
                } else {
                    None
                },
            },
            true,
        ))
    }

    fn save(&self, account: &str) -> Result<(), String> {
        let value = serde_json::to_string(self).map_err(|error| error.to_string())?;
        crate::secrets::save_secret(JUPYTER_KEYCHAIN_SERVICE, account, &value)
    }
}

fn apply_server_credentials(
    server_id: &str,
    token: Option<String>,
    proxy_password: Option<String>,
) -> Result<ServerCredentials, String> {
    let _guard = SERVER_CREDENTIALS
        .lock()
        .map_err(|_| "Server credential lock failed")?;
    let account = format!("server:{server_id}");
    let requested_update = token.is_some() || proxy_password.is_some();
    let (mut credentials, legacy) = ServerCredentials::load(
        server_id,
        &account,
        token.is_none(),
        proxy_password.is_none(),
    )?;
    let mut changed = false;
    for (stored, update) in [
        (&mut credentials.token, token),
        (&mut credentials.proxy_password, proxy_password),
    ] {
        if let Some(update) = update {
            let update = Some(update).filter(|value| !value.is_empty());
            changed |= *stored != update;
            *stored = update;
        }
    }

    if (!legacy && !changed)
        || (!requested_update
            && credentials.token.is_none()
            && credentials.proxy_password.is_none())
    {
        return Ok(credentials);
    }
    if let Err(error) = credentials.save(&account) {
        if legacy && !requested_update {
            // A failed migration leaves the old entries available for retry.
            log::warn!("Could not migrate saved server credentials: {error}");
            return Ok(credentials);
        }
        return Err(error);
    }
    if legacy {
        for kind in ["token", "proxy"] {
            let old_account = format!("{kind}:{server_id}");
            if let Err(error) =
                crate::secrets::save_secret(JUPYTER_KEYCHAIN_SERVICE, &old_account, "")
            {
                log::warn!("Could not remove a migrated server credential: {error}");
            }
        }
    }
    Ok(credentials)
}

fn resolve_and_persist_server_secrets(config: &mut JupyterServerConfig) -> Result<(), AppError> {
    if config.remote_launch.is_some()
        || config.colab.is_some()
        || colab::is_managed(&config.id)
        || config.id == crate::jupyter::local::LOCAL_SERVER_ID
    {
        return Ok(());
    }
    let token = config.token.as_deref();
    let proxy_password = config
        .proxy
        .as_ref()
        .and_then(|proxy| proxy.password.as_deref());
    let needs_saved = token == Some(REDACTED_SECRET) || proxy_password == Some(REDACTED_SECRET);
    let supplied = |value: Option<&str>| {
        value
            .filter(|value| !value.is_empty() && *value != REDACTED_SECRET)
            .map(str::to_owned)
    };
    let token_update = supplied(token);
    let proxy_update = supplied(proxy_password);
    if !needs_saved && token_update.is_none() && proxy_update.is_none() {
        return Ok(());
    }

    let credentials = match apply_server_credentials(&config.id, token_update, proxy_update) {
        Ok(credentials) => credentials,
        Err(error) if !needs_saved => {
            log::warn!("Could not save server credentials: {error}");
            return Ok(());
        }
        Err(error) => return Err(AppError::JupyterConnection(error)),
    };
    // /api may allow anonymous requests. Never let an unauthenticated
    // "success" overwrite the saved credential markers in the frontend.
    restore_saved_secret(&mut config.token, credentials.token, "Jupyter token")?;
    if let Some(proxy) = config.proxy.as_mut() {
        restore_saved_secret(
            &mut proxy.password,
            credentials.proxy_password,
            "proxy password",
        )?;
    }
    Ok(())
}

fn restore_saved_secret(
    field: &mut Option<String>,
    saved: Option<String>,
    label: &str,
) -> Result<(), AppError> {
    if field.as_deref() == Some(REDACTED_SECRET) {
        let secret = saved.filter(|s| !s.is_empty()).ok_or_else(|| {
            AppError::JupyterAuth(format!(
                "Saved {label} unavailable. Check keychain access or edit the server to re-enter it."
            ))
        })?;
        *field = Some(secret);
    }
    Ok(())
}

/// Save credentials for the next connection without touching the live client.
#[tauri::command]
pub async fn jupyter_save_server_credentials(
    server_id: String,
    token: Option<String>,
    proxy_password: Option<String>,
) -> Result<(), AppError> {
    if remote::is_managed(&server_id)
        || colab::is_managed(&server_id)
        || server_id == crate::jupyter::local::LOCAL_SERVER_ID
    {
        return Err(AppError::Other(
            "Managed servers use generated credentials.".into(),
        ));
    }
    let token = token.filter(|value| value != REDACTED_SECRET);
    let proxy_password = proxy_password.filter(|value| value != REDACTED_SECRET);
    if token.is_some() || proxy_password.is_some() {
        apply_server_credentials(&server_id, token, proxy_password).map_err(AppError::Other)?;
    }
    Ok(())
}

/// Connect to a remote Jupyter server.
#[tauri::command]
pub async fn jupyter_connect(
    state: State<'_, AppState>,
    app: AppHandle,
    mut config: JupyterServerConfig,
) -> Result<ServerConnection, AppError> {
    if remote::is_managed(&config.id) || config.remote_launch.is_some() {
        return Err(AppError::JupyterConnection(
            "Start this managed Jupyter server through its SSH launch profile.".into(),
        ));
    }
    if colab::is_managed(&config.id) || config.colab.is_some() {
        return Err(AppError::JupyterConnection(
            "Connect to this Google Colab server through its Colab runtime profile.".into(),
        ));
    }
    resolve_and_persist_server_secrets(&mut config)?;
    connect_server(state, app, config, None, None, None).await
}

async fn connect_server(
    state: State<'_, AppState>,
    app: AppHandle,
    config: JupyterServerConfig,
    ssh: Option<Arc<SshTunnel>>,
    custom_headers: Option<DynamicHeaders>,
    colab_session: Option<ColabRuntimeSession>,
) -> Result<ServerConnection, AppError> {
    // Emit connecting status
    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({
            "server_id": &config.id,
            "status": "connecting",
        }),
    );

    let setup = async {
        let ssh = match ssh {
            Some(ssh) => Some(ssh),
            None => SshTunnel::for_proxy(config.proxy.as_ref()).await?,
        };
        let client = match custom_headers {
            Some(headers) => JupyterClient::with_dynamic_headers(
                &config,
                ssh.as_deref(),
                headers,
                config.colab.is_none(),
            )?,
            None => JupyterClient::new(&config, ssh.as_deref())?,
        };
        Ok::<_, AppError>((client, ssh))
    };
    let (client, ssh) = match setup.await {
        Ok(connection) => connection,
        Err(error) => {
            let _ = app.emit(
                "jupyter:connection",
                serde_json::json!({
                    "server_id": &config.id,
                    "status": "error",
                    "message": error.to_string(),
                }),
            );
            return Err(error);
        }
    };

    // Test the connection by fetching server info
    let server_info = match client.get_server_info().await {
        Ok(info) => Some(info),
        Err(e) => {
            let error_msg = e.to_string();
            let _ = app.emit(
                "jupyter:connection",
                serde_json::json!({
                    "server_id": &config.id,
                    "status": "error",
                    "message": &error_msg,
                }),
            );

            // Still store the connection so user can retry
            let mut connections = state.connections.write().await;
            connections.insert(
                config.id.clone(),
                ManagedConnection {
                    // A failed SSH connection releases its tunnel. Keep its saved
                    // configuration available for the JupyterHub restart flow.
                    client: ssh.is_none().then_some(client),
                    status: ConnectionStatus::Error,
                    server_info: None,
                    config: config.clone(),
                    ssh: None,
                    colab: None,
                    monitor: None,
                    error_message: Some(error_msg.clone()),
                },
            );

            return Err(AppError::JupyterConnection(error_msg));
        }
    };

    let mut connection = ManagedConnection {
        client: Some(client),
        status: ConnectionStatus::Connected,
        server_info,
        config,
        ssh,
        colab: colab_session,
        monitor: None,
        error_message: None,
    };
    let connection_info = connection.info();
    let id = connection.config.id.clone();
    let mut connections = state.connections.write().await;
    connection.monitor = ConnectionMonitor::start(&state, app.clone(), &connection);
    connections.insert(id.clone(), connection);
    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({ "server_id": &id, "status": "connected" }),
    );

    // Set as active server if it's the first connection
    let mut active_id = state.active_server_id.write().await;
    if active_id.is_none() {
        *active_id = Some(id);
    }

    Ok(connection_info)
}

/// Detect an installed local Jupyter entry point without launching a server.
#[tauri::command]
pub async fn jupyter_detect_local(
) -> Result<Option<crate::jupyter::local::LocalInstallation>, AppError> {
    Ok(crate::jupyter::local::detect().await)
}

/// Start one owned local process and connect through the normal connection flow.
#[tauri::command]
pub async fn jupyter_start_local(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ServerConnection, AppError> {
    let mut owned = state.local_jupyter.server.lock().await;
    if let Some(server) = owned.as_mut() {
        if server.child.try_wait()?.is_some() {
            *owned = None;
        }
    }
    if owned.is_none() {
        let installation = crate::jupyter::local::detect().await.ok_or_else(|| {
            AppError::JupyterConnection(
                "未检测到本地 Jupyter，请先运行 python -m pip install jupyterlab，然后重新检测。"
                    .into(),
            )
        })?;
        *owned = Some(crate::jupyter::local::launch(&installation).await?);
    }
    let config = owned.as_ref().unwrap().config.clone();
    match jupyter_connect(state.clone(), app, config.clone()).await {
        Ok(connection) => {
            *state.active_server_id.write().await = Some(config.id);
            Ok(connection)
        }
        Err(error) => {
            if let Some(mut server) = owned.take() {
                let _ = server.child.kill().await;
            }
            state.connections.write().await.remove(&config.id);
            Err(error)
        }
    }
}

/// Start Jupyter on an SSH host and connect using the same SSH session.
#[tauri::command]
pub async fn jupyter_start_remote(
    state: State<'_, AppState>,
    app: AppHandle,
    launch: RemoteJupyterLaunch,
    name: Option<String>,
    server_id: Option<String>,
) -> Result<ServerConnection, AppError> {
    let launch = RemoteJupyterLaunch {
        alias: launch.alias.trim().to_string(),
        python: match launch.python.trim() {
            "" => "python3".into(),
            executable => executable.to_string(),
        },
    };
    let id = match server_id {
        Some(id) if remote::is_managed(&id) => id,
        Some(_) => return Err(AppError::Other("Invalid managed SSH server ID.".into())),
        None => remote::server_id(&launch),
    };
    let _operation = state.remote_jupyter_operations.lock().await;

    let existing = state
        .connections
        .read()
        .await
        .get(&id)
        .and_then(|connection| {
            Some((
                connection.ssh.clone()?,
                connection.client.clone()?,
                connection.info(),
            ))
        });
    if let Some((ssh, client, connection)) = existing {
        if connection.config.remote_launch.as_ref() == Some(&launch)
            && ssh.is_running().await
            && matches!(
                tokio::time::timeout(std::time::Duration::from_secs(2), client.get_server_info())
                    .await,
                Ok(Ok(_))
            )
        {
            let connection = if connection.status == ConnectionStatus::Disconnected {
                connect_server(state.clone(), app, connection.config, Some(ssh), None, None).await?
            } else {
                connection
            };
            *state.active_server_id.write().await = Some(id);
            return Ok(connection);
        }
        state.connections.write().await.remove(&id);
        ssh.stop_remote().await;
    }

    let (mut config, ssh) = remote::launch(launch, name).await?;
    config.id = id.clone();
    let result = connect_server(state.clone(), app, config, Some(ssh.clone()), None, None).await;
    match result {
        Ok(connection) => {
            *state.active_server_id.write().await = Some(id);
            Ok(connection)
        }
        Err(error) => {
            state.connections.write().await.remove(&id);
            ssh.stop_remote().await;
            Err(error)
        }
    }
}

/// Log into a JupyterHub/TLJH server using username and password, obtain a token,
/// check/spawn the user's server, and connect to it.
#[tauri::command]
pub async fn jupyter_hub_login(
    state: State<'_, AppState>,
    app: AppHandle,
    mut req: JupyterHubLoginRequest,
) -> Result<ServerConnection, AppError> {
    let mut base_url = req.url.trim().trim_end_matches('/').to_string();
    if base_url.ends_with("/hub") {
        base_url = base_url.strip_suffix("/hub").unwrap().to_string();
    }

    let id = req
        .id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if remote::is_managed(&id) {
        return Err(AppError::JupyterConnection(
            "Invalid JupyterHub server ID.".into(),
        ));
    }
    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({
            "server_id": &id,
            "status": "connecting",
            "message": "Authenticating with JupyterHub..."
        }),
    );

    let mut config = JupyterServerConfig {
        id: id.clone(),
        name: req
            .name
            .take()
            .unwrap_or_else(|| format!("{} @ {}", req.username, base_url)),
        base_url: base_url.clone(),
        token: None,
        proxy: req.proxy.take(),
        remote_launch: None,
        colab: None,
    };
    if config
        .proxy
        .as_ref()
        .and_then(|proxy| proxy.password.as_deref())
        == Some(REDACTED_SECRET)
    {
        resolve_and_persist_server_secrets(&mut config)?;
    }
    let ssh = SshTunnel::for_proxy(config.proxy.as_ref()).await?;
    let http = build_http_client(config.proxy.as_ref(), ssh.as_deref())?;

    // Step 1: Request token (JupyterHub 2.0+ standard endpoint first, then legacy 1.x fallback)
    let token_url_v2 = format!("{}/hub/api/users/{}/tokens", base_url, req.username);
    let auth_body_v2 = serde_json::json!({
        "auth": {
            "username": req.username,
            "password": req.password,
        },
        "note": "LabNexus Desktop"
    });

    let mut res = http
        .post(&token_url_v2)
        .json(&auth_body_v2)
        .send()
        .await
        .map_err(|e| {
            AppError::JupyterConnection(format!("Failed to connect to JupyterHub: {}", e))
        })?;

    // If 404 Not Found, fallback to legacy endpoint /hub/api/authorizations/token
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        let token_url_v1 = format!("{}/hub/api/authorizations/token", base_url);
        let auth_body_v1 = serde_json::json!({
            "username": req.username,
            "password": req.password,
        });
        if let Ok(res_v1) = http.post(&token_url_v1).json(&auth_body_v1).send().await {
            res = res_v1;
        }
    }

    let status = res.status();
    if !status.is_success() {
        let err_text = res
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        let msg = format!(
            "JupyterHub login failed (HTTP {}): {}",
            status.as_u16(),
            err_text
        );
        let _ = app.emit(
            "jupyter:connection",
            serde_json::json!({
                "server_id": &id,
                "status": "error",
                "message": &msg
            }),
        );
        return Err(AppError::JupyterConnection(msg));
    }

    let res_json: serde_json::Value = res
        .json()
        .await
        .map_err(|e| AppError::Serialization(format!("Failed to parse token response: {}", e)))?;

    let token = res_json
        .get("token")
        .and_then(|t| t.as_str())
        .ok_or_else(|| AppError::JupyterConnection("No token returned by JupyterHub".to_string()))?
        .to_string();

    // Step 2: Check & spawn user server
    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({
            "server_id": &id,
            "status": "connecting",
            "message": "Checking server status..."
        }),
    );

    let user_url = format!("{}/hub/api/users/{}", base_url, req.username);
    let mut server_path = format!("/user/{}/", req.username);
    let mut is_ready = false;

    // Check user model
    if let Ok(user_res) = http
        .get(&user_url)
        .header("Authorization", format!("token {}", token))
        .send()
        .await
    {
        if user_res.status().is_success() {
            if let Ok(user_data) = user_res.json::<serde_json::Value>().await {
                // Check if any server is ready
                if let Some(servers) = user_data.get("servers").and_then(|s| s.as_object()) {
                    for (_, srv) in servers {
                        if srv.get("ready").and_then(|r| r.as_bool()) == Some(true) {
                            is_ready = true;
                            if let Some(url) = srv.get("url").and_then(|u| u.as_str()) {
                                server_path = url.to_string();
                            }
                            break;
                        }
                    }
                }
            }
        }
    }

    // If not ready, spawn server
    if !is_ready {
        let _ = app.emit(
            "jupyter:connection",
            serde_json::json!({
                "server_id": &id,
                "status": "connecting",
                "message": "Spawning Jupyter server..."
            }),
        );

        let spawn_url = format!("{}/hub/api/users/{}/servers/", base_url, req.username);
        let _ = http
            .post(&spawn_url)
            .header("Authorization", format!("token {}", token))
            .send()
            .await;

        // Poll for ready status up to 30 times (30s)
        for _ in 0..30 {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            if let Ok(user_res) = http
                .get(&user_url)
                .header("Authorization", format!("token {}", token))
                .send()
                .await
            {
                if user_res.status().is_success() {
                    if let Ok(user_data) = user_res.json::<serde_json::Value>().await {
                        if let Some(servers) = user_data.get("servers").and_then(|s| s.as_object())
                        {
                            for (_, srv) in servers {
                                if srv.get("ready").and_then(|r| r.as_bool()) == Some(true) {
                                    is_ready = true;
                                    if let Some(url) = srv.get("url").and_then(|u| u.as_str()) {
                                        server_path = url.to_string();
                                    }
                                    break;
                                }
                            }
                        }
                        if is_ready {
                            break;
                        }
                    }
                }
            }
        }
    }

    config.base_url = format!("{}{}", base_url, server_path.trim_end_matches('/'));
    config.token = Some(token);
    resolve_and_persist_server_secrets(&mut config)?;

    // Connect using normal jupyter_connect flow
    connect_server(state, app, config, ssh, None, None).await
}

// ─── Google Colab Commands ─────────────────────────────────────────────

/// Get the current Google Colab authentication and OAuth client configuration status.
#[tauri::command]
pub async fn jupyter_colab_status() -> Result<ColabAuthStatus, AppError> {
    colab::auth_status().await
}

/// Save Google OAuth Desktop App client credentials (manual fields or downloaded JSON).
#[tauri::command]
pub async fn jupyter_colab_save_client_config(
    client_id: Option<String>,
    client_secret: Option<String>,
    credentials_json: Option<String>,
) -> Result<ColabAuthStatus, AppError> {
    colab::save_client_config(client_id, client_secret, credentials_json).await
}

/// Start Google OAuth 2.0 (PKCE) loopback login in the system browser.
#[tauri::command]
pub async fn jupyter_colab_login(
    app: AppHandle,
    proxy: Option<ProxyConfig>,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let url = colab::start_login(app.clone(), proxy).await?;
    if app.opener().open_url(url, None::<&str>).is_err() {
        colab::cancel_login().await;
        return Err(AppError::JupyterAuth(
            "Unable to open the system browser for Google Colab sign-in.".into(),
        ));
    }
    Ok(())
}

/// Cancel an in-progress Google Colab OAuth sign-in.
#[tauri::command]
pub async fn jupyter_colab_cancel_login() -> Result<(), AppError> {
    colab::cancel_login().await;
    Ok(())
}

/// Sign out of Google Colab and clear stored OAuth tokens from Keychain.
#[tauri::command]
pub async fn jupyter_colab_logout() -> Result<ColabAuthStatus, AppError> {
    colab::logout().await
}

/// List currently assigned Google Colab runtimes for the signed-in account.
#[tauri::command]
pub async fn jupyter_colab_list_runtimes(
    proxy: Option<ProxyConfig>,
) -> Result<Vec<ColabAssignment>, AppError> {
    colab::list_assignments(proxy.as_ref()).await
}

/// Allocate or attach to a Google Colab runtime and connect through the standard Jupyter flow.
#[tauri::command]
pub async fn jupyter_colab_connect(
    state: State<'_, AppState>,
    app: AppHandle,
    req: ColabConnectRequest,
) -> Result<ServerConnection, AppError> {
    let ssh = SshTunnel::for_proxy(req.proxy.as_ref()).await?;
    let http = build_http_client(req.proxy.as_ref(), ssh.as_deref())?;
    let runtime = colab::assign_or_attach_runtime(&http, &req).await?;

    let id = match req.server_id {
        Some(id) if colab::is_managed(&id) => id,
        Some(_) => return Err(AppError::Other("Invalid managed Colab server ID.".into())),
        None => colab::server_id(
            &runtime.notebook_hash,
            &runtime.variant,
            runtime.accelerator.as_deref(),
        ),
    };

    let headers: DynamicHeaders = Arc::new(std::sync::RwLock::new(colab::build_runtime_headers(
        &runtime.proxy_token,
    )));
    let session = colab::start_runtime_session(
        runtime.endpoint.clone(),
        runtime.token_expires_in_secs,
        headers.clone(),
        req.proxy.clone(),
        ssh.clone(),
    );
    let config = colab::build_server_config(id.clone(), req.name, &runtime, req.proxy);
    let connection = connect_server(
        state.clone(),
        app,
        config,
        ssh,
        Some(headers),
        Some(session),
    )
    .await?;
    *state.active_server_id.write().await = Some(id);
    Ok(connection)
}

/// Unassign (terminate) a Google Colab runtime to release GPU/TPU quota.
#[tauri::command]
pub async fn jupyter_colab_unassign(
    state: State<'_, AppState>,
    app: AppHandle,
    server_id: Option<String>,
    endpoint: Option<String>,
    proxy: Option<ProxyConfig>,
) -> Result<(), AppError> {
    let mut resolved_endpoint = endpoint.filter(|value| !value.trim().is_empty());
    let mut resolved_proxy = proxy;

    if let Some(ref sid) = server_id {
        let existing = {
            let connections = state.connections.read().await;
            connections.get(sid).map(|conn| {
                (
                    conn.colab
                        .as_ref()
                        .map(|c| c.endpoint.clone())
                        .or_else(|| conn.config.colab.as_ref().and_then(|c| c.endpoint.clone())),
                    conn.config.proxy.clone(),
                )
            })
        };
        if let Some((ep, prx)) = existing {
            if resolved_endpoint.is_none() {
                resolved_endpoint = ep;
            }
            if resolved_proxy.is_none() {
                resolved_proxy = prx;
            }
        }
        jupyter_disconnect(state, app, sid.clone()).await?;
    }

    if let Some(ep) = resolved_endpoint {
        colab::unassign_runtime(&ep, resolved_proxy.as_ref()).await?;
    }
    Ok(())
}

/// Disconnect from a Jupyter server.
#[tauri::command]
pub async fn jupyter_disconnect(
    state: State<'_, AppState>,
    app: AppHandle,
    server_id: String,
) -> Result<(), AppError> {
    if server_id == crate::jupyter::local::LOCAL_SERVER_ID {
        state.local_jupyter.stop().await?;
    }
    let _remote_operation = if remote::is_managed(&server_id) {
        Some(state.remote_jupyter_operations.lock().await)
    } else {
        None
    };
    let connection = {
        let mut connections = state.connections.write().await;
        let connection = connections.remove(&server_id);
        let mut active_id = state.active_server_id.write().await;
        if active_id.as_ref() == Some(&server_id) {
            *active_id = connections.keys().next().cloned();
        }
        connection
    };
    if let Some(connection) = connection {
        if connection.config.remote_launch.is_some() {
            if let Some(ssh) = connection.ssh {
                ssh.stop_remote().await;
            }
        }
    }

    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({
            "server_id": &server_id,
            "status": "disconnected",
        }),
    );

    Ok(())
}

/// List all server connections.
#[tauri::command]
pub async fn jupyter_list_servers(
    state: State<'_, AppState>,
) -> Result<Vec<ServerConnection>, AppError> {
    Ok(state.get_all_connections().await)
}

/// Set the active server.
#[tauri::command]
pub async fn jupyter_set_active(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<(), AppError> {
    let connections = state.connections.read().await;
    if !connections.contains_key(&server_id) {
        return Err(AppError::ServerNotFound(server_id));
    }
    drop(connections);

    let mut active_id = state.active_server_id.write().await;
    *active_id = Some(server_id);
    Ok(())
}

/// Restart a stopped JupyterHub server from a Hub spawn URL and reconnect.
#[tauri::command]
pub async fn jupyter_restart_hub_server(
    state: State<'_, AppState>,
    app: AppHandle,
    server_id: String,
    restart_url: String,
) -> Result<ServerConnection, AppError> {
    let (config, ssh) = {
        let connections = state.connections.read().await;
        connections
            .get(&server_id)
            .map(|connection| (connection.config.clone(), connection.ssh.clone()))
            .ok_or_else(|| AppError::ServerNotFound(server_id.clone()))?
    };
    if config.remote_launch.is_some() {
        return Err(AppError::JupyterConnection(
            "Restart this managed Jupyter server through its SSH launch profile.".into(),
        ));
    }
    let token = config.token.clone().ok_or_else(|| {
        AppError::JupyterAuth("Restarting a JupyterHub server requires a saved token".to_string())
    })?;
    let target = parse_hub_spawn_target(&restart_url)?;
    let ssh = match ssh {
        Some(ssh) => Some(ssh),
        None => SshTunnel::for_proxy(config.proxy.as_ref()).await?,
    };
    let http = build_http_client(config.proxy.as_ref(), ssh.as_deref())?;

    let _ = app.emit(
        "jupyter:connection",
        serde_json::json!({
            "server_id": &server_id,
            "status": "connecting",
            "message": "Restarting JupyterHub server..."
        }),
    );

    let spawn_res = http
        .post(target.spawn_api_url())
        .header("Authorization", format!("token {}", token))
        .send()
        .await
        .map_err(|e| AppError::JupyterConnection(format!("Failed to restart server: {}", e)))?;
    let spawn_status = spawn_res.status();
    if !spawn_status.is_success()
        && spawn_status != reqwest::StatusCode::BAD_REQUEST
        && spawn_status != reqwest::StatusCode::CONFLICT
    {
        let body = spawn_res
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(AppError::JupyterConnection(format!(
            "Failed to restart server (HTTP {}): {}",
            spawn_status.as_u16(),
            body
        )));
    }

    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if hub_server_is_ready(&http, &target, &token).await {
            return connect_server(state, app, config, ssh, None, None).await;
        }
    }

    Err(AppError::JupyterConnection(
        "Timed out waiting for JupyterHub server to restart".to_string(),
    ))
}

// ─── Contents API Commands ─────────────────────────────────────────────

/// List files and directories at a given path.
#[tauri::command]
pub async fn jupyter_list_contents(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.list_contents(&path).await
}

/// Open/read a file or notebook.
#[tauri::command]
pub async fn jupyter_get_content(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.get_content(&path).await
}

/// Save a file or notebook.
#[tauri::command]
pub async fn jupyter_save_content(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
    content: serde_json::Value,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.save_content(&path, &content).await
}

/// Save a notebook snapshot as a new file on its Jupyter server.
#[tauri::command]
pub async fn jupyter_save_notebook_as(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
    content: serde_json::Value,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.save_notebook_as(&path, &content).await
}

/// Create a new file, notebook, or directory.
#[tauri::command]
pub async fn jupyter_create_content(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
    content_type: String,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.create_content(&path, &content_type).await
}

/// Rename or move a file, notebook, or directory.
#[tauri::command]
pub async fn jupyter_rename_content(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
    new_path: String,
) -> Result<ContentItem, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.rename_content(&path, &new_path).await
}

/// Delete a file or directory.
#[tauri::command]
pub async fn jupyter_delete_content(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.delete_content(&path).await
}

// ─── Kernel Commands ───────────────────────────────────────────────────

#[tauri::command]
pub async fn jupyter_list_kernel_specs(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> Result<KernelSpecList, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.list_kernel_specs().await
}

/// List running kernels.
#[tauri::command]
pub async fn jupyter_list_kernels(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> Result<Vec<KernelInfo>, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.list_kernels().await
}

/// Start a new kernel.
#[tauri::command]
pub async fn jupyter_start_kernel(
    state: State<'_, AppState>,
    server_id: Option<String>,
    kernel_name: String,
) -> Result<KernelInfo, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.start_kernel(&kernel_name).await
}

/// Shutdown a kernel.
#[tauri::command]
pub async fn jupyter_shutdown_kernel(
    state: State<'_, AppState>,
    server_id: Option<String>,
    kernel_id: String,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.shutdown_kernel(&kernel_id).await
}

/// Interrupt a running kernel.
#[tauri::command]
pub async fn jupyter_interrupt_kernel(
    state: State<'_, AppState>,
    server_id: Option<String>,
    kernel_id: String,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.interrupt_kernel(&kernel_id).await
}

/// Restart a kernel.
#[tauri::command]
pub async fn jupyter_restart_kernel(
    state: State<'_, AppState>,
    server_id: Option<String>,
    kernel_id: String,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.restart_kernel(&kernel_id).await
}

// ─── Session Commands ──────────────────────────────────────────────────

/// List active sessions.
#[tauri::command]
pub async fn jupyter_list_sessions(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> Result<Vec<SessionInfo>, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.list_sessions().await
}

/// Create a session (open notebook with kernel).
#[tauri::command]
pub async fn jupyter_create_session(
    state: State<'_, AppState>,
    server_id: Option<String>,
    path: String,
    kernel_name: String,
    switch_existing: Option<bool>,
) -> Result<SessionInfo, AppError> {
    log::info!(
        "[KernelCmd] Creating session for notebook '{}' with kernel '{}'",
        path,
        kernel_name
    );
    let client = get_client(&state, server_id.as_deref()).await?;
    let mut session = client.create_session(&path, &kernel_name).await?;
    if switch_existing == Some(true) && session.kernel.name != kernel_name {
        session = client
            .switch_session_kernel(&session.id, &kernel_name)
            .await?;
    }
    log::info!(
        "[KernelCmd] Session created: id={}, kernel_id={}",
        session.id,
        session.kernel.id
    );
    Ok(session)
}

// ─── Kernel WebSocket Commands ─────────────────────────────────────────

/// Connect to a kernel's WebSocket channel for real-time execution and streaming.
#[tauri::command]
pub async fn jupyter_connect_kernel_ws(
    state: State<'_, AppState>,
    app: AppHandle,
    kernel_id: String,
    server_id: Option<String>,
    on_message: tauri::ipc::Channel<serde_json::Value>,
) -> Result<(), AppError> {
    log::info!(
        "[KernelCmd] Connecting kernel WebSocket for kernel_id={}",
        kernel_id
    );
    let client = get_client(&state, server_id.as_deref()).await?;
    let ws_url = client.kernel_ws_url(&kernel_id)?;
    log::debug!(
        "[KernelCmd] Kernel WebSocket URL: {}",
        crate::jupyter::ws::redact_url_query(&ws_url)
    );

    // Retrieve the server config
    let connections = state.connections.read().await;
    let conn = connections
        .get(client.server_id())
        .ok_or_else(|| AppError::ServerNotFound(client.server_id().to_string()))?;
    let config = conn.websocket_config();
    let headers = conn.websocket_headers();
    drop(connections);

    state
        .kernel_ws
        .connect(app, &config, &headers, &kernel_id, &ws_url, on_message)
        .await
}

/// Send a JSON message to a connected kernel WebSocket.
#[tauri::command]
pub async fn jupyter_send_kernel_msg(
    state: State<'_, AppState>,
    kernel_id: String,
    msg: serde_json::Value,
) -> Result<(), AppError> {
    let msg_type = msg
        .get("header")
        .and_then(|h| h.get("msg_type"))
        .and_then(|t| t.as_str())
        .unwrap_or("unknown");
    log::debug!("[KernelCmd] Sending {} to kernel {}", msg_type, kernel_id);
    let msg_str = serde_json::to_string(&msg)
        .map_err(|e| AppError::Serialization(format!("Failed to serialize message: {}", e)))?;
    log::debug!("[KernelCmd] Message payload: {} bytes", msg_str.len());
    match state.kernel_ws.send_message(&kernel_id, msg_str).await {
        Ok(()) => {
            log::info!("[KernelCmd] Sent {} to kernel {}", msg_type, kernel_id);
            Ok(())
        }
        Err(e) => {
            log::error!(
                "[KernelCmd] Failed to send {} to kernel {}: {}",
                msg_type,
                kernel_id,
                e
            );
            Err(e)
        }
    }
}

/// Disconnect from a kernel WebSocket.
#[tauri::command]
pub async fn jupyter_disconnect_kernel_ws(
    state: State<'_, AppState>,
    kernel_id: String,
) -> Result<(), AppError> {
    state.kernel_ws.disconnect(&kernel_id).await;
    Ok(())
}

// ─── Terminal Commands ─────────────────────────────────────────────────

/// List active terminal sessions.
#[tauri::command]
pub async fn jupyter_list_terminals(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> Result<Vec<TerminalInfo>, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.list_terminals().await
}

/// Create a new terminal session.
#[tauri::command]
pub async fn jupyter_create_terminal(
    state: State<'_, AppState>,
    server_id: Option<String>,
    cwd: Option<String>,
) -> Result<TerminalInfo, AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.create_terminal(cwd.as_deref()).await
}

/// Delete a terminal session.
#[tauri::command]
pub async fn jupyter_delete_terminal(
    state: State<'_, AppState>,
    server_id: Option<String>,
    name: String,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    client.delete_terminal(&name).await
}

/// Connect to a terminal WebSocket channel.
#[tauri::command]
pub async fn jupyter_connect_terminal(
    state: State<'_, AppState>,
    app: AppHandle,
    name: String,
    server_id: Option<String>,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    let ws_url = client.terminal_ws_url(&name)?;

    let connections = state.connections.read().await;
    let conn = connections
        .get(client.server_id())
        .ok_or_else(|| AppError::ServerNotFound(client.server_id().to_string()))?;
    let config = conn.websocket_config();
    let headers = conn.websocket_headers();
    drop(connections);

    state
        .terminal_ws
        .connect(app, &config, &headers, &name, &ws_url)
        .await
}

/// Send input (stdin) to a connected terminal WebSocket.
#[tauri::command]
pub async fn jupyter_send_terminal_input(
    state: State<'_, AppState>,
    name: String,
    data: String,
    server_id: Option<String>,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    state
        .terminal_ws
        .send_input(client.server_id(), &name, &data)
        .await
}

/// Resize a connected terminal WebSocket.
#[tauri::command]
pub async fn jupyter_resize_terminal(
    state: State<'_, AppState>,
    name: String,
    rows: u32,
    cols: u32,
    server_id: Option<String>,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    state
        .terminal_ws
        .resize(client.server_id(), &name, rows, cols)
        .await
}

/// Disconnect from a terminal WebSocket.
#[tauri::command]
pub async fn jupyter_disconnect_terminal(
    state: State<'_, AppState>,
    name: String,
    server_id: Option<String>,
) -> Result<(), AppError> {
    let client = get_client(&state, server_id.as_deref()).await?;
    state
        .terminal_ws
        .disconnect(client.server_id(), &name)
        .await;
    Ok(())
}

// ─── Helpers ───────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
struct HubSpawnTarget {
    base_url: String,
    username: String,
    server_name: Option<String>,
}

impl HubSpawnTarget {
    fn user_api_url(&self) -> String {
        format!("{}/hub/api/users/{}", self.base_url, self.username)
    }

    fn spawn_api_url(&self) -> String {
        match &self.server_name {
            Some(server_name) => format!(
                "{}/hub/api/users/{}/servers/{}",
                self.base_url, self.username, server_name
            ),
            None => format!("{}/hub/api/users/{}/servers/", self.base_url, self.username),
        }
    }
}

fn parse_hub_spawn_target(restart_url: &str) -> Result<HubSpawnTarget, AppError> {
    let parsed = url::Url::parse(restart_url)
        .map_err(|e| AppError::JupyterConnection(format!("Invalid restart URL: {}", e)))?;
    let base_url = format!(
        "{}://{}",
        parsed.scheme(),
        parsed
            .host_str()
            .ok_or_else(|| AppError::JupyterConnection("Restart URL missing host".to_string()))?
    );
    let base_url = match parsed.port() {
        Some(port) => format!("{}:{}", base_url, port),
        None => base_url,
    };
    let segments: Vec<_> = parsed
        .path_segments()
        .ok_or_else(|| AppError::JupyterConnection("Restart URL missing path".to_string()))?
        .collect();
    let spawn_index = segments
        .windows(2)
        .position(|window| window == ["hub", "spawn"])
        .ok_or_else(|| {
            AppError::JupyterConnection("Restart URL is not a JupyterHub spawn URL".to_string())
        })?;
    let username = segments
        .get(spawn_index + 2)
        .filter(|segment| !segment.is_empty())
        .ok_or_else(|| AppError::JupyterConnection("Restart URL missing username".to_string()))?
        .to_string();
    let server_name = segments
        .get(spawn_index + 3)
        .filter(|segment| !segment.is_empty())
        .map(|segment| segment.to_string());

    Ok(HubSpawnTarget {
        base_url,
        username,
        server_name,
    })
}

async fn hub_server_is_ready(http: &reqwest::Client, target: &HubSpawnTarget, token: &str) -> bool {
    let Ok(response) = http
        .get(target.user_api_url())
        .header("Authorization", format!("token {}", token))
        .send()
        .await
    else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }

    let Ok(user_data) = response.json::<serde_json::Value>().await else {
        return false;
    };
    let Some(servers) = user_data.get("servers").and_then(|value| value.as_object()) else {
        return false;
    };

    match &target.server_name {
        Some(server_name) => {
            servers
                .get(server_name)
                .and_then(|server| server.get("ready"))
                .and_then(|ready| ready.as_bool())
                == Some(true)
        }
        None => servers
            .values()
            .any(|server| server.get("ready").and_then(|ready| ready.as_bool()) == Some(true)),
    }
}

/// Get a client for the specified server, or the active server if unspecified.
async fn get_client(state: &AppState, server_id: Option<&str>) -> Result<JupyterClient, AppError> {
    match server_id {
        Some(id) => state
            .get_client(id)
            .await
            .ok_or_else(|| AppError::ServerNotFound(id.to_string())),
        None => state.active_client().await.ok_or(AppError::NotConnected),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_secret_requires_a_value_only_for_marked_fields() {
        let mut field = Some(REDACTED_SECRET.to_string());
        for missing in [None, Some(String::new())] {
            assert!(matches!(
                restore_saved_secret(&mut field, missing, "token"),
                Err(AppError::JupyterAuth(_))
            ));
            assert_eq!(field.as_deref(), Some(REDACTED_SECRET));
        }
        restore_saved_secret(&mut field, Some("stored".into()), "token").unwrap();
        assert_eq!(field.as_deref(), Some("stored"));
        restore_saved_secret(&mut field, None, "token").unwrap();
        assert_eq!(field.as_deref(), Some("stored"));
        let mut anonymous = None;
        restore_saved_secret(&mut anonymous, Some("unused".into()), "token").unwrap();
        assert!(anonymous.is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "creates disposable items in the macOS login keychain"]
    fn migrates_legacy_credentials_and_preserves_the_unchanged_field() {
        use security_framework::passwords::set_generic_password;

        struct TestServer(String);
        impl Drop for TestServer {
            fn drop(&mut self) {
                for kind in ["token", "proxy", "server"] {
                    let _ = crate::secrets::save_secret(
                        JUPYTER_KEYCHAIN_SERVICE,
                        &format!("{kind}:{}", self.0),
                        "",
                    );
                }
            }
        }

        let server = TestServer(format!("credential-test-{}", uuid::Uuid::new_v4()));
        let token_account = format!("token:{}", server.0);
        let proxy_account = format!("proxy:{}", server.0);
        set_generic_password(JUPYTER_KEYCHAIN_SERVICE, &token_account, b"test-token").unwrap();
        set_generic_password(JUPYTER_KEYCHAIN_SERVICE, &proxy_account, b"test-password").unwrap();

        let migrated = apply_server_credentials(&server.0, None, None).unwrap();
        assert_eq!(migrated.token.as_deref(), Some("test-token"));
        assert_eq!(migrated.proxy_password.as_deref(), Some("test-password"));
        for account in [token_account, proxy_account] {
            assert!(!crate::secrets::has_secret(JUPYTER_KEYCHAIN_SERVICE, &account).unwrap());
        }

        apply_server_credentials(&server.0, None, Some(String::new())).unwrap();
        let updated = apply_server_credentials(&server.0, None, None).unwrap();
        assert_eq!(updated.token.as_deref(), Some("test-token"));
        assert!(updated.proxy_password.is_none());
    }

    #[test]
    fn hub_spawn_url_converts_to_default_server_api_paths() {
        let target = parse_hub_spawn_target("https://ius16.dataincity.com/hub/spawn/wlx")
            .expect("spawn URL should parse");

        assert_eq!(target.base_url, "https://ius16.dataincity.com");
        assert_eq!(target.username, "wlx");
        assert_eq!(target.server_name, None);
        assert_eq!(
            target.user_api_url(),
            "https://ius16.dataincity.com/hub/api/users/wlx"
        );
        assert_eq!(
            target.spawn_api_url(),
            "https://ius16.dataincity.com/hub/api/users/wlx/servers/"
        );
    }
}
