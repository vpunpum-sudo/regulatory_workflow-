import { useEffect, useState } from 'react';
import { AlarmClock, ArrowRight, CheckCircle2, ClipboardCheck, Clock, Inbox, Users, AlertTriangle, type LucideIcon } from 'lucide-react';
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

const fmtDue = (d: string | null) => {
  if (!d) return 'ไม่มีกำหนด';
  const ms = new Date(d).getTime() - Date.now();
  const h = Math.round(Math.abs(ms) / 3600e3);
  const span = h < 1 ? 'ไม่ถึง 1 ชม.' : h < 48 ? `${h} ชม.` : `${Math.round(h / 24)} วัน`;
  return ms < 0 ? `เลยกำหนด ${span}` : `เหลือ ${span}`;
};
const ago = (d: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
  return m < 60 ? `${m} นาทีที่แล้ว` : m < 48 * 60 ? `${Math.round(m / 60)} ชม.ที่แล้ว` : `${Math.round(m / 1440)} วันที่แล้ว`;
};
function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'สวัสดีตอนเช้า' : h < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น';
}
const bySoonest = (a: Task, b: Task) => (a.dueAt ? new Date(a.dueAt).getTime() : Infinity) - (b.dueAt ? new Date(b.dueAt).getTime() : Infinity);

function Sla({ state }: { state: string }) {
  if (state === 'breached') return <span className="badge warn">เกินกำหนด</span>;
  if (state === 'warning') return <span className="badge draft">ใกล้ครบกำหนด</span>;
  return <span className="badge published">ตามกำหนด</span>;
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

export function Overview({ name, canReview, canOps }: { name: string; canReview: boolean; canOps: boolean }) {
  const [mine, setMine] = useState<Task[] | null>(null);
  const [team, setTeam] = useState<Task[]>([]);
  const [crs, setCrs] = useState<CR[]>([]);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<Task[]>('GET', '/api/tasks'), api<Task[]>('GET', '/api/tasks?view=team')])
      .then(([m, t]) => { setMine(m); setTeam(t); })
      .catch((e) => setError((e as Error).message));
    if (canReview) api<CR[]>('GET', '/api/change-requests').then(setCrs).catch(() => setCrs([]));
    if (canOps) {
      api<Dashboard>('GET', '/api/ops/dashboard').then(setDash).catch(() => setDash(null));
      api<Incident[]>('GET', '/api/ops/incidents').then((l) => setIncidents(l.filter((i) => i.status === 'open'))).catch(() => setIncidents([]));
    }
  }, [canReview, canOps]);

  const all = [...(mine ?? []), ...team.filter((t) => !(mine ?? []).some((m) => m.taskId === t.taskId))];
  const breached = all.filter((t) => t.slaState === 'breached');
  const warning = all.filter((t) => t.slaState === 'warning');
  const unclaimed = team.filter((t) => !t.claimedBy);
  const waiting = (mine?.length ?? 0) + unclaimed.length;
  const first = (name.split('@')[0] ?? name);
  const maxOpen = Math.max(1, ...(dash?.teams ?? []).map((t) => t.open));

  return (
    <div className="pad overview">
      {error && <p className="error">{error}</p>}
      <section className="hero">
        <p className="muted hello">{greeting()}, {first}</p>
        <h2 className="hero-title">
          {mine === null ? 'กำลังโหลดงานของคุณ…'
            : waiting === 0 ? <>วันนี้ไม่มีงานค้าง <span className="hero-chip ok"><CheckCircle2 aria-hidden="true" /></span> พักได้เลย</>
            : <>มี <span className="hero-num">{waiting}</span> งานรอคุณ{breached.length > 0 && <> และ <span className="hero-num bad">{breached.length}</span> งานเกินกำหนด</>}</>}
        </h2>
        <div className="hero-actions">
          <a className="btn primary" href="#/inbox"><Inbox aria-hidden="true" /> ไปที่งานของฉัน</a>
          {canReview && <a className="btn" href="#/reviews"><ClipboardCheck aria-hidden="true" /> รออนุมัติ {crs.length > 0 && <span className="count">{crs.length}</span>}</a>}
        </div>
      </section>

      <section className="stat-row" aria-label="สรุปตัวเลข">
        <Stat icon={Inbox} label="งานที่ฉันรับ" value={mine?.length ?? '–'} tone="dark" href="#/inbox" />
        <Stat icon={Users} label="ในคิวทีม ยังไม่มีผู้รับ" value={unclaimed.length} tone="accent" href="#/inbox" />
        <Stat icon={AlarmClock} label="เกินกำหนด" value={breached.length} tone={breached.length ? 'bad' : undefined} />
        <Stat icon={Clock} label="ใกล้ครบกำหนด" value={warning.length} />
        {canReview && <Stat icon={ClipboardCheck} label="คำขอรออนุมัติ" value={crs.length} href="#/reviews" />}
      </section>

      <div className="overview-grid">
        <section className="card panel">
          <header className="panel-head">
            <div><h3>งานที่ต้องทำ</h3><p className="muted small">เรียงตามกำหนดส่ง ใกล้สุดก่อน</p></div>
            <a className="panel-link" href="#/inbox">ดูทั้งหมด <ArrowRight aria-hidden="true" /></a>
          </header>
          {all.length === 0 ? <p className="empty">ไม่มีงานค้าง</p> : (
            <ul className="task-list">
              {[...all].sort(bySoonest).slice(0, 7).map((t) => (
                <li key={t.taskId}>
                  <a href="#/inbox">
                    <span className={`dot ${t.slaState}`} aria-hidden="true" />
                    <span className="task-main">
                      <span className="task-title">{t.label ?? t.nodeId}</span>
                      <span className="muted small">{t.workflowKey}{t.team ? ` · ${t.team}` : ''} · {t.claimedBy ? 'มีผู้รับแล้ว' : 'ยังไม่มีผู้รับ'}</span>
                    </span>
                    <span className="task-side">
                      <Sla state={t.slaState} />
                      <span className="muted small">{fmtDue(t.dueAt)}</span>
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
              <div><h3>รอคุณจัดการ</h3><p className="muted small">{breached.length + crs.length + incidents.length} เรื่อง</p></div>
            </header>
            {breached.length + crs.length + incidents.length === 0 ? <p className="empty">ไม่มีเรื่องเร่งด่วน</p> : (
              <ul className="needs-list">
                {breached.slice(0, 3).map((t) => (
                  <li key={t.taskId}>
                    <span className="needs-icon bad" aria-hidden="true"><AlarmClock /></span>
                    <span className="task-main"><span className="task-title">{t.label ?? t.nodeId}</span><span className="muted small">{fmtDue(t.dueAt)}</span></span>
                    <a className="btn small" href="#/inbox">เปิดงาน</a>
                  </li>
                ))}
                {crs.slice(0, 3).map((c) => (
                  <li key={c.id}>
                    <span className="needs-icon info" aria-hidden="true"><ClipboardCheck /></span>
                    <span className="task-main"><span className="task-title">{c.title}</span><span className="muted small">{c.requested_by} · {ago(c.created_at)}</span></span>
                    <a className="btn small" href="#/reviews">ตรวจ</a>
                  </li>
                ))}
                {incidents.slice(0, 3).map((i) => (
                  <li key={i.id}>
                    <span className="needs-icon warn" aria-hidden="true"><AlertTriangle /></span>
                    <span className="task-main"><span className="task-title">{i.label} · {i.workflow}</span><span className="muted small">{i.message}</span></span>
                    <a className="btn small" href="#/ops">ดู</a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {dash && dash.teams.length > 0 && (
            <section className="card panel">
              <header className="panel-head">
                <div><h3>งานเปิดตามทีม</h3><p className="muted small">จำนวนงานที่ยังไม่เสร็จ</p></div>
                <a className="panel-link" href="#/ops">ดูรายละเอียด <ArrowRight aria-hidden="true" /></a>
              </header>
              <ul className="team-bars">
                {[...dash.teams].sort((a, b) => b.open - a.open).slice(0, 6).map((t) => (
                  <li key={t.team} title={`${t.team}: เปิด ${t.open} · ยังไม่มีผู้รับ ${t.unclaimed} · เกินกำหนด ${t.breached}`}>
                    <span className="team-name">{t.team}</span>
                    <span className="bar-track"><span className="bar-fill" style={{ width: `${(t.open / maxOpen) * 100}%` }} /></span>
                    <span className="team-num">{t.open}</span>
                    {t.breached > 0 && <span className="badge warn">เกิน {t.breached}</span>}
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
