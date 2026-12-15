import type { Condition } from '../runtime/types.js';

/** Who may see / change a field on a screen. Anything not listed is hidden (deny by default). */
/** Role key meaning every team: whoever opens the step. The step's own team is what limits who gets to the screen. */
export const ALL_TEAMS = '*';

/** Components that only show text or structure: no data, never submitted. */
export const STATIC_COMPONENTS: ReadonlySet<string> = new Set(['core.heading', 'core.divider', 'core.help', 'core.image', 'core.section']);

export type FieldAccess = 'edit' | 'read' | 'hidden';

export type Device = 'desktop' | 'tablet' | 'mobile';

/** Placement on a 12-column grid. */
export interface Cell {
  /** 1-based start column. Omitted: placed after the previous cell. */
  col?: number;
  span: number;
  /** Start a new row: the cell goes to column 1 even when the previous row still has room. */
  newRow?: boolean;
}

export interface FieldDef {
  /** Dot path into instance data, e.g. "a_submit.customer.name". */
  path: string;
  /** Component key from the component registry, e.g. "core.text". */
  component: string;
  label: { th: string; en?: string };
  /** Data Dictionary entry this field holds (FR-DM-01); its type must match the field's data. */
  dictionaryKey?: string;
  /** Component configuration, validated against the component's configSchema. */
  config?: Record<string, unknown>;
  /** Access per role. Roles not listed get "hidden". */
  access: Record<string, FieldAccess>;
  /** true, or a JSON Logic condition on the data being submitted. */
  required?: boolean | Condition;
  /** Show the field only when this JSON Logic condition holds. */
  visibleWhen?: Condition;
  /** Layout per device. desktop is required; tablet and mobile fall back to it (mobile stacks at full width). */
  layout: { desktop: Cell; tablet?: Cell; mobile?: Cell };
}

export interface ActionDef {
  id: string;
  /** "submit" (default) sends the form; "clear" only empties it in the browser and sends nothing. */
  kind?: 'submit' | 'clear';
  label: { th: string; en?: string };
  roles: string[];
}

/**
 * Screen definition for one workflow node: pure metadata, no code.
 * `dataSchema` is a JSON Schema for the slice of instance data this screen reads and writes.
 */
export interface ScreenDefinition {
  key: string;
  version: number;
  /** Node whose output this screen writes. Editable fields must live under this namespace. */
  nodeId: string;
  dataSchema: Record<string, unknown>;
  fields: FieldDef[];
  actions: ActionDef[];
}

/** What the server sends to the client for one user: only fields that user may see. */
export interface ScreenProjection {
  key: string;
  version: number;
  role: string;
  fields: Array<{
    path: string;
    component: string;
    label: { th: string; en?: string };
    config: Record<string, unknown>;
    mode: 'edit' | 'read';
    required: boolean;
    value: unknown;
    layout: Record<Device, Cell & { col: number }>;
    /**
     * Sent only when every path the condition reads is on this projection, so the browser can show
     * or hide the field as the user types. The server checks visibility again on submit.
     */
    visibleWhen?: Condition;
    /** true when the condition does not hold for the data as stored; the value is then left out. */
    hidden?: boolean;
  }>;
  actions: Array<{ id: string; label: { th: string; en?: string }; kind?: 'submit' | 'clear' }>;
  /** Set when the field values include a draft the viewer saved earlier (not yet submitted). */
  draft?: { savedAt: string };
}

export interface FieldError {
  path: string;
  code: 'forbidden' | 'required' | 'invalid' | 'unknown_field';
  message: string;
}
