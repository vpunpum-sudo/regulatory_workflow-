import { useEffect, useState } from 'react';
import { AlarmClock, ArrowRight, CheckCircle2, ClipboardCheck, Clock, Inbox, Users, AlertTriangle, type LucideIcon } from 'lucide-react';
import { useLive } from '../live';
import { api } from '../api';

/**
 * Overview (UX step 3): what is waiting for the person today, built only from what the same person
 * can already read elsewhere (their tasks, their team queue, change requests if they approve, the
 * operations dashboard if they own processes). Read-only: every action still happens on its own page.
 */
interface Task { taskId: string; workflowKey: string; nodeId: string; label: string | null; team: string | null; claimedBy: string | null; dueAt: string | null; slaState: string }
interface CR { id: string; title: string; requested_by: string; kind: string; key: string; version: number; created_at: string }
interface Dashboard {
  teams: Array<{ team: string; open: number; unclaimed: number; breached: number }>;
  workflows: Array<{ key: string; instances: Record<string, number> }>;
}
interface Incident { id: string; workflow: string; label: string; message: string; status: string; createdAt: string }

type Loc = 'th' | 'en';
const fmtDue = (d: string | null, L: Loc) => {
  const en = L === 'en';
  if (!d) return en ? 'No due date' : 'ไม่มีกำหนด';
  const ms = new Date(d).getTime() - Date.now();
  const h = Math.round(Math.abs(ms) / 3600e3);
  const span = en
    ? (h < 1 ? 'under 1 h' : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`)
    : (h < 1 ? 'ไม่ถึง 1 ชม.' : h < 48 ? `${h} ชม.` : `${Math.round(h / 24)} วัน`);
  if (en) return ms < 0 ? `${span} overdue` : `${span} left`;
  return ms < 0 ? `เลยกำหนด ${span}` : `เหลือ ${span}`;
};
const ago = (d: string, L: Loc) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
  if (L === 'en') return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  return m < 60 ? `${m} นาทีที่แล้ว` : m < 48 * 60 ? `${Math.round(m / 60)} ชม.ที่แล้ว` : `${Math.round(m / 1440)} วันที่แล้ว`;
};
function greeting(L: Loc): string {
  const h = new Date().getHours();
  if (L === 'en') return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return h < 12 ? 'สวัสดีตอนเช้า' : h < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น';
}
const bySoonest = (a: Task, b: Task) => (a.dueAt ? new Date(a.dueAt).getTime() : Infinity) - (b.dueAt ? new Date(b.dueAt).getTime() : Infinity);

function Sla({ state, L }: { state: string; L: Loc }) {
  const en = L === 'en';
  if (state === 'breached') return <span className="badge warn">{en ? 'Overdue' : 'เกินกำหนด'}</span>;
  if (state === 'warning') return <span className="badge draft">{en ? 'Due soon' : 'ใกล้ครบกำหนด'}</span>;
  return <span className="badge published">{en ? 'On time' : 'ตามกำหนด'}</span>;
}

function Stat({ icon: Icon, label, value, tone, href }: { icon: LucideIcon; label: string; value: number | string; tone?: 'dark' | 'accent' | 'bad'; href?: string }) {
  const body = (
    <>
      <span className="stat-icon" aria-hidden="true"><Icon /></span>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </>
  );
  const cls = `stat-tile${tone ? ` ${tone}` : ''}`;
  return href ? <a className={cls} href={href}>{body}</a> : <div className={cls}>{body}</div>;
}

export function Overview({ name, canReview, canOps, locale = 'th' }: { name: string; canReview: boolean; canOps: boolean; locale?: Loc }) {
  const L = locale;
  const tx = (th: string, en: string) => (L === 'en' ? en : th);
  const tr = tx;
  const [mine, setMine] = useState<Task[] | null>(null);
  const [team, setTeam] = useState<Task[]>([]);
  const [crs, setCrs] = useState<CR[]>([]);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    Promise.all([api<Task[]>('GET', '/api/tasks'), api<Task[]>('GET', '/api/tasks?view=team')])
      .then(([m, t]) => { setMine(m); setTeam(t); setError(null); })
      .catch((e) => setError((e as Error).message));
    if (canReview) api<CR[]>('GET', '/api/change-requests').then(setCrs).catch(() => setCrs([]));
    if (canOps) {
      api<Dashboard>('GET', '/api/ops/dashboard').then(setDash).catch(() => setDash(null));
      api<Incident[]>('GET', '/api/ops/incidents').then((l) => setIncidents(l.filter((i) => i.status === 'open'))).catch(() => setIncidents([]));
    }
  };
  useEffect(refresh, [canReview, canOps]);
  useLive(refresh, true, ['work', 'reviews']);

  const all = [...(mine ?? []), ...team.filter((t) => !(mine ?? []).some((m) => m.taskId === t.taskId))];
  const breached = all.filter((t) => t.slaState === 'breached');
  const warning = all.filter((t) => t.slaState === 'warning');
  const unclaimed = team.filter((t) => !t.claimedBy);
  const waiting = (mine?.length ?? 0) + unclaimed.length;
  const first = (name.split('@')[0] ?? name);
  const maxOpen = Math.max(1, ...(Array.isArray(dash?.teams) ? dash!.teams : []).map((t) => t.open));

  return (
    <div className="pad overview">
      {error && <p className="error">{error}</p>}
      <section className="hero">
        <p className="muted hello">{greeting(L)}, {first}</p>
        <h2 className="hero-title">
          {mine === null ? tx('กำลังโหลดงานของคุณ…', 'Loading your work…')
            : waiting === 0 ? <>{tx('วันนี้ไม่มีงานค้าง', 'Nothing waiting today')} <span className="hero-chip ok"><CheckCircle2 aria-hidden="true" /></span> {tx('พักได้เลย', 'enjoy the break')}</>
            : L === 'en'
            ? <><span className="hero-num">{waiting}</span> tasks waiting for you{breached.length > 0 && <>, <span className="hero-num bad">{breached.length}</span> overdue</>}</>
            : <>มี <span className="hero-num">{waiting}</span> งานรอคุณ{breached.length > 0 && <> และ <span className="hero-num bad">{breached.length}</span> งานเกินกำหนด</>}</>}
        </h2>
        <div className="hero-actions">
          <a className="btn primary" href="#/inbox"><Inbox aria-hidden="true" /> {tx('ไปที่งานของฉัน', 'Go to my tasks')}</a>
          {canReview && <a className="btn" href="#/reviews"><ClipboardCheck aria-hidden="true" /> {tx('รออนุมัติ', 'Approvals')} {crs.length > 0 && <span className="count">{crs.length}</span>}</a>}
        </div>
      </section>

      <section className="stat-row" aria-label={tx('สรุปตัวเลข', 'Summary')}>
        <Stat icon={Inbox} label={tx('งานที่ฉันรับ', 'My tasks')} value={mine?.length ?? '–'} tone="dark" href="#/inbox" />
        <Stat icon={Users} label={tx('ในคิวทีม ยังไม่มีผู้รับ', 'Unclaimed in team queue')} value={unclaimed.length} tone="accent" href="#/inbox" />
        <Stat icon={AlarmClock} label={tx('เกินกำหนด', 'Overdue')} value={breached.length} tone={breached.length ? 'bad' : undefined} />
        <Stat icon={Clock} label={tx('ใกล้ครบกำหนด', 'Due soon')} value={warning.length} />
        {canReview && <Stat icon={ClipboardCheck} label={tx('คำขอรออนุมัติ', 'Change requests')} value={crs.length} href="#/reviews" />}
      </section>

      <div className="overview-grid">
        <section className="card panel">
          <header className="panel-head">
            <div><h3>{tx('งานที่ต้องทำ', 'To do')}</h3><p className="muted small">{tx('เรียงตามกำหนดส่ง ใกล้สุดก่อน', 'Soonest due first')}</p></div>
            <a className="panel-link" href="#/inbox">{tx('ดูทั้งหมด', 'View all')} <ArrowRight aria-hidden="true" /></a>
          </header>
          {all.length === 0 ? <p className="empty">{tx('ไม่มีงานค้าง', 'No open tasks')}</p> : (
            <ul className="task-list">
              {[...all].sort(bySoonest).slice(0, 7).map((t) => (
                <li key={t.taskId}>
                  <a href="#/inbox">
                    <span className={`dot ${t.slaState}`} aria-hidden="true" />
                    <span className="task-main">
                      <span className="task-title">{t.label ?? t.nodeId}</span>
                      <span className="muted small">{t.workflowKey}{t.team ? ` · ${t.team}` : ''} · {t.claimedBy ? tr('มีผู้รับแล้ว', 'claimed') : tr('ยังไม่มีผู้รับ', 'unclaimed')}</span>
                    </span>
                    <span className="task-side">
                      <Sla state={t.slaState} L={L} />
                      <span className="muted small">{fmtDue(t.dueAt, L)}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="overview-side">
          <section className="card panel">
            <header className="panel-head">
              <div><h3>{tx('รอคุณจัดการ', 'Needs you')}</h3><p className="muted small">{breached.length + crs.length + incidents.length} {tx('เรื่อง', 'items')}</p></div>
            </header>
            {breached.length + crs.length + incidents.length === 0 ? <p className="empty">{tx('ไม่มีเรื่องเร่งด่วน', 'Nothing urgent')}</p> : (
              <ul className="needs-list">
                {breached.slice(0, 3).map((t) => (
                  <li key={t.taskId}>
                    <span className="needs-icon bad" aria-hidden="true"><AlarmClock /></span>
                    <span className="task-main"><span className="task-title">{t.label ?? t.nodeId}</span><span className="muted small">{fmtDue(t.dueAt, L)}</span></span>
                    <a className="btn small" href="#/inbox">{tx('เปิดงาน', 'Open')}</a>
                  </li>
                ))}
                {crs.slice(0, 3).map((c) => (
                  <li key={c.id}>
                    <span className="needs-icon info" aria-hidden="true"><ClipboardCheck /></span>
                    <span className="task-main"><span className="task-title">{c.title}</span><span className="muted small">{c.requested_by} · {ago(c.created_at, L)}</span></span>
                    <a className="btn small" href="#/reviews">{tx('ตรวจ', 'Review')}</a>
                  </li>
                ))}
                {incidents.slice(0, 3).map((i) => (
                  <li key={i.id}>
                    <span className="needs-icon warn" aria-hidden="true"><AlertTriangle /></span>
                    <span className="task-main"><span className="task-title">{i.label} · {i.workflow}</span><span className="muted small">{i.message}</span></span>
                    <a className="btn small" href="#/ops">{tx('ดู', 'View')}</a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {dash && Array.isArray(dash.teams) && dash.teams.length > 0 && (
            <section className="card panel">
              <header className="panel-head">
                <div><h3>{tx('งานเปิดตามทีม', 'Open work by team')}</h3><p className="muted small">{tx('จำนวนงานที่ยังไม่เสร็จ', 'Tasks not yet done')}</p></div>
                <a className="panel-link" href="#/ops">{tx('ดูรายละเอียด', 'Details')} <ArrowRight aria-hidden="true" /></a>
              </header>
              <ul className="team-bars">
                {[...dash.teams].sort((a, b) => b.open - a.open).slice(0, 6).map((t) => (
                  <li key={t.team} title={L === 'en' ? `${t.team}: open ${t.open} · unclaimed ${t.unclaimed} · overdue ${t.breached}` : `${t.team}: เปิด ${t.open} · ยังไม่มีผู้รับ ${t.unclaimed} · เกินกำหนด ${t.breached}`}>
                    <span className="team-name">{t.team}</span>
                    <span className="bar-track"><span className="bar-fill" style={{ width: `${(t.open / maxOpen) * 100}%` }} /></span>
                    <span className="team-num">{t.open}</span>
                    {t.breached > 0 && <span className="badge warn">{L === 'en' ? 'overdue' : 'เกิน'} {t.breached}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
