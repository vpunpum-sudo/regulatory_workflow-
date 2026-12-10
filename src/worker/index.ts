/**
 * Cloudflare Worker "regulatory-workflow".
 *   - static assets (the web app) are served by Cloudflare without running this code;
 *   - /api/* is forwarded to the API container (Dockerfile, src/api/container-main.ts);
 *   - a cron trigger every minute keeps the container awake so timers, schedules, escalation and
 *     audit sealing keep running.
 * The Worker holds the secrets and passes them to the container when it starts. Cloudflare Access sits
 * in front of the whole Worker; the container checks the Access token again (nothing is trusted on
 * the strength of the network path alone). With no Access settings every API call answers 503.
 *
 * Secrets: DATABASE_URL, S3_ACCESS_KEY, S3_SECRET_KEY (R2 API token), INTEGRATION_KEK (optional)
 * Variables: ACCESS_TEAM_DOMAIN, ACCESS_AUD, BOOTSTRAP_ADMINS, S3_ENDPOINT, S3_BUCKET
 */
import { DurableObject, env } from 'cloudflare:workers';

const API_PORT = 8080;
const HEALTH_PORT = 9465;
const FORWARDED = ['DATABASE_URL', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_REGION',
  'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'BOOTSTRAP_ADMINS', 'INTEGRATION_KEK', 'RATE_LIMIT_PER_MINUTE'] as const;
const REQUIRED = ['DATABASE_URL', 'S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'] as const;

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class Api extends DurableObject {
  private starting: Promise<void> | null = null;

  /** Starts the container if it is not running and waits until it answers its health check. */
  private ensureRunning(): Promise<void> {
    const c = this.ctx.container;
    if (!c) throw new Error('no container is configured');
    this.starting ??= (async () => {
      if (!c.running) {
        const e: Record<string, string> = {};
        for (const k of FORWARDED) if (this.env[k]) e[k] = String(this.env[k]);
        c.start({ image: c.images.base, enableInternet: true, env: e });
      }
      await c.setInactivityTimeout(15 * 60 * 1000);
      for (let i = 0; i < 150; i++) {
        const ok = await c.getTcpPort(HEALTH_PORT).fetch('http://container/health').then((r) => r.ok, () => false);
        if (ok) return;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error('the API container did not become healthy');
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  async fetch(request: Request): Promise<Response> {
    const keepalive = new URL(request.url).pathname === '/__keepalive';
    try {
      await this.ensureRunning();
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: (err as Error).message }));
      return json(503, { error: 'unavailable', message: 'the service is starting or not configured' });
    }
    if (keepalive) return json(200, { ok: true });
    return this.ctx.container!.getTcpPort(API_PORT).fetch(request);
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const missing = REQUIRED.filter((k) => !env[k]);
    if (missing.length) return json(503, { error: 'unavailable', message: `not configured: ${missing.join(', ')}` });
    return env.API.getByName('api').fetch(request);
  },

  /** Cron: touch the container so it stays up and its background work keeps running. */
  async scheduled(): Promise<void> {
    if (REQUIRED.some((k) => !env[k])) return;
    await env.API.getByName('api').fetch(new Request('https://internal/__keepalive'));
  },
};
