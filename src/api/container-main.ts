/**
 * Cloudflare Container entry: the API and the background work (what `npm run api` and
 * `npm run worker` do in Dev/Test) in one process, behind Cloudflare Access. Settings come from
 * the Worker that starts the container (see src/worker/index.ts):
 *   DATABASE_URL                          PostgreSQL (Supabase)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION   Cloudflare R2 through its S3 API
 *   ACCESS_TEAM_DOMAIN, ACCESS_AUD        the Access application in front of the Worker (required)
 *   BOOTSTRAP_ADMINS                      comma-separated e-mail addresses of the first administrators
 *   INTEGRATION_KEK                       key-encryption key for connector secrets (optional)
 * It refuses to start without the Access settings, so it can never serve unauthenticated.
 */
import { createPool } from '../db/pool.js';
import { AccessVerifier, accessToken } from '../iam/access.js';
import { S3Store } from '../files/s3.js';
import { Keyring } from '../integration/secrets.js';
import { Scheduler } from '../integration/scheduler.js';
import { IntegrationGateway } from '../integration/gateway.js';
import { providerFromEnv } from '../ai/providers.js';
import { AuditSealer } from '../audit/service.js';
import { Escalator } from '../work/escalation.js';
import { PgExecutionBackend, PgExecutionWorker } from '../runtime/pg-backend.js';
import { WorkerRunner } from '../runtime/worker-runner.js';
import { ApiMetrics, startObservability } from '../obs/metrics.js';
import { composeApi } from './compose.js';
import { createApi } from './server.js';

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const log = (o: object) => console.log(JSON.stringify({ level: 'info', ...o }));
const logError = (part: string) => (err: unknown) => console.error(JSON.stringify({ level: 'error', part, msg: (err as Error).message }));

const db = createPool(need('DATABASE_URL'));
const store = S3Store.fromEnv();
const keyring = Keyring.fromEnv();
const { deps, components } = composeApi(db, {
  keyring,
  store,
  provider: await providerFromEnv(process.env.AI_PROVIDER ?? 'off'),
  verifier: new AccessVerifier({ teamDomain: need('ACCESS_TEAM_DOMAIN'), audience: need('ACCESS_AUD') }),
  rateLimit: { perUser: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 600) },
});
await components.load();

const metrics = new ApiMetrics();
const server = createApi({
  ...deps, metrics, accessLog: true,
  tokenFrom: (h) => accessToken(h),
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
  engine: new WorkerRunner(new PgExecutionWorker(db, backend, {}, { id: `container-${process.pid}`, integration: gateway }), { onError: logError('engine') }),
  scheduler: new WorkerRunner(new Scheduler(db, backend, gateway), { idleMs: 5_000, onError: logError('scheduler') }),
  escalator: new WorkerRunner(new Escalator(db), { idleMs: 2_000, onError: logError('escalator') }),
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
  server.close(() => void db.end());
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
