//! LabNexus — Tauri IPC commands for AI Agent.

use crate::agent::config::{ai_api_key_is_saved, read_ai_config, REDACTED_API_KEY};
use crate::agent::mcp::{
    load_external_mcp_config, read_external_mcp_config, save_external_mcp_config,
    ExternalMcpConfigFile,
};
use crate::agent::session::AgentSessionListItem;
use crate::agent::{
    save_ai_config, AgentChatContext, AgentMessage, AgentTrace, AiConfig, KnowledgeEntry, Skill,
};
use crate::error::AppError;
use crate::state::AppState;
use tauri::{AppHandle, Manager, State};

/// Start or continue an agent chat/task in the ReAct loop.
#[tauri::command]
pub async fn agent_run_task(
    app: AppHandle,
    session_id: String,
    run_id: String,
    prompt: String,
    execution_mode: Option<crate::agent::ExecutionMode>,
    resume_after: Option<String>,
    context: Option<AgentChatContext>,
) -> Result<Option<crate::agent::RunPause>, AppError> {
    let state = app.state::<AppState>();
    state
        .agent
        .run_task(
            &session_id,
            &run_id,
            &prompt,
            context,
            execution_mode.unwrap_or_default(),
            resume_after.as_deref(),
            &state,
            app.clone(),
        )
        .await
}

/// Confirm or deny a pending tool call that requires user approval.
#[tauri::command]
pub async fn agent_confirm_tool(
    state: State<'_, AppState>,
    session_id: String,
    run_id: String,
    tool_call_id: String,
    approved: bool,
    approval_scope: Option<String>,
) -> Result<(), AppError> {
    state
        .agent
        .confirm_tool(
            &session_id,
            &run_id,
            &tool_call_id,
            approved,
            approval_scope.as_deref().unwrap_or("once"),
        )
        .await
}

/// Cancel a running Agent task.
#[tauri::command]
pub async fn agent_cancel_task(
    state: State<'_, AppState>,
    session_id: String,
    run_id: Option<String>,
    interrupt_kernel: Option<bool>,
) -> Result<(), AppError> {
    state
        .agent
        .cancel_task(&session_id, run_id.as_deref())
        .await?;
    if interrupt_kernel.unwrap_or(false) {
        if let Some(context) = state.agent.get_context(&session_id).await {
            crate::agent::mcp::jupyter_tools::interrupt_kernel(&context, &state).await?;
        }
    }
    Ok(())
}

/// Complete a notebook mutation requested by an Agent tool.
#[tauri::command]
pub async fn agent_complete_notebook_action(
    state: State<'_, AppState>,
    action_id: String,
    success: bool,
    message: String,
) -> Result<(), AppError> {
    let result = if success { Ok(message) } else { Err(message) };
    state.complete_notebook_action(&action_id, result).await
}

/// Retrieve the current AI configuration.
#[tauri::command]
pub async fn agent_get_config(summary_only: Option<bool>) -> Result<AiConfig, AppError> {
    let mut config = read_ai_config();
    if !config.remote.api_key.is_empty()
        || (!summary_only.unwrap_or(false) && ai_api_key_is_saved().unwrap_or(true))
    {
        config.remote.api_key = REDACTED_API_KEY.to_string();
    }
    Ok(config)
}

/// Save AI configuration to disk.
#[tauri::command]
pub async fn agent_save_config(
    state: State<'_, AppState>,
    config: AiConfig,
) -> Result<(), AppError> {
    save_ai_config(&config)?;
    state.agent.llm.reset_network().await;
    Ok(())
}

/// Retrieve external MCP server configuration.
#[tauri::command]
pub async fn agent_get_mcp_config() -> Result<ExternalMcpConfigFile, AppError> {
    let mut config = read_external_mcp_config().map_err(AppError::Agent)?;
    for server in &mut config.servers {
        for value in server.env.values_mut() {
            *value = REDACTED_API_KEY.to_string();
        }
        for value in server.headers.values_mut() {
            *value = REDACTED_API_KEY.to_string();
        }
    }
    Ok(config)
}

/// Save external MCP configuration and immediately refresh available tools.
#[tauri::command]
pub async fn agent_save_mcp_config(
    state: State<'_, AppState>,
    mut config: ExternalMcpConfigFile,
) -> Result<Vec<String>, AppError> {
    let needs_saved_values = config.servers.iter().any(|server| {
        server
            .env
            .values()
            .chain(server.headers.values())
            .any(|value| value == REDACTED_API_KEY)
    });
    let existing = if needs_saved_values {
        load_external_mcp_config().map_err(AppError::Agent)?
    } else {
        ExternalMcpConfigFile::default()
    };
    for server in &mut config.servers {
        let previous = existing.servers.iter().find(|item| item.id == server.id);
        for (values, saved) in [
            (&mut server.env, previous.map(|item| &item.env)),
            (&mut server.headers, previous.map(|item| &item.headers)),
        ] {
            for (key, value) in values {
                if value == REDACTED_API_KEY {
                    *value = saved
                        .and_then(|values| values.get(key))
                        .cloned()
                        .unwrap_or_default();
                }
            }
        }
    }
    save_external_mcp_config(&config).map_err(AppError::Agent)?;
    Ok(state.agent.tools.refresh_external_tools_from(config).await)
}

#[tauri::command]
pub async fn agent_mcp_capabilities(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state
        .agent
        .tools
        .external_server_capabilities(&server_id)
        .await
}

#[tauri::command]
pub async fn agent_mcp_list_resources(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state.agent.tools.list_external_resources(&server_id).await
}

#[tauri::command]
pub async fn agent_mcp_list_resource_templates(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state
        .agent
        .tools
        .list_external_resource_templates(&server_id)
        .await
}

#[tauri::command]
pub async fn agent_mcp_read_resource(
    state: State<'_, AppState>,
    server_id: String,
    uri: String,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state
        .agent
        .tools
        .read_external_resource(&server_id, &uri)
        .await
}

#[tauri::command]
pub async fn agent_mcp_list_prompts(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state.agent.tools.list_external_prompts(&server_id).await
}

#[tauri::command]
pub async fn agent_mcp_get_prompt(
    state: State<'_, AppState>,
    server_id: String,
    name: String,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, AppError> {
    state.agent.tools.refresh_external_tools().await;
    state
        .agent
        .tools
        .get_external_prompt(&server_id, &name, arguments)
        .await
}

/// Get conversation history for a session.
#[tauri::command]
pub async fn agent_get_history(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<AgentMessage>, AppError> {
    state.agent.get_history(&session_id).await
}

#[tauri::command]
pub async fn agent_delete_turn(
    state: State<'_, AppState>,
    session_id: String,
    message_id: String,
) -> Result<(), AppError> {
    state.agent.delete_turn(&session_id, &message_id).await
}

/// Clear conversation history for a session.
#[tauri::command]
pub async fn agent_clear_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), AppError> {
    state.agent.clear_session(&session_id).await
}

#[tauri::command]
pub async fn agent_list_sessions(
    state: State<'_, AppState>,
) -> Result<Vec<AgentSessionListItem>, AppError> {
    state.agent.list_sessions().await
}

#[tauri::command]
pub async fn agent_create_session(
    state: State<'_, AppState>,
    session_id: String,
    title: String,
    context: Option<AgentChatContext>,
) -> Result<(), AppError> {
    state
        .agent
        .create_session(&session_id, &title, context.unwrap_or_default())
        .await
}

#[tauri::command]
pub async fn agent_rename_session(
    state: State<'_, AppState>,
    session_id: String,
    title: String,
) -> Result<(), AppError> {
    state.agent.rename_session(&session_id, &title).await
}

/// List available skills.
#[tauri::command]
pub async fn agent_list_skills(state: State<'_, AppState>) -> Result<Vec<Skill>, AppError> {
    Ok(state.skills.list_skills())
}

/// List domain knowledge base entries.
#[tauri::command]
pub async fn agent_list_knowledge(
    state: State<'_, AppState>,
) -> Result<Vec<KnowledgeEntry>, AppError> {
    let store = state.get_knowledge_store().await?;
    store.list_entries().await.map_err(AppError::Agent)
}

/// Save or update a domain knowledge base entry.
#[tauri::command]
pub async fn agent_save_knowledge(
    state: State<'_, AppState>,
    mut entry: KnowledgeEntry,
) -> Result<(), AppError> {
    entry.title = entry.title.trim().chars().take(300).collect();
    entry.category = entry.category.trim().chars().take(100).collect();
    entry.source = entry.source.trim().chars().take(300).collect();
    entry.content = entry.content.chars().take(100_000).collect();
    entry.tags = entry
        .tags
        .into_iter()
        .map(|tag| tag.trim().chars().take(80).collect::<String>())
        .filter(|tag| !tag.is_empty())
        .take(50)
        .collect();
    if entry.title.is_empty() || entry.content.trim().is_empty() {
        return Err(AppError::Agent(
            "Knowledge title and content are required".to_string(),
        ));
    }
    if entry.source.is_empty() {
        entry.source = "user".to_string();
    }
    if !matches!(
        entry.trust_level.as_str(),
        "verified" | "reviewed" | "unverified"
    ) {
        entry.trust_level = "unverified".to_string();
    }
    let now = chrono::Utc::now().to_rfc3339();
    if entry.created_at.trim().is_empty() {
        entry.created_at = now.clone();
    }
    entry.updated_at = now;
    let store = state.get_knowledge_store().await?;
    store.save_entry(&entry).await.map_err(AppError::Agent)
}

/// Delete a domain knowledge base entry.
#[tauri::command]
pub async fn agent_delete_knowledge(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let store = state.get_knowledge_store().await?;
    store.delete_entry(&id).await.map_err(AppError::Agent)
}

/// List agent execution traces for audit review.
#[tauri::command]
pub async fn agent_list_traces(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<AgentTrace>, AppError> {
    let store = state.get_trace_store().await?;
    store
        .list_traces(limit.unwrap_or(20).clamp(1, 200))
        .await
        .map_err(AppError::Agent)
}

#[tauri::command]
pub async fn agent_chatgpt_status() -> Result<crate::agent::chatgpt::Status, AppError> {
    crate::agent::chatgpt::status()
        .await
        .map_err(AppError::Agent)
}
#[tauri::command]
pub async fn agent_chatgpt_login(
    app: AppHandle,
    profile_id: Option<String>,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let url = crate::agent::chatgpt::start(profile_id)
        .await
        .map_err(AppError::Agent)?;
    if app.opener().open_url(url, None::<&str>).is_err() {
        crate::agent::chatgpt::cancel().await;
        return Err(AppError::Agent(
            "Unable to open the system browser for ChatGPT sign-in".into(),
        ));
    }
    Ok(())
}
#[tauri::command]
pub async fn agent_chatgpt_cancel_login() {
    crate::agent::chatgpt::cancel().await;
}
#[tauri::command]
pub async fn agent_chatgpt_models(
    profile_id: String,
) -> Result<Vec<crate::agent::chatgpt::Model>, AppError> {
    crate::agent::chatgpt::models(&profile_id)
        .await
        .map_err(AppError::Agent)
}
#[tauri::command]
pub async fn agent_chatgpt_logout(profile_id: String) -> Result<Option<String>, AppError> {
    crate::agent::chatgpt::logout(&profile_id)
        .await
        .map_err(AppError::Agent)
}
#[tauri::command]
pub fn agent_chatgpt_manage_usage(app: AppHandle) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(crate::agent::chatgpt::usage_url(), None::<&str>)
        .map_err(|_| AppError::Agent("Unable to open ChatGPT usage settings".into()))
}

#[tauri::command]
pub async fn agent_test_ai_proxy(
    route: String,
    proxy: crate::agent::network::AiProxyConfig,
    base_url: String,
) -> Result<Vec<crate::agent::network::AiProxyTestResult>, AppError> {
    crate::agent::network::test_proxy(&route, &proxy, &base_url).await
}
