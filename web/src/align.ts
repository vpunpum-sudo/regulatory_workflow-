/** Align and distribute steps in the independent layout. Pure: positions in, new positions out. */

export interface Box { id: string; x: number; y: number; w: number; h: number }
export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type Axis = 'x' | 'y';
export type Moves = Map<string, { x: number; y: number }>;

/** Line the steps up on the left / centre / right edge, or the top / middle / bottom edge, of the group. */
export function align(boxes: Box[], mode: AlignMode): Moves {
  const moves: Moves = new Map();
  if (boxes.length < 2) return moves;
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.min(...boxes.map((b) => b.y));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  for (const b of boxes) {
    const x = mode === 'left' ? left : mode === 'right' ? right - b.w : mode === 'center' ? (left + right) / 2 - b.w / 2 : b.x;
    const y = mode === 'top' ? top : mode === 'bottom' ? bottom - b.h : mode === 'middle' ? (top + bottom) / 2 - b.h / 2 : b.y;
    if (Math.round(x) !== b.x || Math.round(y) !== b.y) moves.set(b.id, { x: Math.round(x), y: Math.round(y) });
  }
  return moves;
}

/**
 * Space the steps so the gaps between them are equal along an axis. The two outermost steps stay where
 * they are; the others keep their order. Needs three steps or more.
 */
export function distribute(boxes: Box[], axis: Axis): Moves {
  const moves: Moves = new Map();
  if (boxes.length < 3) return moves;
  const pos = (b: Box) => (axis === 'x' ? b.x : b.y);
  const size = (b: Box) => (axis === 'x' ? b.w : b.h);
  const sorted = [...boxes].sort((a, b) => pos(a) - pos(b) || a.id.localeCompare(b.id));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const span = pos(last) + size(last) - pos(first);
  const gap = (span - sorted.reduce((sum, b) => sum + size(b), 0)) / (sorted.length - 1);
  let at = pos(first);
  for (const b of sorted) {
    const p = Math.round(at);
    if (p !== pos(b)) moves.set(b.id, axis === 'x' ? { x: p, y: b.y } : { x: b.x, y: p });
    at += size(b) + gap;
  }
  return moves;
}
