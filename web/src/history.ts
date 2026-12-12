/**
 * Undo / redo for the workflow designer. Each entry is the whole saved shape of the draft (graph,
 * screens, layout) as JSON, so going back restores exactly what would have been saved at that point.
 */
export class UndoHistory {
  private past: string[] = [];
  private future: string[] = [];
  constructor(private current: string, private readonly limit = 100) {}

  reset(state: string): void { this.current = state; this.past = []; this.future = []; }
  /** A new state after an edit; does nothing when nothing changed. */
  record(state: string): boolean {
    if (state === this.current) return false;
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.current = state;
    this.future = [];
    return true;
  }
  undo(): string | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.current);
    this.current = prev;
    return prev;
  }
  redo(): string | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.current);
    this.current = next;
    return next;
  }
  get state(): string { return this.current; }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }
}
