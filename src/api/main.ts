/**
 * API process (Dev/Test): `npm run api`. Uses the Keycloak realm from docker compose by default.
 *   OIDC_ISSUER   default http://localhost:8080/realms/workflow-dev
 *   PORT          default 3001 (listens on 127.0.0.1 only)
 *   INTEGRATION_KEK   key-encryption key for connector secrets (Dev/Test only, base64 32 bytes)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY   object storage (defaults: Dev/Test SeaweedFS)
 *   (the AI_* variables below are defaults; the admin's "AI agent" page overrides them. ANTHROPIC_API_KEY is only ever read from the environment)
 *   AI_PROVIDER   off (default) | recorded (Golden Set recordings, nothing leaves the machine)
 *                 | anthropic (real model: needs credentials and the owner's approval)
 *   AI_MONTHLY_TOKEN_BUDGET   default 2000000
 *   AI_USER_MONTHLY_TOKEN_BUDGET   tokens per person per month (unset = no per-person limit)
 *   RATE_LIMIT_PER_MINUTE     requests per signed-in user per minute, default 600
 *   API_METRICS_PORT  default 9465 (0 = any free port): /metrics, /health, /ready on 127.0.0.1 (internal port, not the public API)
 *   LOG_REQUESTS  off to silence the one-line JSON access log (default on)
 */
import { createPool } from '../db/pool.js';
import { OidcVerifier } from '../iam/oidc.js';
import { S3Store } from '../files/s3.js';
import { Keyring } from '../integration/secrets.js';
import { configFromEnv } from '../ai/config.js';
import { composeApi } from './compose.js';
import { createApi } from './server.js';
import { ApiMetrics, startObservability } from '../obs/metrics.js';

const db = createPool();
// Attachments: S3-compatible storage (SeaweedFS in Dev/Test; S3_* variables, see .env.example).
const store = S3Store.fromEnv();
await store.ensureBucket().catch((err) => console.error(JSON.stringify({ level: 'error', msg: `object store: ${(err as Error).message}` })));
const { deps, components } = composeApi(db, {
  // Secrets: INTEGRATION_KEK (Dev/Test key, base64 32 bytes). Without it, secrets cannot be set or used.
  keyring: Keyring.fromEnv(),
  store,
  // AI: AI_* variables are the defaults; the admin's AI agent settings page overrides them at run time.
  aiDefaults: configFromEnv(),
  verifier: new OidcVerifier({ issuer: process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev', audience: 'workflow-api' }),
  rateLimit: process.env.RATE_LIMIT_PER_MINUTE ? { perUser: Number(process.env.RATE_LIMIT_PER_MINUTE) } : undefined,
});
const loaded = await components.load();
if (loaded.length) console.log(JSON.stringify({ level: 'info', msg: `registered components: ${loaded.join(', ')}` }));
const metrics = new ApiMetrics();
await deps.realtime?.start(); // push to open browsers; pages poll while it is down
const server = createApi({ ...deps, metrics, accessLog: process.env.LOG_REQUESTS !== 'off' });
const obs = startObservability({ port: Number(process.env.API_METRICS_PORT ?? 9465), metrics, db });
const port = Number(process.env.PORT ?? 3001);
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ level: 'info', msg: `api listening on 127.0.0.1:${port}` })));

const stop = () => { obs.close(); void deps.realtime?.close(); server.close(() => void db.end()); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
