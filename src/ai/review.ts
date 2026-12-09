import { ConflictError, ValidationError } from '../engine/errors.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import type { WorkflowGraph } from '../runtime/types.js';
import { applyChangeSet, graphHash } from './changeset.js';
import type { Proposal } from './gateway.js';

/**
 * Human review of an AI proposal. Publishing happens here and only here, by a named reviewer, as a
 * new definition version. Running instances stay on the version they started with.
 */
export async function approveAndPublish(
  backend: ExecutionBackend,
  key: string,
  currentBase: WorkflowGraph,
  proposal: Proposal,
  reviewer: { id: string; isHuman: boolean },
): Promise<{ definitionId: string }> {
  if (!reviewer.isHuman) throw new ValidationError('only a human reviewer can approve an AI change set');
  if (graphHash(currentBase) !== proposal.baseHash) {
    throw new ConflictError('the workflow changed after this proposal was made; ask the AI again on the current version');
  }
  // Re-apply on the server instead of trusting the stored graph.
  const graph = applyChangeSet(currentBase, proposal.changeSet);
  const published = await backend.publish(key, graph);
  return { definitionId: published.definitionId };
}
