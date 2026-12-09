import { userManager } from './auth';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly fields?: Array<{ path: string; code: string; message: string }>) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const user = await userManager.getUser();
  const res = await fetch(path, {
    method,
    headers: {
      ...(user ? { authorization: `Bearer ${user.access_token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message ?? res.statusText, data.fields);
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
  if (!res.ok) throw new ApiError(res.status, data.message ?? res.statusText);
  return data as T;
}

/** Downloads a file with the bearer token (files are never public URLs). */
export async function download(path: string): Promise<Blob> {
  const user = await userManager.getUser();
  const res = await fetch(path, { headers: user ? { authorization: `Bearer ${user.access_token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? res.statusText);
  }
  return res.blob();
}
