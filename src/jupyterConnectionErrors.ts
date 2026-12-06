export interface JupyterConnectionErrorRecovery {
  canReconnect: boolean;
  restartUrl?: string;
}

export function isJupyterServerConnectionError(error: unknown, message: string): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return code === 'NOT_CONNECTED' || code === 'SERVER_NOT_FOUND' ||
    code === 'JUPYTER_CONNECTION' || getJupyterConnectionErrorRecovery(message).canReconnect;
}

export function normalizeJupyterConnectionErrorMessage(error: string): string {
  const apiPayloadMatch = error.match(/Jupyter API error:\s*\d+\s*—\s*(.+)$/);
  if (!apiPayloadMatch) return error;

  try {
    const payload = JSON.parse(apiPayloadMatch[1]) as { message?: unknown };
    if (typeof payload.message === 'string' && payload.message.trim()) {
      return payload.message;
    }
  } catch {
    return error;
  }

  return error;
}

export function getJupyterConnectionErrorRecovery(
  error: string | null
): JupyterConnectionErrorRecovery {
  if (!error) {
    return { canReconnect: false };
  }

  const normalized = normalizeJupyterConnectionErrorMessage(error);
  const restartUrl = normalized.match(
    /Restart the server at (https?:\/\/[^\s"'}]+)/i
  )?.[1];
  const canReconnect =
    /Jupyter API error:\s*424/i.test(error) ||
    /server no longer running/i.test(normalized) ||
    Boolean(restartUrl);

  return {
    canReconnect,
    restartUrl,
  };
}
