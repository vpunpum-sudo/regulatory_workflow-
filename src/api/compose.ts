/**
 * Wires every service of the API in one place: the API process (main.ts) and the tests that need
 * the whole route table (deny-by-default, security headers) use the same composition.
 */
import type { Db } from '../db/pool.js';
import type { AiProvider } from '../ai/provider.js';
import { AiAssistant } from '../ai/assistant.js';
import { AiAdmin } from '../ai/admin.js';
import { AiConfigService, configFromEnv, type AiConfig } from '../ai/config.js';
import { AuditService } from '../audit/service.js';
import { ArtifactService } from '../design/artifacts.js';
import { ComponentService } from '../design/components.js';
import { MigrationService } from '../design/migration.js';
import { DataService } from '../data/service.js';
import { FileService } from '../files/service.js';
import { scanPolicyFromEnv, type ScanPolicy } from '../files/scanner.js';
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
import { OutOfOfficeService } from '../work/out-of-office.js';
import { RealtimeHub } from './realtime.js';
import type { ApiDeps } from './server.js';

export interface Composition {
  deps: ApiDeps;
  components: ComponentService;
}

export function composeApi(db: Db, o: {
  verifier: TokenVerifier; store: ObjectStore; keyring: Keyring | null; provider?: AiProvider; monthlyTokenBudget?: number; userMonthlyTokenBudget?: number;
  /** Settings page defaults (the AI_* variables). With it the admin can change provider, model and budgets at run time; `provider` is then ignored. */
  aiDefaults?: AiConfig; aiConfigService?: AiConfigService;
  rateLimit?: ApiDeps['rateLimit'];
  /** Virus scan of uploads; default from the VIRUS_SCAN* variables (off when unset). */
  scan?: ScanPolicy;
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
  // Settings come from the AI settings page (saved) over the environment's defaults. Callers that pass a
  // fixed `provider` (tests) keep exactly that provider and those budgets.
  const aiCfg = o.provider ? null : (o.aiConfigService ?? new AiConfigService(db, o.aiDefaults ?? configFromEnv(), process.env, undefined, o.keyring));
  const assistantOpts = aiCfg
    ? {
      provider: aiCfg.provider,
      get monthlyTokenBudget() { return aiCfg.config.monthlyTokenBudget; },
      get userMonthlyTokenBudget() { return aiCfg.config.userMonthlyTokenBudget ?? undefined; },
      refresh: () => aiCfg.refresh(),
    }
    : { provider: o.provider!, monthlyTokenBudget: o.monthlyTokenBudget ?? 2_000_000, userMonthlyTokenBudget: o.userMonthlyTokenBudget };
  const assistant = new AiAssistant(db, artifacts, simulation, assistantOpts);
  const components = new ComponentService(db, registry, artifacts, simulation);
  return {
    components,
    deps: {
      db, backend, inbox, outOfOffice: new OutOfOfficeService(db), files: new FileService(db, o.store, inbox, o.scan ?? scanPolicyFromEnv()), artifacts, data, integration,
      webhooks: new InboundWebhooks(db, backend, gateway), migrations: new MigrationService(db, backend),
      simulation, assistant, aiAdmin: aiCfg ? new AiAdmin(db, aiCfg, o.aiDefaults ?? configFromEnv()) : undefined, components, ops: new OpsService(db, backend, data), audit: new AuditService(db), realtime: new RealtimeHub(db, (e) => console.error(JSON.stringify({ level: 'warn', msg: `realtime: ${(e as Error).message}` }))),
      verifier: o.verifier, rateLimit: o.rateLimit,
    },
  };
}
