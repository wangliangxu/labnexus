import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { Loader2, LogIn, LogOut, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { t } from '../../i18n';
import type {
  ColabAssignment,
  ColabAuthStatus,
  ColabVariant,
  ProxyConfig,
} from '../../types/jupyter';
import {
  jupyterColabCancelLogin,
  jupyterColabListRuntimes,
  jupyterColabLogin,
  jupyterColabLogout,
  jupyterColabSaveClientConfig,
  jupyterColabStatus,
  jupyterColabUnassign,
} from '../../services/tauriIpc';

interface ColabConnectSectionProps {
  variant: ColabVariant;
  accelerator: string;
  selectedEndpoint: string;
  onVariantChange: (variant: ColabVariant) => void;
  onAcceleratorChange: (accelerator: string) => void;
  onSelectedEndpointChange: (endpoint: string) => void;
  buildProxyConfig: () => ProxyConfig | undefined;
  onAuthReadyChange: (signedIn: boolean) => void;
  disabled: boolean;
}

const GPU_ACCELERATORS = ['', 'T4', 'L4', 'A100', 'V100'] as const;
const TPU_ACCELERATORS = ['', 'V2_8', 'V5E1'] as const;

function formatError(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

export function ColabConnectSection({
  variant,
  accelerator,
  selectedEndpoint,
  onVariantChange,
  onAcceleratorChange,
  onSelectedEndpointChange,
  buildProxyConfig,
  onAuthReadyChange,
  disabled,
}: ColabConnectSectionProps) {
  const [authStatus, setAuthStatus] = useState<ColabAuthStatus>({
    signed_in: false,
    has_client_config: false,
    pending: false,
  });
  const [showClientConfig, setShowClientConfig] = useState(false);
  const [credentialsJson, setCredentialsJson] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [isSavingClient, setIsSavingClient] = useState(false);
  const [isLoadingRuntimes, setIsLoadingRuntimes] = useState(false);
  const [runtimes, setRuntimes] = useState<ColabAssignment[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const status = await jupyterColabStatus();
      setAuthStatus(status);
      onAuthReadyChange(status.signed_in);
      if (!status.has_client_config) {
        setShowClientConfig(true);
      }
    } catch (err) {
      setLocalError(formatError(err));
    }
  }, [onAuthReadyChange]);

  const refreshRuntimes = useCallback(async () => {
    if (!isTauri()) return;
    setIsLoadingRuntimes(true);
    setLocalError(null);
    try {
      const list = await jupyterColabListRuntimes(buildProxyConfig());
      setRuntimes(list);
    } catch (err) {
      setLocalError(formatError(err));
    } finally {
      setIsLoadingRuntimes(false);
    }
  }, [buildProxyConfig]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen<{ status: string; message?: string }>(
      'jupyter:colab_auth',
      (event) => {
        if (event.payload.status === 'error' && event.payload.message) {
          setLocalError(event.payload.message);
        } else {
          setLocalError(null);
        }
        void refreshStatus();
      }
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [refreshStatus]);

  const handleSaveClient = async () => {
    setIsSavingClient(true);
    setLocalError(null);
    try {
      const updated = await jupyterColabSaveClientConfig({
        credentialsJson: credentialsJson.trim() || undefined,
        clientId: clientId.trim() || undefined,
        clientSecret: clientSecret.trim() || undefined,
      });
      setAuthStatus(updated);
      onAuthReadyChange(updated.signed_in);
      setCredentialsJson('');
      setClientId('');
      setClientSecret('');
      setShowClientConfig(false);
    } catch (err) {
      setLocalError(formatError(err));
    } finally {
      setIsSavingClient(false);
    }
  };

  const handleLogin = async () => {
    setLocalError(null);
    try {
      await jupyterColabLogin(buildProxyConfig());
      await refreshStatus();
    } catch (err) {
      setLocalError(formatError(err));
    }
  };

  const handleCancelLogin = async () => {
    await jupyterColabCancelLogin();
    await refreshStatus();
  };

  const handleLogout = async () => {
    setLocalError(null);
    try {
      const updated = await jupyterColabLogout();
      setAuthStatus(updated);
      onAuthReadyChange(updated.signed_in);
      setRuntimes([]);
      onSelectedEndpointChange('');
    } catch (err) {
      setLocalError(formatError(err));
    }
  };

  const handleUnassign = async (endpoint: string) => {
    setLocalError(null);
    try {
      await jupyterColabUnassign({ endpoint, proxy: buildProxyConfig() });
      setRuntimes((prev) => prev.filter((item) => item.endpoint !== endpoint));
      if (selectedEndpoint === endpoint) {
        onSelectedEndpointChange('');
      }
    } catch (err) {
      setLocalError(formatError(err));
    }
  };

  const acceleratorChoices =
    variant === 'GPU' ? GPU_ACCELERATORS : variant === 'TPU' ? TPU_ACCELERATORS : [];

  return (
    <div className="colab-section animate-slide-in">
      {/* Google Account Status Card */}
      <div className="colab-card">
        <div className="colab-card__row">
          <div className="colab-card__meta">
            <span className="form-label">{t('Google Account')}</span>
            <span className="colab-card__status">
              {authStatus.signed_in
                ? authStatus.email || t('Signed in')
                : authStatus.pending
                  ? t('Waiting for browser sign-in...')
                  : t('Not signed in')}
            </span>
          </div>
          <div className="colab-card__actions">
            {authStatus.signed_in ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleLogout}
                disabled={disabled}
                title={t('Sign out')}
              >
                <LogOut size={13} />
                <span>{t('Sign out')}</span>
              </button>
            ) : authStatus.pending ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleCancelLogin}
              >
                <Loader2 size={13} className="animate-spin" />
                <span>{t('Cancel')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleLogin}
                disabled={disabled || !authStatus.has_client_config}
              >
                <LogIn size={13} />
                <span>{t('Sign in with Google')}</span>
              </button>
            )}
          </div>
        </div>

        {/* OAuth Client Config Toggle */}
        <div className="colab-card__subrow">
          <span className="form-hint">
            {authStatus.has_client_config
              ? `${t('OAuth Client')}: ${authStatus.client_id_preview}`
              : t('Configure a Google Cloud Desktop OAuth Client to sign in.')}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setShowClientConfig((v) => !v)}
            title={t('Configure OAuth Client')}
            aria-label={t('Configure OAuth Client')}
          >
            <Settings2 size={13} />
          </button>
        </div>

        {showClientConfig && (
          <div className="colab-oauth-form">
            <div className="form-group">
              <label className="form-label" htmlFor="colab-client-json">
                {t('OAuth Client JSON (optional)')}
              </label>
              <textarea
                id="colab-client-json"
                rows={3}
                className="colab-textarea"
                placeholder='{"installed":{"client_id":"...","client_secret":"..."}}'
                value={credentialsJson}
                onChange={(e) => setCredentialsJson(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="colab-client-id">
                {t('Client ID')}
              </label>
              <input
                id="colab-client-id"
                type="text"
                placeholder="123456.apps.googleusercontent.com"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="colab-client-secret">
                {t('Client Secret')}
              </label>
              <input
                id="colab-client-secret"
                type="password"
                autoComplete="new-password"
                placeholder="GOCSPX-..."
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleSaveClient}
              disabled={
                isSavingClient ||
                (!credentialsJson.trim() && (!clientId.trim() || !clientSecret.trim()))
              }
            >
              {isSavingClient ? t('Saving...') : t('Save OAuth Client')}
            </button>
          </div>
        )}
      </div>

      {/* Hardware Runtime Selection */}
      <div className="form-row">
        <div className="form-group form-group--flex">
          <label className="form-label" htmlFor="colab-variant">
            {t('Hardware Accelerator')}
          </label>
          <select
            id="colab-variant"
            value={variant}
            onChange={(e) => {
              const next = e.target.value as ColabVariant;
              onVariantChange(next);
              onAcceleratorChange('');
            }}
            disabled={disabled}
          >
            <option value="DEFAULT">CPU</option>
            <option value="GPU">GPU</option>
            <option value="TPU">TPU</option>
          </select>
        </div>

        {acceleratorChoices.length > 0 && (
          <div className="form-group form-group--flex">
            <label className="form-label" htmlFor="colab-accelerator">
              {t('Accelerator Type')}
            </label>
            <select
              id="colab-accelerator"
              value={accelerator}
              onChange={(e) => onAcceleratorChange(e.target.value)}
              disabled={disabled}
            >
              {acceleratorChoices.map((choice) => (
                <option key={choice || 'auto'} value={choice}>
                  {choice || t('Auto')}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Active Runtimes List */}
      {authStatus.signed_in && (
        <div className="colab-card">
          <div className="colab-card__row">
            <span className="form-label">{t('Active Colab Runtimes')}</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={refreshRuntimes}
              disabled={disabled || isLoadingRuntimes}
              title={t('Refresh runtimes')}
              aria-label={t('Refresh runtimes')}
            >
              <RefreshCw size={12} className={isLoadingRuntimes ? 'animate-spin' : ''} />
            </button>
          </div>
          {runtimes.length === 0 ? (
            <p className="form-hint">
              {t('Connect to allocate a new runtime, or refresh to attach to an existing one.')}
            </p>
          ) : (
            <div className="colab-runtime-list">
              {runtimes.map((item) => {
                const isSelected = selectedEndpoint === item.endpoint;
                return (
                  <div
                    key={item.endpoint}
                    className={`colab-runtime-item ${isSelected ? 'selected' : ''}`}
                    onClick={() =>
                      onSelectedEndpointChange(isSelected ? '' : item.endpoint)
                    }
                  >
                    <div className="colab-runtime-item__info">
                      <span className="colab-runtime-item__id truncate">{item.endpoint}</span>
                      <span className="form-hint">
                        {item.variant === 'DEFAULT'
                          ? 'CPU'
                          : item.accelerator
                            ? `${item.variant} · ${item.accelerator}`
                            : item.variant}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-danger"
                      title={t('Release runtime')}
                      aria-label={t('Release runtime')}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleUnassign(item.endpoint);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {(localError || authStatus.error) && (
        <p role="alert" className="form-hint text-red-400">
          {localError || authStatus.error}
        </p>
      )}
    </div>
  );
}
