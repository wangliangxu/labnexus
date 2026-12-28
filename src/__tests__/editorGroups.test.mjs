import assert from 'node:assert/strict';
import { moveAcross, resolveSplit, splitRight } from '../editorGroups.ts';

const tabs = ['term', 'a', 'b', 'c'].map(id => ({ id, type: id === 'term' ? 'terminal' : 'notebook' }));
assert.equal(splitRight([tabs[1]], 'a'), null);
const initial = splitRight(tabs, 'b');
assert.deepEqual(initial, { left: 'a', right: 'b', rightIds: ['b'] });
const switched = resolveSplit(tabs, 'c', initial);
assert.equal(switched.left, 'c');
assert.equal(switched.right, 'b');
const moved = resolveSplit(tabs, 'a', moveAcross(switched, 'a'));
assert.deepEqual(moved, { left: 'c', right: 'a', rightIds: ['b', 'a'] });
assert.deepEqual(resolveSplit(tabs, 'a', moveAcross(moved, 'a')), initial);
assert.deepEqual(resolveSplit(tabs.slice(1, 3), 'b', initial), initial);
assert.equal(resolveSplit(tabs.filter(t => t.id !== 'b'), 'a', initial), null);
assert.equal(resolveSplit([tabs[2]], 'b', initial), null);
assert.equal(resolveSplit(tabs, 'c', null), null);
