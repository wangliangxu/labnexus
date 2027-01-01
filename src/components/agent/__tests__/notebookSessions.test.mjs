import assert from 'node:assert/strict';
import { latestSession, matchesNotebook } from '../notebookSessions.ts';

const a = { server_id: 'local', notebook_path: 'project/a.ipynb' };
const b = { ...a, notebook_path: 'project/b.ipynb' };
const remote = { ...a, server_id: 'remote' };
const items = [
  { ...remote, session_id: 'other-server' },
  { ...b, session_id: 'b' },
  { ...a, session_id: 'recent' },
  { session_id: 'global' },
  { ...a, session_id: 'older' },
].map(item => ({ ...item, title: 'Chat', updated_at: '', message_count: 1 }));

assert.deepEqual([a, b, a, remote, {}].map(scope => latestSession(items, scope)),
  ['recent', 'b', 'recent', 'other-server', 'global']);
assert.deepEqual(items.filter(item => matchesNotebook(item, a)).map(item => item.session_id),
  ['recent', 'older']);
assert.equal(latestSession(items.slice(3), a), 'older');
assert.equal(latestSession(items.slice(0, 2), a), undefined);
assert.equal(latestSession(items, { ...a, notebook_path: 'another/a.ipynb' }), undefined);
assert.equal(latestSession([], a), undefined);
assert.equal(matchesNotebook({ ...a, server_id: undefined }, a), false);
