import assert from 'node:assert/strict';
import { AgentConversation } from '../agentConversation.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fakeAgent() {
  const runs = [];
  const cancels = [];
  const api = {
    agentRunTask(session, id, prompt, context, mode, resumeAfter) {
      return new Promise((resolve, reject) => runs.push({ session, id, prompt, context, mode, resumeAfter, resolve, reject }));
    },
    async agentGetHistory() { return []; },
    async agentCancelTask(...args) { cancels.push(args); },
    async agentClearSession() {},
    async agentConfirmTool() {},
  };
  return { api, runs, cancels };
}

{
  const { api, runs } = fakeAgent();
  const chat = new AgentConversation('a', api);
  chat.sendPrompt('   ');
  chat.sendPrompt('first');
  const context = { notebook_path: 'original.ipynb', active_cell_index: 3 };
  chat.sendPrompt('second', context, 'review');
  assert.equal(runs[0].mode, 'enhanced');
  context.notebook_path = 'other.ipynb';
  chat.sendPrompt('remove');
  chat.sendPrompt('last');
  chat.removePrompt(chat.snapshot().queued[1].id);
  assert.deepEqual(chat.snapshot().queued.map(item => item.prompt), ['second', 'last']);
  assert.deepEqual(chat.snapshot().messages.map(m => m.content), ['first']);
  const id = runs[0].id;
  chat.tool({ run_id: id, tool_call_id: 'tool', status: 'requires_confirmation' });
  await chat.confirmTool(true);
  chat.stream({ run_id: id, chunk_type: 'done' });
  await tick();
  assert.equal(runs.length, 1, 'stream completion cannot release the backend lock');
  runs[0].resolve();
  await tick();
  assert.equal(runs[1].prompt, 'second');
  assert.equal(runs[1].mode, 'review');
  assert.equal(runs[1].context.notebook_path, 'original.ipynb');
  assert.notEqual(id, runs[1].id);
  chat.stream({ run_id: id, chunk_type: 'answer', content: 'late' });
  chat.tool({ run_id: id, status: 'running' });
  assert.equal(chat.snapshot().currentStreamingAnswer, '');
  assert.equal(chat.snapshot().activeToolCall, null);
  runs[1].resolve();
  await tick();
  assert.deepEqual(runs.map(run => run.prompt), ['first', 'second', 'last']);
  runs[2].resolve();
  await tick();
  assert.equal(chat.snapshot().activeId, null);
  assert.equal(chat.snapshot().queued.length, 0);
}

{
  const { api, runs, cancels } = fakeAgent();
  const a = new AgentConversation('a', api);
  const b = new AgentConversation('b', api);
  a.sendPrompt('a1');
  a.sendPrompt('a2');
  b.sendPrompt('b1');
  b.sendPrompt('b2');
  await a.cancelTask(true);
  assert.deepEqual(cancels, [['a', runs[0].id, true]]);
  // Even a successful completion racing with Stop must not run the next task.
  runs[0].resolve();
  runs[1].resolve();
  await tick();
  assert.equal(a.snapshot().paused, true);
  assert.deepEqual(runs.map(run => [run.session, run.prompt]), [['a', 'a1'], ['b', 'b1'], ['b', 'b2']]);
  a.sendPrompt('a3');
  assert.equal(runs.length, 3);
  a.resume();
  a.resume();
  assert.equal(runs.length, 4);
  assert.equal(runs[3].prompt, 'a2');
  runs[2].resolve();
  runs[3].reject(new Error('offline'));
  await tick();
  assert.equal(a.snapshot().error, 'offline');
  assert.equal(a.snapshot().paused, true);
  assert.equal(a.snapshot().queued[0].prompt, 'a3');
  assert.equal(runs.length, 4);
  a.removePrompt(a.snapshot().queued[0].id);
  assert.equal(a.snapshot().paused, false);
  a.sendPrompt('a4');
  assert.equal(runs[4].prompt, 'a4');
  runs[4].resolve();
  await tick();
}

{
  const { api, runs } = fakeAgent();
  const chat = new AgentConversation('history', api);
  let finishHistory;
  api.agentGetHistory = () => new Promise(resolve => { finishHistory = resolve; });
  chat.sendPrompt('one');
  chat.sendPrompt('two');
  runs[0].resolve();
  await tick();
  assert.equal(runs.length, 1);
  finishHistory([{ role: 'assistant', content: 'answer one' }]);
  await tick();
  assert.deepEqual(chat.snapshot().messages.map(m => m.content), ['answer one', 'two']);
  chat.sendPrompt('three');
  runs[1].reject(new Error('failed'));
  await tick();
  finishHistory([]);
  await tick();
  await chat.clearHistory();
  assert.equal(chat.snapshot().queued.length, 0);
  assert.equal(chat.snapshot().error, null);
}

{
  const { api, runs } = fakeAgent();
  const chat = new AgentConversation('continue', api);
  const context = { notebook_path: 'one.ipynb' };
  api.agentGetHistory = async () => [{ role: 'user', content: 'analyze' }];
  chat.sendPrompt('analyze', context, 'auto');
  chat.sendPrompt('later', {}, 'review');
  chat.stream({ run_id: runs[0].id, chunk_type: 'progress', content: '{"turn":3,"limit":3}' });
  assert.deepEqual(chat.snapshot().progress, { turn: 3, limit: 3 });
  runs[0].resolve({ reason: 'turn_limit', turn: 3, limit: 3, after: 'tool-3' });
  await tick();
  assert.equal(chat.snapshot().checkpoint.pause.reason, 'turn_limit');
  assert.equal(chat.snapshot().error, null);
  chat.resume();
  assert.equal(runs.length, 1);
  chat.continueTask();
  chat.continueTask();
  assert.equal(runs.length, 2);
  assert.equal(runs[1].resumeAfter, 'tool-3');
  assert.equal(runs[1].mode, 'auto');
  assert.notEqual(runs[1].id, runs[0].id);
  assert.deepEqual(runs[1].context, context);
  assert.equal(chat.snapshot().messages.length, 1);
  chat.stream({ run_id: runs[0].id, chunk_type: 'progress', content: '{"turn":3,"limit":3}' });
  assert.equal(chat.snapshot().progress, null);
  runs[1].resolve(null);
  await tick();
  assert.equal(runs[2].prompt, 'later');
  assert.equal(runs[2].resumeAfter, undefined);
  runs[2].resolve({ reason: 'repetition', turn: 3, limit: 20, after: 'next' });
  await tick();
  assert.equal(chat.snapshot().paused, true);
  chat.sendPrompt('new');
  chat.removePrompt(chat.snapshot().queued[0].id);
  assert.equal(chat.snapshot().paused, true);
  chat.endTask();
  assert.equal(chat.snapshot().checkpoint, null);
  assert.equal(chat.snapshot().paused, false);
}
