/**
 * Worker for the free plan: the web app is served from static assets (see wrangler.jsonc). This code only handles /api/*.
 * If the API_ORIGIN variable is set (https URL of an API hosted elsewhere, e.g. a Cloudflare Tunnel), requests are
 * forwarded there with the Cloudflare Access headers, so the browser stays on one origin (no CORS). The API still verifies
 * the Access JWT itself. Without API_ORIGIN it answers 503. The full system is src/worker/index.ts (Containers, paid plan).
 * A cron trigger (wrangler.jsonc) pings API_ORIGIN/api/health every few minutes, so a free host that sleeps when idle
 * (Render Free: after 15 minutes) stays awake and the API's background work (timers, escalation) keeps running.
 */
interface Env { API_ORIGIN?: string; PROXY_SECRET?: string; ALERT_WEBHOOK_URL?: string }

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
    // Address headers are only ever set by Cloudflare's edge or by us; none is passed on for the API to guess from.
    headers.delete('x-forwarded-for');
    headers.delete('x-real-ip');
    headers.delete('cf-connecting-ip');
    headers.delete('true-client-ip');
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

  /**
   * Cron: keep the hosted API awake and watch it. The ping asks the database too (?db=1). A failed ping is retried once after
   * a pause (a sleeping free host needs about a minute to wake); if it still fails, the failure is logged and, when
   * ALERT_WEBHOOK_URL is set (a Slack/Discord/Teams-style incoming webhook), posted there. While an outage lasts it posts on every run.
   */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const origin = env.API_ORIGIN?.trim().replace(/\/+$/, '');
    if (!origin || !/^https:\/\//.test(origin)) return;
    const ping = async (): Promise<string | null> => {
      try {
        const res = await fetch(`${origin}/api/health?db=1`, { signal: AbortSignal.timeout(60_000) });
        return res.ok ? null : `HTTP ${res.status}`;
      } catch (err) { return (err as Error).message; }
    };
    let failure = await ping();
    if (failure) { await new Promise((r) => setTimeout(r, 20_000)); failure = await ping(); }
    if (!failure) return;
    console.error(JSON.stringify({ level: 'error', msg: `uptime check failed: ${failure}` }));
    const hook = env.ALERT_WEBHOOK_URL?.trim();
    if (hook && /^https:\/\//.test(hook)) {
      const text = `Regulatory workflow API is not healthy (${failure}). Checked ${origin}/api/health?db=1 twice, 20 s apart.`;
      await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text }) }).catch(() => undefined);
    }
  },
};
