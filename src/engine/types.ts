export type NodeType = 'start' | 'task' | 'end';

export interface WorkflowNode {
  id: string;
  type: NodeType;
  /** Human label, e.g. "Review dossier". */
  label?: string;
  /** Role expected to work the task (informational). */
  role?: string;
  /** For end nodes: the outcome recorded on the instance, e.g. "approved". */
  outcome?: string;
}

/** Decision that moves a submitted task forward. */
export type Decision = 'approved' | 'rejected';

export interface WorkflowEdge {
  from: string;
  to: string;
  /** Only follow this edge for the given decision. Omitted = any decision. */
  on?: Decision;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type VersionStatus = 'draft' | 'published';

export interface Workflow {
  id: string;
  key: string;
  name: string;
}

export interface WorkflowVersion {
  id: string;
  workflowId: string;
  version: number;
  status: VersionStatus;
  graph: WorkflowGraph;
  publishedAt: Date | null;
}

export type InstanceStatus = 'running' | 'completed';

export interface WorkflowInstance {
  id: string;
  versionId: string;
  subject: string;
  status: InstanceStatus;
  outcome: string | null;
}

export type TaskStatus = 'open' | 'submitted' | 'approved' | 'rejected' | 'cancelled';

export interface Task {
  id: string;
  instanceId: string;
  nodeId: string;
  status: TaskStatus;
  rowVersion: number;
  payload: unknown;
  submittedBy: string | null;
  decidedBy: string | null;
}

export type EventType =
  | 'instance.started'
  | 'instance.completed'
  | 'task.created'
  | 'task.submitted'
  | 'task.approved'
  | 'task.rejected';

export interface WorkflowEvent {
  id: string;
  instanceId: string;
  taskId: string | null;
  type: EventType;
  actor: string;
  data: Record<string, unknown>;
  createdAt: Date;
}

export interface CommandOptions {
  /** Same key + same request = same result, applied once. */
  idempotencyKey?: string;
}
