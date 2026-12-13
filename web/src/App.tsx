import { useEffect, useState } from 'react';
import type { User } from 'oidc-client-ts';
import { api, ApiError } from './api';
import { currentUser, LANDING, supabaseMode, userManager } from './auth';
import { signInWithPassword } from './supabase-auth';
import { AccessAdmin } from './pages/AccessAdmin';
import { Builder } from './pages/Builder';
import { Integrations } from './pages/Integrations';
import { Inbox } from './pages/Inbox';
import { Overview } from './pages/Overview';
import { Reviews } from './pages/Reviews';
import { Migrations } from './pages/Migrations';
import { Operations } from './pages/Operations';
import { AuditLog } from './pages/AuditLog';
import { SharedData } from './pages/SharedData';
import { useLocale } from './locale';
import { NAV_ICONS, Shell, useNavCounts, type NavItem } from './Shell';

const LABELS = {
  overview: 'ภาพรวม', inbox: 'งานของฉัน', builder: 'ออกแบบ Workflow', data: 'ข้อมูลกลาง', integrations: 'การเชื่อมต่อ', reviews: 'รออนุมัติ',
  access: 'สิทธิ์ผู้ใช้', audit: 'Audit Log', ops: 'ติดตามงาน', migrations: 'ย้ายงาน',
} as const;
const LABELS_EN: Record<keyof typeof LABELS, string> = {
  overview: 'Overview', inbox: 'My tasks', builder: 'Workflow designer', data: 'Shared data', integrations: 'Integrations', reviews: 'Approvals',
  access: 'User access', audit: 'Audit log', ops: 'Monitoring', migrations: 'Migrations',
};

interface Me { username: string; roles: string[]; teams: string[] }

function useHash(): string {
  // A bare URL opens the overview; the address bar says so too, so reload and back button agree.
  if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') window.history.replaceState({}, '', `/${LANDING}`);
  const [hash, setHash] = useState(window.location.hash || LANDING);
  useEffect(() => {
    const on = () => setHash(window.location.hash || LANDING);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [cred, setCred] = useState({ email: '', password: '' });
  const hash = useHash();
  const [locale, setLocale] = useLocale();
  const page = hash.split('/')[1] || 'overview';
  const counts = useNavCounts(page, { enabled: !!me, reviews: !!me && (me.roles.includes('change_approver') || me.roles.includes('platform_admin')) });

  useEffect(() => {
    currentUser().then(setUser).catch((e) => setError(String(e)));
  }, []);
  const [meFailed, setMeFailed] = useState<string | null>(null);
  const loadMe = () => {
    setMeFailed(null);
    api<Me>('GET', '/api/me').then(setMe).catch((e) => {
      if (e instanceof ApiError && e.status === 403) setDenied(true);
      else setMeFailed(e.message || (locale === 'en' ? 'Cannot reach the API' : 'เชื่อมต่อ API ไม่ได้'));
    });
  };
  useEffect(() => { if (user) loadMe(); }, [user]);

  if (user === undefined) return <p className="pad">{locale === 'en' ? 'Loading…' : 'กำลังโหลด…'}</p>;
  if (user && denied) {
    return (
      <main className="login">
        <h1>Workflow Platform</h1>
        <p className="error" role="alert">{locale === 'en' ? 'This account is not allowed to use the system. Ask an administrator to add your email.' : 'บัญชีนี้ยังไม่ได้รับอนุญาตให้ใช้ระบบ กรุณาแจ้งผู้ดูแลระบบให้เพิ่มอีเมลของคุณ'}</p>
        <button onClick={() => userManager.signoutRedirect()}>{locale === 'en' ? 'Sign out' : 'ออกจากระบบ'}</button>
      </main>
    );
  }
  if (!user && supabaseMode) {
    return (
      <main className="login">
        <h1>Workflow Platform</h1>
        <form className="card" onSubmit={(e) => {
          e.preventDefault();
          signInWithPassword(cred.email, cred.password).then(() => window.location.reload()).catch((err) => setError(err.message));
        }}>
          <input type="email" required autoComplete="username" aria-label={locale === 'en' ? 'Email' : 'อีเมล'} placeholder={locale === 'en' ? 'Email' : 'อีเมล'} value={cred.email} onChange={(e) => setCred({ ...cred, email: e.target.value })} />
          <input type="password" required autoComplete="current-password" aria-label={locale === 'en' ? 'Password' : 'รหัสผ่าน'} placeholder={locale === 'en' ? 'Password' : 'รหัสผ่าน'} value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} />
          <button className="primary" type="submit">{locale === 'en' ? 'Sign in' : 'เข้าสู่ระบบ'}</button>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </main>
    );
  }
  if (!user) {
    return (
      <main className="login">
        <h1>Workflow Platform</h1>
        <p className="muted">{locale === 'en' ? 'Dev/Test environment · synthetic data only' : 'สภาพแวดล้อม Dev/Test · ข้อมูลสังเคราะห์เท่านั้น'}</p>
        <button className="primary" onClick={() => userManager.signinRedirect()}>{locale === 'en' ? 'Sign in' : 'เข้าสู่ระบบ'}</button>
        {error && <p className="error">{error}</p>}
      </main>
    );
  }

  const can = (r: string) => me?.roles.includes(r) || me?.roles.includes('platform_admin');
  const show = {
    overview: true,
    inbox: true,
    builder: !!can('workflow_designer'),
    data: !!(can('workflow_designer') || can('change_approver')),
    integrations: !!(can('workflow_designer') || can('change_approver')),
    reviews: !!can('change_approver'),
    access: !!me?.roles.includes('platform_admin'),
    audit: !!can('auditor'),
    ops: !!can('process_owner'),
    migrations: !!(can('workflow_designer') || can('change_approver')),
  };
  const items: NavItem[] = (Object.keys(LABELS) as (keyof typeof LABELS)[])
    .filter((k) => show[k])
    .map((k) => ({ page: k, label: (locale === 'en' ? LABELS_EN : LABELS)[k], icon: NAV_ICONS[k], count: k === 'inbox' ? counts.inbox : k === 'reviews' ? counts.reviews : undefined }));
  return (
    <Shell
      page={page}
      items={items}
      title={(locale === 'en' ? LABELS_EN : LABELS)[page as keyof typeof LABELS] ?? 'Workflow Platform'}
      locale={locale}
      user={me?.username ?? ''}
      teams={me?.teams ?? []}
      onSignOut={() => userManager.signoutRedirect()}
      languageSwitch={
        <span className="segmented" role="group" aria-label="ภาษาของเมนูและหน้าจองาน" title={locale === 'en' ? 'Language of the menu, overview and task screens' : 'ภาษาของเมนู หน้าภาพรวม และหน้าจองาน'}>
          <button className={locale === 'th' ? 'active' : ''} onClick={() => setLocale('th')}>ไทย</button>
          <button className={locale === 'en' ? 'active' : ''} onClick={() => setLocale('en')}>EN</button>
        </span>
      }
    >
      {error && <p className="error pad">{error}</p>}
      {meFailed && (
        <p className="error pad" role="alert">
          {locale === 'en' ? 'Could not load your permissions, so the other menus are hidden' : 'โหลดสิทธิ์ของคุณไม่ได้ เมนูอื่นจึงยังไม่แสดง'}: {meFailed}{' '}
          <button onClick={loadMe}>{locale === 'en' ? 'Try again' : 'ลองอีกครั้ง'}</button>
        </p>
      )}
      <main>
        {page === 'overview' && <Overview locale={locale} name={me?.username ?? ''} canReview={!!can('change_approver')} canOps={!!can('process_owner')} />}
        {page === 'inbox' && <Inbox />}
        {page === 'builder' && <Builder versionId={hash.split('/')[2]} />}
        {page === 'reviews' && <Reviews />}
        {page === 'data' && <SharedData />}
        {page === 'integrations' && <Integrations />}
        {page === 'ops' && <Operations />}
        {page === 'audit' && <AuditLog />}
        {page === 'access' && me?.roles.includes('platform_admin') && <AccessAdmin />}
        {page === 'migrations' && <Migrations me={me?.username ?? ''} canApprove={!!can('change_approver')} canEdit={!!can('workflow_designer')} />}
      </main>
    </Shell>
  );
}
