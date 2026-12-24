import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Toaster } from './toast';
import { ConfirmHost } from './confirm';
import { useLive } from './live';
import {
  Activity, ArrowRightLeft, Bot, LayoutDashboard, LayoutGrid, X, ClipboardCheck, Database, Inbox, LogOut, PanelLeftClose, PanelLeftOpen,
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
  access: ShieldCheck, ai: Bot, audit: ScrollText, ops: Activity, migrations: ArrowRightLeft,
} satisfies Record<string, LucideIcon>;

const COLLAPSE_KEY = 'wf-sidebar-collapsed';
/** Phone bottom bar: which pages get a slot first, and the short names that fit under the icons. */
const BAR_ORDER = ['overview', 'inbox', 'reviews', 'ops', 'builder', 'data'];
const SHORT_EN: Record<string, string> = {
  overview: 'Home', inbox: 'Tasks', builder: 'Design', data: 'Data', integrations: 'Connect',
  reviews: 'Approve', access: 'Access', ai: 'AI', audit: 'Audit', ops: 'Monitor', migrations: 'Migrate',
};
const SHORT: Record<string, string> = {
  overview: 'ภาพรวม', inbox: 'งาน', builder: 'ออกแบบ', data: 'ข้อมูล', integrations: 'เชื่อมต่อ',
  reviews: 'อนุมัติ', access: 'สิทธิ์', ai: 'AI', audit: 'Audit', ops: 'ติดตาม', migrations: 'ย้ายงาน',
};

/**
 * Phones show table rows as cards; each cell needs its column name beside it. This copies the
 * header text onto the cells (data-label) whenever a table under the page changes. Presentation only.
 */
function useTableLabels(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let queued = false;
    const label = () => {
      queued = false;
      for (const table of el.querySelectorAll('table')) {
        const heads = [...table.querySelectorAll(':scope > thead > tr > th')].map((th) => th.textContent?.trim() ?? '');
        if (!heads.length) continue;
        for (const row of table.querySelectorAll(':scope > tbody > tr')) {
          [...row.children].forEach((td, i) => {
            const text = heads[i] ?? '';
            if ((td as HTMLElement).dataset.label !== text) (td as HTMLElement).dataset.label = text;
          });
        }
      }
    };
    const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(label); } });
    obs.observe(el, { childList: true, subtree: true });
    label();
    return () => obs.disconnect();
  }, [root]);
}

function initials(name: string): string {
  const base = name.split('@')[0] ?? name;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

/** Work waiting for the person, shown as small numbers on the menu. Read-only; a failure just hides the number. */
export function useNavCounts(page: string, opts: { enabled: boolean; reviews: boolean }) {
  const [counts, setCounts] = useState<{ inbox?: number; reviews?: number }>({});
  const live = useRef(true);
  const load = () => {
    if (!opts.enabled) return;
    const tasks = api<unknown[]>('GET', '/api/tasks?view=team').then((l) => l.length).catch(() => undefined);
    const crs = opts.reviews ? api<unknown[]>('GET', '/api/change-requests').then((l) => l.length).catch(() => undefined) : Promise.resolve(undefined);
    return Promise.all([tasks, crs]).then(([inbox, reviews]) => { if (live.current) setCounts({ inbox, reviews }); });
  };
  useEffect(() => { live.current = true; void load(); return () => { live.current = false; }; }, [page, opts.enabled, opts.reviews]);
  useLive(load, opts.enabled, ['work', 'reviews']);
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
    more: en ? 'More' : 'เพิ่มเติม',
    allMenu: en ? 'All pages' : 'เมนูทั้งหมด',
    close: en ? 'Close menu' : 'ปิดเมนู',
    bottom: en ? 'Bottom menu' : 'เมนูด้านล่าง',
  };
  const mainRef = useRef<HTMLDivElement>(null);
  useTableLabels(mainRef);
  const [more, setMore] = useState(false);
  useEffect(() => { setMore(false); }, [props.page]);
  // Phone bottom bar: the first four pages, then "more" for the rest.
  const rank = (p: string) => { const i = BAR_ORDER.indexOf(p); return i < 0 ? 99 : i; };
  const primary = [...props.items].sort((a, b) => rank(a.page) - rank(b.page)).slice(0, 4);
  const rest = props.items.filter((i) => !primary.includes(i));
  const restActive = rest.some((i) => i.page === props.page);
  const restCount = rest.reduce((n, i) => n + (i.count ?? 0), 0);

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
      <div className="app-main" ref={mainRef}>
        <header className="topbar">
          <a className="topbar-brand" href="#/overview" aria-hidden="true" tabIndex={-1}>
            <svg viewBox="0 0 24 24"><path d="M5 6h6v5H5zM13 13h6v5h-6zM8 11v4h5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
          </a>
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
      <ConfirmHost />
      <Toaster closeLabel={en ? 'Dismiss' : 'ปิด'} />
      <nav className="bottom-bar" aria-label={T.bottom}>
        {primary.map(({ page, label, icon: Icon, count }) => (
          <a key={page} href={`#/${page}`} className={props.page === page ? 'active' : ''} aria-current={props.page === page ? 'page' : undefined}>
            <span className="bb-icon"><Icon aria-hidden="true" />{count ? <span className="bb-dot" aria-label={`${count} ${T.items}`}>{count > 99 ? '99+' : count}</span> : null}</span>
            <span className="bb-label" aria-hidden="true">{(en ? SHORT_EN : SHORT)[page] ?? label}</span>
            <span className="sr-only">{label}</span>
          </a>
        ))}
        {rest.length > 0 && (
          <button type="button" className={restActive || more ? 'active' : ''} aria-expanded={more} aria-controls="more-sheet" onClick={() => setMore(!more)}>
            <span className="bb-icon"><LayoutGrid aria-hidden="true" />{restCount ? <span className="bb-dot">{restCount}</span> : null}</span>
            <span className="bb-label">{T.more}</span>
          </button>
        )}
      </nav>
      {more && (
        <div className="sheet-backdrop" onClick={() => setMore(false)}>
          <div id="more-sheet" className="sheet" role="dialog" aria-label={T.allMenu} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <strong>{T.allMenu}</strong>
              <button type="button" className="icon-btn" onClick={() => setMore(false)} aria-label={T.close}><X aria-hidden="true" /></button>
            </div>
            <div className="sheet-grid">
              {rest.map(({ page, label, icon: Icon, count }) => (
                <a key={page} href={`#/${page}`} className={props.page === page ? 'active' : ''}>
                  <span className="sheet-icon"><Icon aria-hidden="true" /></span>
                  <span>{label}</span>
                  {count ? <span className="nav-count">{count}</span> : null}
                </a>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
