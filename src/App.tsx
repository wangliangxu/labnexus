import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { pendingChanges, saveChanges, stillDirty, type CloseTarget, type EditorHandle } from './closeChanges';
import { visibleConnectionError } from './hooks/jupyterConnectionState';
import { localizeStatus, t, useLocale } from './i18n';
/**
 * LabNexus — Main application entry point.
 * Integrated with multi-tab workbench, remote terminals, dynamic theme system, and AI Agent.
 */

import { LocalJupyterPanel } from './components/explorer/LocalJupyterPanel';
import { LOCAL_JUPYTER_SERVER_ID, type ContentItem, type JupyterServerConfig } from './types/jupyter';
import { lazy, Suspense, useState, useMemo, useRef, useCallback, useEffect, useLayoutEffect, type SetStateAction } from 'react';
import {
  Plus,
  Plug,
  Unplug,
  Pencil,
  X,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';
import { WorkbenchLayout, type PanelId } from './layouts/WorkbenchLayout';

// Heavy views are split into their own chunks and loaded on first use.
const NotebookEditor = lazy(() =>
  import('./components/notebook/NotebookEditor').then((m) => ({ default: m.NotebookEditor }))
);
const FileEditor = lazy(() =>
  import('./components/editor/FileEditor').then((m) => ({ default: m.FileEditor }))
);
const TerminalPanel = lazy(() =>
  import('./components/terminal/TerminalPanel').then((m) => ({ default: m.TerminalPanel }))
);
const SettingsModal = lazy(() =>
  import('./components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const AgentChatPanel = lazy(() =>
  import('./components/agent/AgentChatPanel').then((m) => ({ default: m.AgentChatPanel }))
);

const ViewFallback = () => <div className="app-view-loading" aria-busy="true" />;
import { ConnectionPanel } from './components/explorer/ConnectionPanel';
import { FileExplorer } from './components/explorer/FileExplorer';
import { insertExplorerFile, type TreeNode } from './components/explorer/fileExplorerTree';
import { StatusBar } from './components/common/StatusBar';
import { WelcomeScreen } from './components/common/WelcomeScreen';
import { moveAcross, resolveSplit, splitRight, type Split } from './editorGroups';
import { WorkbenchTabs, type TabItem } from './components/common/WorkbenchTabs';
import { NotebookTocPanel } from './components/notebook/NotebookTocPanel';
import { TerminalSelector } from './components/terminal/TerminalSelector';
import type { AgentChatContext } from './types/agent';
import type {
  NotebookTocHeading,
  NotebookTocScrollRequest,
  NotebookTocState,
} from './components/notebook/notebookToc';
import {
  readWorkspaceContextSnapshot,
  storeWorkspaceContextSnapshot,
} from './workspaceContextSnapshot';
import { useJupyter } from './hooks/useJupyter';
import { createFileTab, loadNotebookTabSession, saveNotebookTabSession } from './notebookTabSession';
import { jupyterCreateTerminal } from './services/tauriIpc';
import { resolveServerSelectionViewMode, type ViewMode } from './appViewMode';
import {
  getJupyterConnectionErrorRecovery,
  normalizeJupyterConnectionErrorMessage,
} from './jupyterConnectionErrors';
import './index.css';
import './components/agent/Agent.css';

const headingNumbersStorageKey = 'labnexus:show-heading-numbers';

function App() {
  useLocale();
  const {
    servers,
    activeServerId,
    isConnecting,
    issue,
    connect,
    connectHub,
    startLocal,
    startRemote,
    connectColab,
    saveConnectionConfig,
    clearError,
    disconnect,
    reconnect,
    forget,
    setActive,
    markServerError,
    restartHubServer,
  } = useJupyter();

  const [viewMode, setViewMode] = useState<ViewMode>('connect');
  const [editingConfig, setEditingConfig] = useState<JupyterServerConfig | null>(null);
  const [closeTarget, setCloseTarget] = useState<CloseTarget | null>(null);
  const [closePhase, setClosePhase] = useState<'idle' | 'saving' | 'checking' | 'exiting'>('idle');
  const [closeError, setCloseError] = useState('');
  const editors = useRef(new Map<string, EditorHandle>());
  const editorRef = (id: string) => (editor: EditorHandle | null) => {
    if (editor) editors.current.set(id, editor);
    else editors.current.delete(id);
  };
  const closeTabDialogRef = useRef<HTMLDialogElement>(null);
  const [activePanel, setActivePanel] = useState<PanelId>('explorer');
  const [explorerTrees, setExplorerTrees] = useState<Record<string, TreeNode[]>>({});
  const [explorerDirs, setExplorerDirs] = useState<Record<string, string>>({});
  const selectedDir = activeServerId ? explorerDirs[activeServerId] ?? '' : '';
  const setSelectedDir = useCallback((path: string) => {
    if (activeServerId) {
      setExplorerDirs((dirs) => ({ ...dirs, [activeServerId]: path }));
    }
  }, [activeServerId]);
  const connectedServerIdsRef = useRef<Set<string>>(new Set());
  const [notebookSession] = useState(() => loadNotebookTabSession(
    new Set([LOCAL_JUPYTER_SERVER_ID, ...servers.map(({ config }) => config.id)])
  ));
  const [tabs, setTabs] = useState<TabItem[]>(notebookSession.tabs);
  const [activeTabId, setActiveTabId] = useState(notebookSession.activeTabId);
  const [groupState, setGroupState] = useState<Split | null>(null);
  const [leftWidth, setLeftWidth] = useState(50);
  const split = useMemo(() => resolveSplit(tabs, activeTabId, groupState), [tabs, activeTabId, groupState]);
  useLayoutEffect(() => {
    if (split !== groupState) setGroupState(split);
  }, [split, groupState]);

  const selectOpenedTab = (id: string, openRight = split?.right === activeTabId) => {
    if (openRight && !tabs.some(tab => tab.id === id)) {
      setGroupState(prev => prev && !prev.rightIds.includes(id)
        ? { ...prev, rightIds: [...prev.rightIds, id] } : prev);
    }
    setActiveTabId(id);
  };

  const startedNotebookRestore = useRef(false);
  const [isAgentOpen, setIsAgentOpen] = useState<boolean>(false);
  // Keep the runner mounted after first use so collapsing the panel preserves its queue.
  const [agentStarted, setAgentStarted] = useState(false);
  useEffect(() => {
    if (isAgentOpen) setAgentStarted(true);
  }, [isAgentOpen]);
  const [agentWidth, setAgentWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('labnexus:agent-width'));
    return Number.isFinite(saved) && saved >= 400 ? saved : 500;
  });
  const [isAgentFullscreen, setIsAgentFullscreen] = useState(false);
  const workspaceContextRef = useRef<AgentChatContext>({});
  const [isServersCollapsed, setIsServersCollapsed] = useState<boolean>(false);
  const [statusBarTelemetry, setStatusBarTelemetry] = useState<{
    kernelStatus?: string;
    activeCellIndex?: number;
  }>({});
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [settingsTab, setSettingsTab] = useState<'global' | 'ai'>('global');
  const [showHeadingNumbers, setShowHeadingNumbers] = useState(() => {
    try {
      return localStorage.getItem(headingNumbersStorageKey) === 'true';
    } catch {
      return false;
    }
  });

  const toggleHeadingNumbers = () => {
    const next = !showHeadingNumbers;
    setShowHeadingNumbers(next);
    try {
      localStorage.setItem(headingNumbersStorageKey, String(next));
    } catch {
      // Keep the toggle usable when local storage is unavailable.
    }
  };
  const [notebookToc, setNotebookToc] = useState<
    NotebookTocState & { tabId: string | null }
  >({
    tabId: null,
    headings: [],
    activeHeadingId: null,
  });
  const [tocScrollRequest, setTocScrollRequest] =
    useState<NotebookTocScrollRequest | null>(null);

  const activeServer = useMemo(
    () => servers.find((s) => s.config.id === activeServerId) ?? null,
    [servers, activeServerId]
  );
  const connectedServerIds = useMemo(
    () =>
      new Set(
        servers
          .filter((server) => server.status === 'connected')
          .map((server) => server.config.id)
      ),
    [servers]
  );
  connectedServerIdsRef.current = connectedServerIds;
  useLayoutEffect(() => {
    saveNotebookTabSession(tabs, activeTabId);
  }, [tabs, activeTabId]);

  useEffect(() => {
    if (startedNotebookRestore.current || notebookSession.tabs.length === 0) return;
    startedNotebookRestore.current = true;
    const focusedServerId = notebookSession.tabs
      .find((tab) => tab.id === notebookSession.activeTabId)?.data.serverId;
    const serverIds = new Set<string>(notebookSession.tabs.map((tab) => tab.data.serverId));
    // Reconnect to the focused notebook's server last so the explorer follows it.
    if (focusedServerId) {
      serverIds.delete(focusedServerId);
      serverIds.add(focusedServerId);
    }
    setViewMode('explore');
    void (async () => {
      for (const serverId of serverIds) {
        await reconnect(serverId);
      }
    })();
  }, [notebookSession, reconnect]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [activeTabId, tabs]
  );
  const error = visibleConnectionError(issue, viewMode === 'connect' ? editingConfig?.id ?? null : activeServerId);
  const appErrorRecovery = getJupyterConnectionErrorRecovery(error);
  const appErrorMessage = error
    ? normalizeJupyterConnectionErrorMessage(error)
    : null;

  const handleWorkspaceContextChange = useCallback((ctx: AgentChatContext) => {
    storeWorkspaceContextSnapshot(workspaceContextRef, ctx);
    setStatusBarTelemetry((prev) => {
      if (
        prev.kernelStatus === ctx.kernel_status &&
        prev.activeCellIndex === ctx.active_cell_index
      ) {
        return prev;
      }
      return {
        kernelStatus: ctx.kernel_status,
        activeCellIndex: ctx.active_cell_index,
      };
    });
  }, []);

  const handleNotebookTocChange = useCallback(
    (tabId: string, state: NotebookTocState) => {
      setNotebookToc((current) => {
        if (
          current.tabId === tabId &&
          current.headings === state.headings &&
          current.activeHeadingId === state.activeHeadingId
        ) {
          return current;
        }

        return {
          tabId,
          headings: state.headings,
          activeHeadingId: state.activeHeadingId,
        };
      });
    },
    []
  );

  const handleTocHeadingSelect = useCallback(
    (headingId: string) => {
      if (!activeTabId) return;
      setTocScrollRequest({
        tabId: activeTabId,
        headingId,
        nonce: Date.now(),
      });
    },
    [activeTabId]
  );

  const getWorkspaceContext = useCallback(
    () => readWorkspaceContextSnapshot(workspaceContextRef),
    []
  );

  useEffect(() => {
    if (activeTab?.type === 'notebook') return;
    setNotebookToc({
      tabId: null,
      headings: [],
      activeHeadingId: null,
    });
    setStatusBarTelemetry({});
    workspaceContextRef.current = {
      server_id: activeTab?.data?.serverId || activeServerId || undefined,
    };
  }, [activeServerId, activeTab]);

  useEffect(() => {
    localStorage.setItem('labnexus:agent-width', String(agentWidth));
  }, [agentWidth]);

  // Explorer panels are unmounted when another side panel is shown. Keep the
  // expanded tree for each live server at app level, and discard it once that
  // server is no longer connected.
  useEffect(() => {
    setExplorerDirs((dirs) => {
      if (Object.keys(dirs).every((id) => connectedServerIds.has(id))) return dirs;
      return Object.fromEntries(Object.entries(dirs).filter(([id]) => connectedServerIds.has(id)));
    });
    setExplorerTrees((current) => {
      const retained = Object.fromEntries(
        Object.entries(current).filter(([serverId]) => connectedServerIds.has(serverId))
      );
      return Object.keys(retained).length === Object.keys(current).length
        ? current
        : retained;
    });
  }, [connectedServerIds]);

  const handleExplorerTreeChange = useCallback(
    (serverId: string, update: SetStateAction<TreeNode[]>) => {
      setExplorerTrees((current) => {
        // Ignore a late directory response from a connection that was closed
        // while its request was still in flight.
        if (!connectedServerIdsRef.current.has(serverId)) return current;

        const currentTree = current[serverId] ?? [];
        const nextTree = typeof update === 'function' ? update(currentTree) : update;
        return { ...current, [serverId]: nextTree };
      });
    },
    []
  );

  // Auto-switch to explorer view after connection
  const handleConnect = async (config: Parameters<typeof connect>[0]) => {
    if (await connect(config)) setViewMode('explore');
  };

  const handleConnectHub = async (config: Parameters<typeof connectHub>[0]) => {
    if (!await connectHub(config)) return;
    setEditingConfig(null);
    setViewMode('explore');
  };

  const handleTabDirtyChange = useCallback((tabId: string, isDirty: boolean) => {
    setTabs((prev) => {
      const target = prev.find((t) => t.id === tabId);
      if (!target || Boolean(target.isDirty) === isDirty) return prev;
      return prev.map((t) => (t.id === tabId ? { ...t, isDirty } : t));
    });
  }, []);

  // Open notebook or file in a tab
  const handleFileOpen = (path: string, type: string, boundServerId = activeServerId || undefined) => {
    const tab = createFileTab(path, type, boundServerId);
    setTabs((prev) => prev.some((existing) => existing.id === tab.id) ? prev : [...prev, tab]);
    selectOpenedTab(tab.id);
  };

  const handleNotebookSavedAs = (notebook: ContentItem, serverId?: string) => {
    if (serverId) {
      if (!connectedServerIdsRef.current.has(serverId)) return;
      setExplorerTrees((current) => {
        const tree = current[serverId];
        if (!tree) return current;
        const next = insertExplorerFile(tree, notebook);
        return next === tree ? current : { ...current, [serverId]: next };
      });
    }
    handleFileOpen(notebook.path, 'notebook', serverId);
  };

  const handleFileRenamed = useCallback(
    (oldPath: string, newPath: string) => {
      const boundServerId = activeServerId || undefined;
      const oldTabId = boundServerId ? `${boundServerId}:${oldPath}` : oldPath;
      const newTabId = boundServerId ? `${boundServerId}:${newPath}` : newPath;
      const newTitle = newPath.split('/').pop() || newPath;

      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === oldTabId
            ? {
                ...tab,
                id: newTabId,
                title: newTitle,
                data: { ...tab.data, path: newPath },
              }
            : tab
        )
      );
      setGroupState(prev => {
        const rename = (id: string) => id === oldTabId ? newTabId : id;
        return prev && { left: rename(prev.left), right: rename(prev.right), rightIds: prev.rightIds.map(rename) };
      });
      setActiveTabId((prev) => (prev === oldTabId ? newTabId : prev));
    },
    [activeServerId]
  );

  const handleFileDeleted = useCallback(
    (deletedPath: string) => {
      const boundServerId = activeServerId || undefined;
      const targetTabId = boundServerId ? `${boundServerId}:${deletedPath}` : deletedPath;
      setTabs((prev) => {
        const idx = prev.findIndex(
          (t) =>
            t.id === targetTabId ||
            (t.data?.serverId === boundServerId &&
              typeof t.data?.path === 'string' &&
              (t.data.path === deletedPath || t.data.path.startsWith(`${deletedPath}/`)))
        );
        if (idx === -1) return prev;
        const nextTabs = prev.filter(
          (t) =>
            !(
              t.id === targetTabId ||
              (t.data?.serverId === boundServerId &&
                typeof t.data?.path === 'string' &&
                (t.data.path === deletedPath || t.data.path.startsWith(`${deletedPath}/`)))
            )
        );
        setActiveTabId((curr) => {
          if (!curr || nextTabs.some((t) => t.id === curr)) return curr;
          if (nextTabs.length === 0) return null;
          return nextTabs[Math.min(idx, nextTabs.length - 1)].id;
        });
        return nextTabs;
      });
    },
    [activeServerId]
  );

  // Open terminal in a tab
  const handleOpenTerminal = (name: string, openRight = split?.right === activeTabId) => {
    const boundServerId = activeServerId || undefined;
    const tabId = boundServerId ? `${boundServerId}:term-${name}` : `term-${name}`;
    setTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) return prev;
      return [
        ...prev,
        {
          id: tabId,
          type: 'terminal',
          title: `terminal: ${name}`,
          icon: '💻',
          data: { terminalName: name, serverId: boundServerId },
        },
      ];
    });
    selectOpenedTab(tabId, openRight);
  };

  // Create and open new terminal
  const handleNewTerminal = async (openRight = split?.right === activeTabId) => {
    try {
      const newTerm = await jupyterCreateTerminal(activeServerId || undefined, selectedDir);
      handleOpenTerminal(newTerm.name, openRight);
    } catch (err) {
      console.error('Failed to create terminal:', err);
    }
  };

  const pending = pendingChanges(tabs, closeTarget);
  const hasChanges = tabs.some(tab => tab.isDirty);
  const guardClose = useRef(false);
  useLayoutEffect(() => {
    guardClose.current = hasChanges || closeTarget !== null;
  }, [hasChanges, closeTarget]);

  useEffect(() => {
    if (!isTauri()) return;
    const listener = getCurrentWindow().onCloseRequested(event => {
      if (!guardClose.current) return;
      event.preventDefault();
      // Keep an existing single-tab confirmation scoped to that tab.
      setCloseTarget(current => current ?? { kind: 'exit' });
    });
    return () => { void listener.then(unlisten => unlisten()); };
  }, []);

  useEffect(() => {
    if (!hasChanges || isTauri()) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasChanges]);

  useEffect(() => {
    const dialog = closeTabDialogRef.current;
    if (closeTarget && dialog && !dialog.open) dialog.showModal();
  }, [closeTarget]);

  const closeTab = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index === -1) return;
    setTabs((prev) => prev.filter((tab) => tab.id !== id));
    if (activeTabId === id) {
      const peers = tabs.filter(tab => split?.rightIds.includes(tab.id) === split?.rightIds.includes(id));
      const position = peers.findIndex(tab => tab.id === id);
      setActiveTabId(peers[position + 1]?.id ?? peers[position - 1]?.id ??
        (split ? (split.left === id ? split.right : split.left) : null));
    }
  };

  const finishClose = () => {
    if (!closeTarget) return;
    if (closeTarget.kind === 'tab') {
      closeTab(closeTarget.id);
      closeTabDialogRef.current?.close();
      return;
    }
    setClosePhase('exiting');
    void getCurrentWindow().destroy().catch(error => {
      setCloseError(String(error));
      setClosePhase('idle');
    });
  };

  const saveBeforeClose = async () => {
    setClosePhase('saving');
    setCloseError('');
    try {
      await saveChanges(pending, editors.current);
      setClosePhase('checking');
    } catch (error) {
      setCloseError(t('Save failed. {error}', { error: String(error) }));
      setClosePhase('idle');
    }
  };

  // Check the committed editor state again: kernel output can arrive during a save.
  useEffect(() => {
    if (closePhase !== 'checking') return;
    if (!stillDirty(tabs, closeTarget, editors.current)) finishClose();
    else {
      setCloseError(t('There are still unsaved changes. Please save again.'));
      setClosePhase('idle');
    }
  }, [closePhase, tabs, closeTarget]);

  const handleCloseTab = (id: string) => {
    const target = tabs.find((tab) => tab.id === id);
    if (target?.isDirty) {
      setCloseTarget({ kind: 'tab', id });
      return;
    }
    closeTab(id);
  };

  // Handle activity bar panel clicks
  const handlePanelChange = (id: PanelId) => {
    if (id === 'agent') {
      setIsAgentOpen(!isAgentOpen);
      return;
    }
    if (id === 'settings') {
      setSettingsTab('global');
      setIsSettingsOpen(true);
      return;
    }
    setActivePanel(id);
  };

  // Build the side panel content based on activePanel and viewMode
  const renderPanelContent = () => {
    if (activePanel === 'toc') {
      const isNotebookTocCurrent =
        activeTab?.type === 'notebook' && notebookToc.tabId === activeTab.id;
      const headings: NotebookTocHeading[] = isNotebookTocCurrent
        ? notebookToc.headings
        : [];

      return (
        <NotebookTocPanel
          notebookName={activeTab?.type === 'notebook' ? activeTab.title : undefined}
          showHeadingNumbers={showHeadingNumbers}
          onToggleNumbers={toggleHeadingNumbers}
          headings={headings}
          activeHeadingId={isNotebookTocCurrent ? notebookToc.activeHeadingId : null}
          onSelectHeading={handleTocHeadingSelect}
        />
      );
    }

    if (activePanel === 'terminal') {
      return (
        <TerminalSelector
          cwd={selectedDir}
          serverId={activeServerId || undefined}
          onSelectTerminal={handleOpenTerminal}
        />
      );
    }

    // Default to explorer panel
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
        <LocalJupyterPanel
          isConnecting={isConnecting}
          connected={servers.some(
            (server) =>
              server.config.id === LOCAL_JUPYTER_SERVER_ID &&
              server.status === 'connected'
          )}
          hasOtherConnectedServer={connectedServerIds.size > 0}
          onStart={async () => {
            if (await startLocal()) setViewMode('explore');
          }}
        />
        {/* Server connection list */}
        {servers.length > 0 && (
          <div style={{ borderBottom: '1px solid var(--border-subtle)', flexShrink: 0, maxHeight: '38%', overflowY: 'auto' }}>
            <div
              className="panel-header"
              style={{ padding: '7px 12px', cursor: 'pointer', userSelect: 'none' }}
              onClick={() => setIsServersCollapsed((prev) => !prev)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {isServersCollapsed ? (
                  <ChevronRight size={13} style={{ color: 'var(--text-tertiary)' }} />
                ) : (
                  <ChevronDown size={13} style={{ color: 'var(--text-tertiary)' }} />
                )}
                <h3 className="panel-header__title">{t('Servers')}</h3>
                <span
                  style={{
                    fontSize: '10px',
                    padding: '1px 5px',
                    borderRadius: '9999px',
                    background: 'var(--bg-hover)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {servers.length}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                disabled={isConnecting}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingConfig(null);
                  clearError();
                  setViewMode('connect');
                }}
                title={t('Add Server')}
              >
                <Plus size={14} />
              </button>
            </div>
            {!isServersCollapsed && (
              <div style={{ padding: '0 4px 8px' }}>
                {servers.map((server) => (
                  <div
                    key={server.config.id}
                    className={`server-item ${server.config.id === activeServerId ? 'active' : ''}`}
                    onClick={() => {
                      if (isConnecting && editingConfig) return;
                      setEditingConfig(null);
                      if (server.status === 'connected') {
                        setViewMode((current) =>
                          resolveServerSelectionViewMode(current, server.status)
                        );
                        setActive(server.config.id);
                      } else if (!isConnecting) {
                        setViewMode((current) =>
                          resolveServerSelectionViewMode(current, server.status)
                        );
                        reconnect(server.config.id);
                      }
                    }}
                  >
                    <span
                      className={`status-dot ${server.status}`}
                      role="img"
                      aria-label={localizeStatus(server.status)}
                      title={server.error_message ?? localizeStatus(server.status)}
                    />
                    <div className="server-item__info">
                      <div className="server-item__name truncate">
                        {server.config.name}
                      </div>
                      <div className="server-item__url truncate">
                        {server.config.colab
                          ? `Colab · ${
                              server.config.colab.variant === 'DEFAULT'
                                ? 'CPU'
                                : server.config.colab.accelerator
                                  ? `${server.config.colab.variant} (${server.config.colab.accelerator})`
                                  : server.config.colab.variant
                            }`
                          : server.config.remote_launch?.alias ?? server.config.base_url}
                      </div>
                    </div>
                    <div className="server-item__actions">
                      {server.config.id !== LOCAL_JUPYTER_SERVER_ID && (
                        <button
                          type="button"
                          className="btn btn-icon btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            clearError();
                            setEditingConfig(server.config);
                            setViewMode('connect');
                          }}
                          title={t('Edit server connection')}
                          aria-label={t('Edit server connection')}
                          disabled={isConnecting}
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                      {(server.status === 'disconnected' || server.status === 'error') && (
                        <button
                          type="button"
                          className="btn btn-icon btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingConfig(null);
                            setViewMode((current) =>
                              resolveServerSelectionViewMode(current, server.status)
                            );
                            reconnect(server.config.id);
                          }}
                          title={t('Reconnect')}
                          aria-label={t('Reconnect')}
                          disabled={isConnecting}
                        >
                          <Plug size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isConnecting}
                        className="btn btn-icon btn-ghost btn-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (editingConfig?.id === server.config.id) setEditingConfig(null);
                          if (server.status === 'connected') {
                            void disconnect(server.config.id);
                          } else {
                            void forget(server.config.id);
                          }
                        }}
                        title={
                          server.status === 'connected'
                            ? server.config.id === LOCAL_JUPYTER_SERVER_ID
                              ? t('Stop local server')
                              : server.config.remote_launch
                                ? t('Stop remote server')
                                : t('Disconnect')
                            : t('Forget')
                        }
                      >
                        {server.status === 'connected' ? <Unplug size={12} /> : <X size={12} />}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* View content */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {viewMode === 'connect' ? (
            <ConnectionPanel
              key={editingConfig?.id ?? 'new'}
              editConfig={editingConfig ?? undefined}
              onSave={async (config) => {
                if (editingConfig && await saveConnectionConfig(config, editingConfig)) {
                  setEditingConfig(null);
                  setViewMode(activeServer ? 'explore' : 'connect');
                }
              }}
              onConnect={handleConnect}
              onConnectHub={handleConnectHub}
              onStartRemote={async (launch, name) => {
                if (await startRemote(launch, name)) setViewMode('explore');
              }}
              onConnectColab={async (req) => {
                if (await connectColab(req)) setViewMode('explore');
              }}
              onBack={editingConfig || activeServer ? () => {
                setEditingConfig(null);
                clearError();
                setViewMode(activeServer ? 'explore' : 'connect');
              } : undefined}
              isConnecting={isConnecting}
            />
          ) : (
            <FileExplorer
              key={activeServer?.config.id}
              selectedDir={selectedDir}
              onSelectDir={setSelectedDir}
              activeServer={activeServer}
              tree={
                activeServer && Object.prototype.hasOwnProperty.call(explorerTrees, activeServer.config.id)
                  ? explorerTrees[activeServer.config.id]
                  : null
              }
              onTreeChange={(update) => {
                if (activeServer) {
                  handleExplorerTreeChange(activeServer.config.id, update);
                }
              }}
              onFileOpen={handleFileOpen}
              onFileRenamed={handleFileRenamed}
              onFileDeleted={handleFileDeleted}
              onReconnect={
                activeServer ? () => reconnect(activeServer.config.id) : undefined
              }
              onRestartServer={
                activeServer
                  ? (restartUrl) =>
                      restartHubServer(activeServer.config.id, restartUrl)
                  : undefined
              }
              onConnectionLost={
                activeServer
                  ? (message) => markServerError(activeServer.config.id, message)
                  : undefined
              }
              isReconnecting={isConnecting}
            />
          )}
        </div>

        {/* Error display */}
        {error && (
          <div
            style={{
              padding: '8px 12px',
              fontSize: '12px',
              color: 'var(--color-error)',
              background: 'var(--color-error-subtle)',
              borderTop: '1px solid var(--border-subtle)',
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle size={13} className="shrink-0" />
              <span>{appErrorMessage}</span>
            </span>
            {appErrorRecovery.restartUrl && activeServer && issue?.serverId === activeServer.config.id && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() =>
                  restartHubServer(activeServer.config.id, appErrorRecovery.restartUrl!)
                }
                disabled={isConnecting}
                type="button"
              >
                {isConnecting ? t('Restarting...') : t('Restart server')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <WorkbenchLayout
        sidebar={null}
        panel={renderPanelContent()}
        activePanel={activePanel}
        assistantOpen={isAgentOpen}
        assistantWidth={agentWidth}
        assistantFullscreen={isAgentOpen && isAgentFullscreen}
        assistant={isAgentOpen || agentStarted ? (
          <Suspense fallback={<ViewFallback />}>
          <AgentChatPanel
            isOpen={isAgentOpen}
            onTurnSettings={() => { setSettingsTab('ai'); setIsSettingsOpen(true); }}
            onClose={() => {
              setIsAgentOpen(false);
              setIsAgentFullscreen(false);
            }}
            notebookPath={activeTab?.type === 'notebook' ? activeTab.data.path : undefined}
            serverId={activeTab?.data?.serverId || activeServerId || undefined}
            getWorkspaceContext={getWorkspaceContext}
            width={agentWidth}
            onWidthChange={setAgentWidth}
            isFullscreen={isAgentFullscreen}
            onToggleFullscreen={() => setIsAgentFullscreen((value) => !value)}
          />
          </Suspense>
        ) : undefined}
        onPanelChange={handlePanelChange}
        editor={
          <div className="app-editor-shell" style={{
            gridTemplateColumns: split ? `minmax(0, ${leftWidth}fr) 5px minmax(0, ${100 - leftWidth}fr)` : 'minmax(0, 1fr)',
          }}>
            {(split ? [split.left, split.right] : [activeTabId]).map((selected, index) => {
              const group = split ? tabs.filter(tab => split.rightIds.includes(tab.id) === (index === 1)) : tabs;
              return (
                <WorkbenchTabs
                  key={index}
                  tabs={group}
                  activeTabId={selected}
                  focused={selected === activeTabId}
                  side={split ? (index ? 'right' : 'left') : undefined}
                  onSelectTab={setActiveTabId}
                  onCloseTab={handleCloseTab}
                  onNewTerminal={() => void handleNewTerminal(index === 1)}
                  onMove={selected && group.length > 1 ? () => {
                    setGroupState(split ? moveAcross(split, selected) : splitRight(tabs, selected));
                    setActiveTabId(selected);
                  } : undefined}
                  onMerge={split && selected ? () => {
                    setActiveTabId(selected);
                    setGroupState(null);
                  } : undefined}
                />
              );
            })}
            {split && (
              <div className="app-editor-divider" role="separator" aria-orientation="vertical"
                aria-label={t('Resize editors')} tabIndex={0} aria-valuenow={Math.round(leftWidth)}
                aria-valuemin={20} aria-valuemax={80}
                onPointerDown={event => {
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={event => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                  const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
                  setLeftWidth(Math.max(20, Math.min(80, 100 * (event.clientX - bounds.left) / bounds.width)));
                }}
                onDoubleClick={() => setLeftWidth(50)}
                onKeyDown={event => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    setLeftWidth(Math.max(20, Math.min(80, leftWidth + (event.key === 'ArrowLeft' ? -5 : 5))));
                  }
                }}
              />
            )}
            <div className="app-editor-content">
              {tabs.length === 0 ? (
                <WelcomeScreen
                  onConnectServer={() => {
                    setActivePanel('explorer');
                    setEditingConfig(null);
                    setViewMode('connect');
                  }}
                  onOpenExplorer={() => {
                    setActivePanel('explorer');
                    if (activeServer) setViewMode('explore');
                  }}
                  onOpenAgent={() => setIsAgentOpen(true)}
                />
              ) : (
                tabs.map((tab) => {
                  const isCurrent = tab.id === activeTabId;
                  const visible = isCurrent || split?.left === tab.id || split?.right === tab.id;
                  const tabServerId = tab.data?.serverId || activeServerId || undefined;
                  const tabServer = servers.find((server) => server.config.id === tabServerId);
                  // A tab stays bound to its own server even when browsing another one.
                  // Preserve loaded editors and offer a way back for failed loads.
                  const inactiveServerFallback = activeServerId && tabServer && tabServerId !== activeServerId ? (
                    <div className="flex flex-1 items-center justify-center">
                      <button className="btn btn-sm btn-ghost" type="button" onClick={() => {
                        if (tabServer.status === 'connected') void setActive(tabServer.config.id);
                        else void reconnect(tabServer.config.id);
                      }}>
                        {t('Switch to server')} {tabServer.config.name}
                      </button>
                    </div>
                  ) : null;
                  return (
                    <div
                      key={tab.id}
                      className="app-editor-tab"
                      style={{ display: visible ? 'flex' : 'none', gridColumn: split?.right === tab.id ? 3 : 1 }}
                      onPointerDownCapture={() => { if (!isCurrent) setActiveTabId(tab.id); }}
                      onFocusCapture={() => { if (visible && !isCurrent) setActiveTabId(tab.id); }}
                    >
                      <Suspense fallback={<ViewFallback />}>
                      {tab.type === 'notebook' ? (
                        <NotebookEditor
                          key={JSON.stringify([tabServerId, tab.data.path])}
                          path={tab.data.path}
                          serverId={tabServerId}
                          inactiveServerFallback={inactiveServerFallback}
                          serverConnection={tabServer}
                          isServerConnecting={isConnecting}
                          onReconnectServer={tabServerId && (tabServer || tabServerId === LOCAL_JUPYTER_SERVER_ID)
                            ? () => { void reconnect(tabServerId); }
                            : undefined}
                          isVisible={visible}
                          isActiveTab={isCurrent}
                          onClose={() => handleCloseTab(tab.id)}
                          ref={editorRef(tab.id)}
                          onDirtyChange={(dirty) => handleTabDirtyChange(tab.id, dirty)}
                          onSavedAs={handleNotebookSavedAs}
                          onContextChange={handleWorkspaceContextChange}
                          showHeadingNumbers={showHeadingNumbers}
                          tocOwnerId={isCurrent ? tab.id : undefined}
                          tocScrollRequest={isCurrent ? tocScrollRequest : null}
                          onTocChange={handleNotebookTocChange}
                        />
                      ) : tab.type === 'terminal' ? (
                        <TerminalPanel
                          serverId={tabServerId}
                          terminalName={tab.data.terminalName}
                          onClose={() => handleCloseTab(tab.id)}
                        />
                      ) : (
                        <FileEditor
                          path={tab.data.path}
                          serverId={tabServerId}
                          inactiveServerFallback={inactiveServerFallback}
                          isActiveTab={isCurrent}
                          ref={editorRef(tab.id)}
                          onDirtyChange={(dirty) => handleTabDirtyChange(tab.id, dirty)}
                        />
                      )}
                      </Suspense>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        }
        statusBar={
          <StatusBar
            activeServer={activeServer}
            serverCount={servers.length}
            onToggleAgent={() => setIsAgentOpen(!isAgentOpen)}
            isAgentOpen={isAgentOpen}
            kernelStatus={statusBarTelemetry.kernelStatus}
            activeCellIndex={statusBarTelemetry.activeCellIndex}
          />
        }
      />
      <dialog
        ref={closeTabDialogRef}
        className="workbench-dialog"
        aria-labelledby="close-tab-dialog-message"
        onCancel={event => { if (closePhase !== 'idle') event.preventDefault(); }}
        onClose={() => {
          setCloseTarget(null);
          setCloseError('');
          setClosePhase('idle');
        }}
      >
        {closeTarget && (
          <>
            <p id="close-tab-dialog-message">
              {closeTarget.kind === 'exit' ? t('Save changes before quitting?') : t('Save changes before closing?')}
            </p>
            <ul className="mt-3 max-h-48 overflow-auto break-all text-sm">
              {pending.map(tab => <li key={tab.id}>{tab.data?.path || tab.title}</li>)}
            </ul>
            {closeError && <p role="alert" className="mt-2 break-words text-sm text-nb-error-text">{closeError}</p>}
            <div className="workbench-dialog__actions flex-wrap">
              <button type="button" className="btn btn-ghost" autoFocus disabled={closePhase !== 'idle'}
                onClick={() => closeTabDialogRef.current?.close()}>
                {t('Cancel')}
              </button>
              <button type="button" className="btn btn-ghost" disabled={closePhase !== 'idle'} onClick={finishClose}>
                {closeTarget.kind === 'exit' ? t('Quit without saving') : t('Close without saving')}
              </button>
              <button type="button" className="btn btn-primary" disabled={closePhase !== 'idle'} onClick={saveBeforeClose}>
                {closePhase === 'saving' ? t('Saving...') :
                  closeTarget.kind === 'exit' ? t('Save all and quit') : t('Save and close')}
              </button>
            </div>
          </>
        )}
      </dialog>
      {isSettingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen
            onClose={() => setIsSettingsOpen(false)}
            defaultTab={settingsTab}
            defaultAiSection={settingsTab === 'ai' ? 'reliability' : 'provider'}
          />
        </Suspense>
      )}
    </>
  );
}

export default App;
