import type { TurnProgress, RunPause, ExecutionMode, AgentChatContext, AgentMessage, AgentStreamEvent, AgentToolCallEvent } from '../types/agent';
import { readableError } from '../utils/agentError';
import type * as ipc from '../services/tauriIpc';

type AgentApi = Pick<typeof ipc, 'agentRunTask' | 'agentGetHistory' | 'agentConfirmTool' |
  'agentCancelTask' | 'agentClearSession' | 'agentDeleteTurn'>;

interface Prompt {
  id: string;
  prompt: string;
  mode: ExecutionMode;
  context?: AgentChatContext;
}

interface ConversationState {
  messages: AgentMessage[];
  currentStreamingThought: string;
  currentStreamingAnswer: string;
  activeToolCall: AgentToolCallEvent | null;
  error: string | null;
  activeId: string | null;
  queued: Prompt[];
  paused: boolean;
  progress: TurnProgress | null;
  checkpoint: { task: Prompt; pause: RunPause } | null;
}

const emptyStream = { currentStreamingThought: '', currentStreamingAnswer: '', activeToolCall: null };
const initialState: ConversationState = {
  ...emptyStream, messages: [], activeId: null, error: null, queued: [], paused: false, progress: null, checkpoint: null,
};

// Each conversation owns its runner, even when another conversation is visible.
export class AgentConversation {
  private state = initialState;
  private listeners = new Set<() => void>();
  private historyRequest = 0;
  private stopRequested = false;

  constructor(private sessionId: string, private api: AgentApi) {}

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(changes: Partial<ConversationState>) {
    this.state = { ...this.state, ...changes };
    this.listeners.forEach(listener => listener());
  }

  async refreshHistory() {
    const request = ++this.historyRequest;
    try {
      const history = await this.api.agentGetHistory(this.sessionId);
      if (request === this.historyRequest) {
        this.update({ messages: history.filter(message => message.role !== 'system') });
      }
    } catch (error) {
      console.error('Failed to load agent history:', error);
    }
  }

  sendPrompt = (prompt: string, context?: AgentChatContext, mode: ExecutionMode = 'enhanced') => {
    if (!prompt.trim()) return;
    const item = { id: crypto.randomUUID(), prompt, mode, context: context && { ...context } };
    this.update({ queued: [...this.state.queued, item] });
    void this.runNext();
  };

  removePrompt = (id: string) => {
    const queued = this.state.queued.filter(item => item.id !== id);
    this.update({ queued, paused: !!this.state.checkpoint || (this.state.paused && queued.length > 0) });
  };

  resume = () => {
    if (this.state.activeId || this.state.checkpoint) return;
    this.update({ paused: false });
    void this.runNext();
  };

  private async runNext() {
    if (this.state.activeId || this.state.paused || !this.state.queued.length) return;
    const [next, ...queued] = this.state.queued;
    void this.execute(next, queued);
  }

  continueTask = () => {
    const checkpoint = this.state.checkpoint;
    if (this.state.activeId || !checkpoint) return;
    void this.execute({ ...checkpoint.task, id: crypto.randomUUID() }, this.state.queued, checkpoint.pause.after);
  };

  endTask = () => {
    if (this.state.checkpoint) this.update({ checkpoint: null, paused: this.state.queued.length > 0 });
  };

  private async execute(next: Prompt, queued: Prompt[], resumeAfter?: string) {
    this.stopRequested = false;
    ++this.historyRequest;
    this.update({
      ...emptyStream, activeId: next.id, queued, error: null,
      paused: false, checkpoint: null, progress: null,
      messages: resumeAfter ? this.state.messages : [...this.state.messages, {
        id: next.id, role: 'user', content: next.prompt, timestamp: new Date().toISOString(),
      }],
    });
    let failure: string | null = null;
    let pause: RunPause | null = null;
    try {
      // The stream's "done" event precedes removal of the backend's active run.
      // Only the resolved command guarantees the next turn can acquire this session.
      pause = await this.api.agentRunTask(this.sessionId, next.id, next.prompt, next.context, next.mode, resumeAfter);
    } catch (error) {
      failure = readableError(error);
    }
    if (this.state.activeId !== next.id) return;
    await this.refreshHistory();
    if (this.state.activeId !== next.id) return;
    const checkpoint = pause && !this.stopRequested ? { task: next, pause } : null;
    const paused = !!checkpoint || ((failure !== null || this.stopRequested) && this.state.queued.length > 0);
    this.update({ ...emptyStream, activeId: null, error: failure, paused, checkpoint, progress: null });
    void this.runNext();
  }

  stream(event: AgentStreamEvent) {
    if (event.run_id !== this.state.activeId) return;
    if (event.chunk_type === 'progress') {
      const progress: TurnProgress = JSON.parse(event.content);
      this.update({ progress });
    } else if (event.chunk_type === 'thought') {
      this.update({ currentStreamingThought: this.state.currentStreamingThought + event.content });
    } else if (event.chunk_type === 'answer') {
      this.update({ currentStreamingAnswer: this.state.currentStreamingAnswer + event.content });
    }
  }

  tool(event: AgentToolCallEvent) {
    if (event.run_id !== this.state.activeId) return;
    if (event.status === 'requires_confirmation' || event.status === 'running') {
      this.update({ ...emptyStream, activeToolCall: event });
      void this.refreshHistory();
    } else if (event.status === 'completed' || event.status === 'error') {
      this.update({ activeToolCall: event });
      setTimeout(() => {
        if (this.state.activeToolCall !== event) return;
        this.update({ activeToolCall: null });
        void this.refreshHistory();
      }, 1200);
    }
  }

  confirmTool = async (approved: boolean, scope: 'once' | 'task' | 'session' = 'once') => {
    const tool = this.state.activeToolCall;
    if (tool?.status !== 'requires_confirmation') return;
    try {
      await this.api.agentConfirmTool(this.sessionId, tool.run_id, tool.tool_call_id, approved, scope);
      if (this.state.activeToolCall === tool) {
        this.update({ activeToolCall: approved ? { ...tool, status: 'running' } : null });
      }
    } catch (error) {
      if (this.state.activeToolCall === tool) this.update({ error: readableError(error) });
    }
  };

  cancelTask = async (interruptKernel = false) => {
    const id = this.state.activeId;
    if (!id) return;
    this.stopRequested = true;
    try {
      await this.api.agentCancelTask(this.sessionId, id, interruptKernel);
    } catch (error) {
      if (this.state.activeId === id) this.update({ error: readableError(error) });
    }
  };

  clearHistory = async () => {
    await this.api.agentClearSession(this.sessionId);
    ++this.historyRequest;
    this.update(initialState);
  };

  deleteTurn = async (messageId: string) => {
    await this.api.agentDeleteTurn(this.sessionId, messageId);
    await this.refreshHistory();
  };

  dismissError = () => this.update({ error: null });
}
