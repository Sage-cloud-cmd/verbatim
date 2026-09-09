import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workbenchView, isSubmittingTask } from '../src/workbench/optimisticView.ts';
import { optimisticTask } from '../src/workbench/useTasks.ts';

test('待撤销行在新轮询里仍隐藏，撤销后恢复最新服务端内容', () => {
  const a = optimisticTask({id:'a'});
  const b = optimisticTask({id:'b',progress:50});
  assert.deepEqual(workbenchView([a,b],new Set(['a']),null),[b]);
  assert.deepEqual(workbenchView([a,b],new Set(),null),[a,b]);
});

test('待确认提交与轮询共存，响应或失败只移除占位而不回滚新数据', () => {
  const pending = optimisticTask({id:'local-submit:probe'});
  const updated = optimisticTask({id:'real',progress:60});
  assert.deepEqual(workbenchView(undefined,new Set(),pending),[pending]);
  assert.deepEqual(workbenchView([updated],new Set(),pending),[pending,updated]);
  assert.deepEqual(workbenchView([updated],new Set(),null),[updated]);
  assert.equal(workbenchView(undefined,new Set(),null),undefined);
  assert.equal(isSubmittingTask(pending),true);
  assert.equal(isSubmittingTask(updated),false);
});
