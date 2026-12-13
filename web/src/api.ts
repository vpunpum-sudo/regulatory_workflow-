import { userManager } from './auth';
import { MUTATED_EVENT } from './live';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly fields?: Array<{ path: string; code: string; message: string }>) {
    super(message);
  }
}

/** How long a JSON call may wait before the page says the API is not answering. */
const TIMEOUT_MS = 30_000;

/** The message to show for a failed call: never empty, so a failure is never silent. */
const failure = (res: Response, data: { message?: string }) =>
  data.message || res.statusText || `API ตอบกลับผิดพลาด (HTTP ${res.status})`;

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const user = await userManager.getUser();
  const res = await fetch(path, {
    method,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      ...(user ? { authorization: `Bearer ${user.access_token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((e: unknown) => {
    const timedOut = e instanceof DOMException && e.name === 'TimeoutError';
    throw new ApiError(0, timedOut ? 'API ไม่ตอบสนอง (เครื่องที่รัน API หรือ Tunnel อาจปิดอยู่)' : 'เชื่อมต่อ API ไม่ได้');
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, failure(res, data), data.fields);
  if (method !== 'GET') window.dispatchEvent(new Event(MUTATED_EVENT));
  return data as T;
}

/** Sends a file's bytes as the request body; answers the stored file's metadata. */
export async function upload<T = any>(path: string, file: File): Promise<T> {
  const user = await userManager.getUser();
  const res = await fetch(path, {
    method: 'POST',
    headers: { ...(user ? { authorization: `Bearer ${user.access_token}` } : {}), 'content-type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, failure(res, data));
  return data as T;
}

/** Downloads a file with the bearer token (files are never public URLs). */
export async function download(path: string): Promise<Blob> {
  const user = await userManager.getUser();
  const res = await fetch(path, { headers: user ? { authorization: `Bearer ${user.access_token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, failure(res, data));
  }
  return res.blob();
}
