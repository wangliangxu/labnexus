import { useEffect, useState, useSyncExternalStore } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import type { AgentStreamEvent, AgentToolCallEvent } from '../types/agent';
import * as ipc from '../services/tauriIpc';
import { AgentConversation } from './agentConversation';

export type AgentStatus = 'idle' | 'running' | 'error';

export function useAgent(sessionId = 'default') {
  const [sessions] = useState(() => new Map<string, AgentConversation>());
  let conversation = sessions.get(sessionId);
  if (!conversation) {
    conversation = new AgentConversation(sessionId, ipc);
    sessions.set(sessionId, conversation);
  }
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot);

  useEffect(() => {
    if (!isTauri()) return;
    const stream = listen<AgentStreamEvent>('agent:stream', ({ payload }) => {
      sessions.get(payload.session_id)?.stream(payload);
    });
    const tool = listen<AgentToolCallEvent>('agent:tool_call', ({ payload }) => {
      sessions.get(payload.session_id)?.tool(payload);
    });
    return () => {
      void stream.then(stop => stop());
      void tool.then(stop => stop());
    };
  }, [sessions]);

  useEffect(() => {
    if (sessionId && isTauri()) void conversation.refreshHistory();
    // Keep background runs and paused queues, but release unused chat histories.
    for (const [id, other] of sessions) {
      const { activeId, queued, checkpoint } = other.snapshot();
      if (id !== sessionId && !activeId && !checkpoint && !queued.length) sessions.delete(id);
    }
  }, [conversation, sessionId, sessions]);

  const status: AgentStatus = state.activeId ? 'running' : state.error ? 'error' : 'idle';
  return {
    ...state, status,
    sendPrompt: conversation.sendPrompt,
    removePrompt: conversation.removePrompt,
    resume: conversation.resume,
    continueTask: conversation.continueTask,
    endTask: conversation.endTask,
    confirmTool: conversation.confirmTool,
    cancelTask: conversation.cancelTask,
    clearHistory: conversation.clearHistory,
    deleteTurn: conversation.deleteTurn,
    dismissError: conversation.dismissError,
  };
}

export type UseAgentReturn = ReturnType<typeof useAgent>;
