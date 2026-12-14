/**
 * Pure checks between screens and shared data (no database): a screen field linked to a Data
 * Dictionary entry must hold that entry's type, and a dropdown that takes its options from a
 * Reference Dataset gets them (and the matching enum) filled in at run time.
 */
import { schemaAt } from '../ui/screen.js';
import type { ScreenDefinition } from '../ui/types.js';

export type DataType = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'geojson-point' | 'geojson-features' | 'array' | 'object';
export type Classification = 'public' | 'internal' | 'confidential' | 'personal';

export interface DictionaryField {
  key: string;
  labelTh: string;
  labelEn: string | null;
  dataType: DataType;
  format: string | null;
  classification: Classification;
  ownerTeam: string;
  description: string | null;
}

export interface Option { value: string; label: string }

/** What a schema node holds, in Data Dictionary terms. */
export function dataTypeOf(node: Record<string, unknown>): DataType | null {
  const xk = node['x-kind'];
  if (xk === 'geojson-point' || xk === 'geojson-features') return xk;
  if (node.type === 'string') return node.format === 'date' ? 'date' : 'string';
  if (['number', 'integer', 'boolean', 'array', 'object'].includes(node.type as string)) return node.type as DataType;
  return null;
}

/** Problems with a screen's dictionary links and reference datasets; empty when all is well. */
export function sharedDataProblems(
  screen: Pick<ScreenDefinition, 'fields' | 'dataSchema'>,
  dictionary: Map<string, DictionaryField>,
  datasets: Set<string>,
): string[] {
  const problems: string[] = [];
  for (const f of screen.fields) {
    if (f.dictionaryKey !== undefined) {
      const d = dictionary.get(f.dictionaryKey);
      const node = schemaAt(screen.dataSchema, f.path);
      if (!d) problems.push(`field "${f.path}": "${f.dictionaryKey}" is not in the Data Dictionary`);
      else if (node) {
        const t = dataTypeOf(node);
        // An integer field may hold a dictionary number, not the other way round.
        const ok = t === d.dataType || (d.dataType === 'number' && t === 'integer');
        if (!ok) problems.push(`field "${f.path}": holds ${t ?? 'untyped'} data, but dictionary "${d.key}" is ${d.dataType}`);
      }
    }
    const ref = f.config?.reference;
    if (typeof ref === 'string' && !datasets.has(ref)) problems.push(`field "${f.path}": reference dataset "${ref}" does not exist`);
  }
  return problems;
}

/**
 * The screen with reference-backed dropdowns filled: each field whose config names a dataset gets
 * that dataset's options valid today, and its schema node gets the matching enum, so the server
 * accepts only a current code. Other fields are untouched.
 */
export function withReferenceOptions(screen: ScreenDefinition, options: Map<string, Option[]>): ScreenDefinition {
  const refs = screen.fields.filter((f) => typeof f.config?.reference === 'string');
  if (!refs.length) return screen;
  const dataSchema = structuredClone(screen.dataSchema);
  const fields = screen.fields.map((f) => {
    const key = f.config?.reference;
    if (typeof key !== 'string') return f;
    const opts = options.get(key) ?? [];
    const node = schemaAt(dataSchema, f.path);
    if (node) {
      // A multi-select holds an array: the codes are the allowed items.
      const target = node.type === 'array' ? ((node.items ??= { type: 'string' }) as Record<string, unknown>) : node;
      if (opts.length) target.enum = opts.map((o) => o.value);
      else target.not = {}; // no current record: nothing can be chosen
    }
    return { ...f, config: { ...f.config, options: opts } };
  });
  return { ...screen, fields, dataSchema };
}
