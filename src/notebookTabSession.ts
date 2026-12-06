import type { TabItem } from './components/common/WorkbenchTabs';

const STORAGE_KEY = 'labnexus:notebook-tab-session';

interface NotebookTabSession {
  tabs: TabItem[];
  activeTabId: string | null;
}

export function createFileTab(path: string, type: string, serverId?: string): TabItem {
  const isNotebook = type === 'notebook' || path.toLowerCase().endsWith('.ipynb');
  return {
    id: serverId ? `${serverId}:${path}` : path,
    type: isNotebook ? 'notebook' : 'file',
    title: path.split('/').pop() || path,
    isDirty: false,
    icon: isNotebook ? '📓' : '📄',
    data: { path, serverId },
  };
}

export function loadNotebookTabSession(serverIds: ReadonlySet<string>): NotebookTabSession {
  const tabs = new Map<string, TabItem>();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const session = raw ? JSON.parse(raw) : null;
    if (Array.isArray(session?.notebooks)) {
      for (const entry of session.notebooks) {
        if (
          typeof entry?.path !== 'string' || !entry.path ||
          typeof entry.serverId !== 'string' || !serverIds.has(entry.serverId)
        ) continue;
        const tab = createFileTab(entry.path, 'notebook', entry.serverId);
        tabs.set(tab.id, tab);
      }
    }
    const activeTabId = tabs.has(session?.activeTabId)
      ? session.activeTabId
      : tabs.keys().next().value ?? null;
    return { tabs: [...tabs.values()], activeTabId };
  } catch {
    return { tabs: [], activeTabId: null };
  }
}

export function saveNotebookTabSession(tabs: TabItem[], activeTabId: string | null): void {
  const notebookTabs = tabs.filter((tab) => tab.type === 'notebook' && tab.data?.serverId);
  const notebooks = notebookTabs.map(({ data }) => ({ path: data.path, serverId: data.serverId }));
  const selectedNotebookId = notebookTabs.some((tab) => tab.id === activeTabId) ? activeTabId : null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ notebooks, activeTabId: selectedNotebookId }));
  } catch {
    // Storage may be unavailable. The live tabs remain usable.
  }
}
