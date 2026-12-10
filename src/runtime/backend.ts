import type {
  CommandOptions,
  HistoryEvent,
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

  cancel(instanceId: string, actor: string, reason: string): Promise<InstanceView>;
  suspend(instanceId: string, actor: string, reason: string): Promise<InstanceView>;
  resume(instanceId: string, actor: string): Promise<InstanceView>;

  getInstance(instanceId: string): Promise<InstanceView>;
  getTask(taskId: string): Promise<TaskView>;
  listTasks(instanceId: string): Promise<TaskView[]>;
  history(instanceId: string): Promise<HistoryEvent[]>;
  listIncidents(instanceId: string): Promise<IncidentView[]>;
}

/** Runs timers and service steps. With Temporal this role is played by a Temporal worker. */
export interface ExecutionWorker {
  /** Process due work once; returns how many jobs it handled. */
  runOnce(): Promise<number>;
}
