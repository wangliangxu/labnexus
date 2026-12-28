import { getLocale, t } from '../../i18n';
import React from 'react';
import {
  Save,
  Copy,
  Plus,
  Minus,
  Play,
  Square,
  RotateCcw,
  Loader2,
  Check,
  AlertCircle,
  WifiOff,
  Eraser,
  Code2,
  FileText,
  Cpu,
  FastForward,
  Scan,
  AlignLeft,
} from 'lucide-react';
import type { CellType, KernelSpec, KernelStatus } from '../../types/jupyter';
import { MAX_NOTEBOOK_ZOOM, MIN_NOTEBOOK_ZOOM, type NotebookZoomAction } from './notebookZoom';

interface NotebookToolbarProps {
  notebookName: string;
  kernelName: string;
  kernelSpecs: KernelSpec[];
  defaultKernelName?: string;
  onSpecifyKernel: () => void;
  onSaveKernel: () => void;
  canSelectKernel: boolean;
  onSelectKernel: (name: string) => void;
  status: KernelStatus;
  isDirty: boolean;
  isSaving: boolean;
  isConnecting: boolean;
  canRun: boolean;
  activeCellType: CellType;
  zoom: number;
  onZoom: (action: NotebookZoomAction) => void;
  onSave: () => void;
  onSaveAs: () => void;
  onAddCode: () => void;
  onAddMarkdown: () => void;
  onRunSelected: () => void;
  onRunAll: () => void;
  onClearOutputs?: () => void;
  onInterrupt: () => void;
  onRestart: () => void;
  onConnect: () => void;
  onActiveCellTypeChange: (type: CellType) => void;
}

/* ── Inline style helpers (avoid global CSS override issues) ──────── */
const tbBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  minHeight: '26px',
  padding: '0 8px',
  border: '1px solid transparent',
  borderRadius: '4px',
  background: 'transparent',
  color: 'var(--color-nb-text-secondary)',
  fontSize: '12px',
  lineHeight: 1,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
};

const tbBtnPrimaryStyle: React.CSSProperties = {
  ...tbBtnStyle,
  background: 'var(--color-nb-btn-primary)',
  borderColor: 'var(--color-nb-btn-primary)',
  color: '#ffffff',
};

const badgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  minHeight: '24px',
  maxWidth: '220px',
  padding: '0 8px',
  border: '1px solid var(--color-nb-cell-border)',
  borderRadius: '9999px',
  background: 'var(--color-nb-cell)',
  fontSize: '12px',
  lineHeight: 1,
  whiteSpace: 'nowrap',
};

export const NotebookToolbar: React.FC<NotebookToolbarProps> = ({
  notebookName,
  kernelName,
  kernelSpecs,
  defaultKernelName,
  onSpecifyKernel,
  onSaveKernel,
  canSelectKernel,
  onSelectKernel,
  status,
  isDirty,
  isSaving,
  isConnecting,
  canRun,
  activeCellType,
  zoom,
  onZoom,
  onSave,
  onSaveAs,
  onAddCode,
  onAddMarkdown,
  onRunSelected,
  onRunAll,
  onClearOutputs,
  onInterrupt,
  onRestart,
  onConnect,
  onActiveCellTypeChange,
}) => {
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const locale = getLocale();
  // Execution and edits change indicators, but never the space reserved for them.
  const statusLayout = status === 'idle' || status === 'busy' ? 'connected' : status;
  React.useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    let measuredWidth = 0;
    const fit = () => {
      const width = toolbar.clientWidth;
      if (!width || width === measuredWidth) return;
      measuredWidth = width;
      // Measure the full row, including translated labels and the current kernel.
      toolbar.removeAttribute('data-compact');
      toolbar.toggleAttribute('data-compact', toolbar.scrollWidth > width);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [locale, notebookName, kernelName, kernelSpecs, defaultKernelName, statusLayout,
    isConnecting, zoom, Boolean(onClearOutputs)]);

  const CellTypeIcon = activeCellType === 'code' ? Code2 : activeCellType === 'markdown' ? FileText : AlignLeft;
  const getStatusBadge = () => {
    switch (status) {
      case 'idle':
      case 'busy': {
        const busy = status === 'busy';
        const label = busy ? t('Busy') : t('Idle');
        return (
          <span role="img" aria-label={label} title={label}
            style={{ ...badgeStyle, color: busy ? 'var(--color-nb-status-busy)' : 'var(--color-nb-status-idle)' }}>
            <span className="inline-grid w-[13px] h-[13px] place-items-center">
              {busy ? <Loader2 size={13} className="animate-spin" /> :
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'currentColor' }} />}
            </span>
            <span className="nb-toolbar-label inline-grid" aria-hidden="true">
              <span style={{ gridArea: '1 / 1', visibility: busy ? 'hidden' : 'visible' }}>{t('Idle')}</span>
              <span style={{ gridArea: '1 / 1', visibility: busy ? 'visible' : 'hidden' }}>{t('Busy')}</span>
            </span>
          </span>
        );
      }
      case 'starting':
      case 'restarting':
        return (
          <span role="img" aria-label={status === 'starting' ? t('Starting...') : t('Restarting...')} title={status === 'starting' ? t('Starting...') : t('Restarting...')} style={{ ...badgeStyle, color: 'var(--color-nb-status-busy)' }}>
            <Loader2 size={13} className="animate-spin" />
            <span className="nb-toolbar-label">{status === 'starting' ? t('Starting...') : t('Restarting...')}</span>
          </span>
        );
      case 'dead':
      case 'error':
        return (
          <span role="img" aria-label={status === 'dead' ? t('Dead') : t('Error')} title={status === 'dead' ? t('Dead') : t('Error')} style={{ ...badgeStyle, color: 'var(--color-nb-status-error)' }}>
            <AlertCircle size={13} />
            <span className="nb-toolbar-label">{status === 'dead' ? t('Dead') : t('Error')}</span>
          </span>
        );
      case 'disconnected':
      default:
        return (
          <button
            title={isConnecting ? t('Connecting...') : t('Disconnected (Connect)')}
            onClick={onConnect}
            disabled={isConnecting}
            style={{ ...badgeStyle, color: 'var(--color-nb-status-disconnected)', cursor: 'pointer' }}
          >
            {isConnecting ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <WifiOff size={13} />
            )}
            <span className="nb-toolbar-label">{isConnecting ? t('Connecting...') : t('Disconnected (Connect)')}</span>
          </button>
        );
    }
  };

  return (
    <div
      ref={toolbarRef}
      className="nb-toolbar relative z-20"
      style={{
        display: 'flex',
        alignItems: 'center',
        minHeight: '36px',
        gap: '6px',
        padding: '4px 10px',
        borderBottom: '1px solid var(--color-nb-toolbar-border)',
        background: 'var(--color-nb-toolbar)',
        boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
      }}
    >
      {/* Save + Add cells */}
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', minWidth: 0 }}>
        <button
          onClick={onSave}
          disabled={!isDirty || isSaving}
          title={t('Save Notebook (Ctrl+S / Cmd+S)')}
          style={{ ...tbBtnStyle, opacity: (!isDirty || isSaving) ? 0.45 : 1 }}
        >
          {isSaving ? (
            <Loader2 size={15} className="animate-spin" />
          ) : !isDirty ? (
            <Check size={15} />
          ) : (
            <Save size={15} />
          )}
        </button>

        <button
          type="button"
          onClick={onSaveAs}
          disabled={isSaving}
          aria-label={t('Save Notebook As…')}
          title={t('Save Notebook As… (Ctrl+Shift+S / Cmd+Shift+S)')}
          style={{ ...tbBtnStyle, opacity: isSaving ? 0.45 : 1 }}
        >
          <Copy size={15} />
          <span className="nb-toolbar-label">{t('Save As…')}</span>
        </button>

        <span style={{
          width: 1, height: 18, margin: '0 3px',
          background: 'var(--color-nb-toolbar-border)',
        }} />

        <button onClick={onAddCode} title={t('Add Code Cell Below')} style={tbBtnStyle}>
          <Plus size={15} />
          <Code2 size={14} className="nb-toolbar-icon" />
          <span className="nb-toolbar-label">{t('Code')}</span>
        </button>

        <button onClick={onAddMarkdown} title={t('Add Markdown Cell Below')} style={tbBtnStyle}>
          <Plus size={15} />
          <FileText size={14} className="nb-toolbar-icon" />
          <span className="nb-toolbar-label">{t('Markdown')}</span>
        </button>
      </div>

      {/* Cell type selector */}
      <div className="nb-toolbar-select">
        <CellTypeIcon size={15} className="nb-toolbar-icon" />
        <select
          style={{
            height: '26px',
            minWidth: '126px',
            paddingLeft: '8px',
            paddingRight: '24px',
            borderRadius: '2px',
            fontSize: '12px',
            background: 'var(--color-nb-cell)',
            color: 'var(--color-nb-text)',
            border: '1px solid var(--color-nb-cell-border)',
            colorScheme: 'auto',
          }}
          value={activeCellType}
          title={t('Cell Type')}
          onChange={(event) =>
            onActiveCellTypeChange(event.target.value as CellType)
          }
        >
          <option value="code">{t('Code')}</option>
          <option value="markdown">{t('Markdown')}</option>
          <option value="raw">{t('Raw')}</option>
        </select>
      </div>

      {/* Execution controls */}
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', minWidth: 0 }}>
        <button
          onClick={onRunSelected}
          disabled={!canRun}
          title={t('Run Selected Cell (Ctrl/Cmd+Enter)')}
          style={{ ...tbBtnPrimaryStyle, opacity: !canRun ? 0.45 : 1 }}
        >
          <Play size={15} fill="currentColor" />
          <span className="nb-toolbar-label">{t('Run')}</span>
        </button>

        <button
          onClick={onInterrupt}
          disabled={status !== 'busy'}
          title={t('Interrupt Kernel')}
          style={{ ...tbBtnStyle, opacity: status !== 'busy' ? 0.45 : 1 }}
        >
          <Square size={14} fill="currentColor" />
        </button>

        <button
          onClick={onRestart}
          title={t('Restart Kernel')}
          style={tbBtnStyle}
        >
          <RotateCcw size={15} />
        </button>

        <button
          onClick={onRunAll}
          disabled={!canRun}
          title={t('Run All Cells')}
          style={{ ...tbBtnStyle, opacity: !canRun ? 0.45 : 1 }}
        >
          <FastForward size={15} fill="currentColor" />
          <span className="nb-toolbar-label">{t('Run All')}</span>
        </button>

        {onClearOutputs && (
          <button
            onClick={onClearOutputs}
            title={t('Clear All Outputs')}
            style={tbBtnStyle}
          >
            <Eraser size={14} />
            <span className="nb-toolbar-label">{t('Clear Outputs')}</span>
          </button>
        )}
      </div>

      <div role="group" aria-label={t('Notebook zoom')} className="nb-zoom-controls">
        <button
          type="button"
          aria-label={t('Zoom out')}
          title={t('Zoom out')}
          disabled={zoom <= MIN_NOTEBOOK_ZOOM}
          onClick={() => onZoom('out')}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          aria-label={t('Reset Notebook zoom ({zoom}%)', { zoom: Math.round(zoom) })}
          title={t('Reset Notebook zoom ({zoom}%)', { zoom: Math.round(zoom) })}
          onClick={() => onZoom('reset')}
          className="nb-zoom-controls__level"
        >
          <Scan size={14} className="nb-toolbar-icon" />
          <span className="nb-toolbar-label">{Math.round(zoom)}%</span>
        </button>
        <button
          type="button"
          aria-label={t('Zoom in')}
          title={t('Zoom in')}
          disabled={zoom >= MAX_NOTEBOOK_ZOOM}
          onClick={() => onZoom('in')}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Spacer */}
      <div className="nb-toolbar-spacer" />

      {/* Notebook identity */}
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          minWidth: 0,
          maxWidth: 'min(34vw, 420px)',
          gap: '6px',
          color: 'var(--color-nb-text-secondary)',
          fontSize: '12px',
        }}
        className="nb-toolbar-label"
        title={notebookName}
      >
        <span className="truncate">{notebookName}</span>
        <span
          style={{
            width: 7, height: 7, flexShrink: 0, borderRadius: '50%',
            background: 'var(--color-nb-dirty)',
            visibility: isDirty ? 'visible' : 'hidden',
          }}
          title={t('Unsaved changes')}
        />
      </div>

      <div className="nb-toolbar-select">
        <Cpu size={15} className="nb-toolbar-icon" />
        <select
          value={kernelName ? 'kernel:' + kernelName : ''}
          disabled={!canSelectKernel}
          aria-label={t('Session kernel')}
          title={t('Session kernel')}
          onChange={event => {
            const value = event.target.value;
            if (value === 'specify') onSpecifyKernel();
            else if (value === 'save') onSaveKernel();
            else onSelectKernel(value.slice('kernel:'.length));
          }}
          style={{
            ...badgeStyle,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            fontFamily: 'var(--font-mono)',
            color: 'var(--color-nb-text-secondary)',
          }}
        >
          <option value="" disabled>{t('Choose a kernel')}</option>
          {defaultKernelName && (
            <option value={'kernel:' + defaultKernelName} disabled={!kernelSpecs.some(spec => spec.name === defaultKernelName)}>
              {t('Default kernel: {name}', { name: defaultKernelName })}
            </option>
          )}
          {kernelSpecs.filter(spec => spec.name !== defaultKernelName).map(spec => (
            <option key={spec.name} value={'kernel:' + spec.name}>
              {spec.display_name === spec.name ? spec.name : `${spec.display_name} (${spec.name})`}
            </option>
          ))}
          <option value="specify">{t('Specify a temporary kernel…')}</option>
          <option value="save" disabled={!kernelName || isSaving}>{t('Save current kernel to Notebook')}</option>
        </select>
      </div>

      {/* Status badge */}
      {getStatusBadge()}
    </div>
  );
};
