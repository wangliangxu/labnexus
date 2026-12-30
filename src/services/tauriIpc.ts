/**
 * Tauri IPC service — Type-safe wrappers for Tauri invoke calls.
 */

import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  LocalJupyterInstallation,
  JupyterServerConfig,
  JupyterHubLoginConfig,
  RemoteJupyterLaunch,
  ColabAuthStatus,
  ColabAssignment,
  ColabConnectRequest,
  ProxyConfig,
  ServerConnection,
  ContentItem,
  KernelInfo,
  KernelSpec,
  SessionInfo,
  TerminalInfo,
} from '../types/jupyter';

// ─── Jupyter Connection ────────────────────────────────────────────

export async function jupyterConnect(
  config: JupyterServerConfig
): Promise<ServerConnection> {
  return invoke('jupyter_connect', { config });
}

export async function jupyterHubLogin(
  req: JupyterHubLoginConfig
): Promise<ServerConnection> {
  return invoke('jupyter_hub_login', { req });
}

export async function jupyterDisconnect(serverId: string): Promise<void> {
  return invoke('jupyter_disconnect', { serverId });
}

export async function jupyterListServers(): Promise<ServerConnection[]> {
  return invoke('jupyter_list_servers');
}

export async function jupyterSetActive(serverId: string): Promise<void> {
  return invoke('jupyter_set_active', { serverId });
}

export async function jupyterRestartHubServer(
  serverId: string,
  restartUrl: string
): Promise<ServerConnection> {
  return invoke('jupyter_restart_hub_server', { serverId, restartUrl });
}

export function jupyterDetectLocal(): Promise<LocalJupyterInstallation | null> {
  return invoke('jupyter_detect_local');
}

export function jupyterStartLocal(): Promise<ServerConnection> {
  return invoke('jupyter_start_local');
}

export function jupyterStartRemote(
  launch: RemoteJupyterLaunch,
  name?: string,
  serverId?: string
): Promise<ServerConnection> {
  return invoke('jupyter_start_remote', { launch, name, serverId });
}

export function jupyterSaveServerCredentials(
  serverId: string,
  token?: string,
  proxyPassword?: string
): Promise<void> {
  return invoke('jupyter_save_server_credentials', { serverId, token, proxyPassword });
}

// ─── Google Colab Native Runtime ───────────────────────────────────

export function jupyterColabStatus(): Promise<ColabAuthStatus> {
  return invoke('jupyter_colab_status');
}

export function jupyterColabSaveClientConfig(params: {
  clientId?: string;
  clientSecret?: string;
  credentialsJson?: string;
}): Promise<ColabAuthStatus> {
  return invoke('jupyter_colab_save_client_config', {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    credentialsJson: params.credentialsJson,
  });
}

export function jupyterColabLogin(proxy?: ProxyConfig): Promise<void> {
  return invoke('jupyter_colab_login', { proxy });
}

export function jupyterColabCancelLogin(): Promise<void> {
  return invoke('jupyter_colab_cancel_login');
}

export function jupyterColabLogout(): Promise<ColabAuthStatus> {
  return invoke('jupyter_colab_logout');
}

export function jupyterColabListRuntimes(proxy?: ProxyConfig): Promise<ColabAssignment[]> {
  return invoke('jupyter_colab_list_runtimes', { proxy });
}

export function jupyterColabConnect(req: ColabConnectRequest): Promise<ServerConnection> {
  return invoke('jupyter_colab_connect', { req });
}

export function jupyterColabUnassign(params: {
  serverId?: string;
  endpoint?: string;
  proxy?: ProxyConfig;
}): Promise<void> {
  return invoke('jupyter_colab_unassign', {
    serverId: params.serverId,
    endpoint: params.endpoint,
    proxy: params.proxy,
  });
}

// ─── Contents API ──────────────────────────────────────────────────

export async function jupyterListContents(
  path: string,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_list_contents', { serverId, path });
}

export async function jupyterGetContent(
  path: string,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_get_content', { serverId, path });
}

export async function jupyterSaveContent(
  path: string,
  content: unknown,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_save_content', { serverId, path, content });
}

export async function jupyterSaveNotebookAs(
  path: string,
  content: unknown,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_save_notebook_as', { serverId, path, content });
}

export async function jupyterCreateContent(
  path: string,
  contentType: string,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_create_content', { serverId, path, contentType });
}

export async function jupyterRenameContent(
  path: string,
  newPath: string,
  serverId?: string
): Promise<ContentItem> {
  return invoke('jupyter_rename_content', { serverId, path, newPath });
}

export async function jupyterDeleteContent(
  path: string,
  serverId?: string
): Promise<void> {
  return invoke('jupyter_delete_content', { serverId, path });
}

// ─── Kernels API ───────────────────────────────────────────────────

export async function jupyterListKernelSpecs(serverId?: string) {
  const response = await invoke<{
    default?: string;
    kernelspecs: Record<string, { spec: Omit<KernelSpec, 'name'> }>;
  }>('jupyter_list_kernel_specs', { serverId });
  const specs = Object.entries(response.kernelspecs).map(([name, { spec }]) => ({
    name, display_name: spec.display_name, language: spec.language,
  }));
  return { specs, defaultName: response.default };
}

export async function jupyterListKernels(
  serverId?: string
): Promise<KernelInfo[]> {
  return invoke('jupyter_list_kernels', { serverId });
}

export async function jupyterStartKernel(
  kernelName: string,
  serverId?: string
): Promise<KernelInfo> {
  return invoke('jupyter_start_kernel', { serverId, kernelName });
}

export async function jupyterShutdownKernel(
  kernelId: string,
  serverId?: string
): Promise<void> {
  return invoke('jupyter_shutdown_kernel', { serverId, kernelId });
}

export async function jupyterInterruptKernel(
  kernelId: string,
  serverId?: string
): Promise<void> {
  return invoke('jupyter_interrupt_kernel', { serverId, kernelId });
}

export async function jupyterRestartKernel(
  kernelId: string,
  serverId?: string
): Promise<void> {
  return invoke('jupyter_restart_kernel', { serverId, kernelId });
}

// ─── Sessions API ──────────────────────────────────────────────────

export async function jupyterListSessions(
  serverId?: string
): Promise<SessionInfo[]> {
  return invoke('jupyter_list_sessions', { serverId });
}

export async function jupyterCreateSession(
  path: string,
  kernelName: string,
  serverId?: string,
  switchExisting = false
): Promise<SessionInfo> {
  return invoke('jupyter_create_session', { serverId, path, kernelName, switchExisting });
}

// ─── Kernel WebSocket API ──────────────────────────────────────────

export interface KernelMsgPayload {
  kernel_id: string;
  msg?: {
    header: { msg_id: string; msg_type: string; username?: string; session?: string };
    parent_header?: { msg_id?: string; username?: string; session?: string };
    content: Record<string, any>;
  };
  raw?: string;
}

type KernelMsgHandler = (payload: KernelMsgPayload) => void;
const kernelMsgHandlers = new Map<string, Set<KernelMsgHandler>>();

/**
 * Subscribe to messages of one kernel. Messages arrive over a dedicated IPC Channel
 * opened by `jupyterConnectKernelWs`, instead of a global event broadcast to every listener.
 */
export function subscribeKernelMessages(
  kernelId: string,
  handler: KernelMsgHandler
): () => void {
  let handlers = kernelMsgHandlers.get(kernelId);
  if (!handlers) {
    handlers = new Set();
    kernelMsgHandlers.set(kernelId, handlers);
  }
  handlers.add(handler);
  return () => {
    const current = kernelMsgHandlers.get(kernelId);
    current?.delete(handler);
    if (current && current.size === 0) kernelMsgHandlers.delete(kernelId);
  };
}

export async function jupyterConnectKernelWs(
  kernelId: string,
  serverId?: string
): Promise<void> {
  const onMessage = new Channel<KernelMsgPayload>();
  onMessage.onmessage = (payload) => {
    kernelMsgHandlers.get(payload.kernel_id)?.forEach((handler) => handler(payload));
  };
  return invoke('jupyter_connect_kernel_ws', { serverId, kernelId, onMessage });
}

export async function jupyterSendKernelMsg(
  kernelId: string,
  msg: unknown
): Promise<void> {
  return invoke('jupyter_send_kernel_msg', { kernelId, msg });
}

export async function jupyterDisconnectKernelWs(
  kernelId: string
): Promise<void> {
  return invoke('jupyter_disconnect_kernel_ws', { kernelId });
}

// ─── AI Agent API ──────────────────────────────────────────────────

import type { RunPause, ExecutionMode, AgentChatContext, AgentMessage, AgentSessionListItem, AiConfig, ExternalMcpConfigFile, Skill, KnowledgeEntry, AgentTrace } from '../types/agent';

export async function agentRunTask(
  sessionId: string,
  runId: string,
  prompt: string,
  context?: AgentChatContext,
  executionMode: ExecutionMode = 'enhanced',
  resumeAfter?: string
): Promise<RunPause | null> {
  return invoke('agent_run_task', { sessionId, runId, prompt, context, executionMode, resumeAfter });
}

export async function agentConfirmTool(
  sessionId: string,
  runId: string,
  toolCallId: string,
  approved: boolean,
  approvalScope: 'once' | 'task' | 'session' = 'once'
): Promise<void> {
  return invoke('agent_confirm_tool', {
    sessionId,
    runId,
    toolCallId,
    approved,
    approvalScope,
  });
}

export async function agentCancelTask(
  sessionId: string,
  runId?: string,
  interruptKernel: boolean = false
): Promise<void> {
  return invoke('agent_cancel_task', { sessionId, runId, interruptKernel });
}

export async function agentCompleteNotebookAction(
  actionId: string,
  success: boolean,
  message: string
): Promise<void> {
  return invoke('agent_complete_notebook_action', { actionId, success, message });
}

export async function agentGetConfig(summaryOnly = false): Promise<AiConfig> {
  return invoke('agent_get_config', { summaryOnly });
}

export async function agentSaveConfig(config: AiConfig): Promise<void> {
  await invoke('agent_save_config', { config });
  window.dispatchEvent(new Event('labnexus:ai-config-changed'));
}

export async function agentGetMcpConfig(): Promise<ExternalMcpConfigFile> {
  return invoke('agent_get_mcp_config');
}

export async function agentSaveMcpConfig(config: ExternalMcpConfigFile): Promise<string[]> {
  return invoke('agent_save_mcp_config', { config });
}

export async function agentMcpCapabilities(serverId: string): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_capabilities', { serverId });
}

export async function agentMcpListResources(serverId: string): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_list_resources', { serverId });
}

export async function agentMcpListResourceTemplates(serverId: string): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_list_resource_templates', { serverId });
}

export async function agentMcpReadResource(serverId: string, uri: string): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_read_resource', { serverId, uri });
}

export async function agentMcpListPrompts(serverId: string): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_list_prompts', { serverId });
}

export async function agentMcpGetPrompt(
  serverId: string,
  name: string,
  promptArguments: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return invoke('agent_mcp_get_prompt', { serverId, name, arguments: promptArguments });
}

export async function agentGetHistory(
  sessionId: string
): Promise<AgentMessage[]> {
  return invoke('agent_get_history', { sessionId });
}

export async function agentDeleteTurn(sessionId: string, messageId: string): Promise<void> {
  return invoke('agent_delete_turn', { sessionId, messageId });
}

export async function agentClearSession(sessionId: string): Promise<void> {
  return invoke('agent_clear_session', { sessionId });
}

export async function agentListSessions(): Promise<AgentSessionListItem[]> {
  return invoke('agent_list_sessions');
}

export async function agentCreateSession(
  sessionId: string,
  title: string,
  context?: AgentChatContext
): Promise<void> {
  return invoke('agent_create_session', { sessionId, title, context });
}

export async function agentRenameSession(sessionId: string, title: string): Promise<void> {
  return invoke('agent_rename_session', { sessionId, title });
}

export async function agentListSkills(): Promise<Skill[]> {
  return invoke('agent_list_skills');
}

export async function agentListKnowledge(): Promise<KnowledgeEntry[]> {
  return invoke('agent_list_knowledge');
}

export async function agentSaveKnowledge(entry: KnowledgeEntry): Promise<void> {
  return invoke('agent_save_knowledge', { entry });
}

export async function agentDeleteKnowledge(id: string): Promise<void> {
  return invoke('agent_delete_knowledge', { id });
}

export async function agentListTraces(limit?: number): Promise<AgentTrace[]> {
  return invoke('agent_list_traces', { limit });
}

// ─── Terminals API ─────────────────────────────────────────────────

export async function jupyterListTerminals(serverId?: string): Promise<TerminalInfo[]> {
  return invoke('jupyter_list_terminals', { serverId });
}

export async function jupyterCreateTerminal(serverId?: string, cwd?: string): Promise<TerminalInfo> {
  return invoke('jupyter_create_terminal', { serverId, cwd });
}

export async function jupyterDeleteTerminal(name: string, serverId?: string): Promise<void> {
  return invoke('jupyter_delete_terminal', { name, serverId });
}

export async function jupyterConnectTerminal(name: string, serverId?: string): Promise<void> {
  return invoke('jupyter_connect_terminal', { name, serverId });
}

export async function jupyterSendTerminalInput(name: string, data: string, serverId?: string): Promise<void> {
  return invoke('jupyter_send_terminal_input', { name, data, serverId });
}

export async function jupyterResizeTerminal(name: string, rows: number, cols: number, serverId?: string): Promise<void> {
  return invoke('jupyter_resize_terminal', { name, rows, cols, serverId });
}

export async function jupyterDisconnectTerminal(name: string, serverId?: string): Promise<void> {
  return invoke('jupyter_disconnect_terminal', { name, serverId });
}

export async function agentChatGptStatus(): Promise<import('../types/agent').ChatGptStatus> { return invoke('agent_chatgpt_status'); }
export async function agentChatGptLogin(profileId?: string): Promise<void> { return invoke('agent_chatgpt_login', { profileId: profileId || null }); }
export async function agentChatGptCancelLogin(): Promise<void> { return invoke('agent_chatgpt_cancel_login'); }
export async function agentChatGptModels(profileId: string): Promise<import('../types/agent').ChatGptModel[]> { return invoke('agent_chatgpt_models', { profileId }); }
export async function agentChatGptLogout(profileId: string): Promise<string | null> { return invoke('agent_chatgpt_logout', { profileId }); }
export async function agentChatGptManageUsage(): Promise<void> { return invoke('agent_chatgpt_manage_usage'); }

export async function agentTestAiProxy(route: 'remote' | 'chatgpt', proxy: import('../types/agent').AiProxyConfig, baseUrl: string): Promise<import('../types/agent').AiProxyTestResult[]> {
  return invoke('agent_test_ai_proxy', { route, proxy, baseUrl });
}
