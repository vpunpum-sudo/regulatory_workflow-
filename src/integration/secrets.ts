/**
 * Envelope encryption for connector secrets (FR-INT-10). Each value gets its own random data key
 * (DEK); the DEK is wrapped with the key-encryption key (KEK). Both layers use AES-256-GCM, so a
 * changed byte fails to decrypt instead of giving a wrong value.
 *
 * Dev/Test: the KEK comes from INTEGRATION_KEK (base64, 32 bytes) and never leaves the server
 * process. Production would take it from a KMS or Vault (ARCHITECTURE §6); that is not built here.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface Sealed { kekId: string; wrappedDek: Buffer; ciphertext: Buffer }

function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}

export class Keyring {
  readonly kekId: string;
  private constructor(private readonly kek: Buffer) {
    // Identifies which KEK wrapped a DEK without revealing it.
    this.kekId = `dev-${createHash('sha256').update(kek).digest('hex').slice(0, 12)}`;
  }

  /** The KEK from INTEGRATION_KEK; null when it is not set (secrets are then unavailable). */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): Keyring | null {
    const v = env.INTEGRATION_KEK;
    if (!v) return null;
    return Keyring.fromBase64(v);
  }

  static fromBase64(v: string): Keyring {
    const kek = Buffer.from(v, 'base64');
    if (kek.length !== 32) throw new Error('INTEGRATION_KEK must be 32 bytes, base64-encoded');
    return new Keyring(kek);
  }

  /** `name` is bound into both layers, so a sealed value cannot be moved to another secret. */
  encrypt(name: string, value: string): Sealed {
    const dek = randomBytes(32);
    try {
      return { kekId: this.kekId, wrappedDek: seal(this.kek, dek, `dek:${name}`), ciphertext: seal(dek, Buffer.from(value, 'utf8'), `value:${name}`) };
    } finally {
      dek.fill(0);
    }
  }

  decrypt(name: string, s: Sealed): string {
    if (s.kekId !== this.kekId) throw new Error(`secret "${name}" was sealed with another key (${s.kekId})`);
    const dek = open(this.kek, s.wrappedDek, `dek:${name}`);
    try {
      return open(dek, s.ciphertext, `value:${name}`).toString('utf8');
    } finally {
      dek.fill(0);
    }
  }
}
