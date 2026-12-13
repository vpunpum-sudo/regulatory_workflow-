/**
 * Wires every service of the API in one place: the API process (main.ts) and the tests that need
 * the whole route table (deny-by-default, security headers) use the same composition.
 */
import type { Db } from '../db/pool.js';
import type { AiProvider } from '../ai/provider.js';
import { AiAssistant } from '../ai/assistant.js';
import { AuditService } from '../audit/service.js';
import { ArtifactService } from '../design/artifacts.js';
import { ComponentService } from '../design/components.js';
import { MigrationService } from '../design/migration.js';
import { DataService } from '../data/service.js';
import { FileService } from '../files/service.js';
import type { ObjectStore } from '../files/s3.js';
import type { TokenVerifier } from '../iam/oidc.js';
import { IntegrationGateway } from '../integration/gateway.js';
import { InboundWebhooks } from '../integration/inbound.js';
import type { Keyring } from '../integration/secrets.js';
import { IntegrationService } from '../integration/service.js';
import { OpsService } from '../ops/service.js';
import { PgExecutionBackend } from '../runtime/pg-backend.js';
import { SimulationService } from '../sim/service.js';
import { Simulator } from '../sim/simulator.js';
import { ComponentRegistry } from '../ui/registry.js';
import { TaskScreenService } from '../ui/task-screens.js';
import { TaskInbox } from '../work/inbox.js';
import { RealtimeHub } from './realtime.js';
import type { ApiDeps } from './server.js';

export interface Composition {
  deps: ApiDeps;
  components: ComponentService;
}

export function composeApi(db: Db, o: {
  verifier: TokenVerifier; store: ObjectStore; keyring: Keyring | null; provider: AiProvider; monthlyTokenBudget?: number; userMonthlyTokenBudget?: number;
  rateLimit?: ApiDeps['rateLimit'];
}): Composition {
  const backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  const data = new DataService(db);
  const gateway = new IntegrationGateway(db, o.keyring);
  const integration = new IntegrationService(db, o.keyring, gateway);
  const artifacts = new ArtifactService(db, backend, registry, data, integration);
  const screens = new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id), (ds) => data.options(ds));
  const inbox = new TaskInbox(db, backend, screens);
  const simulation = new SimulationService(db, artifacts, new Simulator(db, registry));
  const assistant = new AiAssistant(db, artifacts, simulation, { provider: o.provider, monthlyTokenBudget: o.monthlyTokenBudget ?? 2_000_000, userMonthlyTokenBudget: o.userMonthlyTokenBudget });
  const components = new ComponentService(db, registry, artifacts, simulation);
  return {
    components,
    deps: {
      db, backend, inbox, files: new FileService(db, o.store, inbox), artifacts, data, integration,
      webhooks: new InboundWebhooks(db, backend, gateway), migrations: new MigrationService(db, backend),
      simulation, assistant, components, ops: new OpsService(db, backend, data), audit: new AuditService(db), realtime: new RealtimeHub(db, (e) => console.error(JSON.stringify({ level: 'warn', msg: `realtime: ${(e as Error).message}` }))),
      verifier: o.verifier, rateLimit: o.rateLimit,
    },
  };
}
