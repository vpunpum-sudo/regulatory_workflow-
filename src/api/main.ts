/**
 * API process (Dev/Test): `npm run api`. Uses the Keycloak realm from docker compose by default.
 *   OIDC_ISSUER   default http://localhost:8080/realms/workflow-dev
 *   PORT          default 3001 (listens on 127.0.0.1 only)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY   object storage (defaults: Dev/Test SeaweedFS)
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
import { FileService } from '../files/service.js';
import { S3Store } from '../files/s3.js';

const db = createPool();
const backend = new PgExecutionBackend(db);
const registry = new ComponentRegistry();
const data = new DataService(db);
const artifacts = new ArtifactService(db, backend, registry, data);
const screens = new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id), (ds) => data.options(ds));
const inbox = new TaskInbox(db, backend, screens);
// Attachments: S3-compatible storage (SeaweedFS in Dev/Test; S3_* variables, see .env.example).
const store = S3Store.fromEnv();
await store.ensureBucket().catch((err) => console.error(JSON.stringify({ level: 'error', msg: `object store: ${(err as Error).message}` })));
const server = createApi({
  db,
  backend,
  inbox,
  files: new FileService(db, store, inbox),
  artifacts,
  data,
  verifier: new OidcVerifier({ issuer: process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev', audience: 'workflow-api' }),
});
const port = Number(process.env.PORT ?? 3001);
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ level: 'info', msg: `api listening on 127.0.0.1:${port}` })));

const stop = () => server.close(() => void db.end());
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
