import type {
  CommandOptions,
  HistoryEvent,
  IncidentAction,
  IncidentView,
  InstanceView,
  TaskView,
  WorkflowGraph,
} from './types.js';

/**
 * Context given to a service handler. Handlers run outside any database transaction and may be
 * called more than once for the same step (after a crash or timeout), so any side effect on an
 * external system must be keyed by `idempotencyKey`.
 */
export interface HandlerContext {
  idempotencyKey: string;
  attempt: number;
  instanceId: string;
  nodeId: string;
  /** Aborted when the node's timeout expires. */
  signal: AbortSignal;
}

/** Input is the instance data; the returned object is stored under the node id. */
export type ServiceHandler = (
  input: Record<string, unknown>,
  ctx: HandlerContext,
) => Promise<Record<string, unknown> | void>;

export type HandlerRegistry = Record<string, ServiceHandler>;

/**
 * The only way the rest of the platform (Task UI, Builder, API) talks to workflow execution.
 *
 * It names no database, transaction or SQL concept, so the execution backend can be replaced
 * (ADR-001: Temporal is the fallback) without changing callers. Every method is a command or a
 * query on a workflow instance; there is no method that exposes how state is stored.
 */
export interface MigrationSpec {
  toDefinitionId: string;
  /** Node id in the current version → node id in the new one. Nodes not listed keep their id. */
  nodeMap?: Record<string, string>;
  /** Mapping rules applied to the instance data on the way. */
  transform?: Array<{ target: string; expr: unknown; type?: string; required?: boolean; onConflict?: string }>;
}

export interface MigrationResult {
  instanceId: string;
  fromDefinitionId: string;
  toDefinitionId: string;
  /** Where each open step goes. */
  moves: Array<{ from: string; to: string; kind: string }>;
  /** Values the transform writes. */
  writes: Array<{ path: string; old: unknown; value: unknown }>;
  /** Why the instance cannot move; empty when it can. */
  problems: string[];
  migrated: boolean;
}

export interface ExecutionBackend {
  /** Register a graph as a new published, immutable version. Returns its id. */
  publish(key: string, graph: WorkflowGraph): Promise<{ definitionId: string; version: number }>;

  start(
    definitionId: string,
    input: Record<string, unknown>,
    actor: string,
    opts?: CommandOptions & { businessKey?: string },
  ): Promise<InstanceView>;

  /** Complete an open human task. Of concurrent completions of one task, exactly one succeeds. */
  completeTask(taskId: string, actor: string, output: Record<string, unknown>, opts?: CommandOptions): Promise<TaskView>;

  /**
   * Deliver an external event to every instance waiting for it with this correlation key.
   * Returns the instances that moved on; none when nothing waits.
   */
  deliverEvent(event: string, key: string, payload: Record<string, unknown>, actor: string, opts?: CommandOptions): Promise<string[]>;

  /**
   * Move one instance to another published version of its workflow (Phase 5). Every open step is
   * moved to the node the map names (or the node with the same id) and the data is transformed.
   * With dryRun nothing is written: the result says what would happen and what stands in the way.
   */
  migrate(instanceId: string, plan: MigrationSpec, actor: string, opts?: { dryRun?: boolean; ref?: Record<string, unknown> }): Promise<MigrationResult>;

  cancel(instanceId: string, actor: string, reason: string): Promise<InstanceView>;
  suspend(instanceId: string, actor: string, reason: string): Promise<InstanceView>;
  resume(instanceId: string, actor: string, reason?: string): Promise<InstanceView>;

  getInstance(instanceId: string): Promise<InstanceView>;
  getTask(taskId: string): Promise<TaskView>;
  listTasks(instanceId: string): Promise<TaskView[]>;
  history(instanceId: string): Promise<HistoryEvent[]>;
  listIncidents(instanceId: string): Promise<IncidentView[]>;
  /**
   * Resolve an open incident (FR-EXC-02), always with a reason:
   * - retry: run the failed service step again with a fresh set of attempts (a loop-guard
   *   incident: resume the suspended instance);
   * - skip: leave the failed step as if it had answered `output` (manual values);
   * - cancel: cancel the whole instance.
   */
  resolveIncident(incidentId: string, action: IncidentAction, actor: string, reason: string, output?: Record<string, unknown>): Promise<IncidentView>;
  getIncident(incidentId: string): Promise<IncidentView>;
}

/** Runs timers and service steps. With Temporal this role is played by a Temporal worker. */
export interface ExecutionWorker {
  /** Process due work once; returns how many jobs it handled. */
  runOnce(): Promise<number>;
}
