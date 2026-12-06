import assert from 'node:assert/strict';
import { createFileTab, loadNotebookTabSession, saveNotebookTabSession } from '../notebookTabSession.ts';

let stored = null;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  },
});

const serverIds = new Set(['local', 'remote']);
const local = createFileTab('work/demo.ipynb', 'notebook', 'local');
const remote = createFileTab('work/demo.ipynb', 'notebook', 'remote');
const file = createFileTab('notes.md', 'file', 'local');
const terminal = { id: 'local:term-1', type: 'terminal', title: 'terminal: 1' };

assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [], activeTabId: null });

saveNotebookTabSession([{ ...local, isDirty: true }, file, remote, terminal], remote.id);
assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [local, remote], activeTabId: remote.id });
assert.deepEqual(loadNotebookTabSession(new Set(['local'])), { tabs: [local], activeTabId: local.id });

const renamed = createFileTab('work/renamed.ipynb', 'notebook', 'local');
saveNotebookTabSession([renamed, file], file.id);
assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [renamed], activeTabId: renamed.id });

saveNotebookTabSession([file, terminal], terminal.id);
assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [], activeTabId: null });

stored = JSON.stringify({
  notebooks: [null, { path: 4, serverId: 'local' }, local.data, local.data, remote.data],
  activeTabId: 'unknown',
});
assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [local, remote], activeTabId: local.id });

stored = '{';
assert.deepEqual(loadNotebookTabSession(serverIds), { tabs: [], activeTabId: null });
