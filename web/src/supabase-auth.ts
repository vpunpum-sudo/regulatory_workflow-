import type { User } from 'oidc-client-ts';

/**
 * VITE_AUTH_MODE=supabase: sign in with e-mail and password against the central Supabase Auth (GoTrue
 * REST API; no extra library). Needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (the project's
 * publishable key, which is public by design; never put a service-role or secret key here).
 * The session lives in sessionStorage; the access token goes to our API as a Bearer token, which
 * verifies it and checks the allow list.
 */
const URL_ = String(import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '');
const KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? '');
const STORE = 'workflow.supabase.session';

interface Session { access_token: string; refresh_token: string; expires_at: number }

const load = (): Session | null => {
  try { return JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null'); } catch { return null; }
};
const save = (s: Session | null) => (s ? window.sessionStorage.setItem(STORE, JSON.stringify(s)) : window.sessionStorage.removeItem(STORE));

/** Why a sign-in failed, so the login page can say it in the user's language. */
export type SignInErrorCode = 'invalid' | 'unconfirmed' | 'network' | 'config' | 'other';
export class SignInError extends Error {
  constructor(readonly code: SignInErrorCode, message: string) { super(message); }
}

async function token(grant: 'password' | 'refresh_token', body: Record<string, string>): Promise<Session> {
  if (!URL_ || !KEY) throw new SignInError('config', 'ยังไม่ได้ตั้งค่า VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY');
  let res: Response;
  try {
    res = await fetch(`${URL_}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new SignInError('network', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (grant !== 'password') throw new Error(data.msg ?? 'session หมดอายุ');
    const code = String(data.error_code ?? data.error ?? '');
    if (code === 'email_not_confirmed' || /not confirmed/i.test(String(data.msg ?? ''))) throw new SignInError('unconfirmed', 'ยังไม่ได้ยืนยันอีเมล');
    if (res.status >= 500) throw new SignInError('other', 'เซิร์ฟเวอร์ขัดข้อง');
    throw new SignInError('invalid', 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
  }
  return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: data.expires_at ?? Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600) };
}

export async function signInWithPassword(email: string, password: string): Promise<void> {
  save(await token('password', { email: email.trim(), password }));
}

const asUser = (s: Session) => ({ access_token: s.access_token, profile: {}, expired: false }) as unknown as User;

/** The current session, renewed a minute before it expires; null when signed out. */
export async function supabaseUser(): Promise<User | null> {
  let s = load();
  if (!s) return null;
  if (s.expires_at - 60 < Date.now() / 1000) {
    try { s = await token('refresh_token', { refresh_token: s.refresh_token }); save(s); } catch { save(null); return null; }
  }
  return asUser(s);
}

export async function supabaseSignOut(): Promise<void> {
  const s = load();
  save(null);
  if (s && URL_ && KEY) {
    await fetch(`${URL_}/auth/v1/logout`, { method: 'POST', headers: { apikey: KEY, authorization: `Bearer ${s.access_token}` } }).catch(() => undefined);
  }
  window.location.href = '/';
}
