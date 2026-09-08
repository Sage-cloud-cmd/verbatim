import assert from 'node:assert/strict';
import { test } from 'node:test';
import { panePercentAt } from '../src/detail/panePosition.ts';

test('内容盒padding与手柄中心都计入位置，拖动不会留下固定偏移', () => {
  for (const pointer of [648,628,608,588,568]) {
    const percent = panePercentAt(pointer,16,1248,16);
    assert.notEqual(percent,null);
    const center = 16 + 1248 * percent! / 100 + 8;
    assert.ok(Math.abs(center-pointer)<0.001);
  }
});
test('窗口变化仍以实际内容盒计算，不把百分比提前取整', () => {
  const value = panePercentAt(543.5,24,1392,16);
  assert.ok(value!==null && Math.abs((24+1392*value/100+8)-543.5)<0.001);
  assert.equal(panePercentAt(20,0,0,16),null);
  assert.equal(panePercentAt(NaN,0,100,16),null);
});
