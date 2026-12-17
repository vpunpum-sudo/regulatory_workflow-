import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import type { ComponentRegistry } from './registry.js';
import { applySubmission, project, validateScreen, withStepOwner } from './screen.js';
import type { FieldError, ScreenDefinition, ScreenProjection } from './types.js';
import { withReferenceOptions, type Option } from '../data/checks.js';

/**
 * The screen of an Approval step that has no designed screen: a decision and an optional comment.
 * The decision lands in `<node id>.decision` so that a gateway after the step can route on it.
 */
export function approvalScreen(nodeId: string, role: string): ScreenDefinition {
  const access = { [role]: 'edit' as const };
  return {
    key: 'approval',
    version: 0,
    nodeId,
    dataSchema: {
      type: 'object',
      properties: { [nodeId]: { type: 'object', properties: { decision: { type: 'string', enum: ['approved', 'rejected'] }, comment: { type: 'string' } } } },
    },
    fields: [
      { path: `${nodeId}.decision`, component: 'core.select', label: { th: 'ผลการพิจารณา', en: 'Decision' }, required: true, access,
        config: { options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rejected', label: 'ไม่อนุมัติ' }] }, layout: { desktop: { span: 12 } } },
      { path: `${nodeId}.comment`, component: 'core.textarea', label: { th: 'ความเห็น', en: 'Comment' }, access, layout: { desktop: { span: 12 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'บันทึกผลการพิจารณา' }, roles: [role] }],
  };
}

export function plainScreen(nodeId: string, role: string): ScreenDefinition {
  return {
    key: 'plain',
    version: 0,
    nodeId,
    dataSchema: { type: 'object' },
    fields: [],
    actions: [{ id: 'submit', label: { th: 'ทำเสร็จแล้ว ส่งต่อ' }, roles: [role] }],
  };
}

export class SubmissionRejected extends ValidationError {
  constructor(readonly errors: FieldError[]) {
    super(`submission rejected: ${errors.map((e) => `${e.path} (${e.code})`).join(', ')}`);
  }
}

/**
 * Joins tasks to their screens. This is the server-side gate between the Task UI and the engine:
 * the client only ever receives a projection, and only a validated submission reaches the engine.
 */
export class TaskScreenService {
  private readonly screens = new Map<string, ScreenDefinition>();

  constructor(
    private readonly backend: ExecutionBackend,
    private readonly registry: ComponentRegistry,
    /** Looks up screens pinned by a release (Phase 2: ArtifactService.screensForDefinition). */
    private readonly resolve?: (definitionId: string) => Promise<Map<string, ScreenDefinition>>,
    /** Current options of reference datasets (Phase 4: DataService.options). */
    private readonly referenceOptions?: (datasets: string[]) => Promise<Map<string, Option[]>>,
  ) {}

  /** Bind a validated screen to a node of a published definition. */
  bind(definitionId: string, screen: ScreenDefinition): void {
    validateScreen(screen, this.registry);
    this.screens.set(`${definitionId}:${screen.nodeId}`, screen);
  }

  async open(taskId: string, role: string): Promise<ScreenProjection> {
    const { screen, data } = await this.context(taskId, role);
    return project(screen, role, data);
  }

  async submit(taskId: string, actor: string, role: string, payload: Record<string, unknown>) {
    const { screen, data, task } = await this.context(taskId, role);
    if (task.status !== 'open') throw new ConflictError(`task ${taskId} is ${task.status}`);
    const result = applySubmission(screen, role, data, payload);
    if (!result.ok) throw new SubmissionRejected(result.errors);
    return this.backend.completeTask(taskId, actor, result.output);
  }

  /**
   * A draft is saved with relaxed validation: required fields and value rules are not checked, but
   * the user still may not write fields their team cannot edit, or fields the screen does not have.
   */
  async checkDraft(taskId: string, role: string, payload: Record<string, unknown>): Promise<void> {
    const { screen, data, task } = await this.context(taskId, role);
    if (task.status !== 'open') throw new ConflictError(`task ${taskId} is ${task.status}`);
    const result = applySubmission(screen, role, data, payload);
    const errors = result.errors.filter((e) => e.code === 'forbidden' || e.code === 'unknown_field');
    if (errors.length) throw new SubmissionRejected(errors);
  }

  private async context(taskId: string, role: string) {
    const task = await this.backend.getTask(taskId);
    const inst = await this.backend.getInstance(task.instanceId);
    let screen = this.screens.get(`${inst.definitionId}:${task.nodeId}`);
    if (!screen && this.resolve) {
      for (const [nodeId, s] of await this.resolve(inst.definitionId)) {
        validateScreen(s, this.registry);
        this.screens.set(`${inst.definitionId}:${nodeId}`, s);
      }
      screen = this.screens.get(`${inst.definitionId}:${task.nodeId}`);
    }
    if (screen) screen = withStepOwner(screen, role);
    // A task without a bound screen gets a plain "done" screen: no fields, one submit action for the
    // task's team. Lets a designer model approval or hand-off steps before a screen is designed.
    screen ??= task.kind === 'approval' ? approvalScreen(task.nodeId, role) : plainScreen(task.nodeId, role);
    // Dropdowns backed by reference data show, and accept, only the records valid today.
    const datasets = [...new Set(screen.fields.map((f) => f.config?.reference).filter((r): r is string => typeof r === 'string'))];
    if (datasets.length && this.referenceOptions) screen = withReferenceOptions(screen, await this.referenceOptions(datasets));
    return { task, screen, data: inst.data };
  }
}
