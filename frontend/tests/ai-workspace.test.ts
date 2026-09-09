import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRightTab, rightTabKey } from '../src/notes/workspaceState.ts';
import { waitingMessage, askWithSignal } from '../src/chat/request.ts';

test('右栏偏好按账号分区，身份缺失按任务分区，未知值回笔记', () => {
  assert.deepEqual([rightTabKey('u1','t'),rightTabKey('u2','t'),rightTabKey(undefined,'t')],['vt-detail-right-tab:user:u1','vt-detail-right-tab:user:u2','vt-detail-right-tab:task:t']);
  assert.deepEqual(['ask','mindmap',null,'invalid'].map(readRightTab),['ask','mindmap','notes','notes']);
});

test('等待文案区分读转录、等待回答和较长等待，不伪称收到服务端进度', () => {
  assert.deepEqual([0,4,10].map(waitingMessage),['正在读取转录、查找相关内容','正在等待 AI 整理回答与证据','AI 仍在处理，可取消等待后重试']);
});

test('取消沿真实请求参数传递 AbortSignal，并拒绝等待中的请求', async () => {
  const original=globalThis.fetch;
  const controller=new AbortController();
  let sent: RequestInit | undefined;
  globalThis.fetch=async (_url, init) => {
    sent=init;
    return new Promise((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
  };
  try {
    const response=askWithSignal('t','问题','thread',{},controller.signal);
    assert.deepEqual(JSON.parse(String(sent?.body)),{question:'问题',thread_id:'thread'});
    assert.equal(sent?.signal,controller.signal);
    controller.abort();
    await assert.rejects(response,{name:'AbortError'});
  } finally { globalThis.fetch=original; }
});
