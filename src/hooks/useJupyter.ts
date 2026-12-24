/**
 * useJupyter — Hook for managing Jupyter server connections.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { LOCAL_JUPYTER_SERVER_ID } from '../types/jupyter';
import type {
  JupyterServerConfig,
  JupyterHubLoginConfig,
  RemoteJupyterLaunch,
  ColabConnectRequest,
  ServerConnection,
  ConnectionStatus,
  JupyterConnectionEvent,
} from '../types/jupyter';
import {
  jupyterStartLocal,
  jupyterStartRemote,
  jupyterColabConnect,
  jupyterColabUnassign,
  jupyterSaveServerCredentials,
  jupyterConnect,
  jupyterHubLogin,
  jupyterDisconnect,
  jupyterListServers,
  jupyterSetActive,
  jupyterRestartHubServer,
} from '../services/tauriIpc';
import {
  forgetServerConfig,
  loadSavedServers,
  saveServerConfig,
  saveServersToStorage,
  upsertSavedServer,
  prepareServerConfigEdit,
  toDisconnectedConnections,
} from './jupyterServerStorage';
import { markServerConnectionError, type ConnectionIssue } from './jupyterConnectionState';
import { normalizeJupyterConnectionErrorMessage } from '../jupyterConnectionErrors';
import { connectWithStoppedServerAutoStart } from '../jupyterAutoStart';

interface UseJupyterReturn {
  startLocal: () => Promise<boolean>;
  startRemote: (launch: RemoteJupyterLaunch, name?: string, serverId?: string) => Promise<boolean>;
  connectColab: (req: ColabConnectRequest) => Promise<boolean>;
  unassignColab: (serverId: string) => Promise<void>;
  /** All server connections */
  servers: ServerConnection[];
  /** ID of the active server */
  activeServerId: string | null;
  /** Whether any connection operation is in progress */
  isConnecting: boolean;
  /** Last error message */
  issue: ConnectionIssue | null;
  /** Connect to a Jupyter server */
  connect: (config: JupyterServerConfig) => Promise<boolean>;
  /** Connect to a JupyterHub/TLJH server via login */
  connectHub: (config: JupyterHubLoginConfig) => Promise<boolean>;
  /** Save a connection profile for the next connection. */
  saveConnectionConfig: (config: JupyterServerConfig, previous: JupyterServerConfig) => Promise<boolean>;
  /** Disconnect from a server */
  disconnect: (serverId: string) => Promise<void>;
  /** Reconnect to a saved server */
  reconnect: (serverId: string) => Promise<void>;
  /** Forget a saved server and remove it from the list */
  forget: (serverId: string) => Promise<void>;
  /** Set the active server */
  setActive: (serverId: string) => Promise<void>;
  /** Mark a server as errored after a connection-level operation fails */
  markServerError: (serverId: string, message: string) => void;
  /** Restart a stopped JupyterHub server and reconnect */
  restartHubServer: (serverId: string, restartUrl: string) => Promise<void>;
  /** Refresh the server list */
  refresh: () => Promise<void>;
  /** Clear the error */
  clearError: () => void;
}

export function useJupyter(): UseJupyterReturn {
  const localStartPending = useRef(false);
  const remoteStartPending = useRef(false);
  const colabConnectPending = useRef(false);
  const [servers, setServers] = useState(() => toDisconnectedConnections(loadSavedServers()));
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [issue, setIssue] = useState<ConnectionIssue | null>(null);
  const setError = useCallback((message: string | null, serverId?: string) => {
    setIssue(message ? { message, serverId } : null);
  }, []);

  // Listen for connection status events from the Rust backend
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen<JupyterConnectionEvent>(
      'jupyter:connection',
      (event) => {
        const { server_id, status, message } = event.payload;
        setServers((prev) =>
          prev.map((s) =>
            s.config.id === server_id
              ? {
                  ...s,
                  status: status as ConnectionStatus,
                  error_message: message,
                }
              : s
          )
        );
      }
    );

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await jupyterListServers();
      const saved = loadSavedServers();
      const connectedIds = new Set(list.map(({ config }) => config.id));
      setServers([
        ...list.map((server) => ({
          ...server,
          config: saved.find(({ id }) => id === server.config.id) ?? server.config,
        })),
        ...toDisconnectedConnections(saved.filter(({ id }) => !connectedIds.has(id))),
      ]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    }
  }, []);

  const connect = useCallback(
    async (config: JupyterServerConfig, activate = false) => {
      setIsConnecting(true);
      setError(null);
      try {
        const connection = await connectWithStoppedServerAutoStart(
          config,
          jupyterConnect,
          jupyterRestartHubServer
        );
        connection.config.auth_mode = config.auth_mode;
        connection.config.hub = config.hub;
        saveServerConfig(connection.config);
        setServers((prev) => {
          const existing = prev.findIndex((s) => s.config.id === config.id);
          if (existing >= 0) {
            const updated = [...prev];
            updated[existing] = connection;
            return updated;
          }
          return [...prev, connection];
        });
        if (activate) {
          await jupyterSetActive(connection.config.id);
        }
        setActiveServerId((current) => activate ? connection.config.id : current ?? connection.config.id);
        return true;
      } catch (e: unknown) {
        const rawMsg =
          typeof e === 'object' && e !== null && 'message' in e
            ? (e as { message: string }).message
            : String(e);
        const msg = normalizeJupyterConnectionErrorMessage(rawMsg);
        setError(msg, config.id);
        setServers((prev) => markServerConnectionError(prev, config.id, msg));
        return false;
      } finally {
        setIsConnecting(false);
      }
    },
    []
  );

  const connectHub = useCallback(
    async (config: JupyterHubLoginConfig) => {
      setIsConnecting(true);
      setError(null);
      try {
        const connection = await jupyterHubLogin(config);
        connection.config.auth_mode = 'tljh';
        connection.config.hub = { url: config.url, username: config.username };
        saveServerConfig(connection.config);
        setServers((prev) => {
          const existing = prev.findIndex((s) => s.config.id === connection.config.id);
          if (existing >= 0) {
            const updated = [...prev];
            updated[existing] = connection;
            return updated;
          }
          return [...prev, connection];
        });
        await jupyterSetActive(connection.config.id);
        setActiveServerId(connection.config.id);
        return true;
      } catch (e: unknown) {
        const rawMsg =
          typeof e === 'object' && e !== null && 'message' in e
            ? (e as { message: string }).message
            : String(e);
        const msg = normalizeJupyterConnectionErrorMessage(rawMsg);
        setError(msg, config.id);
        if (config.id) setServers((prev) => markServerConnectionError(prev, config.id!, msg));
        return false;
      } finally {
        setIsConnecting(false);
      }
    },
    []
  );

  const startLocal = useCallback(async () => {
    if (localStartPending.current) return false;
    localStartPending.current = true;
    setIsConnecting(true);
    setError(null);
    try {
      const connection = await jupyterStartLocal();
      setServers((prev) => [
        ...prev.filter((server) => server.config.id !== LOCAL_JUPYTER_SERVER_ID),
        connection,
      ]);
      setActiveServerId(connection.config.id);
      return true;
    } catch (e: unknown) {
      const message = typeof e === 'object' && e !== null && 'message' in e
        ? String(e.message) : String(e);
      setError(message, LOCAL_JUPYTER_SERVER_ID);
      setServers((prev) => markServerConnectionError(prev, LOCAL_JUPYTER_SERVER_ID, message));
      return false;
    } finally {
      localStartPending.current = false;
      setIsConnecting(false);
    }
  }, []);

  const startRemote = useCallback(async (launch: RemoteJupyterLaunch, name?: string, serverId?: string) => {
    if (remoteStartPending.current) return false;
    remoteStartPending.current = true;
    setIsConnecting(true);
    setError(null);
    try {
      const connection = await jupyterStartRemote(launch, name, serverId);
      setServers((prev) => {
        if (!prev.some((server) => server.config.id === connection.config.id)) {
          return [...prev, connection];
        }
        return prev.map((server) => server.config.id === connection.config.id ? connection : server);
      });
      setActiveServerId(connection.config.id);
      try {
        saveServerConfig(connection.config);
      } catch (error) {
        console.warn('Failed to save remote Jupyter launch profile:', error);
      }
      return true;
    } catch (e: unknown) {
      const message = typeof e === 'object' && e !== null && 'message' in e
        ? String(e.message) : String(e);
      setError(message, serverId ?? 'new-remote');
      if (serverId) {
        setServers((prev) => markServerConnectionError(prev, serverId, message));
      }
      return false;
    } finally {
      remoteStartPending.current = false;
      setIsConnecting(false);
    }
  }, []);

  const connectColab = useCallback(async (req: ColabConnectRequest) => {
    if (colabConnectPending.current) return false;
    colabConnectPending.current = true;
    setIsConnecting(true);
    setError(null);
    try {
      const connection = await jupyterColabConnect(req);
      setServers((prev) => {
        if (!prev.some((server) => server.config.id === connection.config.id)) {
          return [...prev, connection];
        }
        return prev.map((server) =>
          server.config.id === connection.config.id ? connection : server
        );
      });
      setActiveServerId(connection.config.id);
      try {
        saveServerConfig(connection.config);
      } catch (storageError) {
        console.warn('Failed to save Colab server profile:', storageError);
      }
      return true;
    } catch (e: unknown) {
      const rawMsg =
        typeof e === 'object' && e !== null && 'message' in e
          ? String((e as { message: unknown }).message)
          : String(e);
      const message = normalizeJupyterConnectionErrorMessage(rawMsg);
      setError(message, req.server_id ?? 'new-colab');
      if (req.server_id) {
        setServers((prev) => markServerConnectionError(prev, req.server_id!, message));
      }
      return false;
    } finally {
      colabConnectPending.current = false;
      setIsConnecting(false);
    }
  }, []);

  const unassignColab = useCallback(
    async (serverId: string) => {
      const target = servers.find((server) => server.config.id === serverId);
      try {
        await jupyterColabUnassign({
          serverId,
          endpoint: target?.config.colab?.endpoint,
          proxy: target?.config.proxy,
        });
        setServers((prev) =>
          prev.map((server) =>
            server.config.id === serverId
              ? {
                  ...server,
                  status: 'disconnected' as ConnectionStatus,
                  config: server.config.colab
                    ? {
                        ...server.config,
                        colab: { ...server.config.colab, endpoint: undefined },
                      }
                    : server.config,
                }
              : server
          )
        );
        if (activeServerId === serverId) {
          setActiveServerId(null);
        }
      } catch (e: unknown) {
        const msg =
          typeof e === 'object' && e !== null && 'message' in e
            ? String((e as { message: unknown }).message)
            : String(e);
        setError(msg, serverId);
      }
    },
    [activeServerId, servers]
  );

  const saveConnectionConfig = useCallback(async (
    config: JupyterServerConfig,
    previous: JupyterServerConfig,
  ) => {
    setIsConnecting(true);
    setError(null);
    try {
      const saved = loadSavedServers();
      const { profile, token, proxyPassword } = prepareServerConfigEdit(config, previous);

      saveServersToStorage(upsertSavedServer(saved, profile));
      try {
        if (token !== undefined || proxyPassword !== undefined) {
          await jupyterSaveServerCredentials(config.id, token, proxyPassword);
        }
      } catch (error) {
        saveServersToStorage(saved);
        throw error;
      }
      setServers((prev) => prev.map((server) =>
        server.config.id === profile.id ? { ...server, config: profile } : server
      ));
      return true;
    } catch (e: unknown) {
      setError(typeof e === 'object' && e !== null && 'message' in e
        ? String(e.message) : String(e), config.id);
      return false;
    } finally {
      setIsConnecting(false);
    }
  }, []);

  const disconnect = useCallback(
    async (serverId: string) => {
      try {
        await jupyterDisconnect(serverId);
        setServers((prev) =>
          prev.map((server) =>
            server.config.id === serverId
              ? { ...server, status: 'disconnected' as ConnectionStatus }
              : server
          )
        );
        if (activeServerId === serverId) {
          setActiveServerId(null);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg, serverId);
      }
    },
    [activeServerId]
  );

  const reconnect = useCallback(
    async (serverId: string) => {
      if (serverId === LOCAL_JUPYTER_SERVER_ID) {
        await startLocal();
        return;
      }
      const savedServer = servers.find((server) => server.config.id === serverId);
      if (!savedServer) return;
      if (savedServer.config.remote_launch) {
        await startRemote(savedServer.config.remote_launch, savedServer.config.name, serverId);
        return;
      }
      if (savedServer.config.colab) {
        await connectColab({
          server_id: serverId,
          name: savedServer.config.name,
          variant: savedServer.config.colab.variant,
          accelerator: savedServer.config.colab.accelerator,
          notebook_hash: savedServer.config.colab.notebook_hash,
          proxy: savedServer.config.proxy,
        });
        return;
      }
      await connect(savedServer.config, true);
    },
    [connect, connectColab, servers, startLocal, startRemote]
  );

  const forget = useCallback(
    async (serverId: string) => {
      try {
        if (
          servers.some(
            (server) =>
              server.config.id === serverId &&
              (server.config.remote_launch || server.config.colab)
          )
        ) {
          await jupyterDisconnect(serverId);
        }
        forgetServerConfig(serverId);
      } catch (e: unknown) {
        const message = typeof e === 'object' && e !== null && 'message' in e
          ? String(e.message) : String(e);
        setError(message, serverId);
        return;
      }
      setServers((prev) => prev.filter((server) => server.config.id !== serverId));
      if (activeServerId === serverId) {
        setActiveServerId(null);
      }
    },
    [activeServerId, servers]
  );

  const setActive = useCallback(async (serverId: string) => {
    setError(null);
    try {
      await jupyterSetActive(serverId);
      setActiveServerId(serverId);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg, serverId);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const markServerError = useCallback((serverId: string, message: string) => {
    setServers((prev) => markServerConnectionError(prev, serverId, message));
  }, []);

  const restartHubServer = useCallback(
    async (serverId: string, restartUrl: string) => {
      setIsConnecting(true);
      setError(null);
      try {
        const connection = await jupyterRestartHubServer(serverId, restartUrl);
        // A Hub restart uses the live configuration. Keep any edits for the next connection.
        connection.config = loadSavedServers().find(({ id }) => id === serverId) ?? connection.config;
        setServers((prev) => {
          const existing = prev.findIndex((server) => server.config.id === serverId);
          if (existing >= 0) {
            const updated = [...prev];
            updated[existing] = connection;
            return updated;
          }
          return [...prev, connection];
        });
        setActiveServerId(serverId);
      } catch (e: unknown) {
        const rawMsg =
          typeof e === 'object' && e !== null && 'message' in e
            ? (e as { message: string }).message
            : String(e);
        const msg = normalizeJupyterConnectionErrorMessage(rawMsg);
        setError(msg, serverId);
        setServers((prev) => markServerConnectionError(prev, serverId, msg));
      } finally {
        setIsConnecting(false);
      }
    },
    []
  );

  return {
    startLocal,
    startRemote,
    connectColab,
    unassignColab,
    servers,
    activeServerId,
    isConnecting,
    issue,
    connect,
    connectHub,
    saveConnectionConfig,
    disconnect,
    reconnect,
    forget,
    setActive,
    markServerError,
    restartHubServer,
    refresh,
    clearError,
  };
}
