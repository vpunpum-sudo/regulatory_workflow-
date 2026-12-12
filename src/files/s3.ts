import { createHash, createHmac } from 'node:crypto';

/**
 * Minimal S3 client (path-style, AWS Signature V4) for the S3-compatible object store
 * (SeaweedFS in Dev/Test, ADR on storage). Only what attachments need: bucket, put, get, delete.
 */
export interface S3Config {
  endpoint: string;
  region?: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
}

export interface ObjectStore {
  ensureBucket(): Promise<void>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export class S3Store implements ObjectStore {
  private readonly region: string;
  constructor(private readonly cfg: S3Config) {
    this.region = cfg.region ?? 'us-east-1';
  }

  static fromEnv(env = process.env): S3Store {
    return new S3Store({
      endpoint: env.S3_ENDPOINT ?? `http://127.0.0.1:${env.S3_PORT ?? 8333}`,
      region: env.S3_REGION,
      // Dev/Test defaults from dev/seaweedfs/s3.json. Real credentials come from the environment only.
      accessKey: env.S3_ACCESS_KEY ?? 'dev-access-key',
      secretKey: env.S3_SECRET_KEY ?? 'dev-secret-key-not-for-production',
      bucket: env.S3_BUCKET ?? 'workflow-files',
    });
  }

  async ensureBucket(): Promise<void> {
    const head = await this.request('HEAD', '');
    if (head.status === 200) return;
    const res = await this.request('PUT', '');
    if (res.status !== 200 && res.status !== 409) throw new Error(`create bucket: ${res.status} ${await res.text()}`);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const res = await this.request('PUT', key, body, { 'content-type': contentType });
    if (res.status !== 200) throw new Error(`put ${key}: ${res.status} ${await res.text()}`);
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.request('GET', key);
    if (res.status !== 200) throw new Error(`get ${key}: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.request('DELETE', key);
    if (res.status !== 204 && res.status !== 200) throw new Error(`delete ${key}: ${res.status}`);
  }

  /** Removes the (empty) bucket; a missing bucket is fine. Used to clean up after a restore drill. */
  async deleteBucket(): Promise<void> {
    const res = await this.request('DELETE', '');
    if (![200, 204, 404].includes(res.status)) throw new Error(`delete bucket: ${res.status}`);
  }

  private async request(method: string, key: string, body?: Buffer, extra: Record<string, string> = {}) {
    const url = new URL(this.cfg.endpoint);
    const prefix = url.pathname.replace(/\/+$/, '');
    const path = `${prefix}/${encode(this.cfg.bucket)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...extra };
    const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
    const canonical = [method, path, '', ...names.map((h) => `${h}:${headers[h]!.trim()}`), '', names.join(';'), payloadHash].join('\n');
    const scope = `${day}/${this.region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${this.cfg.secretKey}`, day), this.region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
    delete headers.host;
    return fetch(`${url.origin}${path}`, { method, headers, body: body ? new Uint8Array(body) : undefined });
  }
}

/** In-memory store for tests that do not need the object store service. */
export class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  async ensureBucket() {}
  async put(key: string, body: Buffer) { this.objects.set(key, Buffer.from(body)); }
  async get(key: string) {
    const b = this.objects.get(key);
    if (!b) throw new Error(`get ${key}: 404`);
    return b;
  }
  async delete(key: string) { this.objects.delete(key); }
}
