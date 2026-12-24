import {
  hubFormDefaults,
  removeSavedServer,
  prepareServerConfigEdit,
  REDACTED_SERVER_SECRET,
  redactServerSecretsForStorage,
  toDisconnectedConnections,
  upsertSavedServer,
} from '../jupyterServerStorage';
import type { JupyterServerConfig } from '../../types/jupyter';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

const first: JupyterServerConfig = {
  id: 'server-1',
  name: 'Lab',
  base_url: 'http://localhost:8888',
  token: 'token-a',
};

const updated: JupyterServerConfig = {
  id: 'server-1',
  name: 'Lab Updated',
  base_url: 'http://localhost:9999',
  token: 'token-b',
};

const second: JupyterServerConfig = {
  id: 'server-2',
  name: 'Remote',
  base_url: 'https://example.test/user/me',
  proxy: {
    proxy_type: 'socks5',
    host: '127.0.0.1',
    port: 1080,
  },
};

const inserted = upsertSavedServer([], first);
assert(inserted.length === 1, 'upsert inserts first server');
assert(inserted[0].token === 'token-a', 'upsert preserves token auth token');

const replaced = upsertSavedServer(inserted, updated);
assert(replaced.length === 1, 'upsert replaces matching server id');
assert(replaced[0].name === 'Lab Updated', 'upsert stores latest display name');
assert(replaced[0].token === 'token-b', 'upsert stores latest token');

const appended = upsertSavedServer(replaced, second);
assert(appended.length === 2, 'upsert appends new server id');

const connections = toDisconnectedConnections(appended);
assert(connections.length === 2, 'restores each saved server as a connection');
assert(
  connections.every((connection) => connection.status === 'disconnected'),
  'restored saved servers start disconnected'
);
assert(
  connections[1].config.proxy?.proxy_type === 'socks5',
  'restored saved servers preserve proxy settings'
);

const sshServer: JupyterServerConfig = {
  ...second,
  proxy: { proxy_type: 'ssh', host: 'lab-server' },
};
const restoredSsh = toDisconnectedConnections(upsertSavedServer(appended, sshServer))[1];
assert(
  restoredSsh.config.proxy?.proxy_type === 'ssh' && restoredSsh.config.proxy.host === 'lab-server',
  'reconnect uses the saved SSH host alias'
);

const managed = redactServerSecretsForStorage({
  ...sshServer,
  base_url: 'http://127.0.0.1:12345',
  token: 'ephemeral-token',
  remote_launch: { alias: 'lab-server', python: '~/venv/bin/python' },
});
assert(
  managed.base_url === '' && managed.token === undefined,
  'managed SSH profiles omit the runtime endpoint and token'
);
assert(
  managed.remote_launch?.python === '~/venv/bin/python' && managed.remote_launch.alias === 'lab-server',
  'managed SSH profiles preserve the selected environment for relaunch'
);

const managedColab = redactServerSecretsForStorage({
  id: 'labnexus-colab-abc',
  name: 'Google Colab (GPU · T4)',
  base_url: 'https://8080-m-s-123.prod.colab.dev',
  token: 'ephemeral-jwt',
  proxy: { proxy_type: 'socks5', host: '127.0.0.1', port: 1080, password: 'secret' },
  colab: { variant: 'GPU', accelerator: 'T4', endpoint: 'm-s-123', notebook_hash: 'nbh-1' },
});
assert(
  managedColab.base_url === '' && managedColab.token === undefined,
  'managed Colab profiles omit ephemeral runtime URL and token'
);
assert(
  managedColab.colab?.variant === 'GPU' &&
    managedColab.colab.accelerator === 'T4' &&
    managedColab.proxy?.password === REDACTED_SERVER_SECRET,
  'managed Colab profiles preserve hardware config and redact proxy password'
);

const removed = removeSavedServer(appended, 'server-1');
assert(removed.length === 1, 'remove deletes matching server id');
assert(removed[0].id === 'server-2', 'remove keeps other saved servers');

const savedCredentials: JupyterServerConfig = {
  ...first,
  token: REDACTED_SERVER_SECRET,
  proxy: { proxy_type: 'socks5', host: '127.0.0.1', port: 1080, password: REDACTED_SERVER_SECRET },
};
const renamed = prepareServerConfigEdit({ ...savedCredentials, name: 'Renamed' }, savedCredentials);
assert(renamed.profile.name === 'Renamed', 'the saved profile takes the new name');
assert(renamed.token === undefined && renamed.proxyPassword === undefined, 'unchanged credentials stay in the credential store');
assert(renamed.profile.token === REDACTED_SERVER_SECRET, 'the saved credential remains marked as present');

const edited = prepareServerConfigEdit({ ...savedCredentials, token: 'new-token', proxy: undefined }, savedCredentials);
assert(edited.token === 'new-token', 'the replacement token is sent to the credential store');
assert(edited.profile.token === REDACTED_SERVER_SECRET, 'the replacement token is redacted in storage');
assert(edited.proxyPassword === '' && edited.profile.proxy === undefined, 'turning off the proxy removes its credential');

const legacyHub = hubFormDefaults({ ...second, base_url: 'https://example.test/prefix/user/me/' });
assert(legacyHub?.url === 'https://example.test/prefix' && legacyHub.username === 'me',
  'legacy Hub editing uses the Hub root and username');
assert(!hubFormDefaults({ ...second, auth_mode: 'token' }), 'respect explicit token login');
assert(!hubFormDefaults(first), 'standalone server does not default to Hub');
const hub = { url: 'https://example.test', username: 'me' };
const storedHub = redactServerSecretsForStorage({ ...second, auth_mode: 'tljh', hub, token: 'issued' });
assert(hubFormDefaults(storedHub)?.username === 'me' && storedHub.token === REDACTED_SERVER_SECRET,
  'retain login settings but redact issued credential');
