import type { ObjectStore } from './s3.js';

/**
 * Attachments in Cloudflare R2, through the Worker's R2 binding (no keys to keep, nothing to sign).
 * Only the part of the binding the platform uses is described here, so the code does not depend on
 * the Workers type package.
 */
export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
}

export class R2Store implements ObjectStore {
  constructor(private readonly bucket: R2BucketLike) {}

  /** The bucket is created in the Cloudflare dashboard or by wrangler, not by the application. */
  async ensureBucket(): Promise<void> {}

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.bucket.put(key, new Uint8Array(body), { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<Buffer> {
    const o = await this.bucket.get(key);
    if (!o) throw new Error(`get ${key}: 404`);
    return Buffer.from(await o.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}
