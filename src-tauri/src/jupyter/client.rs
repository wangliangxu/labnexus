//! Jupyter Client — HTTP connection management with proxy support.
//!
//! Handles connecting to remote Jupyter servers, including through
//! SOCKS5 proxies (e.g., SSH -D tunnels) and HTTP proxies.

use reqwest::{Client, Proxy};
use std::sync::Arc;
use tokio::sync::Mutex;
use url::Url;

use crate::error::AppError;
use crate::jupyter::ssh::SshTunnel;
use crate::jupyter::types::*;

fn contents_api_path(path: &str) -> String {
    let path = path.trim_matches('/');
    if path.is_empty() {
        return "/api/contents".into();
    }
    let encoded_path = path
        .split('/')
        .map(|segment| {
            url::form_urlencoded::byte_serialize(segment.as_bytes())
                .collect::<String>()
                .replace('+', "%20")
        })
        .collect::<Vec<_>>()
        .join("/");
    format!("/api/contents/{encoded_path}")
}

/// Shared dynamic custom HTTP/WebSocket headers (e.g. Colab runtime proxy token).
pub type DynamicHeaders = Arc<std::sync::RwLock<Vec<(String, String)>>>;

/// A client for communicating with a single remote Jupyter server.
#[derive(Debug, Clone)]
pub struct JupyterClient {
    /// HTTP client (configured with proxy if needed).
    http: Client,
    /// Base URL of the Jupyter server.
    base_url: Url,
    /// Auth token for the server.
    token: Option<String>,
    /// Dynamic custom headers attached to every HTTP and WebSocket request.
    custom_headers: DynamicHeaders,
    /// Whether to append `?token=...` on WebSocket URLs.
    use_token_query: bool,
    /// Server ID (for multi-server management).
    server_id: String,
    /// Serialize Save As operations across clones of this server connection.
    notebook_copy_lock: Arc<Mutex<()>>,
}

/// Build a reqwest::Client configured with optional proxy support.
pub fn build_http_client(
    proxy_config: Option<&ProxyConfig>,
    ssh: Option<&SshTunnel>,
) -> Result<Client, AppError> {
    let mut client_builder = Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .connect_timeout(std::time::Duration::from_secs(10));

    let proxy_url = if let Some(ssh) = ssh {
        // Resolve Jupyter hostnames on the SSH server, including private DNS names.
        Some(format!("socks5h://{}", ssh.address()))
    } else if let Some(proxy_config) = proxy_config {
        Some(match proxy_config.proxy_type {
            ProxyType::Socks5 => {
                let mut url = Url::parse(&format!(
                    "socks5://{}:{}",
                    proxy_config.host, proxy_config.port
                ))
                .map_err(|error| AppError::Proxy(format!("Invalid SOCKS5 proxy: {error}")))?;
                if let (Some(user), Some(pass)) = (&proxy_config.username, &proxy_config.password) {
                    url.set_username(user)
                        .and_then(|_| url.set_password(Some(pass)))
                        .map_err(|_| AppError::Proxy("Invalid SOCKS5 proxy credentials".into()))?;
                }
                url.to_string()
            }
            ProxyType::Http => {
                format!("http://{}:{}", proxy_config.host, proxy_config.port)
            }
            ProxyType::Https => {
                format!("https://{}:{}", proxy_config.host, proxy_config.port)
            }
            ProxyType::Ssh => return Err(AppError::Proxy("SSH tunnel is unavailable".into())),
        })
    } else {
        None
    };

    if let Some(proxy_url) = proxy_url {
        let proxy = Proxy::all(&proxy_url)
            .map_err(|e| AppError::Proxy(format!("Failed to configure proxy: {}", e)))?;
        client_builder = client_builder.proxy(proxy);
    }

    client_builder
        .build()
        .map_err(|e| AppError::JupyterConnection(format!("Failed to build HTTP client: {}", e)))
}

impl JupyterClient {
    /// Create a new JupyterClient from a server configuration.
    pub fn new(config: &JupyterServerConfig, ssh: Option<&SshTunnel>) -> Result<Self, AppError> {
        Self::with_dynamic_headers(
            config,
            ssh,
            Arc::new(std::sync::RwLock::new(Vec::new())),
            true,
        )
    }

    /// Create a new JupyterClient with shared dynamic headers (e.g. for Colab runtimes).
    pub fn with_dynamic_headers(
        config: &JupyterServerConfig,
        ssh: Option<&SshTunnel>,
        custom_headers: DynamicHeaders,
        use_token_query: bool,
    ) -> Result<Self, AppError> {
        let base_url = Url::parse(&config.base_url)
            .map_err(|e| AppError::JupyterConnection(format!("Invalid URL: {}", e)))?;

        let http = if config.id == crate::jupyter::local::LOCAL_SERVER_ID {
            Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(30))
                .connect_timeout(std::time::Duration::from_secs(10))
                .build()?
        } else {
            build_http_client(config.proxy.as_ref(), ssh)?
        };

        Ok(JupyterClient {
            http,
            base_url,
            token: config.token.clone(),
            custom_headers,
            use_token_query,
            server_id: config.id.clone(),
            notebook_copy_lock: Arc::new(Mutex::new(())),
        })
    }

    /// Snapshot the current custom headers (for WebSocket handshakes).
    pub fn current_custom_headers(&self) -> Vec<(String, String)> {
        self.custom_headers
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// Get the server ID.
    pub fn server_id(&self) -> &str {
        &self.server_id
    }

    fn apply_auth(&self, mut req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if let Some(token) = &self.token {
            req = req.header("Authorization", format!("token {}", token));
        }
        if let Ok(headers) = self.custom_headers.read() {
            for (name, value) in headers.iter() {
                req = req.header(name.as_str(), value.as_str());
            }
        }
        req
    }

    /// Build a full URL for an API endpoint.
    fn api_url(&self, path: &str) -> Result<Url, AppError> {
        let base_str = self.base_url.as_str().trim_end_matches('/');
        let relative_path = path.trim_start_matches('/');
        let full_url_str = format!("{}/{}", base_str, relative_path);
        Url::parse(&full_url_str)
            .map_err(|e| AppError::JupyterConnection(format!("Failed to construct API URL: {}", e)))
    }

    /// Build a GET request with authentication.
    fn get(&self, path: &str) -> Result<reqwest::RequestBuilder, AppError> {
        let url = self.api_url(path)?;
        Ok(self.apply_auth(self.http.get(url)))
    }

    /// Build a POST request with authentication.
    fn post(&self, path: &str) -> Result<reqwest::RequestBuilder, AppError> {
        let url = self.api_url(path)?;
        Ok(self.apply_auth(self.http.post(url)))
    }

    /// Build a PUT request with authentication.
    fn put(&self, path: &str) -> Result<reqwest::RequestBuilder, AppError> {
        let url = self.api_url(path)?;
        Ok(self.apply_auth(self.http.put(url)))
    }

    /// Build a DELETE request with authentication.
    fn delete(&self, path: &str) -> Result<reqwest::RequestBuilder, AppError> {
        let url = self.api_url(path)?;
        Ok(self.apply_auth(self.http.delete(url)))
    }

    /// Build a PATCH request with authentication.
    fn patch(&self, path: &str) -> Result<reqwest::RequestBuilder, AppError> {
        let url = self.api_url(path)?;
        Ok(self.apply_auth(self.http.patch(url)))
    }

    /// Parse an API response, converting HTTP errors to AppError.
    async fn parse_response<T: serde::de::DeserializeOwned>(
        &self,
        response: reqwest::Response,
    ) -> Result<T, AppError> {
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        response
            .json::<T>()
            .await
            .map_err(|e| AppError::Serialization(format!("Failed to parse response: {}", e)))
    }

    // ─── Server Info ───────────────────────────────────────────────

    /// Test connection and retrieve server information.
    pub async fn get_server_info(&self) -> Result<ServerInfo, AppError> {
        let response = self.get("/api")?.send().await?;
        self.parse_response(response).await
    }

    // ─── Contents API ──────────────────────────────────────────────

    /// List contents of a directory.
    pub async fn list_contents(&self, path: &str) -> Result<ContentItem, AppError> {
        let api_path = contents_api_path(path);
        let response = self.get(&api_path)?.send().await?;
        self.parse_response(response).await
    }

    /// Get a specific file or notebook.
    pub async fn get_content(&self, path: &str) -> Result<ContentItem, AppError> {
        let api_path = contents_api_path(path);
        let response = self.get(&api_path)?.send().await?;
        self.parse_response(response).await
    }

    /// Save/update a file or notebook.
    pub async fn save_content(
        &self,
        path: &str,
        content: &serde_json::Value,
    ) -> Result<ContentItem, AppError> {
        let api_path = contents_api_path(path);
        let payload = if content.get("type").is_some() && content.get("content").is_some() {
            content.clone()
        } else if content.get("nbformat").is_some()
            || content.get("cells").is_some()
            || path.ends_with(".ipynb")
        {
            serde_json::json!({
                "type": "notebook",
                "format": "json",
                "content": content,
            })
        } else if content.is_string() {
            serde_json::json!({
                "type": "file",
                "format": "text",
                "content": content,
            })
        } else {
            content.clone()
        };
        let response = self.put(&api_path)?.json(&payload).send().await?;
        self.parse_response(response).await
    }

    /// Save the snapshot to a staging file, then let Jupyter reject conflicting renames.
    pub async fn save_notebook_as(
        &self,
        path: &str,
        content: &serde_json::Value,
    ) -> Result<ContentItem, AppError> {
        let path = path.trim_start_matches('/');
        if !path.ends_with(".ipynb")
            || path.split('/').any(|part| {
                part.is_empty()
                    || part == "."
                    || part == ".."
                    || part.contains('\\')
                    || part.chars().any(char::is_control)
            })
        {
            return Err(AppError::Other("Invalid Notebook path".into()));
        }

        let _copy_guard = self.notebook_copy_lock.lock().await;
        let target = format!("{}?content=0", contents_api_path(path));
        let response = self.get(&target)?.send().await?;
        let status = response.status();
        if status.is_success() {
            return Err(AppError::JupyterApi {
                status: 409,
                message: "A file or folder already exists at the destination.".into(),
            });
        }
        if status != reqwest::StatusCode::NOT_FOUND {
            return self.parse_response(response).await;
        }

        let directory = path.rsplit_once('/').map_or("", |(dir, _)| dir);
        let staging_name = format!("labnexus-save-as-{}.ipynb", uuid::Uuid::new_v4());
        let staging_path = if directory.is_empty() {
            staging_name
        } else {
            format!("{directory}/{staging_name}")
        };
        let result = async {
            self.save_content(&staging_path, content).await?;
            self.rename_content(&staging_path, path).await
        }
        .await;
        if result.is_err() {
            let _ = self.delete_content(&staging_path).await;
        }
        result
    }

    /// Create a new file, notebook, or directory.
    /// If `path` specifies a concrete target name (not empty and not ending with `/`),
    /// uses `PUT /api/contents/{path}` so the user-chosen name is preserved.
    /// Otherwise falls back to `POST /api/contents/{dir}` for untitled creation.
    pub async fn create_content(
        &self,
        path: &str,
        content_type: &str, // "notebook", "file", or "directory"
    ) -> Result<ContentItem, AppError> {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed == "/" || trimmed.ends_with('/') {
            let api_path = contents_api_path(trimmed);
            let body = serde_json::json!({ "type": content_type });
            let response = self.post(&api_path)?.json(&body).send().await?;
            return self.parse_response(response).await;
        }

        let api_path = contents_api_path(trimmed);
        let body = match content_type {
            "notebook" => serde_json::json!({
                "type": "notebook",
                "format": "json",
                "content": {
                    "cells": [],
                    "metadata": {},
                    "nbformat": 4,
                    "nbformat_minor": 5
                }
            }),
            "directory" => serde_json::json!({
                "type": "directory"
            }),
            _ => serde_json::json!({
                "type": "file",
                "format": "text",
                "content": ""
            }),
        };
        let response = self.put(&api_path)?.json(&body).send().await?;
        self.parse_response(response).await
    }

    /// Rename or move a file, notebook, or directory.
    pub async fn rename_content(
        &self,
        path: &str,
        new_path: &str,
    ) -> Result<ContentItem, AppError> {
        let api_path = contents_api_path(path);
        let body = serde_json::json!({
            "path": new_path.trim_start_matches('/'),
        });
        let response = self.patch(&api_path)?.json(&body).send().await?;
        self.parse_response(response).await
    }

    /// Delete a file or directory.
    pub async fn delete_content(&self, path: &str) -> Result<(), AppError> {
        let api_path = contents_api_path(path);
        let response = self.delete(&api_path)?.send().await?;
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        Ok(())
    }

    // ─── Kernels API ───────────────────────────────────────────────

    pub async fn list_kernel_specs(&self) -> Result<KernelSpecList, AppError> {
        let response = self.get("/api/kernelspecs")?.send().await?;
        self.parse_response(response).await
    }

    /// List running kernels.
    pub async fn list_kernels(&self) -> Result<Vec<KernelInfo>, AppError> {
        let response = self.get("/api/kernels")?.send().await?;
        self.parse_response(response).await
    }

    /// Start a new kernel.
    pub async fn start_kernel(&self, kernel_name: &str) -> Result<KernelInfo, AppError> {
        let body = serde_json::json!({ "name": kernel_name });
        let response = self.post("/api/kernels")?.json(&body).send().await?;
        self.parse_response(response).await
    }

    /// Shutdown a kernel.
    pub async fn shutdown_kernel(&self, kernel_id: &str) -> Result<(), AppError> {
        let api_path = format!("/api/kernels/{}", kernel_id);
        let response = self.delete(&api_path)?.send().await?;
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        Ok(())
    }

    /// Interrupt a running kernel.
    pub async fn interrupt_kernel(&self, kernel_id: &str) -> Result<(), AppError> {
        let api_path = format!("/api/kernels/{}/interrupt", kernel_id);
        let response = self.post(&api_path)?.send().await?;
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        Ok(())
    }

    /// Restart a kernel.
    pub async fn restart_kernel(&self, kernel_id: &str) -> Result<(), AppError> {
        let api_path = format!("/api/kernels/{}/restart", kernel_id);
        let response = self.post(&api_path)?.send().await?;
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        Ok(())
    }

    // ─── Sessions API ──────────────────────────────────────────────

    /// List active sessions.
    pub async fn list_sessions(&self) -> Result<Vec<SessionInfo>, AppError> {
        let response = self.get("/api/sessions")?.send().await?;
        self.parse_response(response).await
    }

    /// Create a new session (associates a notebook with a kernel).
    pub async fn create_session(
        &self,
        path: &str,
        kernel_name: &str,
    ) -> Result<SessionInfo, AppError> {
        let body = CreateSessionRequest {
            path: path.to_string(),
            name: path.split('/').next_back().unwrap_or(path).to_string(),
            session_type: "notebook".to_string(),
            kernel: CreateKernelRequest {
                name: kernel_name.to_string(),
            },
        };
        let response = self.post("/api/sessions")?.json(&body).send().await?;
        self.parse_response(response).await
    }

    pub async fn switch_session_kernel(
        &self,
        session_id: &str,
        kernel_name: &str,
    ) -> Result<SessionInfo, AppError> {
        let body = serde_json::json!({ "kernel": { "name": kernel_name } });
        let response = self
            .patch(&format!("/api/sessions/{session_id}"))?
            .json(&body)
            .send()
            .await?;
        self.parse_response(response).await
    }

    // ─── WebSocket URL ─────────────────────────────────────────────

    /// Get the WebSocket URL for a kernel's channels endpoint.
    pub fn kernel_ws_url(&self, kernel_id: &str) -> Result<String, AppError> {
        let mut ws_url = self.base_url.clone();

        // Convert http(s) scheme to ws(s)
        match ws_url.scheme() {
            "http" => ws_url.set_scheme("ws").unwrap(),
            "https" => ws_url.set_scheme("wss").unwrap(),
            _ => {}
        }

        let base_path = ws_url.path().trim_end_matches('/');
        let path = format!("{}/api/kernels/{}/channels", base_path, kernel_id);
        ws_url.set_path(&path);

        // Add token as query parameter for WebSocket auth
        if self.use_token_query {
            if let Some(token) = &self.token {
                ws_url.set_query(Some(&format!("token={}", token)));
            }
        }

        Ok(ws_url.to_string())
    }

    // ─── Terminals API ─────────────────────────────────────────────

    /// List active terminal sessions.
    pub async fn list_terminals(&self) -> Result<Vec<super::types::TerminalInfo>, AppError> {
        let response = self.get("/api/terminals")?.send().await?;
        self.parse_response(response).await
    }

    /// Create a new terminal session.
    pub async fn create_terminal(
        &self,
        cwd: Option<&str>,
    ) -> Result<super::types::TerminalInfo, AppError> {
        let mut request = self.post("/api/terminals")?;
        if let Some(path) = cwd.filter(|path| !path.is_empty()) {
            request = request.json(&serde_json::json!({ "cwd": path }));
        }
        let response = request.send().await?;
        self.parse_response(response).await
    }

    /// Delete a terminal session.
    pub async fn delete_terminal(&self, name: &str) -> Result<(), AppError> {
        let api_path = format!("/api/terminals/{}", name);
        let response = self.delete(&api_path)?.send().await?;
        let status = response.status();
        if !status.is_success() {
            let message = response
                .text()
                .await
                .unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::JupyterApi {
                status: status.as_u16(),
                message,
            });
        }
        Ok(())
    }

    /// Get the WebSocket URL for a terminal's channels endpoint.
    pub fn terminal_ws_url(&self, name: &str) -> Result<String, AppError> {
        let mut ws_url = self.base_url.clone();

        match ws_url.scheme() {
            "http" => ws_url.set_scheme("ws").unwrap(),
            "https" => ws_url.set_scheme("wss").unwrap(),
            _ => {}
        }

        let base_path = ws_url.path().trim_end_matches('/');
        let path = format!("{}/terminals/websocket/{}", base_path, name);
        ws_url.set_path(&path);

        if self.use_token_query {
            if let Some(token) = &self.token {
                ws_url.set_query(Some(&format!("token={}", token)));
            }
        }

        Ok(ws_url.to_string())
    }
}
