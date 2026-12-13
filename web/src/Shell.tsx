import { useEffect, useState, type ReactNode } from 'react';
import {
  Activity, ArrowRightLeft, LayoutDashboard, ClipboardCheck, Database, Inbox, LogOut, PanelLeftClose, PanelLeftOpen,
  Plug, ScrollText, ShieldCheck, Workflow, type LucideIcon,
} from 'lucide-react';
import { api } from './api';
import { ThemeToggle } from './ThemeToggle';

/**
 * The frame around every page (UX step 2): a dark sidebar on the left with the menu, and a top bar
 * with the page title, theme, language and the signed-in person. Which items show is decided by
 * the caller from the person's roles, exactly as before; this file only lays them out.
 */
export interface NavItem { page: string; label: string; icon: LucideIcon; count?: number }

export const NAV_ICONS = {
  overview: LayoutDashboard, inbox: Inbox, builder: Workflow, data: Database, integrations: Plug, reviews: ClipboardCheck,
  access: ShieldCheck, audit: ScrollText, ops: Activity, migrations: ArrowRightLeft,
} satisfies Record<string, LucideIcon>;

const COLLAPSE_KEY = 'wf-sidebar-collapsed';

function initials(name: string): string {
  const base = name.split('@')[0] ?? name;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

/** Work waiting for the person, shown as small numbers on the menu. Read-only; a failure just hides the number. */
export function useNavCounts(page: string, opts: { enabled: boolean; reviews: boolean }) {
  const [counts, setCounts] = useState<{ inbox?: number; reviews?: number }>({});
  useEffect(() => {
    if (!opts.enabled) return;
    let live = true;
    const tasks = api<unknown[]>('GET', '/api/tasks?view=team').then((l) => l.length).catch(() => undefined);
    const crs = opts.reviews ? api<unknown[]>('GET', '/api/change-requests').then((l) => l.length).catch(() => undefined) : Promise.resolve(undefined);
    Promise.all([tasks, crs]).then(([inbox, reviews]) => { if (live) setCounts({ inbox, reviews }); });
    return () => { live = false; };
  }, [page, opts.enabled, opts.reviews]);
  return counts;
}

export function Shell(props: {
  page: string;
  locale?: 'th' | 'en';
  items: NavItem[];
  title: string;
  user: string;
  teams: string[];
  languageSwitch: ReactNode;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
  });
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  };
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const en = props.locale === 'en';
  const T = {
    items: en ? 'items' : 'รายการ',
    collapse: en ? 'Collapse menu' : 'ย่อเมนู',
    expand: en ? 'Expand menu' : 'ขยายเมนู',
    signOut: en ? 'Sign out' : 'ออกจากระบบ',
    menu: en ? 'Main menu' : 'เมนูหลัก',
  };

  return (
    <div className={`shell app${collapsed ? ' collapsed' : ''}`}>
      <aside className="sidebar" aria-label={T.menu}>
        <a className="brand" href="#/overview">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M5 6h6v5H5zM13 13h6v5h-6zM8 11v4h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
          </span>
          <span className="brand-text">Workflow<small>Platform</small></span>
        </a>
        <nav>
          {props.items.map(({ page, label, icon: Icon, count }) => (
            <a
              key={page}
              href={`#/${page}`}
              className={props.page === page ? 'active' : ''}
              aria-current={props.page === page ? 'page' : undefined}
              title={collapsed ? label : undefined}
            >
              <Icon aria-hidden="true" />
              <span className="nav-label">{label}</span>
              {count ? <span className="nav-count" aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
              {count ? <span className="sr-only">, {count} {T.items}</span> : null}
            </a>
          ))}
        </nav>
        <button type="button" className="collapse" onClick={toggle} aria-label={collapsed ? T.expand : T.collapse} title={collapsed ? T.expand : T.collapse}>
          <CollapseIcon aria-hidden="true" />
          <span className="nav-label">{T.collapse}</span>
        </button>
      </aside>
      <div className="app-main">
        <header className="topbar">
          <h1 className="page-title">{props.title}</h1>
          <div className="topbar-actions">
            <ThemeToggle />
            {props.languageSwitch}
            <span className="user-chip" title={props.user}>
              <span className="avatar" aria-hidden="true">{initials(props.user)}</span>
              <span className="user-text">
                <span className="user-name">{props.user}</span>
                {props.teams.length > 0 && <span className="user-teams">{props.teams.join(', ')}</span>}
              </span>
            </span>
            <button type="button" className="icon-btn" onClick={props.onSignOut} aria-label={T.signOut} title={T.signOut}>
              <LogOut aria-hidden="true" />
            </button>
          </div>
        </header>
        {props.children}
      </div>
    </div>
  );
}
