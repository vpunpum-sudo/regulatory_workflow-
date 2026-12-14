import type { ServerResponse } from 'node:http';
import type { Db } from '../db/pool.js';

/**
 * Realtime (push) for the web app. Postgres triggers (migration 028) send NOTIFY "wf_change" with a
 * topic name only. This hub listens on one dedicated connection and forwards "something changed in
 * <topic>" to every open event stream. No row, id or team ever travels on the stream: the browser
 * refetches through the normal API, where the usual permission and team rules apply. A person only
 * receives the topics they may read at all (access is for administrators).
 *
 * If the database connection drops, the hub reconnects with a growing delay and tells every stream to
 * refetch everything ("resync"), because notifications sent in the gap are lost.
 */
export const TOPICS = ['work', 'reviews', 'design', 'teams', 'access'] as const;
export type Topic = typeof TOPICS[number];

interface Listener { res: ServerResponse; topics: ReadonlySet<Topic>; owner: string }

/** Streams are closed after this long; the browser reconnects with a fresh token, so a revoked person drops off. */
export const STREAM_MAX_MS = 10 * 60_000;
const HEARTBEAT_MS = 20_000;
const COALESCE_MS = 100;
const MAX_STREAMS_PER_USER = 8;

export class RealtimeHub {
  private readonly listeners = new Set<Listener>();
  private pending = new Set<Topic>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private client: import('pg').PoolClient | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private closed = false;
  /** True while the listening connection is up (for /ready-style checks and tests). */
  connected = false;

  constructor(private readonly db: Db, private readonly onError: (e: unknown) => void = () => {}) {}

  async start(): Promise<void> {
    await this.connect().catch((e) => { this.onError(e); this.scheduleReconnect(); });
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const client = await this.db.connect();
    const drop = (e?: unknown) => {
      if (this.client !== client) return;
      this.client = undefined; this.connected = false;
      if (e) this.onError(e);
      client.removeAllListeners();
      client.on('error', () => {});
      try { client.release(true); } catch { /* already released */ }
      this.scheduleReconnect();
    };
    client.on('error', drop);
    client.on('end', () => drop());
    client.on('notification', (m) => {
      if (m.channel !== 'wf_change') return;
      if ((TOPICS as readonly string[]).includes(m.payload ?? '')) this.queue(m.payload as Topic);
    });
    try {
      await client.query('LISTEN wf_change');
    } catch (e) {
      client.removeAllListeners(); client.on('error', () => {});
      client.release(true);
      throw e;
    }
    if (this.closed) { client.release(true); return; }
    this.client = client; this.connected = true;
    // After a gap, anything may have changed.
    if (this.attempts > 0) this.broadcastAll();
    this.attempts = 0;
  }

  private scheduleReconnect() {
    if (this.closed || this.retry) return;
    const delay = Math.min(30_000, 500 * 2 ** this.attempts++);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect().catch((e) => { this.onError(e); this.scheduleReconnect(); });
    }, delay);
  }

  private queue(t: Topic) {
    this.pending.add(t);
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      const topics = this.pending; this.pending = new Set();
      for (const l of this.listeners) {
        const hit = [...topics].filter((x) => l.topics.has(x));
        if (hit.length) this.write(l, `event: change\ndata: ${JSON.stringify({ topics: hit })}\n\n`);
      }
    }, COALESCE_MS);
  }

  private broadcastAll() {
    for (const l of this.listeners) this.write(l, `event: change\ndata: ${JSON.stringify({ topics: [...l.topics], resync: true })}\n\n`);
  }

  private write(l: Listener, chunk: string) {
    try { l.res.write(chunk); } catch { this.listeners.delete(l); }
  }

  /** How many streams a person has open (limit, tests). */
  streamsOf(owner: string): number {
    let n = 0;
    for (const l of this.listeners) if (l.owner === owner) n += 1;
    return n;
  }

  /** Takes over the response as an event stream. Returns false (nothing sent) when the person has too many open. */
  attach(res: ServerResponse, owner: string, topics: ReadonlySet<Topic>, headers: Record<string, string>): boolean {
    if (this.streamsOf(owner) >= MAX_STREAMS_PER_USER) return false;
    res.writeHead(200, {
      ...headers, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform',
      connection: 'keep-alive', 'x-accel-buffering': 'no',
    });
    const l: Listener = { res, topics, owner };
    this.listeners.add(l);
    // Tell the page which topics it gets, and ask it to reconnect after a while.
    res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ topics: [...topics], maxMs: STREAM_MAX_MS })}\n\n`);
    const beat = setInterval(() => this.write(l, ': ping\n\n'), HEARTBEAT_MS);
    const end = setTimeout(() => res.end(), STREAM_MAX_MS);
    const done = () => { clearInterval(beat); clearTimeout(end); this.listeners.delete(l); };
    res.on('close', done);
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry); clearTimeout(this.flushTimer);
    for (const l of this.listeners) l.res.end();
    this.listeners.clear();
    const c = this.client; this.client = undefined; this.connected = false;
    if (c) { c.removeAllListeners(); c.on('error', () => {}); c.release(true); }
  }
}
