/**
 * API process (Dev/Test): `npm run api`. Uses the Keycloak realm from docker compose by default.
 *   OIDC_ISSUER   default http://localhost:8080/realms/workflow-dev
 *   PORT          default 3001 (listens on 127.0.0.1 only)
 *   INTEGRATION_KEK   key-encryption key for connector secrets (Dev/Test only, base64 32 bytes)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY   object storage (defaults: Dev/Test SeaweedFS)
 *   AI_PROVIDER   off (default) | recorded (Golden Set recordings, nothing leaves the machine)
 *                 | anthropic (real model: needs credentials and the owner's approval)
 *   AI_MONTHLY_TOKEN_BUDGET   default 2000000
 */
import { createPool } from '../db/pool.js';
import { ArtifactService } from '../design/artifacts.js';
import { DataService } from '../data/service.js';
import { OidcVerifier } from '../iam/oidc.js';
import { PgExecutionBackend } from '../runtime/pg-backend.js';
import { ComponentRegistry } from '../ui/registry.js';
import { TaskScreenService } from '../ui/task-screens.js';
import { TaskInbox } from '../work/inbox.js';
import { createApi } from './server.js';
import { MigrationService } from '../design/migration.js';
import { SimulationService } from '../sim/service.js';
import { Simulator } from '../sim/simulator.js';
import { FileService } from '../files/service.js';
import { S3Store } from '../files/s3.js';
import { IntegrationGateway } from '../integration/gateway.js';
import { Keyring } from '../integration/secrets.js';
import { IntegrationService } from '../integration/service.js';
import { InboundWebhooks } from '../integration/inbound.js';
import { AiAssistant } from '../ai/assistant.js';
import { providerFromEnv } from '../ai/providers.js';
import { ComponentService } from '../design/components.js';
import { OpsService } from '../ops/service.js';
import { AuditService } from '../audit/service.js';

const db = createPool();
const backend = new PgExecutionBackend(db);
const registry = new ComponentRegistry();
const data = new DataService(db);
// Secrets: INTEGRATION_KEK (Dev/Test key, base64 32 bytes). Without it, secrets cannot be set or used.
const keyring = Keyring.fromEnv();
const gateway = new IntegrationGateway(db, keyring);
const integration = new IntegrationService(db, keyring, gateway);
const artifacts = new ArtifactService(db, backend, registry, data, integration);
const screens = new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id), (ds) => data.options(ds));
const inbox = new TaskInbox(db, backend, screens);
// Attachments: S3-compatible storage (SeaweedFS in Dev/Test; S3_* variables, see .env.example).
const store = S3Store.fromEnv();
await store.ensureBucket().catch((err) => console.error(JSON.stringify({ level: 'error', msg: `object store: ${(err as Error).message}` })));
const simulation = new SimulationService(db, artifacts, new Simulator(db, registry));
const assistant = new AiAssistant(db, artifacts, simulation, {
  provider: await providerFromEnv(process.env.AI_PROVIDER),
  monthlyTokenBudget: Number(process.env.AI_MONTHLY_TOKEN_BUDGET ?? 2_000_000),
});
const components = new ComponentService(db, registry, artifacts, simulation);
const loaded = await components.load();
if (loaded.length) console.log(JSON.stringify({ level: 'info', msg: `registered components: ${loaded.join(', ')}` }));
const server = createApi({
  db,
  backend,
  inbox,
  files: new FileService(db, store, inbox),
  artifacts,
  data,
  integration,
  webhooks: new InboundWebhooks(db, backend, gateway),
  migrations: new MigrationService(db, backend),
  simulation,
  assistant,
  components,
  ops: new OpsService(db, backend),
  audit: new AuditService(db),
  verifier: new OidcVerifier({ issuer: process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev', audience: 'workflow-api' }),
});
const port = Number(process.env.PORT ?? 3001);
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ level: 'info', msg: `api listening on 127.0.0.1:${port}` })));

const stop = () => server.close(() => void db.end());
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
