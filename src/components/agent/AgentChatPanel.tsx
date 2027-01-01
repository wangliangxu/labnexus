import { readableError } from '../../utils/agentError';
import { t, useLocale, localizeStatus } from '../../i18n';
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import {
  Activity, Sparkles, ChevronDown, Database, FileText, GripVertical, History,
  Maximize2, MessageSquarePlus, Minimize2, MoreHorizontal, Pencil, Send,
  Square, Trash2, X, Zap,
} from 'lucide-react';
import { useAgent } from '../../hooks/useAgent';
import type { ExecutionMode, AgentChatContext, AgentSessionListItem, AiConfig, Skill } from '../../types/agent';
import {
  agentChatGptManageUsage, agentCreateSession, agentGetConfig, agentGetMcpConfig, agentListSessions, agentRenameSession,
} from '../../services/tauriIpc';
import { ToolConfirmModal } from './ToolConfirmModal';
import { latestSession, matchesNotebook } from './notebookSessions';
import { shouldSendOnEnter } from './chatKeyboard';
import { SkillSelector } from './SkillSelector';
import { MarkdownMessage, ToolExecutionCard } from './AgentMessageContent';

const KnowledgeModal = lazy(() =>
  import('./KnowledgeModal').then((m) => ({ default: m.KnowledgeModal }))
);
const TraceViewerModal = lazy(() =>
  import('./TraceViewerModal').then((m) => ({ default: m.TraceViewerModal }))
);

interface AgentChatPanelProps {
  isOpen: boolean;
  onTurnSettings: () => void;
  onClose: () => void;
  notebookPath?: string;
  serverId?: string;
  getWorkspaceContext?: () => AgentChatContext;
  width: number;
  onWidthChange: (width: number) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

type ContextChip = { id: string; label: string; value: string; keys: Array<keyof AgentChatContext> };

export const AgentChatPanel: React.FC<AgentChatPanelProps> = ({
  isOpen, onClose, onTurnSettings, notebookPath, serverId, getWorkspaceContext, width, onWidthChange, isFullscreen, onToggleFullscreen,
}) => {
  const locale = useLocale();
  const notebook = useMemo(() => ({ notebook_path: notebookPath, server_id: serverId }), [notebookPath, serverId]);
  const readContext = React.useCallback((): AgentChatContext => {
    const snapshot = getWorkspaceContext?.();
    return snapshot && notebook.notebook_path && matchesNotebook(snapshot, notebook) ? snapshot : notebook;
  }, [getWorkspaceContext, notebook]);
  const [sessionId, setSessionId] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [creating, setCreating] = useState(false);
  const [modes, setModes] = useState<Record<string, ExecutionMode>>({});
  const mode = modes[sessionId] ?? 'enhanced';
  const modeLabels = { review: t('Review mode'), enhanced: t('Enhanced mode'), auto: t('Auto mode') };
  const modeHint = {
    review: t('Ask before editing, saving or running code.'),
    enhanced: t('Add, edit and save cells automatically. Ask before deleting or running code.'),
    auto: t('Add, edit, delete and save cells automatically. Code still needs permission.'),
  }[mode];
  const [sessions, setSessions] = useState<AgentSessionListItem[]>([]);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [turnToDelete, setTurnToDelete] = useState<{ sessionId: string; messageId: string } | null>(null);
  const [deletingTurn, setDeletingTurn] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const inputPrompt = drafts[sessionId] ?? '';
  const setInputPrompt = (value: React.SetStateAction<string>) => {
    setDrafts(previous => ({
      ...previous,
      [sessionId]: typeof value === 'function' ? value(previous[sessionId] ?? '') : value,
    }));
  };
  const [injectContext, setInjectContext] = useState(true);
  const [excludedContext, setExcludedContext] = useState<string[]>([]);
  const [workspaceContext, setWorkspaceContext] = useState<AgentChatContext>({});
  const [aiConfig, setAiConfig] = useState<AiConfig | null>(null);
  const [mcpCount, setMcpCount] = useState(0);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [isSkillOpen, setIsSkillOpen] = useState(false);
  const [isKnowledgeOpen, setIsKnowledgeOpen] = useState(false);
  const [isTraceOpen, setIsTraceOpen] = useState(false);
  const scopeVersion = useRef(0);
  const listVersion = useRef(0);
  const restorePending = useRef(false);
  const draftIds = useRef(new Map<string, string>());
  const scopeKey = JSON.stringify([serverId, notebookPath]);
  const selectLatest = (items: AgentSessionListItem[]) => {
    const latest = latestSession(items, notebook);
    if (latest) {
      draftIds.current.delete(scopeKey);
      setSessionId(latest);
    } else {
      const id = draftIds.current.get(scopeKey) ?? `session-${crypto.randomUUID()}`;
      draftIds.current.set(scopeKey, id);
      setSessionId(id);
    }
  };
  const sessionPickerRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const {
    messages, status, currentStreamingThought, currentStreamingAnswer, activeToolCall, error, sendPrompt,
    progress, checkpoint, continueTask, endTask,
    confirmTool, cancelTask, clearHistory, deleteTurn, dismissError, queued, paused, resume, removePrompt,
  } = useAgent(sessionId);

  const refreshSessions = async (restore = false) => {
    if (!restore && restorePending.current) return;
    restorePending.current = restore;
    const request = ++listVersion.current;
    try {
      const loaded = isTauri() ? await agentListSessions() : [];
      if (request !== listVersion.current) return;
      setSessions(loaded);
      if (restore) selectLatest(loaded);
    } catch (cause) {
      if (request !== listVersion.current) return;
      if (restore) selectLatest([]);
      setPanelError(t('Unable to load conversations: {error}', { error: readableError(cause) }));
    } finally {
      if (restore && request === listVersion.current) {
        restorePending.current = false;
        setRestoring(false);
      }
    }
  };

  useLayoutEffect(() => {
    if (!isOpen) return;
    setRestoring(true);
    setCreating(false);
    setPanelError(null);
    setShowAll(false);
    setSessionMenuOpen(false);
    setRenameTitle(null);
    setDeleteConfirmOpen(false);
    setTurnToDelete(null);
    setWorkspaceContext(readContext());
    void refreshSessions(true);
    return () => {
      ++scopeVersion.current;
      ++listVersion.current;
    };
  }, [isOpen, notebook, readContext]);

  useEffect(() => {
    if (!isOpen || !isTauri()) return;
    void agentGetConfig(true).then(setAiConfig).catch(() => setAiConfig(null));
    void agentGetMcpConfig().then((config) => setMcpCount(config.servers.filter((server) => server.enabled).length)).catch(() => setMcpCount(0));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !isTauri() || restoring) return;
    const version = scopeVersion.current;
    const unlisten = listen('agent:session-title', () => {
      if (version === scopeVersion.current) void refreshSessions();
    });
    return () => { void unlisten.then((stop) => stop()); };
  }, [isOpen, restoring, notebook]);

  useEffect(() => {
    const refresh = () => { if (isTauri()) void agentGetConfig(true).then(setAiConfig).catch(() => {}); };
    window.addEventListener('labnexus:ai-config-changed', refresh);
    return () => window.removeEventListener('labnexus:ai-config-changed', refresh);
  }, []);

  useEffect(() => {
    if (isOpen && !restoring && status !== 'running' && isTauri()) void refreshSessions();
  }, [status]);

  useEffect(() => {
    if (!isOpen || !getWorkspaceContext) return;
    const update = () => setWorkspaceContext(readContext());
    update();
    const timer = window.setInterval(update, 2000);
    return () => window.clearInterval(timer);
  }, [getWorkspaceContext, readContext, isOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, currentStreamingThought, currentStreamingAnswer, isOpen]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }, [inputPrompt, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const dismissMenus = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!sessionPickerRef.current?.contains(event.target)) setSessionMenuOpen(false);
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target)) moreMenuRef.current.open = false;
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (moreMenuRef.current?.open) {
        moreMenuRef.current.open = false;
        moreMenuRef.current.querySelector('summary')?.focus();
      }
      if (sessionMenuOpen) {
        setSessionMenuOpen(false);
        sessionPickerRef.current?.querySelector('button')?.focus();
      }
    };
    window.addEventListener('pointerdown', dismissMenus);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('pointerdown', dismissMenus);
      window.removeEventListener('keydown', onEscape);
    };
  }, [isOpen, sessionMenuOpen]);

  const openFromMenu = (action: () => void) => {
    if (moreMenuRef.current) moreMenuRef.current.open = false;
    action();
  };

  const visibleSessions = notebookPath && !showAll
    ? sessions.filter(item => matchesNotebook(item, notebook)) : sessions;
  const currentSession = sessions.find((session) => session.session_id === sessionId);
  const contextChips = useMemo(() => buildContextChips(workspaceContext), [workspaceContext, locale]);
  const visibleContextChips = contextChips.filter((chip) => !excludedContext.includes(chip.id));
  const providerName = aiConfig?.provider === 'ollama'
    ? `Ollama · ${aiConfig.ollama.chat_model}`
    : aiConfig ? t('Remote · {model}', { model: aiConfig.remote.auth_mode === 'chatgpt' ? (aiConfig.remote.chatgpt_model || 'gpt-6.1-sol') : aiConfig.remote.chat_model }) : t('Provider unavailable');
  const runLabel = status === 'running'
    ? activeToolCall?.status === 'requires_confirmation' ? t('Waiting for approval') : activeToolCall?.status === 'running' ? t('Running tool') : t('Thinking')
    : t('Needs attention');

  if (!isOpen) return null;
  if (restoring) return <section className="agent-workspace" role="status">{t('Loading conversations…')}</section>;

  const createSession = async () => {
    const version = scopeVersion.current;
    setCreating(true);
    try {
      const id = `session-${crypto.randomUUID()}`;
      setSessionMenuOpen(false);
      await agentCreateSession(id, t('New Chat'), notebook);
      if (version !== scopeVersion.current) return;
      draftIds.current.delete(scopeKey);
      void refreshSessions();
      setSessionId(id);
      setPanelError(null);
    } catch (cause) {
      if (version === scopeVersion.current) setPanelError(t('Unable to create conversation: {error}', { error: readableError(cause) }));
    } finally {
      if (version === scopeVersion.current) setCreating(false);
    }
  };

  const renameSession = async () => {
    if (!renameTitle?.trim()) return;
    const version = scopeVersion.current;
    try {
      await agentRenameSession(sessionId, renameTitle.trim());
      if (version !== scopeVersion.current) return;
      setRenameTitle(null);
      await refreshSessions();
    } catch (cause) {
      setPanelError(t('Unable to rename conversation: {error}', { error: readableError(cause) }));
    }
  };

  const deleteSession = async () => {
    try {
      const version = scopeVersion.current;
      await clearHistory();
      setInputPrompt('');
      if (version !== scopeVersion.current) return;
      const remaining = sessions.filter((session) => session.session_id !== sessionId);
      setSessions(remaining);
      selectLatest(remaining);
      setDeleteConfirmOpen(false);
      await refreshSessions();
    } catch (cause) {
      setPanelError(t('Unable to delete conversation: {error}', { error: readableError(cause) }));
    }
  };

  const buildSelectedContext = (): AgentChatContext | undefined => {
    if (!injectContext) return {};
    const selected = { ...(readContext()) };
    for (const chip of contextChips.filter((item) => excludedContext.includes(item.id))) {
      for (const key of chip.keys) delete selected[key];
    }
    return selected;
  };

  const handleSend = async () => {
    if (!inputPrompt.trim() || creating || restorePending.current) return;
    const context = buildSelectedContext();
    // Persist the association even when notebook details are excluded from the prompt.
    if (isTauri() && draftIds.current.get(scopeKey) === sessionId) {
      const version = scopeVersion.current;
      setCreating(true);
      try {
        await agentCreateSession(sessionId, t('New Chat'), notebook);
        if (version !== scopeVersion.current) return;
        draftIds.current.delete(scopeKey);
        void refreshSessions();
      } catch (cause) {
        if (version === scopeVersion.current) setPanelError(t('Unable to create conversation: {error}', { error: readableError(cause) }));
        return;
      } finally {
        if (version === scopeVersion.current) setCreating(false);
      }
    }
    sendPrompt(inputPrompt, context, mode);
    setInputPrompt('');
    inputRef.current?.focus();
  };

  const startResize = (event: React.MouseEvent) => {
    if (isFullscreen) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: MouseEvent) => onWidthChange(Math.min(760, Math.max(400, startWidth + startX - moveEvent.clientX)));
    const stop = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  };

  return (
    <>
      <section className="agent-workspace" aria-label={t('LabNexus AI Agent')}>
        {!isFullscreen && <div className="agent-workspace__resizer" onMouseDown={startResize} role="separator" aria-label={t('Resize AI Agent panel')}><GripVertical size={16} /></div>}
        <header className="agent-workspace__header">
          <div className="agent-workspace__identity">
            <Sparkles size={18} strokeWidth={1.5} aria-hidden="true" />
            <div className="agent-session-picker" ref={sessionPickerRef}>
              <button type="button" disabled={creating} className="agent-session-picker__trigger" onClick={() => {
                setShowAll(false);
                void refreshSessions();
                setSessionMenuOpen((value) => !value);
                if (moreMenuRef.current) moreMenuRef.current.open = false;
              }} aria-label={t('Choose conversation')} aria-expanded={sessionMenuOpen} aria-controls="agent-conversations">
                <span>{currentSession?.title || t('Assistant')}</span><ChevronDown size={14} />
              </button>
              {sessionMenuOpen && (
                <div className="agent-session-menu" id="agent-conversations">
                  <div className="agent-session-menu__heading">{notebookPath ? <>
                    <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>{t('Current notebook')}</button>
                    <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>{t('All conversations')}</button>
                  </> : <span>{t('All conversations')}</span>}</div>
                  <div className="agent-session-menu__list">
                    {visibleSessions.length === 0 && <p className="agent-menu-empty">{t('No saved conversations yet.')}</p>}
                    {visibleSessions.map((session) => (
                      <button type="button" key={session.session_id} className={session.session_id === sessionId ? 'active' : ''} onClick={() => { setSessionId(session.session_id); setSessionMenuOpen(false); }}>
                        <span>{session.title}</span>
                        {(showAll || !notebookPath) && session.notebook_path && <span title={session.notebook_path}>{session.notebook_path}</span>}
                        <small>{formatRelativeTime(session.updated_at)} · {t('{count} messages', { count: session.message_count })}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="agent-workspace__header-actions">
            <button type="button" onClick={createSession} disabled={creating || status === 'running'} aria-label={t('New conversation')} title={t('New conversation')}><MessageSquarePlus size={16} strokeWidth={1.5} /></button>
            <details className="agent-more-menu" ref={moreMenuRef} onToggle={(event) => { if (event.currentTarget.open) setSessionMenuOpen(false); }}>
              <summary aria-label={t('More assistant options')} title={t('More options')}><MoreHorizontal size={18} strokeWidth={1.5} /></summary>
              <div className="agent-more-menu__content">
                <button type="button" onClick={() => openFromMenu(() => setIsSkillOpen(true))}><Zap size={15} />{t('Skills')}</button>
                <button type="button" onClick={() => openFromMenu(() => setIsKnowledgeOpen(true))}><Database size={15} />{t('Knowledge')}</button>
                <button type="button" onClick={() => openFromMenu(() => setIsTraceOpen(true))}><Activity size={15} />{t('Execution traces')}</button>
                <hr />
                <button type="button" onClick={() => openFromMenu(onToggleFullscreen)}>{isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}{isFullscreen ? t('Exit full screen') : t('Full screen')}</button>
                <button type="button" disabled={!currentSession || status === 'running'} onClick={() => openFromMenu(() => setRenameTitle(currentSession?.title || t('New Chat')))}><Pencil size={15} />{t('Rename conversation')}</button>
                <button type="button" className="danger" disabled={!currentSession || status === 'running'} onClick={() => openFromMenu(() => setDeleteConfirmOpen(true))}><Trash2 size={15} />{t('Delete conversation')}</button>
                <div className="agent-more-menu__runtime">
                  <span title={providerName}>{providerName}</span>
                  <span>{mcpCount} MCP · {localizeStatus(workspaceContext.kernel_status) || (workspaceContext.kernel_id ? t('Kernel connected') : t('No kernel'))}</span>
                </div>
              </div>
            </details>
            <button type="button" onClick={onClose} aria-label={t('Close AI Agent')} title={t('Close')}><X size={17} strokeWidth={1.5} /></button>
          </div>
        </header>
        {status !== 'idle' && <div className="agent-workspace__status" role="status"><span className={`agent-status-dot ${status}`} />{runLabel}
          {progress && <span className="ml-auto tabular-nums">{t('Turn {turn} / {limit}', { turn: progress.turn, limit: progress.limit })}</span>}
        </div>}

        <main className="agent-conversation" aria-live="polite">
          {messages.length === 0 && !currentStreamingThought && !currentStreamingAnswer && (
            <div className="agent-empty-state">
              <h3>{t('How can I help?')}</h3>
              <p>{t('Ask about your notebook or describe a task.')}</p>
              <div className="agent-empty-state__actions">
                <button type="button" onClick={() => setInputPrompt(t('Summarize the current notebook and identify the next useful analysis step.'))}>{t('Summarize notebook')}</button>
                <button type="button" onClick={() => setInputPrompt(t('Inspect the current error and propose a safe fix.'))}>{t('Diagnose error')}</button>
              </div>
            </div>
          )}

          {messages.map((message) => {
            if (message.role === 'tool') return null;
            if (message.role === 'user') return <div key={message.id} className="agent-message agent-message--user">
              <button type="button" className="agent-delete-turn" disabled={status === 'running' || !!checkpoint}
                title={t('Delete this exchange')} aria-label={t('Delete this exchange')}
                onClick={() => setTurnToDelete({ sessionId, messageId: message.id })}><Trash2 size={14} /></button>
              <div>{message.content}</div>
            </div>;
            return (
              <article key={message.id} className="agent-message agent-message--assistant">
                <div className="agent-message__avatar"><Sparkles size={14} strokeWidth={1.5} /></div>
                <div className="agent-message__body">
                  {message.reasoning_content && (
                    <details className="agent-tool-timeline">
                      <summary><Sparkles size={13} />{t('Reasoning')}</summary>
                      <div style={{ padding: '6px 10px', fontSize: '12px', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{message.reasoning_content}</div>
                    </details>
                  )}
                  {message.content && <MarkdownMessage content={message.content} onUseCode={(code) => setInputPrompt((current) => `${current}${current ? '\n\n' : ''}${code}`)} />}
                  {message.tool_calls && message.tool_calls.length > 0 && (
                    <details className="agent-tool-timeline">
                      <summary><History size={13} />{message.tool_calls.length} {t('tool')} {message.tool_calls.length === 1 ? 'call' : 'calls'}</summary>
                      {message.tool_calls.map((call) => <ToolExecutionCard key={call.id} call={call} result={messages.find((candidate) => candidate.role === 'tool' && candidate.tool_call_id === call.id)} />)}
                    </details>
                  )}
                </div>
              </article>
            );
          })}

          {(currentStreamingThought || currentStreamingAnswer) && (
            <article className="agent-message agent-message--assistant">
              <div className="agent-message__avatar"><Sparkles size={14} strokeWidth={1.5} /></div>
              <div className="agent-message__body">
                {currentStreamingThought && (
                  <details className="agent-tool-timeline" open={!currentStreamingAnswer}>
                    <summary><Sparkles size={13} />{t('Thinking')}</summary>
                    <div style={{ padding: '6px 10px', fontSize: '12px', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{currentStreamingThought}</div>
                  </details>
                )}
                {currentStreamingAnswer && <><MarkdownMessage content={currentStreamingAnswer} /><span className="agent-stream-cursor" /></>}
              </div>
            </article>
          )}

          {activeToolCall?.status === 'running' && (
            <div className="agent-running-card"><span className="agent-spinner" /><div><strong>{t('Running tool')}</strong><code>{activeToolCall.tool_name}</code></div></div>
          )}

          {(error || panelError) && (
            <div className="agent-error-card" role="alert"><div><strong>{t('Agent needs attention')}</strong><p>{error || panelError}</p></div><button type="button" onClick={() => { dismissError(); setPanelError(null); }} aria-label={t('Dismiss error')}><X size={15} /></button></div>
          )}
          <div ref={messagesEndRef} />
        </main>

        <footer className="agent-composer">
          {aiConfig?.provider === 'remote' && aiConfig.remote.auth_mode === 'chatgpt' && <div className="flex justify-between text-xs text-nb-text-secondary mb-2">
            <span>{t('Using ChatGPT plan')}</span>
            <button type="button" onClick={() => void agentChatGptManageUsage().catch((cause) => setPanelError(readableError(cause)))}>{t('Manage ChatGPT usage')}</button>
          </div>}
          {checkpoint && (
            <section className="agent-pause" role="status">
              <strong>{t('Task paused')} · {modeLabels[checkpoint.task.mode]} · {t('Turn {turn} / {limit}', { turn: checkpoint.pause.turn, limit: checkpoint.pause.limit })}</strong>
              <p>{checkpoint.pause.reason === 'repetition'
                ? t('The same tool results or errors repeated three times. Continue to try a different approach.')
                : t('Turn limit reached. Continue from the last result with a fresh turn budget.')}</p>
              {checkpoint.task.context?.notebook_path && <code>{checkpoint.task.context.notebook_path}</code>}
              <div>
                <button type="button" onClick={continueTask}>{t('Continue task')}</button>
                <button type="button" onClick={endTask}>{t('End task')}</button>
                <button type="button" onClick={onTurnSettings}>{t('Adjust limits')}</button>
              </div>
            </section>
          )}
          {queued.length > 0 && (
            <section className="agent-queue" aria-label={t('Queued messages')}>
              <div className="agent-queue__header">
                <span role="status">{paused
                  ? t('Queue paused · {count} waiting', { count: queued.length })
                  : t('{count} queued', { count: queued.length })}</span>
                {paused && !checkpoint && <button type="button" onClick={resume}>{t('Resume queue')}</button>}
              </div>
              <ol>
                {queued.map((item, index) => (
                  <li key={item.id}>
                    <span>{index + 1}</span>
                    <span title={item.prompt}>{modeLabels[item.mode]} · {item.prompt}</span>
                    <button type="button" onClick={() => removePrompt(item.id)}
                      aria-label={t('Remove queued message {number}', { number: index + 1 })}
                      title={t('Remove from queue')}><X size={13} /></button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <details className="agent-context-options">
            <summary><FileText size={13} /><span>{t('Notebook context')}</span><small>{injectContext ? t('{count} attached', { count: visibleContextChips.length }) : t('Off')}</small><ChevronDown size={12} /></summary>
            <div className="agent-context-options__content">
              <label><input type="checkbox" checked={injectContext} onChange={(event) => setInjectContext(event.target.checked)} />{t('Include notebook context')}</label>
              {injectContext && <>
                {visibleContextChips.length > 0 ? <div className="agent-context-chips">
                  {visibleContextChips.map((chip) => <span key={chip.id} title={chip.value}><FileText size={11} />{chip.label}<button type="button" onClick={() => setExcludedContext((items) => [...items, chip.id])} aria-label={t('Remove {name} context', { name: chip.label })}><X size={11} /></button></span>)}
                </div> : <p>{t('No notebook context attached.')}</p>}
                {excludedContext.length > 0 && <button type="button" className="agent-context-reset" onClick={() => setExcludedContext([])}>{t('Restore context')}</button>}
              </>}
            </div>
          </details>
          <div className="agent-mode-hint" aria-live="polite">
            {(status === 'running' || checkpoint) && t('Next message: ')}{modeHint}
          </div>
          <div className="agent-composer__input">
            <textarea readOnly={creating} ref={inputRef} rows={1} value={inputPrompt} onChange={(event) => setInputPrompt(event.target.value)} onKeyDown={(event) => {
              if (!shouldSendOnEnter(event.nativeEvent)) return;
              event.preventDefault();
              handleSend();
            }} placeholder={status === 'running' || paused ? t('Add a follow-up…') : t('Ask anything about your notebook…')}
              title={t('Enter to send · Shift+Enter for newline')} aria-label={t('Agent prompt')} />
            <div className="agent-composer__actions">
              <select className="agent-mode" aria-label={t('Execution mode')} title={modeHint}
                value={mode} onChange={event => {
                  const selected = event.target.value as ExecutionMode;
                  setModes(prev => ({ ...prev, [sessionId]: selected }));
                }}>
                <option value="review">{modeLabels.review}</option>
                <option value="enhanced">{modeLabels.enhanced}</option>
                <option value="auto">{modeLabels.auto}</option>
              </select>
              <div>
                {status === 'running' && <>
                  <button type="button" className="stop" onClick={() => cancelTask(false)} title={t('Stop Agent')}><Square size={14} />{t('Stop')}</button>
                  <button type="button" className="interrupt" onClick={() => cancelTask(true)} aria-label={t('Stop Agent and interrupt kernel')} title={t('Stop Agent and interrupt kernel')}><Zap size={14} /></button>
                </>}
                {status === 'running' || paused
                  ? <button type="button" className="send enqueue" onClick={handleSend} disabled={creating || !inputPrompt.trim()}><Send size={13} />{t('Add to queue')}</button>
                  : <button type="button" className="send" onClick={handleSend} disabled={creating || !inputPrompt.trim()} aria-label={t('Send prompt')}><Send size={15} /></button>}
              </div>
            </div>
          </div>
        </footer>
      </section>

      <ToolConfirmModal toolCall={activeToolCall} onConfirm={confirmTool} />
      {isSkillOpen && <SkillSelector onClose={() => setIsSkillOpen(false)} onSelectSkill={(skill: Skill) => setInputPrompt((current) => `/${skill.id} ${current}`.trim() + ' ')} />}
      <Suspense fallback={null}>
        {isKnowledgeOpen && <KnowledgeModal onClose={() => setIsKnowledgeOpen(false)} />}
        {isTraceOpen && <TraceViewerModal onClose={() => setIsTraceOpen(false)} />}
      </Suspense>

      {renameTitle !== null && <AgentDialog title={t('Rename conversation')} onClose={() => setRenameTitle(null)} actions={<><button type="button" onClick={() => setRenameTitle(null)}>{t('Cancel')}</button><button type="button" className="primary" onClick={renameSession}>{t('Save')}</button></>}><input autoFocus value={renameTitle} onChange={(event) => setRenameTitle(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void renameSession()} /></AgentDialog>}
      {turnToDelete?.sessionId === sessionId && <AgentDialog title={t('Delete this exchange?')} onClose={() => { if (!deletingTurn) setTurnToDelete(null); }}
        actions={<><button type="button" disabled={deletingTurn} onClick={() => setTurnToDelete(null)}>{t('Cancel')}</button>
          <button type="button" className="danger" disabled={deletingTurn || status === 'running'} onClick={async () => {
            setDeletingTurn(true);
            try {
              await deleteTurn(turnToDelete.messageId);
              setPanelError(null);
            } catch (cause) {
              setPanelError(readableError(cause));
            } finally {
              setDeletingTurn(false);
              setTurnToDelete(null);
            }
          }}>{t('Delete')}</button></>}>{t('Remove this question, its replies and tool records from this conversation?')}</AgentDialog>}
      {deleteConfirmOpen && <AgentDialog title={t('Delete this conversation?')} onClose={() => setDeleteConfirmOpen(false)} actions={<><button type="button" onClick={() => setDeleteConfirmOpen(false)}>{t('Cancel')}</button><button type="button" className="danger" onClick={deleteSession}>{t('Delete')}</button></>}><p>{t('This removes the conversation and its history. This action cannot be undone.')}</p></AgentDialog>}
    </>
  );
};

const AgentDialog: React.FC<{ title: string; onClose: () => void; actions: React.ReactNode; children: React.ReactNode }> = ({ title, onClose, actions, children }) => (
  <div className="agent-dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <div className="agent-dialog" role="dialog" aria-modal="true" aria-label={title}><div className="agent-dialog__header"><h3>{title}</h3><button type="button" onClick={onClose} aria-label={t('Close dialog')}><X size={16} /></button></div><div className="agent-dialog__content">{children}</div><div className="agent-dialog__actions">{actions}</div></div>
  </div>
);

function buildContextChips(context: AgentChatContext): ContextChip[] {
  const chips: ContextChip[] = [];
  if (context.notebook_path) chips.push({ id: 'notebook', label: context.notebook_path.split('/').pop() || context.notebook_path, value: context.notebook_path, keys: ['notebook_path', 'server_id', 'session_id'] });
  if (context.kernel_id) chips.push({ id: 'kernel', label: localizeStatus(context.kernel_status) || t('Kernel'), value: context.kernel_id, keys: ['kernel_id', 'kernel_status'] });
  if (context.active_cell_code) chips.push({ id: 'cell', label: t('Cell {index}', { index: typeof context.active_cell_index === 'number' ? context.active_cell_index + 1 : '' }).trim(), value: context.active_cell_code, keys: ['active_cell_id', 'active_cell_index', 'active_cell_code'] });
  if (context.last_error) chips.push({ id: 'error', label: t('Last error'), value: context.last_error, keys: ['last_error'] });
  return chips;
}

function formatRelativeTime(value: string): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return t('now');
  if (minutes < 60) return t('{count}m ago', { count: minutes });
  if (minutes < 1_440) return t('{count}h ago', { count: Math.round(minutes / 60) });
  return t('{count}d ago', { count: Math.round(minutes / 1_440) });
}
