import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import { ClamdScanner, ScanUnavailableError, parseReply, scanPolicyFromEnv } from '../../src/files/scanner.js';

/** A stand-in clamd: reads the INSTREAM frames and answers FOUND when the payload holds "EICAR". */
function fakeClamd(reply?: string) {
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const head = 'zINSTREAM\0'.length;
      if (buf.length < head || buf.subarray(0, head).toString() !== 'zINSTREAM\0') return;
      let off = head;
      const parts: Buffer[] = [];
      for (;;) {
        if (buf.length < off + 4) return;
        const n = buf.readUInt32BE(off);
        if (n === 0) break;
        if (buf.length < off + 4 + n) return;
        parts.push(buf.subarray(off + 4, off + 4 + n));
        off += 4 + n;
      }
      const hit = Buffer.concat(parts).includes('EICAR');
      sock.end(reply ?? (hit ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0'));
    });
  });
  return new Promise<{ port: number; close: () => void }>((r) => server.listen(0, '127.0.0.1', () => r({ port: (server.address() as AddressInfo).port, close: () => server.close() })));
}

test('clamd INSTREAM: clean, infected (large payload is chunked), unexpected reply', async () => {
  const ok = await fakeClamd();
  try {
    const s = new ClamdScanner({ host: '127.0.0.1', port: ok.port });
    assert.deepEqual(await s.scan(Buffer.alloc(300_000, 1)), { status: 'clean' });
    assert.deepEqual(await s.scan(Buffer.concat([Buffer.alloc(200_000, 1), Buffer.from('EICAR')])), { status: 'infected', signature: 'Eicar-Test-Signature' });
  } finally { ok.close(); }
  const odd = await fakeClamd('INSTREAM size limit exceeded. ERROR\0');
  try {
    await assert.rejects(new ClamdScanner({ host: '127.0.0.1', port: odd.port }).scan(Buffer.from('x')), ScanUnavailableError);
  } finally { odd.close(); }
});

test('clamd that is down or silent gives ScanUnavailableError, not a verdict', async () => {
  const dead = await fakeClamd();
  dead.close();
  await assert.rejects(new ClamdScanner({ host: '127.0.0.1', port: dead.port, timeoutMs: 500 }).scan(Buffer.from('x')), ScanUnavailableError);
  const silent = createServer(() => {});
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(new ClamdScanner({ host: '127.0.0.1', port: (silent.address() as AddressInfo).port, timeoutMs: 200 }).scan(Buffer.from('x')), ScanUnavailableError);
  } finally { silent.close(); }
});

test('settings from the environment', () => {
  assert.equal(scanPolicyFromEnv({}).scanner, null);
  assert.equal(scanPolicyFromEnv({ VIRUS_SCAN: 'off' }).scanner, null);
  const p = scanPolicyFromEnv({ VIRUS_SCAN: 'clamd', CLAMD_HOST: 'clam', VIRUS_SCAN_ON_ERROR: 'allow' });
  assert.equal(p.scanner?.engine, 'clamd');
  assert.equal(p.onError, 'allow');
  assert.equal(scanPolicyFromEnv({ VIRUS_SCAN: 'clamd', CLAMD_HOST: 'clam' }).onError, 'reject');
  assert.throws(() => scanPolicyFromEnv({ VIRUS_SCAN: 'clamd' }), /CLAMD_HOST/);
  assert.throws(() => scanPolicyFromEnv({ VIRUS_SCAN: 'yes' }), /off or clamd/);
  assert.throws(() => scanPolicyFromEnv({ VIRUS_SCAN: 'clamd', CLAMD_HOST: 'c', VIRUS_SCAN_ON_ERROR: 'x' }), /reject or allow/);
  assert.deepEqual(parseReply('stream: OK\0'), { status: 'clean' });
});
