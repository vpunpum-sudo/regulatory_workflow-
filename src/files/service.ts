import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db/pool.js';
import { ForbiddenError } from '../iam/policy.js';
import { NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import type { ScreenProjection } from '../ui/types.js';
import type { TaskInbox } from '../work/inbox.js';
import type { ObjectStore } from './s3.js';

/**
 * File attachments (Phase 3, component doc.file). Access always goes through a task:
 * - upload: the claimant of an open task, into a doc.file field the screen lets them edit;
 * - read: anyone who may read the task and whose screen shows the field holding the file
 *   (and the uploader, for files not yet submitted);
 * - submit: a doc.file value may only hold files already there or uploaded by this user to this
 *   task and field. File type is checked from the bytes, not the name or the browser's claim.
 */

export interface FileMeta { id: string; name: string; contentType: string; size: number; fieldPath: string; uploadedAt: Date }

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
const toMeta = (r: Row): FileMeta => ({ id: r.id, name: r.name, contentType: r.content_type, size: r.size_bytes, fieldPath: r.field_path, uploadedAt: r.uploaded_at });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fileFields(projection: ScreenProjection) {
  return projection.fields.filter((f) => f.component === 'doc.file');
}
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export class FileService {
  constructor(private readonly db: Db, private readonly store: ObjectStore, private readonly inbox: TaskInbox) {}

  async upload(p: Principal, taskId: string, fieldPath: string, name: string, bytes: Buffer): Promise<FileMeta> {
    const { projection, instanceId } = await this.inbox.openClaimed(p, taskId);
    const field = fileFields(projection).find((f) => f.path === fieldPath);
    if (!field || field.mode !== 'edit') throw new ForbiddenError(`field ${fieldPath} does not take files on this screen`);
    if (!bytes.length) throw new ValidationError('empty file');
    const maxMb = typeof field.config.maxSizeMb === 'number' ? field.config.maxSizeMb : DEFAULT_MAX_MB;
    if (bytes.length > maxMb * 1024 * 1024) throw new ValidationError(`file is larger than ${maxMb} MB`);
    const type = sniff(bytes);
    const accept = Array.isArray(field.config.accept) && field.config.accept.length ? (field.config.accept as string[]) : DEFAULT_ACCEPT;
    if (!type || !accept.includes(type)) throw new ValidationError(`file type not allowed (allowed: ${accept.join(', ')})`);
    const id = randomUUID();
    const key = `${instanceId}/${id}`;
    await this.store.put(key, bytes, type);
    const { rows } = await this.db.query(
      `INSERT INTO files.objects (id, instance_id, task_id, field_path, name, content_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [id, instanceId, taskId, fieldPath, cleanName(name), type, bytes.length, createHash('sha256').update(bytes).digest('hex'), key, p.userId],
    );
    await this.audit(p, 'file.upload', id, { taskId, fieldPath, size: bytes.length, type });
    return toMeta(rows[0]);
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

  private async visibleIds(p: Principal, taskId: string): Promise<Set<string>> {
    const { projection, claimedBy } = await this.inbox.openWithInstance(p, taskId);
    const ids = new Set(fileFields(projection).flatMap((f) => idsOf(f.value)));
    if (claimedBy === p.userId) {
      const editable = fileFields(projection).filter((f) => f.mode === 'edit').map((f) => f.path);
      const { rows } = await this.db.query('SELECT id FROM files.objects WHERE task_id = $1 AND uploaded_by = $2 AND field_path = ANY($3)', [taskId, p.userId, editable]);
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
