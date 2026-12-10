import type { MappingRule } from '../data/mapping.js';

/**
 * Workflow definition model for the POC-1 runtime (Phase 1).
 * A definition is a directed graph of nodes; execution moves tokens along edges.
 */

/** JSON Logic expression (https://jsonlogic.com), evaluated against instance data. */
export type Condition = Record<string, unknown> | boolean;

export interface StartNode { id: string; type: 'start' }
export interface EndNode { id: string; type: 'end'; outcome?: string }

/** Human task. Its output is stored in instance data under the node id. */
export interface TaskNode {
  id: string;
  type: 'task';
  label?: string;
  /** Team or role expected to work the task (informational in the POC). */
  assignee?: string;
  /** Raise an SLA breach when the task is still open after this many milliseconds. */
  slaMs?: number;
  /** "elapsed" (default): wall-clock time. "business": working hours only (BusinessCalendar). */
  slaCalendar?: 'elapsed' | 'business';
  /** Warn this long before the SLA is due (same calendar as slaMs). Default: the last fifth of slaMs. */
  slaWarnMs?: number;
  /** On SLA breach, move the open task to this team's queue. */
  escalateTo?: string;
  /** Loop guard: maximum times this node may be entered in one instance (default 20). */
  maxVisits?: number;
  /** Values written into instance data once the task's output is stored (Phase 4). */
  mapping?: MappingRule[];
}

/** Automated step: runs a registered handler outside the transaction, with retry. */
export interface ServiceNode {
  id: string;
  type: 'service';
  handler: string;
  maxAttempts?: number;
  /** Base delay of exponential backoff between attempts. */
  backoffMs?: number;
  timeoutMs?: number;
  /** Builds the handler's input; without it the handler receives the whole instance data. */
  input?: MappingRule[];
  /** Values written into instance data once the handler's result is stored. */
  mapping?: MappingRule[];
}

/**
 * Waits for an external event (Phase 4): continues when an event named `event` arrives whose
 * correlation key equals `correlate` evaluated on the instance data. The event's payload is
 * stored under the node id. Events that arrive while nothing waits are not kept.
 */
export interface WaitNode {
  id: string;
  type: 'wait';
  label?: string;
  event: string;
  correlate: Condition | string;
  /** Values written into instance data once the event's payload is stored. */
  mapping?: MappingRule[];
}

/** Durable wait. */
export interface TimerNode { id: string; type: 'timer'; durationMs: number }

/** Exclusive gateway: follows the first outgoing edge whose condition holds, else the default edge. */
export interface ExclusiveNode { id: string; type: 'exclusive' }

/** Parallel split: follows every outgoing edge. */
export interface ParallelNode { id: string; type: 'parallel' }

/**
 * Join: waits for tokens from incoming edges.
 * - all: every incoming edge
 * - n_of_m: `n` of them; tokens arriving after the join fired are consumed without effect
 */
export interface JoinNode { id: string; type: 'join'; policy: 'all' | 'n_of_m'; n?: number }

export type WorkflowNode =
  | StartNode | EndNode | TaskNode | ServiceNode | TimerNode | WaitNode | ExclusiveNode | ParallelNode | JoinNode;

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  condition?: Condition;
  /** Taken by an exclusive gateway when no condition matches. */
  default?: boolean;
  /** Return-for-revision: goes back to an earlier step. */
  return?: boolean;
  /**
   * For a return edge taken inside a parallel branch:
   * - cancel_siblings (default): the other branches of the innermost parallel are cancelled and
   *   the token steps out of that parallel;
   * - keep_siblings: they carry on; when the returned branch reaches its split again only that
   *   branch is re-run, and the join fires with the siblings' kept results.
   */
  onReturn?: 'cancel_siblings' | 'keep_siblings';
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  /** Instance data paths kept as typed columns for search and reports (FR-DM-11). */
  projection?: string[];
}

export type InstanceStatus = 'running' | 'suspended' | 'completed' | 'cancelled' | 'failed';

export interface InstanceView {
  id: string;
  definitionId: string;
  businessKey: string | null;
  status: InstanceStatus;
  outcome: string | null;
  data: Record<string, unknown>;
  /** Node ids that hold an active or waiting token. */
  activeNodes: string[];
}

export interface TaskView {
  id: string;
  instanceId: string;
  nodeId: string;
  status: 'open' | 'completed' | 'cancelled';
  slaState: 'ok' | 'warning' | 'breached';
  output: unknown;
  completedBy: string | null;
  /** Team the task is routed to by its node (`assignee`). Work management may re-route it. */
  assigneeTeam: string | null;
  dueAt: Date | null;
}

export interface HistoryEvent {
  id: string;
  type: string;
  nodeId: string | null;
  actor: string;
  data: Record<string, unknown>;
  at: Date;
}

export interface IncidentView {
  id: string;
  instanceId: string;
  nodeId: string;
  message: string;
  status: 'open' | 'resolved';
  /** The failed service job, if the incident came from one (a loop-guard incident has none). */
  jobId: string | null;
  attempts: number | null;
  createdAt: Date;
  resolution: 'retry' | 'skip' | 'cancel' | null;
  resolvedBy: string | null;
  reason: string | null;
  resolvedAt: Date | null;
}

export type IncidentAction = 'retry' | 'skip' | 'cancel';

export interface CommandOptions {
  idempotencyKey?: string;
}
