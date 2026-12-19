/**
 * Cloudflare Container entry: the API and the background work (what `npm run api` and
 * `npm run worker` do in Dev/Test) in one process, behind Cloudflare Access. Settings come from
 * the Worker that starts the container (see src/worker/index.ts):
 *   DATABASE_URL                          PostgreSQL (Supabase)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION   Cloudflare R2 through its S3 API
 *   AUTH_MODE                             access (default) | oidc: sign-in through a central IdP such as Supabase Auth
 *   ACCESS_TEAM_DOMAIN, ACCESS_AUD        AUTH_MODE=access: the Access application in front of the Worker (required)
 *   OIDC_ISSUER, OIDC_AUDIENCE, OIDC_JWKS_URL   AUTH_MODE=oidc: token issuer, audience (Supabase: authenticated) and
 *                                         key set (default <issuer>/.well-known/jwks.json). Only people on the
 *                                         allow list (or BOOTSTRAP_ADMINS) get in; keys must be asymmetric.
 *   BOOTSTRAP_ADMINS                      comma-separated e-mail addresses of the first administrators
 *   INTEGRATION_KEK                       key-encryption key for connector secrets (optional)
 *   WORKER_IDLE_MS                        how often the engine looks for work when idle (default 500 ms)
 *   MIGRATE_ON_START                      apply pending db/migrations before serving (default on; set 0 to run
 *                                         `npm run migrate` by hand). A deploy then never serves code ahead of its schema.
 * It refuses to start without the settings of its sign-in mode, so it can never serve unauthenticated.
 */
import type { IncomingHttpHeaders } from 'node:http';
import { createPool, waitForConnection } from '../db/pool.js';
import { migrate } from '../db/migrate.js';
import { OidcVerifier } from '../iam/oidc.js';
import { AccessVerifier, accessToken } from '../iam/access.js';
import { S3Store } from '../files/s3.js';
import { Keyring } from '../integration/secrets.js';
import { Scheduler } from '../integration/scheduler.js';
import { IntegrationGateway } from '../integration/gateway.js';
import { configFromEnv } from '../ai/config.js';
import { AuditSealer } from '../audit/service.js';
import { Escalator } from '../work/escalation.js';
import { OutOfOfficeService } from '../work/out-of-office.js';
import { PgExecutionBackend, PgExecutionWorker } from '../runtime/pg-backend.js';
import { WorkerRunner } from '../runtime/worker-runner.js';
import { ApiMetrics, startObservability } from '../obs/metrics.js';
import { composeApi } from './compose.js';
import { createApi, perInstanceLimits } from './server.js';

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const log = (o: object) => console.log(JSON.stringify({ level: 'info', ...o }));
const logError = (part: string) => (err: unknown) => console.error(JSON.stringify({ level: 'error', part, msg: (err as Error).message }));

const authMode = process.env.AUTH_MODE ?? 'access';
if (authMode !== 'access' && authMode !== 'oidc') throw new Error('AUTH_MODE must be access or oidc');
const verifier = authMode === 'oidc'
  ? (() => {
      const issuer = need('OIDC_ISSUER').replace(/\/$/, '');
      if (!/^https:\/\//.test(issuer)) throw new Error('OIDC_ISSUER must be an https URL');
      return new OidcVerifier({ issuer, audience: need('OIDC_AUDIENCE'), jwksUrl: process.env.OIDC_JWKS_URL ?? `${issuer}/.well-known/jwks.json`, managedLocally: true });
    })()
  : new AccessVerifier({ teamDomain: need('ACCESS_TEAM_DOMAIN'), audience: need('ACCESS_AUD') });

if (authMode === 'oidc') need('BOOTSTRAP_ADMINS'); // otherwise nobody could ever be let in
const db = createPool(need('DATABASE_URL'));
// A deploy starts the new instance while the old one still holds connections; wait for a free slot instead of crashing.
await waitForConnection(db, { onWait: () => log({ msg: 'database connection limit reached, waiting for a free slot' }) });
if (process.env.MIGRATE_ON_START !== '0') {
  // Forward-only and idempotent; an advisory lock serializes two instances starting together.
  const applied = await migrate(db);
  log({ msg: applied.length ? `migrations applied: ${applied.join(', ')}` : 'migrations up to date' });
}
const store = S3Store.fromEnv();
const keyring = Keyring.fromEnv();
const { deps, components } = composeApi(db, {
  keyring,
  store,
  // AI_* variables are the defaults; the admin's AI agent settings page overrides them at run time.
  aiDefaults: configFromEnv(),
  verifier,
  // The per-user counter is per process; with several API instances (RATE_LIMIT_INSTANCES) each gets its share of the limit.
  // Failed sign-ins and open routes per address are counted in the database (src/api/rate-limit.ts), so they are shared and kept.
  rateLimit: {
    ...perInstanceLimits({ perUser: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 600) }, Number(process.env.RATE_LIMIT_INSTANCES ?? 1)),
    authFailuresPerIp: 30, openPerIp: 300,
  },
});
await components.load();

await deps.realtime?.start(); // push to open browsers; pages poll while it is down
const metrics = new ApiMetrics();
// Only a request that carries PROXY_SECRET (set by our Cloudflare Worker) may name its visitor's address; X-Forwarded-For and
// CF-Connecting-IP sent by anyone else are never read. Without the secret all visitors share the proxy's address.
if (!process.env.PROXY_SECRET) log({ level: 'warn', msg: 'PROXY_SECRET is not set: per-address rate limits cannot tell visitors apart (see docs/phase6/17-rate-limits.md)' });
else if (process.env.PROXY_SECRET.length < 16) log({ level: 'warn', msg: 'PROXY_SECRET is shorter than 16 characters; use openssl rand -base64 32' });
const server = createApi({
  ...deps, metrics, accessLog: true,
  trustedProxySecret: process.env.PROXY_SECRET || undefined,
  ...(authMode === 'access' ? { tokenFrom: (h: IncomingHttpHeaders) => accessToken(h) } : { requireAllowlist: true }),
  bootstrapAdmins: (process.env.BOOTSTRAP_ADMINS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
});
// Health and metrics on their own port, reachable by the Worker that fronts this container but not public.
const obs = startObservability({ port: Number(process.env.API_METRICS_PORT ?? 9465), host: '0.0.0.0', metrics, db });
const port = Number(process.env.PORT ?? 8080);
server.listen(port, '0.0.0.0', () => log({ msg: `api listening on 0.0.0.0:${port}` }));

// Background work (one process, as `npm run worker`). Notifications by e-mail are left out until a mail service is chosen.
const backend = new PgExecutionBackend(db);
const gateway = new IntegrationGateway(db, keyring);
const runners = {
  engine: new WorkerRunner(new PgExecutionWorker(db, backend, {}, { id: `container-${process.pid}`, integration: gateway }), { idleMs: Number(process.env.WORKER_IDLE_MS ?? 500), onError: logError('engine') }),
  scheduler: new WorkerRunner(new Scheduler(db, backend, gateway), { idleMs: 5_000, onError: logError('scheduler') }),
  escalator: new WorkerRunner(new Escalator(db), { idleMs: 2_000, onError: logError('escalator') }),
  outOfOffice: new WorkerRunner(new OutOfOfficeService(db), { idleMs: 5_000, onError: logError('out-of-office') }),
  sealer: new WorkerRunner(new AuditSealer(db), { idleMs: 2_000, onError: logError('audit-sealer') }),
};
Object.values(runners).forEach((r) => r.start());

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  log({ msg: 'stopping' });
  await Promise.all(Object.values(runners).map((r) => r.stop()));
  obs.close();
  void deps.realtime?.close();
  server.close(() => void db.end());
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
