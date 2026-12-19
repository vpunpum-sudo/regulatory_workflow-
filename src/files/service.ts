import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db/pool.js';
import { ForbiddenError } from '../iam/policy.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import { validateLayer, type Layer } from './annotations.js';
import type { Principal } from '../iam/directory.js';
import type { ScreenProjection } from '../ui/types.js';
import type { TaskInbox } from '../work/inbox.js';
import type { ObjectStore } from './s3.js';
import { NO_SCAN, ScanUnavailableError, type ScanPolicy } from './scanner.js';

/**
 * File attachments (Phase 3, component doc.file). Access always goes through a task:
 * - upload: the claimant of an open task, into a doc.file field the screen lets them edit;
 * - read: anyone who may read the task and whose screen shows the field holding the file
 *   (and the uploader, for files not yet submitted);
 * - submit: a doc.file value may only hold files already there or uploaded by this user to this
 *   task and field. File type is checked from the bytes, not the name or the browser's claim.
 */

export interface FileMeta { id: string; name: string; contentType: string; size: number; fieldPath: string; uploadedAt: Date; version: number; replacesId: string | null }

export interface FileContent { meta: FileMeta; bytes: Buffer }

const DEFAULT_ACCEPT = ['application/pdf', 'image/png', 'image/jpeg'];
const DEFAULT_MAX_MB = 10;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Content type from the first bytes; only the types the platform can show. */
export function sniff(b: Buffer): string | null {
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (base || 'file').slice(0, 200);
}

type Row = Record<string, any>;
const toMeta = (r: Row): FileMeta => ({
  id: r.id, name: r.name, contentType: r.content_type, size: r.size_bytes, fieldPath: r.field_path, uploadedAt: r.uploaded_at,
  version: r.version_no ?? 1, replacesId: r.replaces_id ?? null,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fileFields(projection: ScreenProjection) {
  return projection.fields.filter((f) => f.component === 'doc.file');
}
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The virus scanner gave no verdict and unscanned uploads are not allowed: the API answers 503. */
export class ScanUnavailable extends Error {}

export class FileService {
  constructor(private readonly db: Db, private readonly store: ObjectStore, private readonly inbox: TaskInbox, private readonly scan: ScanPolicy = NO_SCAN) {}

  /**
   * `replaces`: upload a new version of a file in this field (config.versions). The earlier file is
   * kept and linked; the field value then holds the new id in its place.
   */
  async upload(p: Principal, taskId: string, fieldPath: string, name: string, bytes: Buffer, replaces?: string): Promise<FileMeta> {
    const { projection, instanceId } = await this.inbox.openClaimed(p, taskId);
    const field = fileFields(projection).find((f) => f.path === fieldPath);
    if (!field || field.mode !== 'edit') throw new ForbiddenError(`field ${fieldPath} does not take files on this screen`);
    let previous: { id: string; version: number } | null = null;
    if (replaces) {
      if (field.config.versions !== true) throw new ValidationError(`field ${fieldPath} does not keep file versions`);
      if (!UUID.test(replaces)) throw new NotFoundError('file not found');
      // Only the current file: one in the field now, or one this user just uploaded to it here.
      const { rows } = await this.db.query(
        `SELECT id, version_no FROM files.objects WHERE id = $1 AND instance_id = $2 AND field_path = $3
            AND (id = ANY($4) OR (task_id = $5 AND uploaded_by = $6))
            AND NOT EXISTS (SELECT 1 FROM files.objects n WHERE n.replaces_id = files.objects.id AND n.attached_at IS NOT NULL)`,
        [replaces, instanceId, fieldPath, idsOf(field.value), taskId, p.userId]);
      if (!rows[0]) throw new ValidationError('a new version must replace a current file of this field');
      previous = { id: rows[0].id, version: rows[0].version_no };
    }
    if (!bytes.length) throw new ValidationError('empty file');
    const maxMb = typeof field.config.maxSizeMb === 'number' ? field.config.maxSizeMb : DEFAULT_MAX_MB;
    if (bytes.length > maxMb * 1024 * 1024) throw new ValidationError(`file is larger than ${maxMb} MB`);
    const type = sniff(bytes);
    const accept = Array.isArray(field.config.accept) && field.config.accept.length ? (field.config.accept as string[]) : DEFAULT_ACCEPT;
    if (!type || !accept.includes(type)) throw new ValidationError(`file type not allowed (allowed: ${accept.join(', ')})`);
    const id = randomUUID();
    const scan = await this.virusScan(p, taskId, fieldPath, name, bytes);
    const key = `${instanceId}/${id}`;
    await this.store.put(key, bytes, type);
    const { rows } = await this.db.query(
      `INSERT INTO files.objects (id, instance_id, task_id, field_path, name, content_type, size_bytes, sha256, storage_key, uploaded_by, replaces_id, version_no, scan_status, scanned_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [id, instanceId, taskId, fieldPath, cleanName(name), type, bytes.length, createHash('sha256').update(bytes).digest('hex'), key, p.userId,
        previous?.id ?? null, previous ? previous.version + 1 : 1, scan.status, scan.status === 'clean' ? new Date() : null],
    );
    await this.audit(p, 'file.upload', id, { taskId, fieldPath, size: bytes.length, type, scan: scan.status, ...(scan.engine ? { scanEngine: scan.engine } : {}), ...(previous ? { replaces: previous.id, version: previous.version + 1 } : {}) });
    return toMeta(rows[0]);
  }

  /**
   * Scans before anything is stored. Infected: rejected (nothing stored) and audited. No verdict: rejected
   * unless the operator allowed unscanned uploads; either way it is audited. Scanner off: not audited.
   */
  private async virusScan(p: Principal, taskId: string, fieldPath: string, name: string, bytes: Buffer): Promise<{ status: 'clean' | 'unscanned'; engine?: string }> {
    const scanner = this.scan.scanner;
    if (!scanner) return { status: 'unscanned' };
    const info = { taskId, fieldPath, name: cleanName(name), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), scanEngine: scanner.engine };
    try {
      const r = await scanner.scan(bytes);
      if (r.status === 'infected') {
        await this.audit(p, 'file.scan_blocked', 'none', { ...info, signature: r.signature });
        throw new ValidationError('the file was blocked: a virus scan found malware in it');
      }
      return { status: 'clean', engine: scanner.engine };
    } catch (err) {
      if (!(err instanceof ScanUnavailableError)) throw err;
      const allow = this.scan.onError === 'allow';
      console.error(JSON.stringify({ level: 'error', msg: err.message, allowed: allow }));
      await this.audit(p, 'file.scan_error', 'none', { ...info, error: err.message, allowed: allow });
      if (!allow) throw new ScanUnavailable('the file could not be checked for viruses right now; try again later');
      return { status: 'unscanned', engine: scanner.engine };
    }
  }

  /** Files the user may see on this task: those in visible doc.file fields, plus own pending uploads. */
  async list(p: Principal, taskId: string): Promise<FileMeta[]> {
    const ids = await this.visibleIds(p, taskId);
    if (!ids.size) return [];
    const { rows } = await this.db.query('SELECT * FROM files.objects WHERE id = ANY($1) ORDER BY uploaded_at', [[...ids]]);
    return rows.map(toMeta);
  }

  async read(p: Principal, taskId: string, fileId: string): Promise<FileContent> {
    if (!UUID.test(fileId)) throw new NotFoundError('file not found');
    const ids = await this.visibleIds(p, taskId);
    if (!ids.has(fileId)) throw new NotFoundError('file not found');
    const { rows } = await this.db.query('SELECT * FROM files.objects WHERE id = $1', [fileId]);
    if (!rows[0]) throw new NotFoundError('file not found');
    await this.audit(p, 'file.read', fileId, { taskId });
    return { meta: toMeta(rows[0]), bytes: await this.store.get(rows[0].storage_key) };
  }

  /** Rejects a submission whose doc.file values hold files this user may not attach there. */
  async checkSubmission(p: Principal, taskId: string, data: Record<string, unknown>): Promise<string[]> {
    const { projection, instanceId } = await this.inbox.openClaimed(p, taskId);
    const attached: string[] = [];
    for (const f of fileFields(projection).filter((x) => x.mode === 'edit')) {
      const value = f.path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Row)[k] : undefined), data);
      if (value === undefined) continue;
      const ids = idsOf(value);
      if (!Array.isArray(value) || ids.length !== value.length) throw new ValidationError(`${f.path} must be a list of file ids`);
      const already = new Set(idsOf(f.value));
      const fresh = ids.filter((id) => !already.has(id));
      if (fresh.some((id) => !UUID.test(id))) throw new ForbiddenError(`${f.path}: unknown file`);
      if (fresh.length) {
        const { rows } = await this.db.query(
          `SELECT id FROM files.objects WHERE id = ANY($1) AND task_id = $2 AND field_path = $3 AND uploaded_by = $4 AND instance_id = $5`,
          [fresh, taskId, f.path, p.userId, instanceId],
        );
        if (rows.length !== new Set(fresh).size) throw new ForbiddenError(`${f.path}: a file was not uploaded to this task by you`);
      }
      attached.push(...fresh);
    }
    return attached;
  }

  async markAttached(ids: string[]): Promise<void> {
    if (ids.length) await this.db.query('UPDATE files.objects SET attached_at = now() WHERE id = ANY($1) AND attached_at IS NULL', [ids]);
  }

  /**
   * Annotation layers of a file (AT-35): every layer's latest version, for anyone who may read the
   * file here. `editable` marks the layer of this task when the user holds the task.
   */
  async annotations(p: Principal, taskId: string, fileId: string) {
    if (!UUID.test(fileId) || !(await this.visibleIds(p, taskId)).has(fileId)) throw new NotFoundError('file not found');
    const { claimedBy } = await this.inbox.openWithInstance(p, taskId);
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (a.task_id) a.task_id, a.version, a.layer, a.created_at, u.username, t.node_id
         FROM files.annotations a JOIN iam.users u ON u.id = a.author JOIN rt.tasks t ON t.id = a.task_id
        WHERE a.file_id = $1 ORDER BY a.task_id, a.version DESC`, [fileId]);
    const layers = rows.map((r) => ({
      taskId: r.task_id as string, nodeId: r.node_id as string, version: r.version as number, author: r.username as string,
      createdAt: r.created_at as Date, layer: r.layer as Layer, editable: r.task_id === taskId && claimedBy === p.userId,
    }));
    return { layers, canAnnotate: claimedBy === p.userId };
  }

  /** Save this task's layer as a new version. The file's bytes are not touched. */
  async saveAnnotations(p: Principal, taskId: string, fileId: string, raw: unknown, baseVersion: number) {
    if (!UUID.test(fileId)) throw new NotFoundError('file not found');
    const { claimedBy } = await this.inbox.openWithInstance(p, taskId);
    if (claimedBy !== p.userId) throw new ForbiddenError('claim the task to annotate its files');
    if (!(await this.visibleIds(p, taskId)).has(fileId)) throw new NotFoundError('file not found');
    const layer = validateLayer(raw);
    const latest = (await this.db.query('SELECT max(version)::int AS v FROM files.annotations WHERE file_id = $1 AND task_id = $2', [fileId, taskId])).rows[0].v ?? 0;
    if (baseVersion !== latest) throw new ConflictError(`annotations were saved elsewhere (version ${latest})`);
    try {
      await this.db.query('INSERT INTO files.annotations (file_id, task_id, version, layer, author) VALUES ($1, $2, $3, $4, $5)',
        [fileId, taskId, latest + 1, layer, p.userId]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictError('annotations were saved elsewhere');
      throw err;
    }
    await this.audit(p, 'file.annotate', fileId, { taskId, version: latest + 1, shapes: layer.pages.reduce((n, pg) => n + pg.shapes.length, 0) });
    return { version: latest + 1 };
  }

  private async visibleIds(p: Principal, taskId: string): Promise<Set<string>> {
    const { projection, claimedBy } = await this.inbox.openWithInstance(p, taskId);
    const ids = new Set(fileFields(projection).flatMap((f) => idsOf(f.value)));
    if (claimedBy === p.userId) {
      const editable = fileFields(projection).filter((f) => f.mode === 'edit').map((f) => f.path);
      const { rows } = await this.db.query('SELECT id FROM files.objects WHERE task_id = $1 AND uploaded_by = $2 AND field_path = ANY($3)', [taskId, p.userId, editable]);
      for (const r of rows) ids.add(r.id);
    }
    // Earlier versions of a file the user sees, in fields that keep versions.
    const versioned = fileFields(projection).filter((f) => f.config.versions === true).map((f) => f.path);
    if (versioned.length && ids.size) {
      const { rows } = await this.db.query(
        `WITH RECURSIVE chain AS (
           SELECT id, replaces_id FROM files.objects WHERE id = ANY($1) AND field_path = ANY($2)
           UNION SELECT o.id, o.replaces_id FROM files.objects o JOIN chain c ON o.id = c.replaces_id
         ) SELECT id FROM chain`, [[...ids], versioned]);
      for (const r of rows) ids.add(r.id);
    }
    return ids;
  }

  private async audit(p: Principal, action: string, fileId: string, data: Record<string, unknown>) {
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'file', $4, 'info', $5)`,
      [p.userId, p.subject, action, fileId, data],
    );
  }
}
