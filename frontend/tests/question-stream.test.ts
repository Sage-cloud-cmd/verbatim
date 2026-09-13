import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readQuestionStream } from '../src/chat/stream.ts';
import { askWithSignal } from '../src/chat/request.ts';

const event = (name:string, data:unknown) => `event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
function response(text:string, bytewise=false) {
  const bytes=new TextEncoder().encode(text);
  return new Response(new ReadableStream({start(c){
    if(bytewise)for(const b of bytes)c.enqueue(new Uint8Array([b]));else c.enqueue(bytes);
    c.close();
  }}),{headers:{'content-type':'text/event-stream'}});
}
test('跨字节中文和CRLF只输出正文快照，以done交付最终结果', async()=>{
 const parts:string[]=[];
 const result=await readQuestionStream(response(': heartbeat\r\n\r\n'+event('delta',{text:'你'})+event('delta',{text:'你好😀'})+event('done',{answer:'你好😀',mode:'ai'}),true),x=>parts.push(x));
 assert.deepEqual({parts,result},{parts:['你','你好😀'],result:{answer:'你好😀',mode:'ai'}});
});
test('截断流不能伪装成功，版本冲突保留409语义',async()=>{
 await assert.rejects(readQuestionStream(response(event('delta',{text:'部分'})),()=>{}),{status:502});
 await assert.rejects(readQuestionStream(response(event('error',{status:409,detail:'字幕已改变'})),()=>{}),{status:409,message:'字幕已改变'});
});
test('协商SSE遇到JSON在同一个POST回退，不重试；取消signal保持连接',async()=>{
 const old=globalThis.fetch;const calls:RequestInit[]=[];const controller=new AbortController();
 globalThis.fetch=async (_url,init)=>{calls.push(init!);return new Response(JSON.stringify({answer:'JSON回退'}),{headers:{'content-type':'application/json'}});};
 try{
  const result=await askWithSignal('t','问题',null,{},controller.signal,()=>assert.fail('JSON不应伪造增量'));
  assert.deepEqual({answer:result.answer,calls:calls.length,accept:(calls[0].headers as Record<string,string>).Accept},{answer:'JSON回退',calls:1,accept:'text/event-stream'});
  assert.equal(calls[0].signal,controller.signal);
 }finally{globalThis.fetch=old;}
});
test('已收到done立即释放reader，不等连接关闭',async()=>{
 let cancelled=false;
 const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(event('done',{answer:'完成'})));},cancel(){cancelled=true;}});
 await readQuestionStream(new Response(stream,{headers:{'content-type':'text/event-stream'}}),()=>{});
 assert.equal(cancelled,true);
});
