import { useEffect, useState } from 'react';
import type { User } from 'oidc-client-ts';
import { api, ApiError } from './api';
import { currentUser, supabaseMode, userManager } from './auth';
import { signInWithPassword } from './supabase-auth';
import { AccessAdmin } from './pages/AccessAdmin';
import { Builder } from './pages/Builder';
import { Integrations } from './pages/Integrations';
import { Inbox } from './pages/Inbox';
import { Reviews } from './pages/Reviews';
import { Migrations } from './pages/Migrations';
import { Operations } from './pages/Operations';
import { AuditLog } from './pages/AuditLog';
import { SharedData } from './pages/SharedData';
import { useLocale } from './locale';

interface Me { username: string; roles: string[]; teams: string[] }

function useHash(): string {
  const [hash, setHash] = useState(window.location.hash || '#/inbox');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/inbox');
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

  useEffect(() => {
    currentUser().then(setUser).catch((e) => setError(String(e)));
  }, []);
  const [meFailed, setMeFailed] = useState<string | null>(null);
  const loadMe = () => {
    setMeFailed(null);
    api<Me>('GET', '/api/me').then(setMe).catch((e) => {
      if (e instanceof ApiError && e.status === 403) setDenied(true);
      else setMeFailed(e.message || 'เชื่อมต่อ API ไม่ได้');
    });
  };
  useEffect(() => { if (user) loadMe(); }, [user]);

  if (user === undefined) return <p className="pad">กำลังโหลด…</p>;
  if (user && denied) {
    return (
      <main className="login">
        <h1>Workflow Platform</h1>
        <p className="error" role="alert">บัญชีนี้ยังไม่ได้รับอนุญาตให้ใช้ระบบ กรุณาแจ้งผู้ดูแลระบบให้เพิ่มอีเมลของคุณ</p>
        <button onClick={() => userManager.signoutRedirect()}>ออกจากระบบ</button>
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
          <input type="email" required autoComplete="username" aria-label="อีเมล" placeholder="อีเมล" value={cred.email} onChange={(e) => setCred({ ...cred, email: e.target.value })} />
          <input type="password" required autoComplete="current-password" aria-label="รหัสผ่าน" placeholder="รหัสผ่าน" value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} />
          <button className="primary" type="submit">เข้าสู่ระบบ</button>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </main>
    );
  }
  if (!user) {
    return (
      <main className="login">
        <h1>Workflow Platform</h1>
        <p className="muted">สภาพแวดล้อม Dev/Test · ข้อมูลสังเคราะห์เท่านั้น</p>
        <button className="primary" onClick={() => userManager.signinRedirect()}>เข้าสู่ระบบ</button>
        {error && <p className="error">{error}</p>}
      </main>
    );
  }

  const can = (r: string) => me?.roles.includes(r) || me?.roles.includes('platform_admin');
  const page = hash.split('/')[1] ?? 'inbox';
  return (
    <div className="shell">
      <header>
        <strong>Workflow Platform</strong>
        <nav>
          <a href="#/inbox" className={page === 'inbox' ? 'active' : ''}>งานของฉัน</a>
          {can('workflow_designer') && <a href="#/builder" className={page === 'builder' ? 'active' : ''}>ออกแบบ Workflow</a>}
          {(can('workflow_designer') || can('change_approver')) && <a href="#/data" className={page === 'data' ? 'active' : ''}>ข้อมูลกลาง</a>}
          {(can('workflow_designer') || can('change_approver')) && <a href="#/integrations" className={page === 'integrations' ? 'active' : ''}>การเชื่อมต่อ</a>}
          {can('change_approver') && <a href="#/reviews" className={page === 'reviews' ? 'active' : ''}>รออนุมัติ</a>}
          {me?.roles.includes('platform_admin') && <a href="#/access" className={page === 'access' ? 'active' : ''}>สิทธิ์ผู้ใช้</a>}
          {can('auditor') && <a href="#/audit" className={page === 'audit' ? 'active' : ''}>Audit Log</a>}
          {can('process_owner') && <a href="#/ops" className={page === 'ops' ? 'active' : ''}>ติดตามงาน</a>}
          {(can('workflow_designer') || can('change_approver')) && <a href="#/migrations" className={page === 'migrations' ? 'active' : ''}>ย้ายงาน</a>}
        </nav>
        <span className="who">
          <span className="segmented" role="group" aria-label="ภาษาของหน้าจองาน">
            <button className={locale === 'th' ? 'active' : ''} onClick={() => setLocale('th')}>ไทย</button>
            <button className={locale === 'en' ? 'active' : ''} onClick={() => setLocale('en')}>EN</button>
          </span>
          {me?.username} {me?.teams.length ? `· ${me.teams.join(', ')}` : ''}
          <button onClick={() => userManager.signoutRedirect()}>ออกจากระบบ</button>
        </span>
      </header>
      {error && <p className="error pad">{error}</p>}
      {meFailed && (
        <p className="error pad" role="alert">
          โหลดสิทธิ์ของคุณไม่ได้ เมนูอื่นจึงยังไม่แสดง: {meFailed}{' '}
          <button onClick={loadMe}>ลองอีกครั้ง</button>
        </p>
      )}
      <main>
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
    </div>
  );
}
