import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sseParser } from '../../web/src/sse.js';

test('events split across chunks, comments and CRLF', () => {
  const got: Array<{ event: string; data: string }> = [];
  const feed = sseParser((e) => got.push(e));
  feed('retry: 3000\nevent: ready\ndata: {"a":1}\n\n: pi');
  feed('ng\n\nevent: change\r\ndata: {"topics":["work"]}\r\n\r\ndata: x\n');
  feed('\n');
  assert.deepEqual(got, [
    { event: 'ready', data: '{"a":1}' },
    { event: 'change', data: '{"topics":["work"]}' },
    { event: 'message', data: 'x' },
  ]);
});
