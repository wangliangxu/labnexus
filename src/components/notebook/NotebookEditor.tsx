import type { EditorHandle } from '../../closeChanges';
import { t } from '../../i18n';
import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { EditorView } from '@codemirror/view';
import { Loader2, AlertTriangle, FileCode, GripVertical } from 'lucide-react';
import type { Cell, CellType, CellOutput, ContentItem, KernelSpec, NotebookMetadata, ServerConnection } from '../../types/jupyter';
import type { AgentChatContext } from '../../types/agent';
import {
  agentCompleteNotebookAction,
  jupyterGetContent,
  jupyterListKernelSpecs,
  jupyterSaveContent,
  jupyterSaveNotebookAs,
} from '../../services/tauriIpc';
import { resolveNotebookKernel } from './resolveNotebookKernel';
import { isJupyterServerConnectionError, normalizeJupyterConnectionErrorMessage } from '../../jupyterConnectionErrors';
import { readableError } from '../../utils/agentError';
import { useKernel } from '../../hooks/useKernel';
import { NotebookToolbar } from './NotebookToolbar';
import {
  DEFAULT_NOTEBOOK_ZOOM,
  NOTEBOOK_ZOOM_STEP,
  NotebookZoomContext,
  clampNotebookZoom,
  listenForNotebookPinch,
  notebookZoomShortcut,
  type NotebookZoomAction,
} from './notebookZoom';
import { scrollToNotebookHeading } from './scrollToNotebookHeading';
import { useNotebookViewport } from './useNotebookViewport';
import { CellEditor } from './CellEditor';
import {
  createNotebookCell,
  prepareRunCellExecutionState,
  updateCellSourceSnapshot, recordAgentEdit, type AgentEditSnapshot,
  type RunCellMode,
} from './notebookCellOps';
import {
  extractNotebookToc,
  resolveActiveTocHeadingId,
  type NotebookCursorPosition,
  type NotebookTocScrollRequest,
  type NotebookTocState,
} from './notebookToc';
import {
  isNotebookSectionCollapsed,
  resolveNotebookSections,
  setNotebookSectionCollapsed,
} from './notebookSections';
import './Notebook.css';
import { applyPendingOutputs, MAX_STREAM_CHARS } from './notebookOutputs';
import {
  GLOBAL_SETTINGS_CHANGED_EVENT,
  isEditableKeyboardTarget,
  keyboardEventMatchesShortcut,
  loadGlobalSettings,
  type GlobalSettings,
} from '../../services/globalSettings';

/* ── Button class tokens (for empty state) ───────────────────────── */
const nbBtn =
  'inline-flex items-center justify-center gap-1 min-h-[26px] px-2 ' +
  'border border-transparent rounded-sm bg-transparent ' +
  'text-nb-text-secondary text-xs leading-none whitespace-nowrap ' +
  'hover:border-nb-btn-hover-border hover:bg-nb-btn-hover ' +
  'disabled:opacity-45 disabled:cursor-default transition-colors';

const nbBtnPrimary =
  'inline-flex items-center justify-center gap-1 min-h-[26px] px-2 ' +
  'border border-nb-btn-primary rounded-sm bg-nb-btn-primary text-white ' +
  'text-xs leading-none whitespace-nowrap ' +
  'hover:border-nb-btn-primary-hover hover:bg-nb-btn-primary-hover ' +
  'disabled:opacity-45 disabled:cursor-default transition-colors';

interface NotebookEditorProps {
  path: string;
  serverId?: string;
  inactiveServerFallback?: React.ReactElement | null;
  serverConnection?: ServerConnection;
  isServerConnecting: boolean;
  onReconnectServer?: () => void;
  isActiveTab?: boolean;
  isVisible?: boolean;
  onClose?: () => void;
  ref?: React.Ref<EditorHandle>;
  onDirtyChange?: (isDirty: boolean) => void;
  onSavedAs: (notebook: ContentItem, serverId?: string) => void;
  onContextChange?: (ctx: AgentChatContext) => void;
  showHeadingNumbers?: boolean;
  tocOwnerId?: string;
  tocScrollRequest?: NotebookTocScrollRequest | null;
  onTocChange?: (ownerId: string, state: NotebookTocState) => void;
}

interface AgentNotebookActionEvent {
  action_id: string;
  run_id: string;
  action: 'add_cell' | 'save' | 'list_cells' | 'update_cell' | 'delete_cell';
  server_id: string;
  notebook_path: string;
  active_cell_id?: string;
  active_cell_index?: number;
  arguments: {
    cell_type?: CellType;
    source?: string;
    position?: 'above' | 'below' | 'end';
    cell_id?: string;
    cell_index?: number;
    include_outputs?: boolean;
  };
}

export const NotebookEditor: React.FC<NotebookEditorProps> = ({
  path,
  serverId,
  inactiveServerFallback,
  serverConnection,
  isServerConnecting,
  onReconnectServer,
  isActiveTab = true,
  isVisible = isActiveTab,
  ref,
  onDirtyChange,
  onSavedAs,
  onContextChange,
  showHeadingNumbers = false,
  tocOwnerId,
  tocScrollRequest,
  onTocChange,
}) => {
  const cancelTocScroll = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelTocScroll.current?.(), [tocScrollRequest]);
  const handledTocRequest = useRef<NotebookTocScrollRequest | null>(null);
  const [cells, setCells] = useState<Cell[]>([]);
  const [nbMetadata, setNbMetadata] = useState<Record<string, any>>({});
  const [lookup, setLookup] = useState<{ path: string; serverId?: string; metadata: NotebookMetadata } | null>(null);
  const [specs, setSpecs] = useState<KernelSpec[]>([]);
  const [selectedSpec, setSelectedSpec] = useState<KernelSpec>();
  const [serverDefault, setServerDefault] = useState<string>();
  const [kernelDraft, setKernelDraft] = useState<string | null>(null);
  const [rememberKernel, setRememberKernel] = useState(false);
  const [kernelSaveMessage, setKernelSaveMessage] = useState('');
  const kernelListId = React.useId();
  const savingRef = useRef(false);
  const saveAsDialogRef = useRef<HTMLDialogElement>(null);
  const saveAsTitleId = React.useId();
  const [saveAsPath, setSaveAsPath] = useState('');
  const [saveAsError, setSaveAsError] = useState('');
  const [lookupError, setLookupError] = useState('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [notebookZoom, setNotebookZoom] = useState(DEFAULT_NOTEBOOK_ZOOM);
  const notebookRef = useRef<HTMLDivElement>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const isServerConnected = serverConnection?.status === 'connected';
  const hasLoadedNotebook = lookup !== null && lookup.path === path && lookup.serverId === serverId;
  const scrollRef = useNotebookViewport(isVisible && hasLoadedNotebook);
  const [activeCellIndex, setActiveCellIndex] = useState<number>(0);
  const [executingCellIds, setExecutingCellIds] = useState<string[]>([]);
  const [runCurrentCellShortcut, setRunCurrentCellShortcut] = useState(
    () => loadGlobalSettings().runCurrentCellShortcut
  );
  const [cursorPosition, setCursorPosition] = useState<NotebookCursorPosition>({
    cellIndex: 0,
    line: 0,
  });
  const cellsRef = useRef<Cell[]>([]);
  const [agentEdit, setAgentEdit] = useState<AgentEditSnapshot | null>(null);
  const dragRef = useRef<{ cellId: string; pointerId: number; startY: number } | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; after: boolean } | null>(null);
  const cellElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const sourceCommitTimersRef = useRef<Map<string, number>>(new Map());
  const pendingExecutionResolversRef = useRef<Map<string, Array<(hadError: boolean) => void>>>(
    new Map()
  );

  // Extract notebook filename from path
  const notebookName = path.split('/').pop() || path;

  React.useLayoutEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const resolvePendingCellExecution = useCallback((cellId: string, hadError: boolean) => {
    const waiters = pendingExecutionResolversRef.current.get(cellId);
    if (waiters) {
      pendingExecutionResolversRef.current.delete(cellId);
      waiters.forEach((resolve) => resolve(hadError));
    }
  }, []);

  const clearAllPendingCellExecutions = useCallback(() => {
    pendingExecutionResolversRef.current.forEach((waiters) => {
      waiters.forEach((resolve) => resolve(true));
    });
    pendingExecutionResolversRef.current.clear();
    setExecutingCellIds([]);
  }, []);

  const setCellsSnapshot = useCallback((nextCells: Cell[]) => {
    cellsRef.current = nextCells;
    setCells(nextCells);
  }, []);

  const updateCellsSnapshot = useCallback((updater: (current: Cell[]) => Cell[]) => {
    const nextCells = updater(cellsRef.current);
    cellsRef.current = nextCells;
    setCells(nextCells);
    return nextCells;
  }, []);

  const flushSourceCommits = useCallback(() => {
    sourceCommitTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    sourceCommitTimersRef.current.clear();
    setCells(cellsRef.current);
  }, []);

  const scheduleSourceCommit = useCallback((cellId: string) => {
    const currentTimer = sourceCommitTimersRef.current.get(cellId);
    if (currentTimer !== undefined) {
      window.clearTimeout(currentTimer);
    }

    const timerId = window.setTimeout(() => {
      sourceCommitTimersRef.current.delete(cellId);
      setCells(cellsRef.current);
    }, 180);
    sourceCommitTimersRef.current.set(cellId, timerId);
  }, []);

  useEffect(() => {
    return () => {
      sourceCommitTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      sourceCommitTimersRef.current.clear();
      clearAllPendingCellExecutions();
    };
  }, [clearAllPendingCellExecutions]);

  useEffect(() => {
    const handleSettingsChanged = (event: Event) => {
      const settings = (event as CustomEvent<GlobalSettings>).detail;
      setRunCurrentCellShortcut(settings.runCurrentCellShortcut);
    };
    window.addEventListener(GLOBAL_SETTINGS_CHANGED_EVENT, handleSettingsChanged);
    return () => window.removeEventListener(GLOBAL_SETTINGS_CHANGED_EVENT, handleSettingsChanged);
  }, []);

  // Kernel outputs are buffered and applied once per animation frame, so chatty
  // `print` loops cause one React render per frame instead of one per message.
  const pendingOutputsRef = useRef<Map<string, CellOutput[]>>(new Map());
  const outputFlushFrameRef = useRef<number | null>(null);

  const flushPendingOutputs = useCallback(() => {
    if (outputFlushFrameRef.current !== null) {
      window.cancelAnimationFrame(outputFlushFrameRef.current);
      outputFlushFrameRef.current = null;
    }
    const pending = pendingOutputsRef.current;
    if (pending.size === 0) return;
    pendingOutputsRef.current = new Map();
    const marker = t('Output truncated: showing the last {size} of stream output', {
      size: `${Math.round(MAX_STREAM_CHARS / 1000)}K chars`,
    });
    updateCellsSnapshot((prevCells) => applyPendingOutputs(prevCells, pending, marker));
  }, [updateCellsSnapshot]);

  useEffect(() => () => {
    if (outputFlushFrameRef.current !== null) {
      window.cancelAnimationFrame(outputFlushFrameRef.current);
    }
  }, []);

  // Handle incoming outputs from kernel WebSocket
  const handleCellOutput = useCallback(
    (cellId: string, output: CellOutput) => {
      const queue = pendingOutputsRef.current.get(cellId);
      if (queue) queue.push(output);
      else pendingOutputsRef.current.set(cellId, [output]);
      if (outputFlushFrameRef.current === null) {
        outputFlushFrameRef.current = window.requestAnimationFrame(() => {
          outputFlushFrameRef.current = null;
          flushPendingOutputs();
        });
      }
      setIsDirty(true);
    },
    [flushPendingOutputs]
  );

  const handleCellExecutionCount = useCallback(
    (cellId: string, executionCount: number) => {
      updateCellsSnapshot((prevCells) =>
        prevCells.map((cell) => {
          if (cell.id === cellId) {
            return {
              ...cell,
              execution_count: executionCount,
            };
          }
          return cell;
        })
      );
      setIsDirty(true);
    },
    [updateCellsSnapshot]
  );

  const handleCellExecutionDone = useCallback(
    (cellId: string, executionCount?: number, hadError?: boolean) => {
      // Make sure every output of this execution is in cellsRef before waiters resume.
      flushPendingOutputs();
      if (executionCount !== undefined) {
        handleCellExecutionCount(cellId, executionCount);
      }
      setExecutingCellIds((prev) => prev.filter((id) => id !== cellId));
      resolvePendingCellExecution(cellId, Boolean(hadError));
      setIsDirty(true);
    },
    [flushPendingOutputs, handleCellExecutionCount, resolvePendingCellExecution]
  );

  // Initialize kernel hook
  const kernel = useKernel({
    serverId,
    notebookPath: path,
    onCellOutput: handleCellOutput,
    onCellExecutionCount: handleCellExecutionCount,
    onCellExecutionDone: handleCellExecutionDone,
  });
  const { startSession } = kernel;
  useEffect(() => {
    if (!lookup || lookup.path !== path || lookup.serverId !== serverId) return;
    let active = true;
    setSpecs([]);
    setSelectedSpec(undefined);
    setLookupError('');
    void jupyterListKernelSpecs(serverId).then(({ specs: available, defaultName }) => {
      if (!active) return;
      setServerDefault(defaultName);
      setSpecs(available);
      if (!available.length) setLookupError(t('No kernels are registered on this server.'));
      const match = resolveNotebookKernel(lookup.metadata, available);
      if (match) {
        setSelectedSpec(match);
        void startSession(match.name);
      }
    }).catch(error => {
      if (!active) return;
      const message = readableError(error);
      setLookupError(isJupyterServerConnectionError(error, message)
        ? t('Reconnect to the Jupyter server, then connect the Notebook kernel again.')
        : normalizeJupyterConnectionErrorMessage(message));
    });
    return () => { active = false; };
  }, [lookup, path, serverId, startSession]);

  const canSelectKernel = !kernel.isConnecting && !isSaving && kernel.status !== 'busy' &&
    kernel.status !== 'restarting' && !executingCellIds.length;
  const openKernelPicker = (name = '') => {
    setKernelDraft(name);
    setRememberKernel(false);
    setKernelSaveMessage('');
  };
  const canRunCode = kernel.isReady;
  const activeCellType = cells[activeCellIndex]?.cell_type || 'code';
  const { foldableCells, hidingSections } = useMemo(
    () => resolveNotebookSections(cells),
    [cells]
  );

  const revealCell = useCallback((index: number) => {
    const hiddenBy = hidingSections.get(index);
    if (!hiddenBy) return;
    updateCellsSnapshot(current => current.map((cell, cellIndex) =>
      hiddenBy.includes(cell.id || `cell-${cellIndex}`) ? setNotebookSectionCollapsed(cell, false) : cell
    ));
    setIsDirty(true);
  }, [hidingSections, updateCellsSnapshot]);

  useLayoutEffect(() => {
    revealCell(activeCellIndex);
  }, [activeCellIndex, revealCell]);

  const tocHeadings = useMemo(() => extractNotebookToc(cells), [cells]);
  const numberedHeadingsByCell = useMemo(() => {
    const byCell = new Map<number, typeof tocHeadings>();
    if (showHeadingNumbers) {
      for (const heading of tocHeadings) {
        const entries = byCell.get(heading.cellIndex);
        if (entries) entries.push(heading);
        else byCell.set(heading.cellIndex, [heading]);
      }
    }
    return byCell;
  }, [showHeadingNumbers, tocHeadings]);
  const activeTocHeadingId = useMemo(
    () => resolveActiveTocHeadingId(tocHeadings, cursorPosition),
    [cursorPosition, tocHeadings]
  );

  useEffect(() => {
    if (!tocOwnerId || !onTocChange) return;
    onTocChange(tocOwnerId, {
      headings: tocHeadings,
      activeHeadingId: activeTocHeadingId,
    });
  }, [activeTocHeadingId, onTocChange, tocHeadings, tocOwnerId]);

  useEffect(() => {
    if (!tocScrollRequest || tocScrollRequest.tabId !== tocOwnerId ||
      handledTocRequest.current === tocScrollRequest) return;

    const heading = tocHeadings.find((item) => item.id === tocScrollRequest.headingId);
    if (!heading) return;

    if (hidingSections.has(heading.cellIndex)) {
      revealCell(heading.cellIndex);
      return;
    }

    const target = cellElementsRef.current.get(heading.cellId);
    if (!target) return;

    handledTocRequest.current = tocScrollRequest;
    setActiveCellIndex(heading.cellIndex);
    setCursorPosition({ cellIndex: heading.cellIndex, line: heading.line });
    cancelTocScroll.current = scrollToNotebookHeading(target, heading.line);
  }, [tocOwnerId, tocScrollRequest, tocHeadings, hidingSections, revealCell]);

  const extractCellLastError = useCallback((cell?: Cell): string | undefined => {
    if (!cell?.outputs) return undefined;
    let lastErr: string | undefined;
    for (const out of cell.outputs) {
      if (out.output_type === 'error') {
        const errOut = out as any;
        lastErr = `${errOut.ename}: ${errOut.evalue}\n${(errOut.traceback || []).join('\n')}`;
      }
    }
    return lastErr;
  }, []);

  // Sync workspace context with AI Agent (only when this notebook tab is active)
  useEffect(() => {
    if (!onContextChange || !isActiveTab) return;
    const activeCell = cells[activeCellIndex];
    const rawSource = activeCell?.source;
    const code = Array.isArray(rawSource) ? rawSource.join('') : (rawSource || '');
    const lastErr = extractCellLastError(activeCell);
    onContextChange({
      server_id: serverId,
      notebook_path: path,
      session_id: kernel.session?.id,
      kernel_id: kernel.kernel?.id,
      active_cell_id: activeCell?.id,
      active_cell_index: activeCellIndex,
      active_cell_code: code,
      kernel_status: kernel.status,
      last_error: lastErr,
    });
  }, [
    path,
    serverId,
    isActiveTab,
    activeCellIndex,
    cells,
    kernel.session?.id,
    kernel.kernel?.id,
    kernel.status,
    onContextChange,
    extractCellLastError,
  ]);

  // Retry an unopened notebook when its server becomes available. Keep loaded edits in memory.
  useEffect(() => {
    if (!isServerConnected || hasLoadedNotebook) return;
    let isMounted = true;
    const loadNotebook = async () => {
      setLoadError(null);
      try {
        const item = await jupyterGetContent(path, serverId);
        if (!isMounted) return;

        const content = item.content as Record<string, any>;
        if (content && Array.isArray(content.cells)) {
          const loadedCells: Cell[] = content.cells.map((c: any, idx: number) => ({
            id: c.id || `cell-${idx}-${crypto.randomUUID()}`,
            cell_type: c.cell_type || 'code',
            source: c.source || '',
            outputs: c.outputs || [],
            execution_count: c.execution_count ?? null,
            metadata: c.metadata || {},
            attachments: c.attachments,
          }));
          setCellsSnapshot(loadedCells);
          setActiveCellIndex(0);
          setCursorPosition({ cellIndex: 0, line: 0 });
        } else {
          // Empty or new notebook
          setCellsSnapshot([
            createNotebookCell('code'),
          ]);
          setActiveCellIndex(0);
          setCursorPosition({ cellIndex: 0, line: 0 });
        }
        setIsDirty(false);

        const metadata = content?.metadata || {};
        setNbMetadata(metadata);
        setLookup({ path, serverId, metadata });
      } catch (e: unknown) {
        if (isMounted) {
          const message = readableError(e);
          setLoadError(isJupyterServerConnectionError(e, message)
            ? t('Could not reach the Jupyter server. Check the connection and retry.')
            : message && message !== '[object Object]'
              ? normalizeJupyterConnectionErrorMessage(message)
              : t('An unknown error occurred'));
        }
      }
    };

    loadNotebook();
    return () => {
      isMounted = false;
    };
  }, [path, serverId, isServerConnected, hasLoadedNotebook, loadAttempt, setCellsSnapshot]);

  // Save Notebook
  const saveNotebook = useCallback(async (kernelToSave?: KernelSpec, copyPath?: string) => {
    if (savingRef.current) {
      throw new Error('Notebook save is already in progress');
    }
    if (!isDirty && !kernelToSave && !copyPath) return;
    savingRef.current = true;
    setIsSaving(true);
    try {
      flushPendingOutputs();
      flushSourceCommits();
      const latestCells = cellsRef.current;
      const nbData = {
        cells: latestCells.map((c) => ({
          id: c.id,
          cell_type: c.cell_type,
          metadata: c.metadata || {},
          source: c.source,
          ...(c.cell_type === 'code'
            ? { execution_count: c.execution_count ?? null, outputs: c.outputs || [] }
            : { attachments: c.attachments }),
        })),
        metadata: kernelToSave
          ? { ...nbMetadata, kernelspec: kernelToSave, labnexus_kernel_choice: kernelToSave.name }
          : nbMetadata,
        nbformat: 4,
        nbformat_minor: 5,
      };
      if (copyPath) return await jupyterSaveNotebookAs(copyPath, nbData, serverId);
      await jupyterSaveContent(path, nbData, serverId);
      if (kernelToSave) setNbMetadata(nbData.metadata);
      setIsDirty(cellsRef.current !== latestCells || pendingOutputsRef.current.size > 0 ||
        sourceCommitTimersRef.current.size > 0);
    } catch (e: unknown) {
      console.error('Failed to save notebook:', e);
      throw e;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [flushPendingOutputs, flushSourceCommits, nbMetadata, path, serverId, isDirty]);

  const handleSave = useCallback(() => saveNotebook(), [saveNotebook]);

  React.useImperativeHandle(ref, () => ({ isDirty, save: handleSave }), [handleSave, isDirty]);

  const openSaveAs = useCallback(() => {
    const dialog = saveAsDialogRef.current;
    if (!dialog || dialog.open || savingRef.current) return;
    setSaveAsPath(path.replace(/\.ipynb$/i, '') + '-copy.ipynb');
    setSaveAsError('');
    dialog.showModal();
  }, [path]);

  const handleSaveAs = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingRef.current) return;

    const target = saveAsPath.trim().replace(/^\/+/, '');
    if (!target || /[\\\x00-\x1f\x7f]/.test(target) ||
        target.split('/').some((part) => !part.trim() || part === '.' || part === '..')) {
      setSaveAsError(t('Enter a valid Notebook path.'));
      return;
    }
    const copyPath = target.replace(/\.ipynb$/i, '') + '.ipynb';
    if (copyPath === path.replace(/^\/+/, '')) {
      setSaveAsError(t('Choose a different path from the original Notebook.'));
      return;
    }

    setSaveAsError('');
    let saved: ContentItem | undefined;
    try {
      saved = await saveNotebook(undefined, copyPath);
    } catch (error) {
      const message = typeof error === 'object' && error !== null && 'message' in error
        ? String(error.message)
        : String(error);
      setSaveAsError(message.startsWith('Jupyter API error: 409')
        ? t('A file or folder already exists at this path.')
        : t('Could not save the Notebook copy. {error}', { error: message }));
      return;
    }
    if (!saved) return;
    saveAsDialogRef.current?.close();
    onSavedAs(saved, serverId);
  };

  const saveKernel = async (spec: KernelSpec) => {
    try {
      await saveNotebook(spec);
      setKernelSaveMessage(t('Saved {name} as the Notebook default.', { name: spec.name }));
    } catch (error) {
      setKernelSaveMessage(String(error));
    }
  };

  const applyKernel = async () => {
    const name = kernelDraft?.trim();
    if (!name || !canSelectKernel) return;
    const spec = specs.find(item => item.name === name) || { name, display_name: name };
    if (kernel.kernel?.name !== name || !kernel.isReady) {
      if (!await startSession(name, true)) return;
    }
    setSelectedSpec(spec);
    setSpecs(previous => previous.some(item => item.name === name) ? previous : [...previous, spec]);
    setKernelDraft(null);
    if (rememberKernel) await saveKernel(spec);
  };

  // Execute notebook mutations requested by the Agent and acknowledge the real result.
  useEffect(() => {
    const resolveTargetCellIndex = (payload: AgentNotebookActionEvent): number => {
      const current = cellsRef.current;
      if (payload.arguments.cell_id) {
        const idx = current.findIndex((c) => c.id === payload.arguments.cell_id);
        if (idx === -1) {
          throw new Error(`Cell with id '${payload.arguments.cell_id}' not found in '${path}'.`);
        }
        return idx;
      }
      if (typeof payload.arguments.cell_index === 'number') {
        if (payload.arguments.cell_index < 0 || payload.arguments.cell_index >= current.length) {
          throw new Error(
            `cell_index ${payload.arguments.cell_index} is out of bounds (notebook has ${current.length} cells).`
          );
        }
        return payload.arguments.cell_index;
      }
      if (payload.active_cell_id) {
        const idx = current.findIndex((c) => c.id === payload.active_cell_id);
        if (idx !== -1) return idx;
      }
      if (
        typeof payload.active_cell_index === 'number' &&
        payload.active_cell_index >= 0 &&
        payload.active_cell_index < current.length
      ) {
        return payload.active_cell_index;
      }
      return Math.min(Math.max(0, activeCellIndex), Math.max(0, current.length - 1));
    };

    const unlisten = listen<AgentNotebookActionEvent>(
      'agent:notebook_action',
      async ({ payload }) => {
        if (payload.notebook_path !== path || payload.server_id !== serverId) return;

        try {
          if (!hasLoadedNotebook) {
            throw new Error(`Notebook '${path}' has not loaded yet.`);
          }
          if (payload.action === 'save') {
            await handleSave();
            await agentCompleteNotebookAction(
              payload.action_id,
              true,
              `Notebook '${path}' saved successfully.`
            );
            return;
          }

          if (payload.action === 'list_cells') {
            flushSourceCommits();
            const includeOutputs = payload.arguments.include_outputs !== false;
            const summary = cellsRef.current.map((cell, index) => {
              const sourceText = Array.isArray(cell.source) ? cell.source.join('') : (cell.source || '');
              const entry: Record<string, unknown> = {
                index,
                id: cell.id,
                cell_type: cell.cell_type,
                execution_count: cell.execution_count ?? null,
                is_active: index === activeCellIndex,
                source: sourceText,
              };
              if (includeOutputs && cell.cell_type === 'code' && cell.outputs?.length) {
                entry.outputs = cell.outputs.map((out) => {
                  if (out.output_type === 'stream') {
                    const text = Array.isArray(out.text) ? out.text.join('') : out.text;
                    return { output_type: 'stream', name: out.name, text: text.slice(0, 1000) };
                  }
                  if (out.output_type === 'error') {
                    return {
                      output_type: 'error',
                      ename: out.ename,
                      evalue: out.evalue,
                    };
                  }
                  const plain = out.data?.['text/plain'];
                  const plainText = Array.isArray(plain) ? plain.join('') : (plain || '');
                  return {
                    output_type: out.output_type,
                    mime_types: Object.keys(out.data || {}),
                    text_preview: String(plainText).slice(0, 1000),
                  };
                });
              }
              return entry;
            });
            await agentCompleteNotebookAction(
              payload.action_id,
              true,
              JSON.stringify(
                {
                  notebook_path: path,
                  cell_count: summary.length,
                  active_cell_index: activeCellIndex,
                  cells: summary,
                },
                null,
                2
              )
            );
            return;
          }

          const commitAgentEdit = (after: Cell[]) => {
            const before = cellsRef.current;
            setAgentEdit(previous => recordAgentEdit(previous, payload.run_id, before, after));
            setCellsSnapshot(after);
          };

          if (payload.action === 'add_cell') {
            const cellType = payload.arguments.cell_type ?? 'code';
            const position = payload.arguments.position ?? 'below';
            const newCell = {
              ...createNotebookCell(cellType),
              source: payload.arguments.source ?? '',
            };
            const requestedIndex = payload.active_cell_id
              ? cellsRef.current.findIndex((cell) => cell.id === payload.active_cell_id)
              : (payload.active_cell_index ?? activeCellIndex);
            const anchorIndex = requestedIndex >= 0 ? requestedIndex : activeCellIndex;
            const insertIndex = position === 'end'
              ? cellsRef.current.length
              : position === 'above'
                ? Math.max(0, anchorIndex)
                : Math.min(cellsRef.current.length, anchorIndex + 1);

            commitAgentEdit([
              ...cellsRef.current.slice(0, insertIndex),
              newCell,
              ...cellsRef.current.slice(insertIndex),
            ]);
            setActiveCellIndex(insertIndex);
            setCursorPosition({ cellIndex: insertIndex, line: 0 });
            setIsDirty(true);
            await agentCompleteNotebookAction(
              payload.action_id,
              true,
              `Added a ${cellType} cell (id: ${newCell.id}) at index ${insertIndex} in '${path}'.`
            );
            return;
          }

          if (payload.action === 'update_cell') {
            flushSourceCommits();
            if (cellsRef.current.length === 0) {
              throw new Error(`Notebook '${path}' has no cells to update.`);
            }
            const targetIndex = resolveTargetCellIndex(payload);
            const targetCell = cellsRef.current[targetIndex];
            const nextType = payload.arguments.cell_type ?? targetCell.cell_type;
            const nextSource =
              payload.arguments.source !== undefined
                ? payload.arguments.source
                : targetCell.source;

            commitAgentEdit(
              cellsRef.current.map((c, idx) =>
                idx === targetIndex
                  ? {
                      ...c,
                      cell_type: nextType,
                      source: nextSource,
                      ...(nextType !== c.cell_type ? { outputs: [], execution_count: null } : {}),
                    }
                  : c
              )
            );
            setActiveCellIndex(targetIndex);
            setCursorPosition({ cellIndex: targetIndex, line: 0 });
            setIsDirty(true);
            await agentCompleteNotebookAction(
              payload.action_id,
              true,
              `Updated cell at index ${targetIndex} (id: ${targetCell.id}) in '${path}'.`
            );
            return;
          }

          if (payload.action === 'delete_cell') {
            flushSourceCommits();
            if (cellsRef.current.length === 0) {
              throw new Error(`Notebook '${path}' has no cells to delete.`);
            }
            const targetIndex = resolveTargetCellIndex(payload);
            const targetCell = cellsRef.current[targetIndex];
            if (cellsRef.current.length <= 1) {
              const replacement = createNotebookCell('code');
              commitAgentEdit([replacement]);
              setActiveCellIndex(0);
              setCursorPosition({ cellIndex: 0, line: 0 });
              setIsDirty(true);
              await agentCompleteNotebookAction(
                payload.action_id,
                true,
                `Cleared the only remaining cell (index 0) in '${path}'.`
              );
              return;
            }

            const nextCells = cellsRef.current.filter((_, idx) => idx !== targetIndex);
            const nextActive = Math.min(activeCellIndex, nextCells.length - 1);
            commitAgentEdit(nextCells);
            setActiveCellIndex(nextActive);
            setCursorPosition({ cellIndex: nextActive, line: 0 });
            setIsDirty(true);
            await agentCompleteNotebookAction(
              payload.action_id,
              true,
              `Deleted cell at index ${targetIndex} (id: ${targetCell.id}) from '${path}'.`
            );
            return;
          }

          throw new Error(`Unsupported notebook action: ${payload.action}`);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          try {
            await agentCompleteNotebookAction(payload.action_id, false, message);
          } catch (ackError) {
            console.error('Failed to acknowledge Agent notebook action:', ackError);
          }
        }
      }
    );

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [activeCellIndex, flushSourceCommits, handleSave, hasLoadedNotebook, path, serverId, setCellsSnapshot]);

  // Notebook save shortcuts apply only to the active tab.
  useEffect(() => {
    if (!isActiveTab) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (e.repeat || saveAsDialogRef.current?.open ||
          !hasLoadedNotebook || savingRef.current) return;
      if (e.shiftKey) openSaveAs();
      else void handleSave().catch(() => {});
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, hasLoadedNotebook, isActiveTab, openSaveAs]);

  const adjustNotebookZoom = useCallback((action: NotebookZoomAction) => {
    setNotebookZoom((current) => {
      if (action === 'reset') return DEFAULT_NOTEBOOK_ZOOM;
      const step = action === 'in' ? NOTEBOOK_ZOOM_STEP : -NOTEBOOK_ZOOM_STEP;
      return clampNotebookZoom(Math.round(current) + step);
    });
  }, []);

  const applyPinchZoom = useCallback((factor: number) => {
    setNotebookZoom((current) => clampNotebookZoom(current * factor));
  }, []);

  useEffect(() => {
    const notebook = notebookRef.current;
    if (!notebook || !isActiveTab) return;
    const stopListening = listenForNotebookPinch(notebook, applyPinchZoom, (event) =>
      !(event.target instanceof Element && event.target.closest('[data-notebook-image-zoom]'))
    );
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target !== document.body && !(target instanceof Node && notebook.contains(target))) return;
      const action = notebookZoomShortcut(event);
      if (!action) return;
      event.preventDefault();
      adjustNotebookZoom(action);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      stopListening();
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [adjustNotebookZoom, applyPinchZoom, hasLoadedNotebook, isActiveTab]);

  useEffect(() => {
    if (!isActiveTab) return;
    // CodeMirror caches geometry that can change even when CSS layout dimensions stay the same.
    notebookRef.current?.querySelectorAll<HTMLElement>('.cm-editor').forEach((element) => {
      EditorView.findFromDOM(element)?.requestMeasure();
    });
  }, [notebookZoom, isActiveTab]);

  // Cell operations
  const handleRunCell = async (
    index: number,
    mode: RunCellMode = 'stay',
    waitForCompletion = false,
    selectCell = true
  ): Promise<boolean> => {
    flushSourceCommits();
    const currentCells = cellsRef.current;
    const cell = currentCells[index];
    if (!cell || cell.cell_type !== 'code') return false;
    if (!canRunCode) return false;

    const cellId = cell.id || `cell-${index}`;
    const sourceText =
      typeof cell.source === 'string' ? cell.source : cell.source.join('');
    const transition = prepareRunCellExecutionState(currentCells, index, mode);
    setCellsSnapshot(transition.cells);
    if (selectCell) {
      setActiveCellIndex(transition.activeCellIndex);
      setCursorPosition({ cellIndex: transition.activeCellIndex, line: 0 });
    }
    setIsDirty(true);
    setExecutingCellIds((prev) => (prev.includes(cellId) ? prev : [...prev, cellId]));

    if (mode !== 'stay') {
      const nextCell = transition.cells[transition.activeCellIndex];
      const nextCellId = nextCell?.id;
      requestAnimationFrame(() => {
        const element = nextCellId ? cellElementsRef.current.get(nextCellId) : undefined;
        const editor = element?.querySelector<HTMLElement>('.notebook-cell__input .notebook-cell__preview, .cm-content');
        (editor ?? element)?.focus();
      });
    }

    const completionPromise = waitForCompletion
      ? new Promise<boolean>((resolve) => {
          const existing = pendingExecutionResolversRef.current.get(cellId) || [];
          existing.push(resolve);
          pendingExecutionResolversRef.current.set(cellId, existing);
        })
      : null;

    const didSend = await kernel.executeCell(cellId, sourceText);
    if (!didSend) {
      setExecutingCellIds((prev) => prev.filter((id) => id !== cellId));
      resolvePendingCellExecution(cellId, true);
      return true;
    }

    if (completionPromise) {
      return await completionPromise;
    }
    return false;
  };

  // Run the selected cell even when CodeMirror itself does not have focus.
  useEffect(() => {
    if (!isActiveTab) return;
    const handleNotebookShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        isEditableKeyboardTarget(event.target) ||
        !keyboardEventMatchesShortcut(event, runCurrentCellShortcut)
      ) {
        return;
      }

      event.preventDefault();
      void handleRunCell(activeCellIndex, 'advance');
    };

    window.addEventListener('keydown', handleNotebookShortcut);
    return () => window.removeEventListener('keydown', handleNotebookShortcut);
  }, [activeCellIndex, runCurrentCellShortcut, canRunCode, isActiveTab]);

  const handleRunAll = async () => {
    flushSourceCommits();
    const currentCells = cellsRef.current;
    for (let i = 0; i < currentCells.length; i++) {
      const cell = currentCells[i];
      if (cell.cell_type === 'code') {
        const hidden = cellElementsRef.current.get(cell.id || `cell-${i}`)?.hidden;
        const hadError = await handleRunCell(i, 'stay', true, !hidden);
        if (hadError) {
          break;
        }
      }
    }
  };

  const handleInterruptKernel = useCallback(async () => {
    clearAllPendingCellExecutions();
    await kernel.interrupt();
  }, [clearAllPendingCellExecutions, kernel]);

  const handleRestartKernel = useCallback(async () => {
    clearAllPendingCellExecutions();
    await kernel.restart();
  }, [clearAllPendingCellExecutions, kernel]);

  const handleAddCell = (type: CellType, afterIndex = activeCellIndex) => {
    const newCell = createNotebookCell(type);
    const currentCells = cellsRef.current;
    const insertIdx = Math.min(afterIndex + 1, currentCells.length);
    const newCells = [
      ...currentCells.slice(0, insertIdx),
      newCell,
      ...currentCells.slice(insertIdx),
    ];
    setCellsSnapshot(newCells);
    setActiveCellIndex(insertIdx);
    setCursorPosition({ cellIndex: insertIdx, line: 0 });
    setIsDirty(true);
    requestAnimationFrame(() => {
      const element = cellElementsRef.current.get(newCell.id!);
      const editor = element?.querySelector<HTMLElement>('.cm-content');
      (editor ?? element)?.focus();
    });
  };

  const handleCellTypeChange = (index: number, newType: CellType) => {
    updateCellsSnapshot((prev) =>
      prev.map((c, i) =>
        i === index
          ? { ...c, cell_type: newType, outputs: [], execution_count: null }
          : c
      )
    );
    setIsDirty(true);
  };

  const handleDeleteCell = (index: number) => {
    const currentCells = cellsRef.current;
    if (currentCells.length <= 1) return; // Keep at least one cell
    const newCells = currentCells.filter((_, i) => i !== index);
    const nextActiveIndex = Math.min(activeCellIndex, newCells.length - 1);
    setCellsSnapshot(newCells);
    setActiveCellIndex(nextActiveIndex);
    setCursorPosition({ cellIndex: nextActiveIndex, line: 0 });
    setIsDirty(true);
  };

  const handleMoveCell = (index: number, targetIdx: number) => {
    const currentCells = cellsRef.current;
    if (index < 0 || targetIdx < 0 || targetIdx >= currentCells.length || index === targetIdx) return;

    const newCells = [...currentCells];
    const [moved] = newCells.splice(index, 1);
    newCells.splice(targetIdx, 0, moved);

    setCellsSnapshot(newCells);
    setActiveCellIndex(targetIdx);
    setCursorPosition({ cellIndex: targetIdx, line: 0 });
    setIsDirty(true);
  };

  const getDropTarget = (event: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || Math.abs(event.clientY - drag.startY) < 4) return null;
    const scroller = event.currentTarget.closest('.notebook-scroll');
    if (!scroller) return null;
    const bounds = scroller.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) return null;

    let lastVisible: string | undefined;
    for (const cell of cellsRef.current) {
      const element = cell.id && cellElementsRef.current.get(cell.id);
      if (!cell.id || !element || element.hidden) continue;
      const rect = element.getBoundingClientRect();
      if (event.clientY < rect.top + rect.height / 2) return { id: cell.id, after: false };
      lastVisible = cell.id;
    }
    return lastVisible ? { id: lastVisible, after: true } : null;
  };

  const handleSelectCell = useCallback((index: number) => {
    setActiveCellIndex((current) => (current === index ? current : index));
    setCursorPosition((current) =>
      current.cellIndex === index ? current : { cellIndex: index, line: 0 }
    );
  }, []);

  const handleCellCursorChange = useCallback((index: number, line: number) => {
    setCursorPosition(current => current.cellIndex === index && current.line !== line
      ? { cellIndex: index, line }
      : current);
  }, []);

  const handleCellSourceChange = useCallback(
    (cellId: string, index: number, newSource: string) => {
      updateCellSourceSnapshot(cellsRef, cellId, newSource);
      scheduleSourceCommit(cellId);
      setIsDirty(true);

      if (isActiveTab && index === activeCellIndex && onContextChange) {
        const activeCell = cellsRef.current[index];
        onContextChange({
          server_id: serverId,
          notebook_path: path,
          session_id: kernel.session?.id,
          kernel_id: kernel.kernel?.id,
          active_cell_id: cellId || activeCell?.id,
          active_cell_index: activeCellIndex,
          active_cell_code: newSource,
          kernel_status: kernel.status,
          last_error: extractCellLastError(activeCell),
        });
      }
    },
    [
      activeCellIndex,
      extractCellLastError,
      isActiveTab,
      kernel.kernel?.id,
      kernel.session?.id,
      kernel.status,
      onContextChange,
      path,
      scheduleSourceCommit,
      serverId,
    ]
  );

  const handleClearAllOutputs = useCallback(() => {
    updateCellsSnapshot((prev) =>
      prev.map((c) =>
        c.cell_type === 'code'
          ? { ...c, outputs: [], execution_count: null }
          : c
      )
    );
    setIsDirty(true);
  }, [updateCellsSnapshot]);

  if (inactiveServerFallback && !hasLoadedNotebook && (!isServerConnected || loadError)) return inactiveServerFallback;

  if (!hasLoadedNotebook && !isServerConnected) {
    const waiting = isServerConnecting || serverConnection?.status === 'connecting' ||
      serverConnection?.status === 'reconnecting';
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-nb-shell text-nb-text-secondary text-sm">
        {waiting && <Loader2 size={30} className="animate-spin" />}
        <span role="status">{t(waiting
          ? 'Waiting for Jupyter server connection to open this Notebook…'
          : 'Connect to the Jupyter server to open this Notebook.')}</span>
        {!waiting && serverConnection?.error_message && (
          <p role="alert" className="m-0 max-w-[620px] px-3 text-center text-nb-error-text">
            {normalizeJupyterConnectionErrorMessage(serverConnection.error_message)}
          </p>
        )}
        {!waiting && onReconnectServer && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onReconnectServer}>
            {t('Reconnect')}
          </button>
        )}
      </div>
    );
  }

  if (!hasLoadedNotebook && !loadError) {
    return (
      <div className="flex flex-1 items-center justify-center flex-col gap-3 bg-nb-shell text-nb-text-secondary text-[13px]">
        <Loader2 size={30} className="animate-spin" />
        <span>{t('Loading Notebook')} {notebookName}...</span>
      </div>
    );
  }

  if (!hasLoadedNotebook && loadError) {
    return (
      <div className="flex flex-1 items-center justify-center flex-col gap-3 bg-nb-shell text-nb-error-text text-[13px]">
        <AlertTriangle size={44} />
        <div className="max-w-[620px] text-center">
          <h3 className="mb-2 text-nb-text">{t('Failed to Load Notebook')}</h3>
          <p role="alert" className="m-0 py-2.5 px-3 border border-nb-error-border bg-nb-cell text-nb-error-text font-mono text-xs text-left">
            {loadError}
          </p>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
          {t('Retry')}
        </button>
      </div>
    );
  }

  return (
    <div ref={notebookRef} className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden bg-nb-shell text-nb-text">
      <NotebookToolbar
        notebookName={notebookName}
        kernelName={kernel.kernel?.name || ''}
        kernelSpecs={specs}
        canSelectKernel={canSelectKernel}
        defaultKernelName={nbMetadata.kernelspec?.name || serverDefault}
        onSelectKernel={openKernelPicker}
        onSpecifyKernel={() => openKernelPicker()}
        onSaveKernel={() => {
          const current = specs.find(spec => spec.name === kernel.kernel?.name);
          if (current) void saveKernel(current);
        }}
        status={kernel.status}
        isDirty={isDirty}
        isSaving={isSaving}
        isConnecting={kernel.isConnecting}
        canRun={canRunCode}
        activeCellType={activeCellType}
        zoom={notebookZoom}
        onZoom={adjustNotebookZoom}
        onSave={() => { void handleSave().catch(() => {}); }}
        onSaveAs={openSaveAs}
        onAddCode={() => handleAddCell('code')}
        onAddMarkdown={() => handleAddCell('markdown')}
        onRunSelected={() => {
          void handleRunCell(activeCellIndex, 'stay');
        }}
        onRunAll={() => {
          void handleRunAll();
        }}
        onClearOutputs={handleClearAllOutputs}
        onInterrupt={handleInterruptKernel}
        onRestart={handleRestartKernel}
        onConnect={() => {
          if (selectedSpec) void startSession(selectedSpec.name);
          else if (lookupError && lookup) setLookup({ ...lookup });
          else openKernelPicker();
        }}
        onActiveCellTypeChange={(type) =>
          handleCellTypeChange(activeCellIndex, type)
        }
      />

      <dialog
        ref={saveAsDialogRef}
        className="workbench-dialog"
        aria-labelledby={saveAsTitleId}
        onCancel={event => {
          if (savingRef.current) event.preventDefault();
        }}
      >
        <form onSubmit={handleSaveAs}>
          <h2 id={saveAsTitleId} className="mb-3 font-semibold">{t('Save Notebook As…')}</h2>
          <label className="flex flex-col gap-1.5 text-sm">
            {t('Path on the Jupyter server')}
            <input
              autoFocus
              required
              spellCheck={false}
              value={saveAsPath}
              readOnly={isSaving}
              onChange={event => {
                setSaveAsPath(event.target.value);
                setSaveAsError('');
              }}
            />
          </label>
          {saveAsError && <p role="alert" className="mt-2 break-words text-xs text-nb-error-text">{saveAsError}</p>}
          <div className="workbench-dialog__actions">
            <button type="button" className="btn btn-ghost" disabled={isSaving}
              onClick={() => saveAsDialogRef.current?.close()}>{t('Cancel')}</button>
            <button type="submit" className="btn btn-primary" disabled={isSaving || !saveAsPath.trim()}>
              {isSaving ? t('Saving...') : t('Save')}
            </button>
          </div>
        </form>
      </dialog>

      {kernelDraft !== null && (
        <form className="flex flex-wrap items-center gap-3 px-3.5 py-2 text-xs" onSubmit={event => {
          event.preventDefault();
          void applyKernel();
        }}>
          <label>{t('Registered kernel name')} <input autoFocus list={kernelListId} required
            value={kernelDraft} disabled={kernel.isConnecting}
            onChange={event => setKernelDraft(event.target.value)} /></label>
          <datalist id={kernelListId}>{specs.map(spec => (
            <option key={spec.name} value={spec.name}>{spec.display_name}</option>
          ))}</datalist>
          <label><input type="checkbox" checked={rememberKernel} disabled={kernel.isConnecting}
            onChange={event => setRememberKernel(event.target.checked)} /> {t('Save as Notebook default kernel')}</label>
          {kernel.kernel && kernel.kernel.name !== kernelDraft.trim() && (
            <span>{t('Switching kernels clears in-memory variables.')}</span>
          )}
          <button type="submit" className={nbBtn} disabled={!canSelectKernel || !kernelDraft.trim()}>{t('Apply kernel')}</button>
          <button type="button" className={nbBtn} disabled={kernel.isConnecting} onClick={() => setKernelDraft(null)}>{t('Cancel')}</button>
        </form>
      )}
      {agentEdit && agentEdit.after === cells && (
        <div className="flex items-center gap-2 px-3 py-1 text-xs">
          <button type="button" className={nbBtn} disabled={isSaving} onClick={() => {
            flushPendingOutputs();
            if (cellsRef.current !== agentEdit.after) return;
            flushSourceCommits();
            setCellsSnapshot(agentEdit.before);
            const index = Math.max(0, Math.min(activeCellIndex, agentEdit.before.length - 1));
            setActiveCellIndex(index);
            setCursorPosition({ cellIndex: index, line: 0 });
            setIsDirty(true);
            setAgentEdit(null);
          }}>{t('Undo AI edits')}</button>
          <span>{t('Restore the previous cells. Save to update the file.')}</span>
        </div>
      )}
      {kernelSaveMessage && <div role="status" className="px-3.5 py-2 text-xs">{kernelSaveMessage}</div>}
      {lookupError && (
        <div role="alert" className="px-3.5 py-2 text-xs">
          {lookupError} <button onClick={() => lookup && setLookup({ ...lookup })}>{t('Retry')}</button>
        </div>
      )}
      {kernel.error && (
        <div role="alert" className="px-3.5 py-2 border-b border-nb-error-border bg-nb-error text-nb-error-text text-xs">
          {kernel.error}
        </div>
      )}

      <NotebookZoomContext.Provider value={{
        scale: notebookZoom / 100,
        onPinch: isActiveTab ? applyPinchZoom : null,
      }}>
        <div ref={scrollRef} className="notebook-scroll flex-1 min-h-0 overflow-auto">
          <div
            className="w-full max-w-[var(--notebook-content-max-width,1180px)] mx-auto px-7 pt-[22px] max-[760px]:px-2.5 max-[760px]:pt-3.5"
            style={{ zoom: notebookZoom / 100 }}
          >
            {cells.map((cell, idx) => {
              const cellId = cell.id || `cell-${idx}`;
              return (
                <div
                  key={cellId}
                  className="notebook-cell-row"
                  data-drop-edge={dropHint?.id === cellId ? (dropHint.after ? 'bottom' : 'top') : undefined}
                  hidden={hidingSections.has(idx)}
                  ref={(element) => {
                    if (element) {
                      cellElementsRef.current.set(cellId, element);
                    } else {
                      cellElementsRef.current.delete(cellId);
                    }
                  }}
                >
                  {cells.length > 1 && <span
                    className="notebook-cell-grip"
                    title={t('Drag to move cell')}
                    onPointerDown={(event) => {
                      if (!event.isPrimary || event.button !== 0) return;
                      event.preventDefault();
                      event.currentTarget.setPointerCapture(event.pointerId);
                      dragRef.current = { cellId, pointerId: event.pointerId, startY: event.clientY };
                      handleSelectCell(idx);
                    }}
                    onPointerMove={(event) => {
                      if (dragRef.current?.pointerId !== event.pointerId) return;
                      const scroller = event.currentTarget.closest('.notebook-scroll');
                      if (scroller) {
                        const bounds = scroller.getBoundingClientRect();
                        if (event.clientY < bounds.top + 28) scroller.scrollTop -= 18;
                        if (event.clientY > bounds.bottom - 28) scroller.scrollTop += 18;
                      }
                      setDropHint(getDropTarget(event));
                    }}
                    onPointerUp={(event) => {
                      const drag = dragRef.current;
                      if (!drag || drag.pointerId !== event.pointerId) return;
                      const target = getDropTarget(event);
                      dragRef.current = null;
                      setDropHint(null);
                      if (!target) return;
                      const current = cellsRef.current;
                      const from = current.findIndex(item => item.id === drag.cellId);
                      const boundary = current.findIndex(item => item.id === target.id) + Number(target.after);
                      handleMoveCell(from, boundary - Number(from < boundary));
                    }}
                    onLostPointerCapture={() => { dragRef.current = null; setDropHint(null); }}
                  ><GripVertical size={14} aria-hidden="true" /></span>}
                  <CellEditor
                    cell={cell}
                    numberedHeadings={numberedHeadingsByCell.get(idx)}
                    sectionCollapsed={foldableCells.has(idx) ? isNotebookSectionCollapsed(cell) : undefined}
                    onToggleSection={() => {
                      handleSelectCell(idx);
                      updateCellsSnapshot(current => current.map((item, index) =>
                        (item.id || `cell-${index}`) === cellId
                          ? setNotebookSectionCollapsed(item, !isNotebookSectionCollapsed(item))
                          : item
                      ));
                      setIsDirty(true);
                    }}
                    index={idx}
                    isActive={idx === activeCellIndex}
                    isExecuting={Boolean(cell.id && executingCellIds.includes(cell.id))}
                    canRun={canRunCode}
                    runCurrentCellShortcut={runCurrentCellShortcut}
                    onSelect={() => handleSelectCell(idx)}
                    onChange={(newSource) =>
                      handleCellSourceChange(cell.id || '', idx, newSource)
                    }
                    onAddCell={(type) => handleAddCell(type, idx)}
                    onRun={() => {
                      void handleRunCell(idx, 'stay');
                    }}
                    onRunAndAdvance={() => {
                      void handleRunCell(idx, 'advance');
                    }}
                    onRunAndInsert={() => {
                      void handleRunCell(idx, 'insert');
                    }}
                    onDelete={() => handleDeleteCell(idx)}
                    onMoveUp={() => handleMoveCell(idx, idx - 1)}
                    onMoveDown={() => handleMoveCell(idx, idx + 1)}
                    onCursorChange={(line) => handleCellCursorChange(idx, line)}
                    canMoveUp={idx > 0}
                    canMoveDown={idx < cells.length - 1}
                  />
                </div>
              );
            })}

            {cells.length === 0 && (
              <div className="flex flex-col items-center justify-center min-h-[220px] gap-3 border border-dashed border-nb-cell-border bg-nb-cell text-nb-text-secondary">
                <FileCode size={40} />
                <span>{t('This notebook has no cells yet.')}</span>
                <div className="flex flex-wrap justify-center gap-1.5">
                  <button
                    onClick={() => handleAddCell('code')}
                    className={nbBtnPrimary}
                  >
                    {t('+ Add Code Cell')}
                  </button>
                  <button
                    onClick={() => handleAddCell('markdown')}
                    className={nbBtn}
                  >
                    {t('+ Add Markdown Cell')}
                  </button>
                </div>
              </div>
            )}

            <div className="h-20" />
          </div>
          <div className="notebook-scroll-spacer" aria-hidden="true" />
        </div>
      </NotebookZoomContext.Provider>
    </div>
  );
};
