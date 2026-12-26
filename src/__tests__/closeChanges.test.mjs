import assert from 'node:assert/strict';
import { pendingChanges, saveChanges, stillDirty } from '../closeChanges.ts';

const tabs = ['one.ipynb', 'two.ipynb', 'notes.txt', 'clean.ipynb'].map((title, index) => ({
  id: String(index), title, isDirty: index !== 3,
}));
const exit = { kind: 'exit' };
const single = { kind: 'tab', id: '1' };
const pending = pendingChanges(tabs, exit);
assert.deepEqual(pending, tabs.slice(0, 3));
assert.deepEqual(pendingChanges(tabs, single), [tabs[1]]);
assert.deepEqual(pendingChanges(tabs, null), []);

const calls = [];
const editors = new Map(tabs.map(tab => [tab.id, {
  isDirty: tab.isDirty,
  async save() {
    calls.push(tab.id);
    await Promise.resolve();
    editors.get(tab.id).isDirty = false;
  },
}]));
await saveChanges(pending, editors);
assert.deepEqual(calls, ['0', '1', '2']);
assert.equal(stillDirty(tabs, exit, editors), false);
// New output on a background notebook must prevent quitting.
editors.get('0').isDirty = true;
assert.equal(stillDirty(tabs, exit, editors), true);
assert.equal(stillDirty(tabs, single, editors), false);
editors.get('0').save = async () => { throw new Error('offline'); };
await assert.rejects(saveChanges(pending, editors), /one.ipynb: Error: offline/);
assert.equal(stillDirty(tabs, exit, editors), true);
await assert.rejects(saveChanges(pending, new Map()), /one.ipynb/);
