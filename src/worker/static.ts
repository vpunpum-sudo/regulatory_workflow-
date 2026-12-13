/**
 * Worker for the free plan: the web app is served from static assets (see wrangler.jsonc). This code only handles /api/*.
 * If the API_ORIGIN variable is set (https URL of an API hosted elsewhere, e.g. a Cloudflare Tunnel), requests are
 * forwarded there with the Cloudflare Access headers, so the browser stays on one origin (no CORS). The API still verifies
 * the Access JWT itself. Without API_ORIGIN it answers 503. The full system is src/worker/index.ts (Containers, paid plan).
 * A cron trigger (wrangler.jsonc) pings API_ORIGIN/api/health every few minutes, so a free host that sleeps when idle
 * (Render Free: after 15 minutes) stays awake and the API's background work (timers, escalation) keeps running.
 */
interface Env { API_ORIGIN?: string; PROXY_SECRET?: string }

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const origin = env.API_ORIGIN?.trim().replace(/\/+$/, '');
    if (!origin) return json(503, { error: 'unavailable', message: 'The API is not hosted on this deployment yet. See docs/phase6/14-run-api-locally.md.' });
    if (!/^https:\/\//.test(origin)) return json(500, { error: 'misconfigured', message: 'API_ORIGIN must be an https URL.' });
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.delete('host');
    // The API sees this Worker as the only client. Tell it the visitor's address, proved by a secret only we and the API know,
    // so its per-address rate limits count real visitors. Never forward values a visitor sent themselves.
    headers.delete('x-client-ip');
    headers.delete('x-proxy-secret');
    const visitor = req.headers.get('cf-connecting-ip');
    if (env.PROXY_SECRET && visitor) { headers.set('x-client-ip', visitor); headers.set('x-proxy-secret', env.PROXY_SECRET); }
    try {
      const res = await fetch(origin + url.pathname + url.search, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body, redirect: 'manual' });
      // Cloudflare's own error pages (tunnel down, URL gone: 502-504, 52x, 530) are HTML; answer JSON the page can show.
      if (res.status >= 502 && !(res.headers.get('content-type') ?? '').includes('application/json')) {
        return json(502, { error: 'bad_gateway', message: `The API is not reachable (HTTP ${res.status}). Check that the API and the tunnel are running and that API_ORIGIN is the current tunnel URL.` });
      }
      return res;
    } catch {
      return json(502, { error: 'bad_gateway', message: 'The API is not reachable.' });
    }
  },

  /** Cron: keep the hosted API awake. */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const origin = env.API_ORIGIN?.trim().replace(/\/+$/, '');
    if (!origin || !/^https:\/\//.test(origin)) return;
    const res = await fetch(`${origin}/api/health`).catch((err: Error) => ({ ok: false, status: err.message }));
    if (!res.ok) console.error(JSON.stringify({ level: 'error', msg: `keep-awake ping: ${res.status}` }));
  },
};
