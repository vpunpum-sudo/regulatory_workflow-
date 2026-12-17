/**
 * Groups: a named frame drawn behind steps that belong together (a phase, a stage). Purely a drawing aid
 * saved with the diagram; a group does not change how the workflow runs. A step is in at most one group.
 */
export interface Group { name: string; nodes: string[]; color?: GroupColor }
export type Groups = Record<string, Group>;

export const GROUP_COLORS = ['blue', 'green', 'amber', 'rose', 'gray'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/** A new group of `ids`; the steps leave any group they were in, and a group left empty disappears. */
export function groupSteps(groups: Groups, ids: string[], name: string, key: string): Groups {
  const taken = new Set(ids);
  const next: Groups = {};
  for (const [k, g] of Object.entries(groups)) {
    const rest = g.nodes.filter((id) => !taken.has(id));
    if (rest.length) next[k] = { ...g, nodes: rest };
  }
  // The first colour no other group uses, so neighbouring frames can be told apart.
  const used = new Set(Object.values(next).map((g) => g.color));
  const color = GROUP_COLORS.find((c) => !used.has(c)) ?? GROUP_COLORS[Object.keys(next).length % GROUP_COLORS.length]!;
  next[key] = { name, nodes: [...ids], color };
  return next;
}

/** Keeps only steps that still exist; a group with no steps left is dropped. */
export function pruneGroups(groups: Groups | undefined, exists: Set<string>): Groups {
  const next: Groups = {};
  for (const [k, g] of Object.entries(groups ?? {})) {
    const nodes = g.nodes.filter((id) => exists.has(id));
    if (nodes.length) next[k] = { ...g, nodes };
  }
  return next;
}

export function renameMember(groups: Groups, from: string, to: string): Groups {
  return Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, g.nodes.includes(from) ? { ...g, nodes: g.nodes.map((id) => (id === from ? to : id)) } : g]));
}

export interface Rect { x: number; y: number; w: number; h: number }
export const GROUP_PAD = 24;
export const GROUP_HEAD = 30;

/** The frame around some steps: padding on every side and room on top for the name. */
export function frameAround(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x: left - GROUP_PAD, y: top - GROUP_PAD - GROUP_HEAD, w: right - left + 2 * GROUP_PAD, h: bottom - top + 2 * GROUP_PAD + GROUP_HEAD };
}
