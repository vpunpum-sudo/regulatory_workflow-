import { useEffect, useState } from 'react';
import type { User } from 'oidc-client-ts';
import { api } from './api';
import { currentUser, userManager } from './auth';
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
  const hash = useHash();
  const [locale, setLocale] = useLocale();

  useEffect(() => {
    currentUser().then(setUser).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (user) api<Me>('GET', '/api/me').then(setMe).catch((e) => setError(e.message));
  }, [user]);

  if (user === undefined) return <p className="pad">กำลังโหลด…</p>;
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
      <main>
        {page === 'inbox' && <Inbox />}
        {page === 'builder' && <Builder versionId={hash.split('/')[2]} />}
        {page === 'reviews' && <Reviews />}
        {page === 'data' && <SharedData />}
        {page === 'integrations' && <Integrations />}
        {page === 'ops' && <Operations />}
        {page === 'audit' && <AuditLog />}
        {page === 'migrations' && <Migrations me={me?.username ?? ''} canApprove={!!can('change_approver')} canEdit={!!can('workflow_designer')} />}
      </main>
    </div>
  );
}
