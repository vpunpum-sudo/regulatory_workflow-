import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { ForbiddenError, Policy } from '../iam/policy.js';
import { dataTypeOf, type Classification, type DataType, type DictionaryField, type Option } from './checks.js';
import { schemaAt } from '../ui/screen.js';

/**
 * Central Data Dictionary and Reference Data (FR-DM-01, FR-DM-10). Designers and approvers read;
 * a designer changes entries their team owns. Every change is audited. Reference records are never
 * edited in place: a change closes the current version and opens a new one from a date.
 */

const DATA_TYPES: DataType[] = ['string', 'number', 'integer', 'boolean', 'date', 'geojson-point', 'geojson-features', 'array', 'object'];
const CLASSES: Classification[] = ['public', 'internal', 'confidential', 'personal'];
const KEY = /^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);

export interface FieldVersion { version: number; field: DictionaryField; changed: string[]; changedBy: string; changedAt: string }
export interface FieldUsage {
  key: string;
  /** The type the entry would have (the one asked about, else its current type). */
  dataType: DataType;
  screens: Array<{ screen: string; version: number; status: string; path: string; holds: DataType | null; ok: boolean }>;
  mappings: Array<{ workflow: string; version: number; status: string; nodeId: string; target: string; type: DataType | null }>;
}
export interface Dataset { key: string; name: string; recordSchema: Record<string, unknown>; labelField: string; classification: Classification; ownerTeam: string; archived?: boolean }
export interface ReferenceRecord { code: string; data: Record<string, unknown>; validFrom: string; validTo: string | null }

const today = () => new Date().toISOString().slice(0, 10);

export class DataService {
  private readonly policy: Policy;
  constructor(private readonly db: Db) {
    this.policy = new Policy(db);
  }

  // ------------------------------------------------------------ dictionary

  async fields(p: Principal): Promise<DictionaryField[]> {
    await this.policy.enforce(p, 'data.read', { type: 'data_dictionary' });
    return [...(await this.dictionary()).values()];
  }

  /** All entries by key, for validation (no access check: callers are server-side). */
  async dictionary(): Promise<Map<string, DictionaryField>> {
    const { rows } = await this.db.query(
      `SELECT f.key, f.label_th, f.label_en, f.data_type, f.format, f.classification, t.key AS owner_team, f.description
         FROM design.data_dictionary_fields f JOIN iam.teams t ON t.id = f.owner_team_id ORDER BY f.key`);
    return new Map(rows.map((r) => [r.key, {
      key: r.key, labelTh: r.label_th, labelEn: r.label_en, dataType: r.data_type, format: r.format,
      classification: r.classification, ownerTeam: r.owner_team, description: r.description,
    }]));
  }

  /** Creates or updates an entry. Changing the type of an entry in use is the designer's call; the screens that use it fail validation until fixed. */
  async putField(p: Principal, f: DictionaryField): Promise<DictionaryField> {
    if (!KEY.test(f.key)) throw new ValidationError('key: lower-case words joined by "." or "_", e.g. customer.phone');
    if (!f.labelTh?.trim()) throw new ValidationError('labelTh is required');
    if (!DATA_TYPES.includes(f.dataType)) throw new ValidationError(`dataType must be one of ${DATA_TYPES.join(', ')}`);
    if (!CLASSES.includes(f.classification)) throw new ValidationError(`classification must be one of ${CLASSES.join(', ')}`);
    return withTransaction(this.db, async (tx) => {
      const current = await tx.query<{ owner: string }>(
        `SELECT t.key AS owner FROM design.data_dictionary_fields f JOIN iam.teams t ON t.id = f.owner_team_id WHERE f.key = $1 FOR UPDATE OF f`, [f.key]);
      // The current owner decides; a new entry may only be created for one's own team.
      await this.policy.enforce(p, 'data.manage', { type: 'data_dictionary', id: f.key, team: current.rows[0]?.owner ?? f.ownerTeam });
      if (current.rowCount) await this.policy.enforce(p, 'data.manage', { type: 'data_dictionary', id: f.key, team: f.ownerTeam });
      const team = await teamId(tx, f.ownerTeam);
      const before = current.rowCount ? (await this.snapshot(tx, f.key)) : null;
      const saved = await tx.query<{ row_version: number }>(
        `INSERT INTO design.data_dictionary_fields (key, label_th, label_en, data_type, format, classification, owner_team_id, description, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (key) DO UPDATE SET label_th = EXCLUDED.label_th, label_en = EXCLUDED.label_en, data_type = EXCLUDED.data_type,
           format = EXCLUDED.format, classification = EXCLUDED.classification, owner_team_id = EXCLUDED.owner_team_id,
           description = EXCLUDED.description, updated_by = EXCLUDED.updated_by, updated_at = now(),
           row_version = design.data_dictionary_fields.row_version + 1
         RETURNING row_version`,
        [f.key, f.labelTh.trim(), f.labelEn?.trim() || null, f.dataType, f.format || null, f.classification, team, f.description?.trim() || null, p.userId],
      );
      const after = await this.snapshot(tx, f.key);
      const changed = before ? (Object.keys(after) as (keyof DictionaryField)[]).filter((k) => before[k] !== after[k]) : [];
      await tx.query(
        `INSERT INTO design.data_dictionary_field_versions (field_key, version, snapshot, changed, changed_by) VALUES ($1, $2, $3, $4, $5)`,
        [f.key, saved.rows[0]!.row_version, after, changed, p.userId],
      );
      await audit(tx, p, current.rowCount ? 'data.field.update' : 'data.field.create', 'data_dictionary', f.key, { ...f });
      return { ...f, labelEn: f.labelEn?.trim() || null, format: f.format || null, description: f.description?.trim() || null };
    });
  }

  /** Every version of an entry, newest first, with the properties each one changed. */
  async fieldHistory(p: Principal, key: string): Promise<FieldVersion[]> {
    await this.policy.enforce(p, 'data.read', { type: 'data_dictionary', id: key });
    const { rows } = await this.db.query(
      `SELECT v.version, v.snapshot, v.changed, v.changed_at, u.username AS changed_by
         FROM design.data_dictionary_field_versions v JOIN iam.users u ON u.id = v.changed_by
        WHERE v.field_key = $1 ORDER BY v.version DESC`, [key]);
    if (!rows.length) throw new NotFoundError(`dictionary entry ${key} does not exist`);
    return rows.map((r) => ({ version: r.version, field: r.snapshot, changed: r.changed, changedBy: r.changed_by, changedAt: r.changed_at }));
  }

  /**
   * Where an entry is used, and (dry run) which screen fields would stop matching if it had
   * `dataType`. Looks at the open and latest published version of every screen and workflow.
   * Nothing is changed: use it before changing the type of an entry.
   */
  async fieldUsage(p: Principal, key: string, dataType?: string): Promise<FieldUsage> {
    await this.policy.enforce(p, 'data.read', { type: 'data_dictionary', id: key });
    const field = (await this.dictionary()).get(key);
    if (!field) throw new NotFoundError(`dictionary entry ${key} does not exist`);
    if (dataType !== undefined && !DATA_TYPES.includes(dataType as DataType)) throw new ValidationError(`dataType must be one of ${DATA_TYPES.join(', ')}`);
    const type = (dataType as DataType | undefined) ?? field.dataType;
    const { rows } = await this.db.query<{ kind: string; key: string; version: number; status: string; body: any }>(
      `SELECT a.kind, a.key, v.version, v.status, v.body
         FROM design.artifacts a JOIN design.artifact_versions v ON v.artifact_id = a.id
        WHERE v.status IN ('draft', 'in_review', 'published')
          AND v.version = (SELECT max(version) FROM design.artifact_versions m WHERE m.artifact_id = a.id AND m.status IN ('draft', 'in_review', 'published'))
        ORDER BY a.kind, a.key`);
    const out: FieldUsage = { key, dataType: type, screens: [], mappings: [] };
    for (const r of rows) {
      if (r.kind === 'screen') {
        for (const f of r.body?.fields ?? []) {
          if (f.dictionaryKey !== key) continue;
          const node = schemaAt(r.body.dataSchema, f.path);
          const holds = node ? dataTypeOf(node) : null;
          out.screens.push({ screen: r.key, version: r.version, status: r.status, path: f.path, holds,
            ok: holds === type || (type === 'number' && holds === 'integer') });
        }
      } else {
        for (const n of r.body?.nodes ?? []) {
          for (const m of Array.isArray(n.mapping) ? n.mapping : []) {
            if (m?.target === key) out.mappings.push({ workflow: r.key, version: r.version, status: r.status, nodeId: n.id, target: key, type: m.type ?? null });
          }
        }
      }
    }
    return out;
  }

  private async snapshot(tx: Tx, key: string): Promise<DictionaryField> {
    const { rows } = await tx.query(
      `SELECT f.key, f.label_th, f.label_en, f.data_type, f.format, f.classification, t.key AS owner_team, f.description
         FROM design.data_dictionary_fields f JOIN iam.teams t ON t.id = f.owner_team_id WHERE f.key = $1`, [key]);
    const r = rows[0]!;
    return { key: r.key, labelTh: r.label_th, labelEn: r.label_en, dataType: r.data_type, format: r.format,
      classification: r.classification, ownerTeam: r.owner_team, description: r.description };
  }

  // ------------------------------------------------------------ reference data

  async datasets(p: Principal): Promise<Dataset[]> {
    await this.policy.enforce(p, 'data.read', { type: 'reference_dataset' });
    const { rows } = await this.db.query(
      `SELECT d.key, d.name, d.record_schema, d.label_field, d.classification, t.key AS owner_team, d.archived_at IS NOT NULL AS archived
         FROM design.reference_datasets d JOIN iam.teams t ON t.id = d.owner_team_id ORDER BY d.key`);
    return rows.map((r) => ({ key: r.key, name: r.name, recordSchema: r.record_schema, labelField: r.label_field, classification: r.classification, ownerTeam: r.owner_team, archived: r.archived }));
  }

  async datasetKeys(): Promise<Set<string>> {
    return new Set((await this.db.query<{ key: string }>('SELECT key FROM design.reference_datasets')).rows.map((r) => r.key));
  }

  async createDataset(p: Principal, d: Dataset): Promise<Dataset> {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(d.key)) throw new ValidationError('key: lower-case letters, digits and _');
    if (!d.name?.trim()) throw new ValidationError('name is required');
    if (!CLASSES.includes(d.classification)) throw new ValidationError(`classification must be one of ${CLASSES.join(', ')}`);
    const schema = d.recordSchema;
    if (!schema || schema.type !== 'object') throw new ValidationError('recordSchema must be a JSON Schema of type object');
    try { ajv.compile(schema); } catch (err) { throw new ValidationError(`recordSchema is not valid JSON Schema: ${(err as Error).message}`); }
    const labelField = d.labelField || 'name';
    const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
    if (props[labelField]?.type !== 'string') throw new ValidationError(`recordSchema needs a string property "${labelField}" to show in dropdowns`);
    await this.policy.enforce(p, 'data.manage', { type: 'reference_dataset', id: d.key, team: d.ownerTeam });
    return withTransaction(this.db, async (tx) => {
      const team = await teamId(tx, d.ownerTeam);
      const res = await tx.query(
        `INSERT INTO design.reference_datasets (key, name, record_schema, label_field, classification, owner_team_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (key) DO NOTHING`,
        [d.key, d.name.trim(), schema, labelField, d.classification, team, p.userId]);
      if (!res.rowCount) throw new ConflictError(`dataset ${d.key} already exists`);
      await audit(tx, p, 'data.dataset.create', 'reference_dataset', d.key, { name: d.name, classification: d.classification });
      return { ...d, name: d.name.trim(), labelField };
    });
  }

  /** Records valid on `on` (default today), or every version when `all` is set. */
  async records(p: Principal, datasetKey: string, opts: { on?: string; all?: boolean } = {}): Promise<ReferenceRecord[]> {
    await this.policy.enforce(p, 'data.read', { type: 'reference_dataset', id: datasetKey });
    await this.dataset(this.db, datasetKey);
    return this.recordsOn(datasetKey, opts.on ?? today(), opts.all);
  }

  /**
   * Sets a record from a date: the version valid on that day ends there, the new one starts.
   * `data: null` retires the code from that date.
   */
  async putRecord(p: Principal, datasetKey: string, code: string, data: Record<string, unknown> | null, validFrom = today()): Promise<ReferenceRecord | null> {
    if (!DAY.test(validFrom) || Number.isNaN(Date.parse(validFrom))) throw new ValidationError('validFrom must be a date (YYYY-MM-DD)');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(code)) throw new ValidationError('code: letters, digits, "_", "." or "-"');
    return withTransaction(this.db, async (tx) => {
      const ds = await this.dataset(tx, datasetKey, true);
      await this.policy.enforce(p, 'data.manage', { type: 'reference_dataset', id: datasetKey, team: ds.ownerTeam });
      if (ds.archived) throw new ConflictError(`dataset ${datasetKey} is archived: restore it before changing its entries`);
      if (data !== null) {
        const check = ajv.compile(ds.recordSchema);
        if (!check(data)) throw new ValidationError(`record does not match the dataset schema: ${ajv.errorsText(check.errors)}`);
      }
      // Later versions would overlap the new open-ended one: refuse rather than guess.
      const later = await tx.query(`SELECT 1 FROM design.reference_records WHERE dataset_id = $1 AND code = $2 AND valid_from > $3`, [ds.id, code, validFrom]);
      if (later.rowCount) throw new ConflictError(`${code} already has a version starting after ${validFrom}`);
      await tx.query(`DELETE FROM design.reference_records WHERE dataset_id = $1 AND code = $2 AND valid_from = $3`, [ds.id, code, validFrom]);
      await tx.query(
        `UPDATE design.reference_records SET valid_to = $3
          WHERE dataset_id = $1 AND code = $2 AND valid_from < $3 AND (valid_to IS NULL OR valid_to > $3)`,
        [ds.id, code, validFrom]);
      if (data !== null) {
        await tx.query(`INSERT INTO design.reference_records (dataset_id, code, data, valid_from, created_by) VALUES ($1, $2, $3, $4, $5)`,
          [ds.id, code, data, validFrom, p.userId]);
      }
      await audit(tx, p, data === null ? 'data.record.retire' : 'data.record.put', 'reference_dataset', datasetKey, { code, validFrom, data });
      return data === null ? null : { code, data, validFrom, validTo: null };
    });
  }


  /** Screens (any version still in the design store) that bind a dropdown to this dataset. */
  async datasetUsage(p: Principal, datasetKey: string): Promise<Array<{ screen: string; version: number; status: string }>> {
    await this.policy.enforce(p, 'data.read', { type: 'reference_dataset', id: datasetKey });
    await this.dataset(this.db, datasetKey);
    return this.usageOf(this.db, datasetKey);
  }

  private async usageOf(q: Db | Tx, datasetKey: string) {
    const { rows } = await q.query<{ key: string; version: number; status: string }>(
      `SELECT a.key, v.version, v.status
         FROM design.artifacts a JOIN design.artifact_versions v ON v.artifact_id = a.id
        WHERE a.kind = 'screen' AND jsonb_path_exists(v.body, '$.fields[*].config.reference ? (@ == $k)', jsonb_build_object('k', $1::text))
        ORDER BY a.key, v.version`, [datasetKey]);
    return rows.map((r) => ({ screen: r.key, version: r.version, status: r.status }));
  }

  /** Archive (reversible) or restore a dataset: new bindings and new entries stop, existing screens keep working. */
  async setDatasetArchived(p: Principal, datasetKey: string, archived: boolean): Promise<{ key: string; archived: boolean }> {
    return withTransaction(this.db, async (tx) => {
      const ds = await this.dataset(tx, datasetKey, true);
      await this.policy.enforce(p, 'data.manage', { type: 'reference_dataset', id: datasetKey, team: ds.ownerTeam });
      await tx.query(`UPDATE design.reference_datasets SET archived_at = CASE WHEN $2::boolean THEN now() END, archived_by = CASE WHEN $2::boolean THEN $3::uuid END WHERE id = $1`, [ds.id, archived, p.userId]);
      await audit(tx, p, archived ? 'data.dataset.archive' : 'data.dataset.restore', 'reference_dataset', datasetKey, {});
      return { key: datasetKey, archived };
    });
  }

  /**
   * Deletes a dataset and all its entries for good. Refused while any screen version binds a dropdown
   * to it (the published screens would lose their options): archive it instead.
   */
  async deleteDataset(p: Principal, datasetKey: string): Promise<{ key: string; deletedEntries: number }> {
    return withTransaction(this.db, async (tx) => {
      const ds = await this.dataset(tx, datasetKey, true);
      await this.policy.enforce(p, 'data.manage', { type: 'reference_dataset', id: datasetKey, team: ds.ownerTeam });
      const used = await this.usageOf(tx, datasetKey);
      if (used.length) {
        const names = [...new Set(used.map((u) => u.screen))];
        throw new ConflictError(`dataset ${datasetKey} is used by screen ${names.join(', ')}: remove it from the screen, or archive the dataset instead`);
      }
      const gone = await tx.query(`DELETE FROM design.reference_records WHERE dataset_id = $1`, [ds.id]);
      await tx.query(`DELETE FROM design.reference_datasets WHERE id = $1`, [ds.id]);
      await audit(tx, p, 'data.dataset.delete', 'reference_dataset', datasetKey, { deletedEntries: gone.rowCount ?? 0 });
      return { key: datasetKey, deletedEntries: gone.rowCount ?? 0 };
    });
  }

  /** Removes an entry with all its versions (history included). To stop using a code but keep history, retire it instead. */
  async deleteRecord(p: Principal, datasetKey: string, code: string): Promise<{ code: string; deletedVersions: number }> {
    return withTransaction(this.db, async (tx) => {
      const ds = await this.dataset(tx, datasetKey, true);
      await this.policy.enforce(p, 'data.manage', { type: 'reference_dataset', id: datasetKey, team: ds.ownerTeam });
      if (ds.archived) throw new ConflictError(`dataset ${datasetKey} is archived: restore it before changing its entries`);
      const gone = await tx.query(`DELETE FROM design.reference_records WHERE dataset_id = $1 AND code = $2 RETURNING data, valid_from, valid_to`, [ds.id, code]);
      if (!gone.rowCount) throw new NotFoundError(`entry ${code} not found in ${datasetKey}`);
      await audit(tx, p, 'data.record.delete', 'reference_dataset', datasetKey, { code, versions: gone.rows.map((r) => ({ data: r.data, validFrom: r.valid_from, validTo: r.valid_to })) });
      return { code, deletedVersions: gone.rowCount ?? 0 };
    });
  }

  /** Dropdown options of datasets valid on a day (server-side, for task screens). */
  async options(datasetKeys: string[], on = today()): Promise<Map<string, Option[]>> {
    const out = new Map<string, Option[]>();
    if (!datasetKeys.length) return out;
    const { rows } = await this.db.query(
      `SELECT d.key, r.code, r.data->>d.label_field AS label
         FROM design.reference_datasets d JOIN design.reference_records r ON r.dataset_id = d.id
        WHERE d.key = ANY($1) AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2)
        ORDER BY d.key, label, r.code`, [datasetKeys, on]);
    for (const k of datasetKeys) out.set(k, []);
    for (const r of rows) out.get(r.key)!.push({ value: r.code, label: r.label ?? r.code });
    return out;
  }

  // ------------------------------------------------------------ instance data (lineage, history, search)

  /**
   * Field-level data permission (FR-DM-06): a value whose dictionary entry is personal or
   * confidential is shown only to members of the entry's owner team (and platform admins).
   */
  async hiddenFor(p: Principal): Promise<(path: string) => boolean> {
    if (p.roles.has('platform_admin')) return () => false;
    const restricted = [...(await this.dictionary()).values()]
      .filter((f) => (f.classification === 'personal' || f.classification === 'confidential') && !p.teams.has(f.ownerTeam))
      .map((f) => f.key);
    return (path) => restricted.some((k) => path === k || path.startsWith(`${k}.`) || k.startsWith(`${path}.`));
  }

  /** Where each mapped value of an instance comes from, and every change to it. */
  async instanceData(p: Principal, instanceId: string) {
    // Run data stays inside its org unit (AT-31): the unit of the workflow the instance runs.
    const org = await this.db.query<{ org: string }>(
      `SELECT o.key AS org FROM rt.instances i JOIN design.releases r ON r.runtime_definition_id = i.definition_id
         JOIN design.artifacts a ON a.id = r.workflow_artifact_id JOIN iam.org_units o ON o.id = a.org_unit_id
        WHERE i.id = $1 LIMIT 1`, [instanceId]);
    await this.policy.enforce(p, 'data.read', { type: 'instance', id: instanceId, orgUnit: org.rows[0]?.org ?? null });
    const hidden = await this.hiddenFor(p);
    const lineage = await this.db.query(
      `SELECT l.path, l.node_id, l.sources, l.expression, d.key AS workflow, d.version, l.updated_at
         FROM rt.data_lineage l JOIN rt.definitions d ON d.id = l.definition_id
        WHERE l.instance_id = $1 ORDER BY l.path`, [instanceId]);
    const history = await this.db.query(
      `SELECT path, old_value, new_value, node_id, actor, created_at FROM rt.instance_data_history
        WHERE instance_id = $1 ORDER BY id`, [instanceId]);
    const mask = (path: string, v: unknown) => (v !== null && hidden(path) ? '•••' : v);
    return {
      lineage: lineage.rows.map((r) => ({
        path: r.path, nodeId: r.node_id, sources: r.sources, expression: r.expression,
        workflow: r.workflow, version: r.version, updatedAt: r.updated_at,
      })),
      history: history.rows.map((r) => ({
        path: r.path, old: mask(r.path, r.old_value), value: mask(r.path, r.new_value), nodeId: r.node_id, actor: r.actor, at: r.created_at,
      })),
    };
  }

  /**
   * Instances of a workflow whose projected field matches (FR-DM-11): `eq` for text, `from`/`to`
   * for a number or date range. Searching by a field the user may not see is refused.
   */
  async search(p: Principal, q: { workflow: string; path: string; eq?: string; from?: string; to?: string; limit?: number }) {
    await this.policy.enforce(p, 'data.read', { type: 'workflow', id: q.workflow });
    const hidden = await this.hiddenFor(p);
    if (hidden(q.path)) {
      await this.db.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, reason) VALUES ($1, $2, 'data.read', 'data_field', $3, 'deny', $4)`,
        [p.userId, p.subject, q.path, 'restricted field, not in owner team'],
      );
      throw new ForbiddenError(`data.read on data_field ${q.path} denied: restricted field, not in owner team`);
    }
    const range = (v?: string) => (v === undefined ? null : DAY.test(v) ? { date: v } : Number.isFinite(Number(v)) && v.trim() !== '' ? { num: Number(v) } : null);
    const from = range(q.from);
    const to = range(q.to);
    if ((q.from !== undefined && !from) || (q.to !== undefined && !to)) throw new ValidationError('from/to must be numbers or dates (YYYY-MM-DD)');
    const { rows } = await this.db.query(
      `SELECT i.id, i.business_key, i.status, i.created_at,
              (SELECT jsonb_object_agg(f2.path, f2.value_text) FROM rt.instance_fields f2 WHERE f2.instance_id = i.id) AS fields
         FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id
         JOIN rt.instance_fields f ON f.instance_id = i.id AND f.path = $2
        WHERE d.key = $1
          AND ($3::text IS NULL OR f.value_text = $3)
          AND ($4::numeric IS NULL OR f.value_num >= $4) AND ($5::numeric IS NULL OR f.value_num <= $5)
          AND ($6::date IS NULL OR f.value_date >= $6) AND ($7::date IS NULL OR f.value_date <= $7)
        ORDER BY i.created_at DESC LIMIT $8`,
      [q.workflow, q.path, q.eq ?? null, from?.num ?? null, to?.num ?? null, from?.date ?? null, to?.date ?? null, Math.min(q.limit ?? 50, 200)],
    );
    return rows.map((r) => ({
      instanceId: r.id, businessKey: r.business_key, status: r.status, startedAt: r.created_at,
      fields: Object.fromEntries(Object.entries((r.fields ?? {}) as Record<string, string>).map(([k, v]) => [k, hidden(k) ? '•••' : v])),
    }));
  }

  private async recordsOn(datasetKey: string, on: string, all = false): Promise<ReferenceRecord[]> {
    const { rows } = await this.db.query(
      `SELECT r.code, r.data, to_char(r.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(r.valid_to, 'YYYY-MM-DD') AS valid_to
         FROM design.reference_records r JOIN design.reference_datasets d ON d.id = r.dataset_id
        WHERE d.key = $1 AND ($3 OR (r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2)))
        ORDER BY r.code, r.valid_from`, [datasetKey, on, all]);
    return rows.map((r) => ({ code: r.code, data: r.data, validFrom: r.valid_from, validTo: r.valid_to }));
  }

  private async dataset(q: Db | Tx, key: string, lock = false) {
    const { rows } = await q.query(
      `SELECT d.id, d.record_schema, d.archived_at IS NOT NULL AS archived, t.key AS owner_team FROM design.reference_datasets d JOIN iam.teams t ON t.id = d.owner_team_id
        WHERE d.key = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [key]);
    if (!rows[0]) throw new NotFoundError(`reference dataset ${key} not found`);
    return { id: rows[0].id as string, recordSchema: rows[0].record_schema as Record<string, unknown>, ownerTeam: rows[0].owner_team as string, archived: rows[0].archived as boolean };
  }
}

async function teamId(tx: Tx, key: string): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT id FROM iam.teams WHERE key = $1', [key]);
  if (!r.rowCount) throw new ValidationError(`team ${key} does not exist`);
  return r.rows[0]!.id;
}

async function audit(tx: Tx, p: Principal, action: string, type: string, id: string, data: Record<string, unknown>) {
  await tx.query(
    `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, $4, $5, 'info', $6)`,
    [p.userId, p.subject, action, type, id, data],
  );
}
