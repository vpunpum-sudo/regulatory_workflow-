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
