/**
 * Inbound webhooks (FR-INT-02, ARCHITECTURE §6): `POST /api/hooks/<connector>/<event>`, without a
 * user sign-in but signed by the sending system.
 *
 * - Signature: header `x-signature: sha256=<hex>` = HMAC-SHA256(secret, `<timestamp>.<raw body>`),
 *   with `x-timestamp` (Unix seconds) inside the connector's tolerance (default 300 s).
 * - Replay protection: `x-delivery-id` is unique per connector; a repeated delivery gets the
 *   stored result again and changes nothing.
 * - Then the event becomes a command: deliver it to waiting instances, or start an instance.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { run } from '../data/expression.js';
import { buildInput } from '../data/mapping.js';
import type { Db } from '../db/pool.js';
import { NotFoundError, ValidationError } from '../engine/errors.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import type { ConnectorConfig } from './config.js';
import type { IntegrationGateway } from './gateway.js';

export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignatureError';
  }
}

export function sign(secret: string, timestamp: string, raw: Buffer | string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`;
}

export class InboundWebhooks {
  constructor(
    private readonly db: Db,
    private readonly backend: ExecutionBackend,
    private readonly gateway: IntegrationGateway,
    private readonly now: () => number = Date.now,
  ) {}

  async receive(connector: string, event: string, headers: Record<string, string | string[] | undefined>, raw: Buffer) {
    const row = (await this.db.query<{ config: ConnectorConfig }>('SELECT config FROM integ.connectors WHERE key = $1', [connector])).rows[0];
    const inbound = row?.config.inbound;
    const ev = inbound?.events[event];
    if (!inbound || !ev) throw new NotFoundError(`no inbound event ${connector}/${event}`);

    const h = (k: string) => (Array.isArray(headers[k]) ? headers[k]![0] : headers[k]) as string | undefined;
    const ts = h('x-timestamp');
    const sig = h('x-signature');
    const id = h('x-delivery-id');
    if (!ts || !sig || !id) throw new SignatureError('x-timestamp, x-signature and x-delivery-id are required');
    if (!/^\d{1,12}$/.test(ts) || Math.abs(this.now() / 1000 - Number(ts)) > (inbound.toleranceSec ?? 300)) throw new SignatureError('timestamp is outside the allowed window');
    if (id.length > 200) throw new SignatureError('x-delivery-id is too long');
    const want = Buffer.from(sign(await this.gateway.secret(inbound.secret), ts, raw));
    const got = Buffer.from(sig);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new SignatureError('signature does not match');

    const claimed = await this.db.query<{ id: string }>(
      `INSERT INTO integ.webhook_deliveries (connector_key, event, delivery_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [connector, event, id]);
    if (!claimed.rowCount) {
      const prev = (await this.db.query('SELECT result, error FROM integ.webhook_deliveries WHERE connector_key = $1 AND delivery_id = $2', [connector, id])).rows[0];
      return { duplicate: true, ...(prev?.result ?? {}), ...(prev?.error ? { error: prev.error } : {}) };
    }

    let result: Record<string, unknown>;
    try {
      let body: unknown;
      try { body = JSON.parse(raw.toString('utf8')); } catch { throw new ValidationError('body must be JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('body must be a JSON object');
      const actor = `webhook:${connector}`;
      if (ev.action === 'deliver') {
        const key = run(ev.correlate, { body });
        if (key === null || typeof key === 'object') throw new ValidationError('correlation key is missing from the body');
        const instances = await this.backend.deliverEvent(`${connector}.${event}`, String(key), body as Record<string, unknown>, actor);
        result = { action: 'deliver', key: String(key), instances };
      } else {
        const rel = await this.db.query<{ runtime_definition_id: string }>(
          `SELECT r.runtime_definition_id FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
            WHERE a.kind = 'workflow' AND a.archived_at IS NULL AND a.key = $1 ORDER BY r.release_no DESC LIMIT 1`, [ev.workflow]);
        if (!rel.rowCount) throw new NotFoundError(`workflow "${ev.workflow}" has no release, or it is archived`);
        const input = ev.input ? buildInput(ev.input, { body }) : (body as Record<string, unknown>);
        const bk = ev.businessKey === undefined ? null : run(ev.businessKey, { body });
        const inst = await this.backend.start(rel.rows[0]!.runtime_definition_id, input, actor, {
          idempotencyKey: `webhook:${connector}:${id}`,
          ...(bk !== null && typeof bk !== 'object' ? { businessKey: String(bk) } : {}),
        });
        result = { action: 'start', instanceId: inst.id, status: inst.status };
      }
    } catch (err) {
      await this.db.query('UPDATE integ.webhook_deliveries SET error = $2 WHERE id = $1', [claimed.rows[0]!.id, (err as Error).message]);
      throw err;
    }
    await this.db.query('UPDATE integ.webhook_deliveries SET result = $2 WHERE id = $1', [claimed.rows[0]!.id, JSON.stringify(result)]);
    return result;
  }
}
