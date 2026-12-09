/**
 * API process (Dev/Test): `npm run api`. Uses the Keycloak realm from docker compose by default.
 *   OIDC_ISSUER   default http://localhost:8080/realms/workflow-dev
 *   PORT          default 3001 (listens on 127.0.0.1 only)
 */
import { createPool } from '../db/pool.js';
import { ArtifactService } from '../design/artifacts.js';
import { OidcVerifier } from '../iam/oidc.js';
import { PgExecutionBackend } from '../runtime/pg-backend.js';
import { ComponentRegistry } from '../ui/registry.js';
import { TaskScreenService } from '../ui/task-screens.js';
import { TaskInbox } from '../work/inbox.js';
import { createApi } from './server.js';

const db = createPool();
const backend = new PgExecutionBackend(db);
const registry = new ComponentRegistry();
const artifacts = new ArtifactService(db, backend, registry);
const screens = new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id));
const server = createApi({
  db,
  backend,
  inbox: new TaskInbox(db, backend, screens),
  artifacts,
  verifier: new OidcVerifier({ issuer: process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev', audience: 'workflow-api' }),
});
const port = Number(process.env.PORT ?? 3001);
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ level: 'info', msg: `api listening on 127.0.0.1:${port}` })));

const stop = () => server.close(() => void db.end());
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
