import type { ServerConnection } from '../types/jupyter';

export function markServerConnectionError(
  servers: ServerConnection[],
  serverId: string,
  message: string
): ServerConnection[] {
  return servers.map((server) =>
    server.config.id === serverId
      ? {
          ...server,
          status: 'error',
          error_message: message,
        }
      : server
  );
}

export interface ConnectionIssue {
  message: string;
  serverId?: string;
}

export function visibleConnectionError(
  issue: ConnectionIssue | null,
  selectedId: string | null,
): string | null {
  if (!issue || (issue.serverId && selectedId && issue.serverId !== selectedId)) return null;
  return issue.message;
}
