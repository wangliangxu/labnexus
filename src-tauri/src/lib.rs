//! LabNexus — Main library entry point.
//!
//! Configures the Tauri application with all modules and command handlers.

mod agent;
mod commands;
mod error;
mod jupyter;
mod secrets;
mod state;

use state::AppState;

#[cfg(desktop)]
fn app_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::Menu;
    #[cfg(target_os = "macos")]
    use tauri::menu::{AboutMetadataBuilder, PredefinedMenuItem};

    let menu = Menu::default(app)?;

    #[cfg(target_os = "macos")]
    if let Some(app_submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let metadata = AboutMetadataBuilder::new()
            .name(Some(app.package_info().name.clone()))
            .version(Some(app.package_info().version.to_string()))
            .copyright(app.config().bundle.copyright.clone())
            .icon(Some(tauri::include_image!("./icons/128x128.png")))
            .build();
        let about = PredefinedMenuItem::about(app, None, Some(metadata))?;

        // The first item in Tauri's macOS application menu is its default About item.
        // Replace it so the native NSAboutPanel receives our icon explicitly instead
        // of relying on macOS application-icon discovery and its persistent cache.
        app_submenu.remove_at(0)?;
        app_submenu.insert(&about, 0)?;
    }

    // Native Quit terminates the process directly. Route it through the same
    // close request as the title bar so the editor can finish saving first.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let Some(tauri::menu::MenuItemKind::Predefined(native_quit)) = submenu.items()?.pop()
        else {
            return Ok(menu);
        };
        let quit = tauri::menu::MenuItem::with_id(
            app,
            "quit-workbench",
            native_quit.text()?,
            true,
            Some("CmdOrCtrl+Q"),
        )?;
        submenu.remove(&native_quit)?;
        submenu.append(&quit)?;
    }

    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::new());

    #[cfg(desktop)]
    let builder = builder.menu(app_menu).on_menu_event(|app, event| {
        use tauri::Manager;
        if event.id() == "quit-workbench" {
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window.close() {
                    log::error!("Failed to request window close: {error}");
                }
            }
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            commands::jupyter::jupyter_detect_local,
            commands::jupyter::jupyter_start_local,
            commands::jupyter::jupyter_start_remote,
            commands::jupyter::jupyter_save_server_credentials,
            // Google Colab native runtime management
            commands::jupyter::jupyter_colab_status,
            commands::jupyter::jupyter_colab_save_client_config,
            commands::jupyter::jupyter_colab_login,
            commands::jupyter::jupyter_colab_cancel_login,
            commands::jupyter::jupyter_colab_logout,
            commands::jupyter::jupyter_colab_list_runtimes,
            commands::jupyter::jupyter_colab_connect,
            commands::jupyter::jupyter_colab_unassign,
            // Jupyter connection management
            commands::jupyter::jupyter_connect,
            commands::jupyter::jupyter_hub_login,
            commands::jupyter::jupyter_disconnect,
            commands::jupyter::jupyter_list_servers,
            commands::jupyter::jupyter_set_active,
            commands::jupyter::jupyter_restart_hub_server,
            // Jupyter Contents API
            commands::jupyter::jupyter_list_contents,
            commands::jupyter::jupyter_get_content,
            commands::jupyter::jupyter_save_content,
            commands::jupyter::jupyter_save_notebook_as,
            commands::jupyter::jupyter_create_content,
            commands::jupyter::jupyter_rename_content,
            commands::jupyter::jupyter_delete_content,
            // Jupyter Kernels API
            commands::jupyter::jupyter_list_kernel_specs,
            commands::jupyter::jupyter_list_kernels,
            commands::jupyter::jupyter_start_kernel,
            commands::jupyter::jupyter_shutdown_kernel,
            commands::jupyter::jupyter_interrupt_kernel,
            commands::jupyter::jupyter_restart_kernel,
            // Jupyter Sessions API
            commands::jupyter::jupyter_list_sessions,
            commands::jupyter::jupyter_create_session,
            // Jupyter Kernel WebSocket API
            commands::jupyter::jupyter_connect_kernel_ws,
            commands::jupyter::jupyter_send_kernel_msg,
            commands::jupyter::jupyter_disconnect_kernel_ws,
            // Jupyter Terminals API
            commands::jupyter::jupyter_list_terminals,
            commands::jupyter::jupyter_create_terminal,
            commands::jupyter::jupyter_delete_terminal,
            commands::jupyter::jupyter_connect_terminal,
            commands::jupyter::jupyter_send_terminal_input,
            commands::jupyter::jupyter_resize_terminal,
            commands::jupyter::jupyter_disconnect_terminal,
            // AI Agent API
            commands::agent::agent_run_task,
            commands::agent::agent_confirm_tool,
            commands::agent::agent_cancel_task,
            commands::agent::agent_complete_notebook_action,
            commands::agent::agent_get_config,
            commands::agent::agent_test_ai_proxy,
            commands::agent::agent_chatgpt_status,
            commands::agent::agent_chatgpt_login,
            commands::agent::agent_chatgpt_cancel_login,
            commands::agent::agent_chatgpt_models,
            commands::agent::agent_chatgpt_logout,
            commands::agent::agent_chatgpt_manage_usage,
            commands::agent::agent_save_config,
            commands::agent::agent_get_mcp_config,
            commands::agent::agent_save_mcp_config,
            commands::agent::agent_mcp_capabilities,
            commands::agent::agent_mcp_list_resources,
            commands::agent::agent_mcp_list_resource_templates,
            commands::agent::agent_mcp_read_resource,
            commands::agent::agent_mcp_list_prompts,
            commands::agent::agent_mcp_get_prompt,
            commands::agent::agent_get_history,
            commands::agent::agent_clear_session,
            commands::agent::agent_delete_turn,
            commands::agent::agent_list_sessions,
            commands::agent::agent_create_session,
            commands::agent::agent_rename_session,
            commands::agent::agent_list_skills,
            commands::agent::agent_list_knowledge,
            commands::agent::agent_save_knowledge,
            commands::agent::agent_delete_knowledge,
            commands::agent::agent_list_traces,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                let state = app.state::<AppState>();
                tauri::async_runtime::block_on(async {
                    if tokio::time::timeout(std::time::Duration::from_secs(5), state.shutdown())
                        .await
                        .is_err()
                    {
                        log::warn!("Shutdown cleanup timed out");
                    }
                });
            }
        });
}
