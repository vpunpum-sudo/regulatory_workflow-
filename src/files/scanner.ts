import { connect } from 'node:net';

/**
 * Virus scan of an uploaded file, before it is stored (Phase 6 hardening).
 * The scanner is a ClamAV daemon (clamd) reached over TCP with the INSTREAM command, so it runs as
 * its own service: ClamAV needs well over 1 GB of memory, more than the API instance has.
 * Off by default; see docs/phase6/10-virus-scan.md for the variables.
 */
export type ScanResult = { status: 'clean' } | { status: 'infected'; signature: string };

export interface VirusScanner {
  readonly engine: string;
  /** Throws ScanUnavailableError when no verdict could be obtained. */
  scan(bytes: Buffer): Promise<ScanResult>;
}

/** The scanner could not give a verdict (down, timed out, refused the file). */
export class ScanUnavailableError extends Error {}

export interface ClamdOptions { host: string; port?: number; timeoutMs?: number }

const CHUNK = 64 * 1024;

export class ClamdScanner implements VirusScanner {
  readonly engine = 'clamd';
  private readonly port: number;
  private readonly timeoutMs: number;
  constructor(private readonly o: ClamdOptions) {
    this.port = o.port ?? 3310;
    this.timeoutMs = o.timeoutMs ?? 15_000;
  }

  scan(bytes: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const reply: Buffer[] = [];
      let done = false;
      const finish = (err: Error | null, result?: ScanResult) => {
        if (done) return;
        done = true;
        sock.destroy();
        if (err) reject(err instanceof ScanUnavailableError ? err : new ScanUnavailableError(`virus scanner: ${err.message}`));
        else resolve(result!);
      };
      const sock = connect({ host: this.o.host, port: this.port });
      sock.setTimeout(this.timeoutMs, () => finish(new Error('timed out')));
      sock.on('error', (e) => finish(e));
      sock.on('data', (d: Buffer) => reply.push(d));
      sock.on('end', () => {
        try { finish(null, parseReply(Buffer.concat(reply).toString('utf8'))); } catch (e) { finish(e as Error); }
      });
      sock.on('connect', () => {
        sock.write('zINSTREAM\0');
        for (let i = 0; i < bytes.length; i += CHUNK) {
          const part = bytes.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          sock.write(len);
          sock.write(part);
        }
        sock.write(Buffer.alloc(4)); // zero length ends the stream
      });
    });
  }
}

/** "stream: OK", "stream: Eicar-Test-Signature FOUND", or an error text ("... ERROR", size limit). */
export function parseReply(text: string): ScanResult {
  const line = text.replace(/\0/g, '').trim();
  if (/^stream:\s*OK$/.test(line)) return { status: 'clean' };
  const found = /^stream:\s*(.+?)\s+FOUND$/.exec(line);
  if (found) return { status: 'infected', signature: found[1]!.slice(0, 120) };
  throw new ScanUnavailableError(`virus scanner: unexpected reply "${line.slice(0, 120)}"`);
}

export interface ScanPolicy {
  scanner: VirusScanner | null;
  /** When the scanner gives no verdict: 'reject' the upload (default, fail-safe) or 'allow' it, recorded as unscanned. */
  onError: 'reject' | 'allow';
}

export const NO_SCAN: ScanPolicy = { scanner: null, onError: 'reject' };

/** VIRUS_SCAN=off|clamd (default off), CLAMD_HOST, CLAMD_PORT, CLAMD_TIMEOUT_MS, VIRUS_SCAN_ON_ERROR=reject|allow. */
export function scanPolicyFromEnv(env = process.env): ScanPolicy {
  const mode = (env.VIRUS_SCAN ?? 'off').toLowerCase();
  if (mode === 'off') return NO_SCAN;
  if (mode !== 'clamd') throw new Error(`VIRUS_SCAN must be off or clamd, not "${mode}"`);
  if (!env.CLAMD_HOST) throw new Error('VIRUS_SCAN=clamd needs CLAMD_HOST');
  const onError = (env.VIRUS_SCAN_ON_ERROR ?? 'reject').toLowerCase();
  if (onError !== 'reject' && onError !== 'allow') throw new Error('VIRUS_SCAN_ON_ERROR must be reject or allow');
  return {
    scanner: new ClamdScanner({ host: env.CLAMD_HOST, port: env.CLAMD_PORT ? Number(env.CLAMD_PORT) : undefined, timeoutMs: env.CLAMD_TIMEOUT_MS ? Number(env.CLAMD_TIMEOUT_MS) : undefined }),
    onError,
  };
}
