import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { S3Store } from '../../src/files/s3.js';

// Supabase Storage serves its S3 API under a path (/storage/v1/s3): the client must keep it, in the URL and in the signature.
test('S3Store keeps the path of the endpoint (Supabase Storage)', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.writeHead(200).end('x'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  try {
    const store = new S3Store({ endpoint: `http://127.0.0.1:${port}/storage/v1/s3/`, region: 'ap-northeast-1', accessKey: 'a', secretKey: 's', bucket: 'workflow-files' });
    await store.put('t/1 a.pdf', Buffer.from('x'), 'application/pdf');
    await store.get('t/1 a.pdf');
    const plain = new S3Store({ endpoint: `http://127.0.0.1:${port}`, accessKey: 'a', secretKey: 's', bucket: 'b' });
    await plain.get('k');
    assert.deepEqual(seen, [
      'PUT /storage/v1/s3/workflow-files/t/1%20a.pdf',
      'GET /storage/v1/s3/workflow-files/t/1%20a.pdf',
      'GET /b/k',
    ]);
  } finally {
    server.close();
  }
});
