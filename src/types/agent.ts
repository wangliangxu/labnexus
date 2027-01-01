/**
 * agent.ts — TypeScript definitions for AI Agent ReAct messages, tools, and configuration.
 */

export interface ToolCall {
  id: string;
  type: string;
  function: {
    name: string;
    arguments: string;
  };
}

export interface AgentMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning_content?: string;
  response_replay?: { auth_scope?: string; model: string; endpoint: string; output: Record<string, unknown>[] };
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  timestamp: string;
}

export type ExecutionMode = 'review' | 'enhanced' | 'auto';

export interface AgentChatContext {
  server_id?: string;
  notebook_path?: string;
  session_id?: string;
  kernel_id?: string;
  active_cell_id?: string;
  active_cell_index?: number;
  active_cell_code?: string;
  kernel_status?: string;
  last_error?: string;
}

export interface AgentSessionListItem {
  session_id: string;
  title: string;
  updated_at: string;
  message_count: number;
  server_id?: string | null;
  notebook_path?: string;
}

export interface AgentStreamEvent {
  session_id: string;
  run_id: string;
  chunk_type: 'progress' | 'thought' | 'answer' | 'done' | 'error';
  content: string;
}

export interface AgentToolCallEvent {
  session_id: string;
  run_id: string;
  tool_call_id: string;
  tool_name: string;
  arguments: Record<string, any>;
  status: 'pending' | 'running' | 'completed' | 'error' | 'requires_confirmation';
  result?: string;
  risk_level?: 'compute' | 'mutation' | 'sensitive' | 'high' | 'critical';
  confirmation_reason?: string;
  allow_session?: boolean;
}

export interface RemoteApiConfig {
  enabled: boolean;
  api_key: string;
  auth_mode?: 'api_key' | 'chatgpt';
  chatgpt_model?: string;
  chatgpt_profile_id?: string;
  api_format?: 'responses' | 'chat_completions';
  base_url: string;
  chat_model: string;
  reasoning_model: string;
  temperature: number;
  top_p: number;
  timeout_seconds: number;
  context_window_tokens: number;
  max_output_tokens: number;
  thinking_mode?: 'auto' | 'enabled' | 'disabled';
  reasoning_effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface OllamaConfig {
  enabled: boolean;
  base_url: string;
  chat_model: string;
  temperature: number;
  top_p: number;
  timeout_seconds: number;
  context_window_tokens: number;
  max_output_tokens: number;
}

export interface ResilienceConfig {
  fallback_enabled: boolean;
  max_retries: number;
  retry_base_delay_ms: number;
  circuit_breaker_threshold: number;
  circuit_breaker_cooldown_seconds: number;
}

export interface AiProxyConfig { mode: 'system' | 'manual' | 'direct'; url: string; }
export interface AiNetworkConfig { remote: AiProxyConfig; chatgpt: AiProxyConfig; }
export interface AiProxyTestResult { target: string; reachable: boolean; status: number | null; latency_ms: number; detail: string; }

export interface TurnProgress {
  turn: number;
  limit: number;
}

export interface RunPause extends TurnProgress {
  reason: 'turn_limit' | 'repetition';
  after: string;
}

export interface AiConfig {
  turn_limits: Record<ExecutionMode, number>;
  network?: AiNetworkConfig;
  provider: 'remote' | 'ollama';
  remote: RemoteApiConfig;
  ollama: OllamaConfig;
  resilience: ResilienceConfig;
}

export interface ExternalMcpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'streamable_http';
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  timeout_seconds: number;
}

export interface ExternalMcpConfigFile {
  servers: ExternalMcpServerConfig[];
}

export interface SkillParameter {
  name: string;
  description: string;
  required: boolean;
  default_value?: string;
}

export interface SkillStep {
  step_number: number;
  title: string;
  description: string;
  suggested_tool?: string;
  suggested_code?: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  trigger_keywords: string[];
  parameters: SkillParameter[];
  steps: SkillStep[];
  system_prompt_addon: string;
}

export interface KnowledgeEntry {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string[];
  source: string;
  trust_level: 'verified' | 'reviewed' | 'unverified';
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface TraceStep {
  step_number: number;
  step_type: string;
  content: string;
  tool_name?: string;
  duration_ms: number;
  timestamp: string;
}

export interface AgentTrace {
  id: string;
  task_prompt: string;
  status: string;
  start_time: string;
  end_time?: string;
  total_duration_ms: number;
  steps: TraceStep[];
  matched_skill?: string;
  used_knowledge_ids: string[];
  provider: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_chars: number;
}

export interface ChatGptAccount { id: string; label: string; connected: boolean; }
export interface ChatGptStatus { accounts: ChatGptAccount[]; active_id?: string; pending: boolean; error?: string; }
export interface ChatGptModel { slug: string; display_name: string; }
