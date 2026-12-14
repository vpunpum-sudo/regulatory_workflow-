/**
 * Smoke test of a deployed system, no sign-in and no data written. Usage:
 *   SMOKE_URL=https://<the site> npx tsx scripts/smoke-deployed.ts
 * Waits (SMOKE_WAIT_SECONDS, default 0) until the API answers, because a deploy may still be rolling out, then checks that
 * the web page is served, the API and database answer, an unsigned request is refused (the sign-in check is in force
 * through the proxy) and the API sends its security headers. Exits 1 with the list of failed checks.
 */
const base = (process.env.SMOKE_URL ?? '').replace(/\/+$/, '');
if (!/^https:\/\//.test(base) && !(process.env.SMOKE_ALLOW_LOCAL_HTTP === '1' && /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(base))) { console.error('SMOKE_URL must be the https address of the site'); process.exit(2); }
const waitMs = Number(process.env.SMOKE_WAIT_SECONDS ?? 0) * 1000;

const get = (path: string) => fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });

const deadline = Date.now() + waitMs;
for (;;) {
  const ok = await get('/api/health?db=1').then((r) => r.ok, () => false);
  if (ok || Date.now() >= deadline) break;
  await new Promise((r) => setTimeout(r, 15_000));
}

const failed: string[] = [];
const check = async (name: string, fn: () => Promise<string | null>) => {
  try {
    const problem = await fn();
    console.log(`${problem ? '✗' : '✓'} ${name}${problem ? `: ${problem}` : ''}`);
    if (problem) failed.push(name);
  } catch (e) {
    console.log(`✗ ${name}: ${(e as Error).message}`);
    failed.push(name);
  }
};

await check('the web page is served', async () => {
  const r = await get('/');
  const html = await r.text();
  return r.status === 200 && html.includes('id="root"') ? null : `HTTP ${r.status}`;
});
await check('the API and the database answer', async () => {
  const r = await get('/api/health?db=1');
  const body = await r.text();
  return r.status === 200 && body === '{"ok":true}' ? null : `HTTP ${r.status} ${body.slice(0, 80)}`;
});
await check('an unsigned request to the API is refused', async () => {
  const r = await get('/api/me');
  return r.status === 401 ? null : `expected 401, got ${r.status}`;
});
await check('the API sends security headers', async () => {
  const r = await get('/api/health');
  const missing = ['x-content-type-options', 'strict-transport-security', 'x-frame-options'].filter((h) => !r.headers.get(h));
  return missing.length ? `missing ${missing.join(', ')}` : null;
});
await check('a bad token is refused without a server error', async () => {
  const r = await fetch(`${base}/api/me`, { headers: { authorization: 'Bearer not-a-token' }, signal: AbortSignal.timeout(60_000) });
  return r.status === 401 ? null : `expected 401, got ${r.status}`;
});

if (failed.length) { console.error(`\n${failed.length} check(s) failed: ${failed.join('; ')}`); process.exit(1); }
console.log('\nsmoke test passed');
