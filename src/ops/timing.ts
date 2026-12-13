/**
 * How long an item took, step by step (the tracking page): from when a step's task became available
 * to when it was completed, split into the wait before someone took it and the time they worked on it.
 * A step that is still open counts up to "now". A step visited more than once (a loop) adds up.
 */
export interface TimedTask {
  nodeId: string;
  status: string;
  createdAt: Date | string;
  claimedAt?: Date | string | null;
  completedAt?: Date | string | null;
}

export interface StepTiming {
  nodeId: string;
  /** How many times the item came to this step. */
  visits: number;
  availableAt: string;
  claimedAt: string | null;
  completedAt: string | null;
  /** From available to claimed; null when nobody has taken it (or it was never claimed). */
  waitSeconds: number | null;
  /** From claimed to completed; null while it is not finished or was not claimed. */
  workSeconds: number | null;
  /** From available to completed, or to now while it is still open. */
  seconds: number;
  open: boolean;
}

export interface ItemTiming {
  startedAt: string;
  endedAt: string | null;
  /** Start of the flow to the end, or to now while it is running. */
  totalSeconds: number;
  finished: boolean;
  steps: StepTiming[];
  /** The step that took the longest. */
  slowest: { nodeId: string; seconds: number } | null;
}

const ms = (d: Date | string) => new Date(d).getTime();
const secs = (from: Date | string, to: number) => Math.max(0, Math.round((to - ms(from)) / 1000));
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export function timingOf(
  startedAt: Date | string, endedAt: Date | string | null, tasks: TimedTask[], now: Date = new Date(),
): ItemTiming {
  const finished = endedAt !== null && endedAt !== undefined;
  const stop = finished ? ms(endedAt) : now.getTime();
  const byNode = new Map<string, StepTiming>();
  for (const t of tasks) {
    const open = t.status === 'open';
    if (!open && !t.completedAt) continue; // cancelled before anyone finished it: no meaningful duration
    const end = t.completedAt ? ms(t.completedAt) : stop;
    const claimed = t.claimedAt && ms(t.claimedAt) <= end ? t.claimedAt : null;
    const own: StepTiming = {
      nodeId: t.nodeId, visits: 1, availableAt: new Date(t.createdAt).toISOString(), claimedAt: iso(claimed), completedAt: iso(t.completedAt),
      waitSeconds: claimed ? secs(t.createdAt, ms(claimed)) : null,
      workSeconds: claimed && t.completedAt ? secs(claimed, end) : null,
      seconds: secs(t.createdAt, end), open,
    };
    const prev = byNode.get(t.nodeId);
    if (!prev) { byNode.set(t.nodeId, own); continue; }
    const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
    byNode.set(t.nodeId, {
      ...own, visits: prev.visits + 1, availableAt: prev.availableAt < own.availableAt ? prev.availableAt : own.availableAt,
      waitSeconds: add(prev.waitSeconds, own.waitSeconds), workSeconds: add(prev.workSeconds, own.workSeconds),
      seconds: prev.seconds + own.seconds, open: prev.open || own.open,
    });
  }
  const steps = [...byNode.values()].sort((a, b) => a.availableAt.localeCompare(b.availableAt));
  const slow = steps.reduce<StepTiming | null>((m, s) => (!m || s.seconds > m.seconds ? s : m), null);
  return {
    startedAt: new Date(startedAt).toISOString(), endedAt: iso(endedAt), totalSeconds: secs(startedAt, stop), finished, steps,
    slowest: slow && slow.seconds > 0 ? { nodeId: slow.nodeId, seconds: slow.seconds } : null,
  };
}
