import { useId, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import type { Locale } from '../../../src/ui/renderer';
import { SignInError, signInWithPassword } from '../supabase-auth';
import { ThemeToggle } from '../ThemeToggle';

const TEXT = {
  th: {
    tagline: 'ออกแบบ ส่งต่อ และติดตามงานตามขั้นตอนขององค์กร ในที่เดียว',
    welcome: 'ยินดีต้อนรับกลับมา', sub: 'เข้าสู่ระบบเพื่อดูภาพรวมงานของคุณ',
    email: 'อีเมล', password: 'รหัสผ่าน', show: 'แสดงรหัสผ่าน', hide: 'ซ่อนรหัสผ่าน',
    signIn: 'เข้าสู่ระบบ', signingIn: 'กำลังเข้าสู่ระบบ…', sso: 'เข้าสู่ระบบด้วยบัญชีองค์กร',
    env: 'สภาพแวดล้อม Dev/Test · ข้อมูลสังเคราะห์เท่านั้น', language: 'ภาษา',
    capsLock: 'Caps Lock เปิดอยู่',
    invalid: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบแล้วลองอีกครั้ง',
    unconfirmed: 'ยังไม่ได้ยืนยันอีเมล กรุณากดลิงก์ยืนยันในอีเมลที่ส่งถึงคุณ แล้วเข้าสู่ระบบอีกครั้ง',
    network: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง',
    config: 'ระบบยังตั้งค่าการเข้าสู่ระบบไม่ครบ กรุณาแจ้งผู้ดูแลระบบ',
    other: 'เข้าสู่ระบบไม่สำเร็จ กรุณาลองอีกครั้งในอีกสักครู่',
    deniedTitle: 'บัญชีนี้ยังไม่มีสิทธิ์ใช้ระบบ',
    denied: 'กรุณาแจ้งผู้ดูแลระบบให้เพิ่มอีเมลของคุณ แล้วเข้าสู่ระบบใหม่',
    signOut: 'ออกจากระบบ',
  },
  en: {
    tagline: 'Design, route and track your organisation’s workflows in one place',
    welcome: 'Welcome back', sub: 'Sign in to see your work overview',
    email: 'Email', password: 'Password', show: 'Show password', hide: 'Hide password',
    signIn: 'Sign in', signingIn: 'Signing in…', sso: 'Sign in with your organisation account',
    env: 'Dev/Test environment · synthetic data only', language: 'Language',
    capsLock: 'Caps Lock is on',
    invalid: 'The email or password is not correct. Please check and try again.',
    unconfirmed: 'Your email is not confirmed yet. Open the confirmation link we emailed you, then sign in again.',
    network: 'Cannot reach the server. Check your connection and try again.',
    config: 'Sign-in is not fully set up. Please tell an administrator.',
    other: 'Could not sign in. Please try again in a moment.',
    deniedTitle: 'This account is not allowed to use the system',
    denied: 'Ask an administrator to add your email, then sign in again.',
    signOut: 'Sign out',
  },
} as const;

interface Props {
  locale: Locale;
  onLocale: (l: Locale) => void;
  /** 'password' = e-mail and password form; 'sso' = one button that redirects to the identity provider. */
  mode: 'password' | 'sso' | 'denied';
  onSignedIn?: () => void;
  onSso?: () => void;
  onSignOut?: () => void;
  error?: string | null;
}

export function Login({ locale, onLocale, mode, onSignedIn, onSso, onSignOut, error: outerError }: Props) {
  const t = TEXT[locale];
  const uid = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caps, setCaps] = useState(false);
  const pwRef = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    signInWithPassword(email, password)
      .then(() => onSignedIn?.())
      .catch((err) => {
        const code = err instanceof SignInError ? err.code : 'other';
        setError(t[code]);
        setBusy(false);
        if (code === 'invalid') { setPassword(''); pwRef.current?.focus(); }
      });
  };

  return (
    <div className="login-page">
      <aside className="login-hero" aria-hidden="true">
        <div className="login-hero-inner">
          <span className="brand-mark"><svg viewBox="0 0 24 24"><path d="M5 6h6v5H5zM13 13h6v5h-6zM8 11v4h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg></span>
          <p className="login-hero-name">Workflow<small>Platform</small></p>
          <p className="login-hero-tag">{t.tagline}</p>
        </div>
      </aside>
      <main className="login-panel">
        <div className="login-tools">
          <span className="segmented" role="group" aria-label={t.language}>
            <button type="button" className={locale === 'th' ? 'active' : ''} aria-pressed={locale === 'th'} onClick={() => onLocale('th')}>ไทย</button>
            <button type="button" className={locale === 'en' ? 'active' : ''} aria-pressed={locale === 'en'} onClick={() => onLocale('en')}>EN</button>
          </span>
          <ThemeToggle />
        </div>
        <div className="login-box">
          <span className="brand-mark login-mobile-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 6h6v5H5zM13 13h6v5h-6zM8 11v4h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg></span>
          {mode === 'denied' ? (
            <>
              <h1>{t.deniedTitle}</h1>
              <p className="muted" role="alert">{t.denied}</p>
              <button className="primary" type="button" onClick={onSignOut}>{t.signOut}</button>
            </>
          ) : (
            <>
              <h1>{t.welcome}</h1>
              <p className="muted">{t.sub}</p>
              {mode === 'password' ? (
                <form className="login-form" onSubmit={submit} noValidate={false}>
                  <label htmlFor={`${uid}-email`}>{t.email}</label>
                  <input id={`${uid}-email`} name="email" type="email" required autoFocus autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false}
                    value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" aria-invalid={!!error} />
                  <label htmlFor={`${uid}-pw`}>{t.password}</label>
                  <div className="pw-field">
                    <input id={`${uid}-pw`} ref={pwRef} name="password" type={reveal ? 'text' : 'password'} required autoComplete="current-password"
                      value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error}
                      onKeyUp={(e) => setCaps(e.getModifierState('CapsLock'))} onBlur={() => setCaps(false)} />
                    <button type="button" className="pw-toggle" aria-label={reveal ? t.hide : t.show} aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
                      {reveal ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </button>
                  </div>
                  {caps && <p className="login-hint">{t.capsLock}</p>}
                  <div aria-live="assertive">{error && <p className="error login-error" role="alert">{error}</p>}</div>
                  <button className="primary login-submit" type="submit" disabled={busy}>
                    {busy ? <><Loader2 className="spin" aria-hidden="true" /> {t.signingIn}</> : t.signIn}
                  </button>
                </form>
              ) : (
                <div className="login-form">
                  <div aria-live="assertive">{(outerError ?? null) && <p className="error login-error" role="alert">{outerError}</p>}</div>
                  <button className="primary login-submit" type="button" onClick={onSso}><ShieldCheck aria-hidden="true" /> {t.sso}</button>
                </div>
              )}
            </>
          )}
          <p className="login-env">{t.env}</p>
        </div>
      </main>
    </div>
  );
}
