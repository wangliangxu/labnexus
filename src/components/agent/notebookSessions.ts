import type { AgentChatContext, AgentSessionListItem } from '../../types/agent';

type Notebook = Pick<AgentChatContext, 'notebook_path' | 'server_id'>;

export function matchesNotebook(item: AgentSessionListItem | AgentChatContext, notebook: Notebook) {
  if (!notebook.notebook_path) return !item.notebook_path;
  return item.notebook_path === notebook.notebook_path &&
    (item.server_id ?? undefined) === notebook.server_id;
}

// The store lists conversations in descending order of last update.
export function latestSession(sessions: AgentSessionListItem[], notebook: Notebook) {
  return sessions.find(item => matchesNotebook(item, notebook))?.session_id;
}
