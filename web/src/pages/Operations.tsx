import { useEffect, useState } from 'react';
import { useLive } from '../live';
import { api } from '../api';
import { FlowProgress, type FlowView, type StepCounts, type StepTimes } from './FlowProgress';
import { formatDuration } from '../duration';
import { dateLocale, useLocale, useT } from '../locale';

/**
 * Operations (UI_UX_SPEC O1 Monitoring Dashboard, O2 Exception Queue): for a Process Owner, the
 * workflows their teams own; for a platform admin, all. Every action asks for a reason.
 */

interface WfStats {
  key: string;
  instances: Record<'running' | 'suspended' | 'completed' | 'cancelled' | 'failed', number>;
  openTasks: Record<'ok' | 'warning' | 'breached', number>;
  openIncidents: number;
  steps: Array<{ nodeId: string; completed: number; avgSeconds: number; maxSeconds: number }>;
  /** Where running items wait now, per step and team. */
  waiting: Array<{ nodeId: string; label: string; team: string | null; count: number; unclaimed: number; warning: number; breached: number; avgWaitSeconds: number; maxWaitSeconds: number }>;
  flow: FlowView | null;
}
interface Dashboard {
  workflows: WfStats[];
  teams: Array<{ team: string; open: number; unclaimed: number; breached: number }>;
  integrations: Array<{ connector: string; calls24h: number; failed24h: number; errorRate: number }>;
}
interface Incident {
  id: string; instanceId: string; workflow: string; businessKey: string | null; nodeId: string; label: string; message: string;
  attempts: number | null; kind: 'service' | 'loop_guard'; status: string; createdAt: string;
  resolution: string | null; resolvedBy: string | null; reason: string | null;
}
interface IncidentDetail { calls: Array<{ connector: string; operation: string; attempt: number; method: string; url: string; request: unknown; status: number | null; error: string | null; at: string }> }
interface InstanceRow { id: string; businessKey: string | null; title: string | null; status: string; workflow: string; release: number; startedAt: string; endedAt: string | null; totalSeconds: number; at: string[]; atLabels: string[]; openIncidents: number; sla: string }
interface StepTiming { nodeId: string; visits: number; availableAt: string; claimedAt: string | null; completedAt: string | null; waitSeconds: number | null; workSeconds: number | null; seconds: number; open: boolean }
interface ItemTiming { startedAt: string; endedAt: string | null; totalSeconds: number; finished: boolean; steps: StepTiming[]; slowest: { nodeId: string; seconds: number } | null }
interface InstanceView {
  id: string; workflow: string; status: string; title: string | null;
  at: Array<{ nodeId: string; label: string }>;
  tasks: Array<{ id: string; label: string; status: string; sla: string; dueAt: string | null; team: string | null; claimedBy: string | null; createdAt: string; completedBy: string | null }>;
  timeline: Array<{ type: string; label: string | null; actor: string; at: string; reason: string | null }>;
  flow: FlowView;
  timing: ItemTiming;
}

/** The tabs of the item list: which statuses each one lists. */
const TABS: Array<{ id: string; status: string; th: string; en: string }> = [
  { id: 'running', status: 'running,suspended', th: 'กำลังทำ', en: 'In progress' },
  { id: 'completed', status: 'completed', th: 'เสร็จแล้ว', en: 'Completed' },
  { id: 'cancelled', status: 'cancelled,failed', th: 'ยกเลิก / ล้มเหลว', en: 'Cancelled / failed' },
  { id: 'all', status: '', th: 'ทั้งหมด', en: 'All' },
];

type Waiting = WfStats['waiting'][number];

/** The step that holds up the most work: late items first, then how many wait and for how long. */
function bottleneckOf(w: Waiting[]): Waiting | null {
  const score = (x: Waiting) => x.breached * 1e9 + x.count * Math.max(x.avgWaitSeconds, 1);
  return w.length ? [...w].sort((a, b) => score(b) - score(a))[0]! : null;
}

/** FR-AI-06: on request, the AI reads this workflow's timings and gives advice. Nothing is changed. */
function AiInsights({ workflow }: { workflow: string }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<{ status: string; summary: string; problems: string[]; questions: string[]; findings: Array<{ nodeId: string; issue: string; evidence: string; suggestion: string }> } | null>(null);
  const [err, setErr] = useState('');
  const ask = async () => {
    setBusy(true); setErr('');
    try { setR(await api('POST', '/api/ai/process-insights', { workflow })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="ai-insights">
      <button disabled={busy} onClick={ask}>{busy ? tr('AI กำลังวิเคราะห์…', 'AI is analysing…') : tr('ให้ AI วิเคราะห์คอขวด', 'AI: analyse bottlenecks')}</button>
      {err && <p className="error small">{err}</p>}
      {r && r.status !== 'suggested' && <p className="small muted">{r.status === 'no_data' ? r.summary : (r.problems[0] ?? r.status)}</p>}
      {r && r.status === 'suggested' && (
        <div className="small">
          <p>{r.summary}</p>
          {r.findings.length > 0 && <ul aria-label={tr('ข้อค้นพบจาก AI', 'AI findings')}>{r.findings.map((f, i) => <li key={i}><b>{f.nodeId}</b>: {f.issue} <span className="muted">({f.evidence})</span> → {f.suggestion}</li>)}</ul>}
          {r.questions.map((q) => <p key={q} className="muted">? {q}</p>)}
          <p className="muted">{tr('เป็นคำแนะนำจาก AI เท่านั้น ยังไม่มีการแก้ workflow', 'Advice from the AI only; nothing was changed in the workflow')}</p>
        </div>
      )}
    </div>
  );
}

/** Per step: the numbers of the waiting items, the bottleneck marked, and what to do next. */
function WaitingByStep({ w, items, onOpen }: { w: WfStats; items: InstanceRow[]; onOpen: (id: string) => void }) {
  const tr = useT();
  const [locale] = useLocale();
  const dur = (s: number) => (s < 3600 ? tr(`${Math.max(1, Math.round(s / 60))} นาที`, `${Math.max(1, Math.round(s / 60))} min`) : s < 172800 ? tr(`${(s / 3600).toFixed(1)} ชม.`, `${(s / 3600).toFixed(1)} h`) : tr(`${Math.round(s / 86400)} วัน`, `${Math.round(s / 86400)} d`));
  const [showFlow, setShowFlow] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const here = step ? items.filter((i) => i.workflow === w.key && i.at.includes(step)) : [];
  const stepLabel = w.waiting.find((x) => x.nodeId === step)?.label ?? w.flow?.nodes.find((n) => n.id === step)?.label ?? step;
  const top = bottleneckOf(w.waiting);
  const total = w.waiting.reduce((n, x) => n + x.count, 0);
  const counts: StepCounts = new Map();
  for (const x of w.waiting) {
    const c = counts.get(x.nodeId) ?? { count: 0, late: 0 };
    counts.set(x.nodeId, { count: c.count + x.count, late: c.late + x.breached });
  }
  const advice = (x: Waiting) => {
    const team = x.team ?? tr('ไม่ระบุทีม', 'no team');
    const out = [tr(`คอขวดอยู่ที่ "${x.label}" (ทีม ${team}): รอ ${x.count} จาก ${total} งาน เฉลี่ย ${dur(x.avgWaitSeconds)}`, `The bottleneck is “${x.label}” (team ${team}): ${x.count} of ${total} items wait, ${dur(x.avgWaitSeconds)} on average`)];
    if (x.breached) out.push(tr(`เกิน SLA แล้ว ${x.breached} งาน — เร่งงานเหล่านี้ก่อน หรือขอให้ทีมอื่นช่วยรับ`, `${x.breached} already past SLA: handle those first or ask another team to help`));
    else if (x.warning) out.push(tr(`ใกล้ครบ SLA ${x.warning} งาน — เตือนผู้รับงานก่อนเกินกำหนด`, `${x.warning} close to SLA: remind the assignees before they are late`));
    if (x.unclaimed === x.count) out.push(tr('ยังไม่มีใครรับงานเลย — มอบหมายผู้รับหรือแจ้งทีม', 'Nobody has taken them: assign someone or tell the team'));
    else if (x.unclaimed) out.push(tr(`ยังไม่มีผู้รับ ${x.unclaimed} งาน`, `${x.unclaimed} not taken yet`));
    if (!x.breached && !x.warning && x.unclaimed !== x.count) out.push(tr('พิจารณาเพิ่มคนในทีมนี้หรือแบ่งงานให้ทีมอื่น', 'Consider adding people to this team or sharing the work'));
    return out;
  };
  if (!w.waiting.length) return <p className="small muted">{tr('ตอนนี้ไม่มีงานค้างในขั้นตอนใด', 'Nothing is waiting at any step right now')}</p>;
  return (
    <div data-testid={`waiting-${w.key}`}>
      <h4>{tr('งานที่ค้างอยู่ในแต่ละขั้นตอน', 'Items waiting at each step')}</h4>
      <table aria-label={tr(`งานค้างตามขั้นตอน ${w.key}`, `Waiting by step ${w.key}`)} className="small">
        <thead><tr><th>{tr('ขั้นตอน', 'Step')}</th><th>{tr('ทีม', 'Team')}</th><th>{tr('งานค้าง', 'Waiting')}</th><th>{tr('ยังไม่มีผู้รับ', 'Unclaimed')}</th><th>{tr('ใกล้ SLA', 'Near SLA')}</th><th>{tr('เกิน SLA', 'Late')}</th><th>{tr('รอเฉลี่ย', 'Avg wait')}</th><th>{tr('รอนานสุด', 'Longest')}</th></tr></thead>
        <tbody>{w.waiting.map((x) => (
          <tr key={`${x.nodeId}:${x.team}`} className={`${x === top ? 'bottleneck' : ''}${step === x.nodeId ? ' picked' : ''}`}>
            <td><button className="link-plain" onClick={() => setStep(x.nodeId)} title={tr('ดูงานที่อยู่ที่ขั้นตอนนี้', 'Show the items at this step')}>{x.label}</button>{x === top && <span className="chip-bn">{tr('คอขวด', 'Bottleneck')}</span>}</td><td>{x.team ?? '—'}</td><td><b>{x.count}</b></td><td>{x.unclaimed}</td>
            <td className={x.warning ? 'warn-text' : ''}>{x.warning}</td><td className={x.breached ? 'late' : ''}>{x.breached}</td><td>{dur(x.avgWaitSeconds)}</td><td>{dur(x.maxWaitSeconds)}</td>
          </tr>
        ))}</tbody>
      </table>
      {top && <ul className="small advice" aria-label={tr('ควรทำอะไรต่อ', 'What to do next')}>{advice(top).map((t, i) => <li key={i}>{t}</li>)}</ul>}
      {step && (
        <section className="card" aria-label={tr('งานที่อยู่ที่ขั้นตอนนี้', 'Items at this step')}>
          <h4>{tr(`งานที่อยู่ที่ "${stepLabel}"`, `Items at “${stepLabel}”`)} ({here.length}) <button className="link-plain" onClick={() => setStep(null)}>{tr('ปิด', 'Close')}</button></h4>
          {here.length === 0
            ? <p className="small muted">{tr('ไม่มีงานที่อยู่ขั้นตอนนี้ในรายการที่โหลดมา', 'No items at this step in the loaded list')}</p>
            : <ul className="small">{here.map((i) => (
              <li key={i.id}><a href="#/ops" onClick={(e) => { e.preventDefault(); onOpen(i.id); }}>{i.title ?? i.id.slice(0, 8)}</a> <span className="muted mono">{i.id.slice(0, 8)}</span> · {tr('เริ่ม', 'Started')} {new Date(i.startedAt).toLocaleString(dateLocale(locale), { dateStyle: 'short', timeStyle: 'short' })}{i.sla !== 'ok' && <span className={i.sla === 'breached' ? 'late' : 'warn-text'}> · {tr(i.sla === 'breached' ? 'เกิน SLA' : 'ใกล้ครบ SLA', i.sla === 'breached' ? 'SLA breached' : 'Due soon')}</span>}</li>
            ))}</ul>}
        </section>
      )}
      {w.flow && (
        <details onToggle={(e) => setShowFlow(e.currentTarget.open)}>
          <summary>{tr('ดูบน Flow (ตัวเลข = งานที่รออยู่ ณ กล่องนั้น)', 'See it on the flow (number = items waiting at that box)')}</summary>
          {showFlow && <FlowProgress flow={w.flow} counts={counts} height={460} onStep={setStep} picked={step} />}
        </details>
      )}
    </div>
  );
}

const SLA: Record<string, [string, string]> = { ok: ['ปกติ', 'On track'], warning: ['ใกล้ครบกำหนด', 'Due soon'], breached: ['เกิน SLA', 'SLA breached'] };
const STATUS: Record<string, [string, string]> = { running: ['กำลังทำ', 'Running'], suspended: ['พักไว้', 'Suspended'], completed: ['เสร็จ', 'Completed'], cancelled: ['ยกเลิก', 'Cancelled'], failed: ['ล้มเหลว', 'Failed'] };
const ACTION: Record<string, [string, string]> = { retry: ['ลองใหม่', 'Retried'], skip: ['ข้ามพร้อมค่าที่กรอก', 'Skipped with manual values'], cancel: ['ยกเลิกงาน', 'Cancelled'] };

/** The time each step took, drawn on its box in the flow; the slowest is marked. */
function stepTimes(inst: InstanceView, tr: (th: string, en: string) => string): StepTimes {
  const out: StepTimes = new Map();
  for (const s of inst.timing.steps) out.set(s.nodeId, { text: `${formatDuration(s.seconds, tr)}${s.open ? ' …' : ''}`, slow: inst.timing.slowest?.nodeId === s.nodeId });
  return out;
}

/** Summary of one item: total time from the start of the flow, the slowest step, and time per step (wait before it was taken, then work). */
function ItemTimes({ inst, fmt }: { inst: InstanceView; fmt: (d: string | null) => string }) {
  const tr = useT();
  const t = inst.timing;
  const name = (id: string) => inst.flow.nodes.find((n) => n.id === id)?.label ?? id;
  const slowest = t.slowest;
  return (
    <div data-testid="item-timing">
      <div className="time-summary" aria-label={tr('สรุปเวลา', 'Time summary')}>
        <div><span className="small muted">{t.finished ? tr('ใช้เวลารวมทั้งหมด', 'Total time') : tr('ผ่านมาแล้ว (ยังไม่เสร็จ)', 'Elapsed so far (not finished)')}</span><b>{formatDuration(t.totalSeconds, tr)}</b></div>
        <div><span className="small muted">{tr('เริ่ม', 'Started')}</span><b className="small">{fmt(t.startedAt)}</b></div>
        <div><span className="small muted">{t.finished ? tr('จบ', 'Ended') : tr('สถานะ', 'Status')}</span><b className="small">{t.finished ? fmt(t.endedAt) : tr('ยังดำเนินอยู่', 'Still running')}</b></div>
        {slowest && <div><span className="small muted">{tr('ขั้นตอนที่ใช้เวลานานที่สุด', 'Slowest step')}</span><b className="small">{name(slowest.nodeId)} · {formatDuration(slowest.seconds, tr)}</b></div>}
      </div>
      {t.steps.length > 0 && (
        <table aria-label={tr('เวลาต่อขั้นตอนของงานนี้', 'Time per step of this item')} className="small">
          <thead><tr><th>{tr('ขั้นตอน', 'Step')}</th><th>{tr('เริ่มรอ', 'Available')}</th><th>{tr('รอก่อนมีคนรับ', 'Waiting to be taken')}</th><th>{tr('ลงมือทำ', 'Working')}</th><th>{tr('รวม', 'Total')}</th></tr></thead>
          <tbody>{t.steps.map((s) => (
            <tr key={s.nodeId} className={slowest?.nodeId === s.nodeId ? 'slowest' : ''}>
              <td>{name(s.nodeId)}{s.visits > 1 && <span className="muted"> ×{s.visits}</span>}{s.open && <span className="chip-now"> · {tr('อยู่ที่นี่', 'here now')}</span>}</td>
              <td>{fmt(s.availableAt)}</td>
              <td>{s.waitSeconds === null ? (s.open ? tr('ยังไม่มีคนรับ', 'not taken yet') : '—') : formatDuration(s.waitSeconds, tr)}</td>
              <td>{s.workSeconds === null ? (s.open ? tr('ยังไม่เสร็จ', 'in progress') : '—') : formatDuration(s.workSeconds, tr)}</td>
              <td><b>{formatDuration(s.seconds, tr)}{s.open ? ' …' : ''}</b></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

export function Operations() {
  const tr = useT();
  const [locale] = useLocale();
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleString(dateLocale(locale), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const dur = (s: number | null) => (s === null ? '—' : s < 3600 ? tr(`${Math.round(s / 60)} นาที`, `${Math.round(s / 60)} min`) : tr(`${(s / 3600).toFixed(1)} ชม.`, `${(s / 3600).toFixed(1)} h`));
  const sla = (k: string) => (SLA[k] ? tr(...SLA[k]!) : k);
  const status = (k: string) => (STATUS[k] ? tr(...STATUS[k]!) : k);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [instances, setInstances] = useState<InstanceRow[]>([]);
  const [tab, setTab] = useState('running');
  const [search, setSearch] = useState('');
  const [list, setList] = useState<InstanceRow[]>([]);
  const [open, setOpen] = useState<Incident | null>(null);
  const [detail, setDetail] = useState<IncidentDetail | null>(null);
  const [inst, setInst] = useState<InstanceView | null>(null);
  const [reason, setReason] = useState('');
  const [manual, setManual] = useState('{}');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, error: true });

  const load = async () => {
    try {
      const [d, i, n] = await Promise.all([
        api<Dashboard>('GET', '/api/ops/dashboard'),
        api<Incident[]>('GET', '/api/ops/incidents'),
        api<InstanceRow[]>('GET', '/api/ops/instances?status=running&limit=200'),
      ]);
      const s = await api<InstanceRow[]>('GET', '/api/ops/instances?status=suspended&limit=200');
      setDash(d); setIncidents(i); setInstances([...s, ...n]);
    } catch (e) { fail(e); }
  };
  useEffect(() => void load(), []);
  useLive(() => Promise.all([load(), loadList()]), true, ['work']);
  // The item list follows the tab and the search box (after a short pause while typing).
  const loadList = async (t = tab, q = search) => {
    try {
      const status = TABS.find((x) => x.id === t)!.status;
      setList(await api<InstanceRow[]>('GET', `/api/ops/instances?limit=200${status ? `&status=${status}` : ''}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`));
    } catch (e) { fail(e); }
  };
  useEffect(() => {
    const h = setTimeout(() => void loadList(tab, search), search ? 300 : 0);
    return () => clearTimeout(h);
  }, [tab, search]);

  const pick = async (x: Incident) => {
    setOpen(x); setReason(''); setManual('{}'); setDetail(null);
    try { setDetail(await api<IncidentDetail>('GET', `/api/ops/incidents/${x.id}`)); } catch (e) { fail(e); }
  };
  const resolve = async (action: 'retry' | 'skip' | 'cancel') => {
    if (!open) return;
    try {
      const body: Record<string, unknown> = { reason };
      if (action === 'skip') body.output = JSON.parse(manual || '{}');
      await api('POST', `/api/ops/incidents/${open.id}/${action}`, body);
      setMsg({ text: tr(`${ACTION[action]![0]}แล้ว: ${open.label} (${open.workflow})`, `${ACTION[action]![1]}: ${open.label} (${open.workflow})`) });
      setOpen(null);
      await load();
      await loadList();
    } catch (e) { fail(e); }
  };
  const showInstance = async (id: string) => {
    try { setInst(await api<InstanceView>('GET', `/api/ops/instances/${id}`)); } catch (e) { fail(e); }
  };
  const [instReason, setInstReason] = useState('');
  const act = async (id: string, action: 'suspend' | 'resume' | 'cancel') => {
    try {
      await api('POST', `/api/ops/instances/${id}/${action}`, { reason: instReason });
      setMsg({ text: action === 'suspend' ? tr('พักงานแล้ว', 'Suspended') : action === 'resume' ? tr('ให้งานทำต่อแล้ว', 'Resumed') : tr('ยกเลิกงานแล้ว', 'Cancelled') });
      setInstReason('');
      await load();
      await loadList();
      await showInstance(id);
    } catch (e) { fail(e); }
  };

  return (
    <section className="pad">
      <h2>{tr('ติดตามงานและจัดการข้อขัดข้อง', 'Track work and handle incidents')}</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}

      {dash && (
        <section aria-label={tr('ภาพรวม', 'Overview')} className="ops-grid">
          {dash.workflows.map((w) => (
            <div key={w.key} className="card wf-card" data-testid={`wf-${w.key}`}>
              <h3><code>{w.key}</code></h3>
              <div className="stats">
                <span>{tr('กำลังทำ', 'Running')} <b>{w.instances.running}</b></span>
                <span>{tr('พักไว้', 'Suspended')} <b>{w.instances.suspended}</b></span>
                <span>{tr('เสร็จ', 'Completed')} <b>{w.instances.completed}</b></span>
                <span className={w.openTasks.warning ? 'warn-text' : ''}>{tr('ใกล้ครบ SLA', 'Near SLA')} <b>{w.openTasks.warning}</b></span>
                <span className={w.openTasks.breached ? 'late' : ''}>{tr('เกิน SLA', 'SLA breached')} <b>{w.openTasks.breached}</b></span>
                <span className={w.openIncidents ? 'late' : ''}>{tr('ข้อขัดข้อง', 'Incidents')} <b>{w.openIncidents}</b></span>
              </div>
              <WaitingByStep w={w} items={instances} onOpen={showInstance} />
              <AiInsights workflow={w.key} />
              {w.steps.length > 0 && (
                <table aria-label={tr(`เวลาต่อขั้นตอน ${w.key}`, `Time per step ${w.key}`)} className="small">
                  <thead><tr><th>{tr('ขั้นตอน', 'Step')}</th><th>{tr('เสร็จแล้ว', 'Done')}</th><th>{tr('เฉลี่ย', 'Average')}</th><th>{tr('นานสุด', 'Longest')}</th></tr></thead>
                  <tbody>{w.steps.slice(0, 5).map((s) => <tr key={s.nodeId}><td>{s.nodeId}</td><td>{s.completed}</td><td>{dur(s.avgSeconds)}</td><td>{dur(s.maxSeconds)}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          ))}
          <div className="card">
            <h3>{tr('งานค้างตามทีม', 'Open work by team')}</h3>
            <table aria-label={tr('งานค้างตามทีม', 'Open work by team')} className="small">
              <thead><tr><th>{tr('ทีม', 'Team')}</th><th>{tr('ค้าง', 'Open')}</th><th>{tr('ยังไม่มีผู้รับ', 'Unclaimed')}</th><th>{tr('เกิน SLA', 'SLA breached')}</th></tr></thead>
              <tbody>
                {dash.teams.length === 0 && <tr><td colSpan={4} className="muted">{tr('ไม่มีงานค้าง', 'No open work')}</td></tr>}
                {dash.teams.map((t) => <tr key={t.team}><td>{t.team}</td><td>{t.open}</td><td>{t.unclaimed}</td><td className={t.breached ? 'late' : ''}>{t.breached}</td></tr>)}
              </tbody>
            </table>
            {dash.integrations.length > 0 && <>
              <h3>{tr('การเชื่อมต่อ 24 ชม.', 'Connections, last 24 h')}</h3>
              <ul className="small">{dash.integrations.map((c) => <li key={c.connector}>{c.connector}: {tr(`${c.calls24h} ครั้ง, ล้มเหลว ${c.failed24h}`, `${c.calls24h} calls, ${c.failed24h} failed`)} ({Math.round(c.errorRate * 100)}%)</li>)}</ul>
            </>}
          </div>
        </section>
      )}

      <h3>{tr('ข้อขัดข้องที่รอจัดการ', 'Incidents to handle')} ({incidents.length})</h3>
      <table aria-label={tr('ข้อขัดข้อง', 'Incidents')}>
        <thead><tr><th>{tr('เมื่อ', 'When')}</th><th>Workflow</th><th>{tr('งาน', 'Item')}</th><th>{tr('ขั้นตอน', 'Step')}</th><th>{tr('สาเหตุ', 'Cause')}</th><th>{tr('ลองแล้ว', 'Attempts')}</th><th /></tr></thead>
        <tbody>
          {incidents.length === 0 && <tr><td colSpan={7} className="muted">{tr('ไม่มีข้อขัดข้อง', 'No incidents')}</td></tr>}
          {incidents.map((x) => (
            <tr key={x.id} className={open?.id === x.id ? 'sel' : ''}>
              <td>{fmt(x.createdAt)}</td><td><code>{x.workflow}</code></td>
              <td className="mono"><a href="#/ops" onClick={(e) => { e.preventDefault(); void showInstance(x.instanceId); }}>{x.businessKey ?? x.instanceId.slice(0, 8)}</a></td>
              <td>{x.label}</td><td className="error">{x.message}</td><td>{x.attempts ?? (x.kind === 'loop_guard' ? tr('วนซ้ำเกินกำหนด', 'Loop limit exceeded') : '—')}</td>
              <td><button onClick={() => pick(x)}>{tr('จัดการ', 'Handle')}</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {open && (
        <section className="card" aria-label={tr('จัดการข้อขัดข้อง', 'Handle incident')}>
          <h3>{open.label} · <code>{open.workflow}</code></h3>
          <p className="error">{open.message}</p>
          {detail && detail.calls.length > 0 && (
            <details open>
              <summary>{tr('การเรียกระบบภายนอกล่าสุด (ข้อมูลลับถูกปิดไว้)', 'Latest external calls (secrets are masked)')}</summary>
              <ul className="small mono">{detail.calls.map((c, i) => <li key={i}>#{c.attempt} {c.method} {c.url} → {c.status ?? c.error} <span className="muted">{JSON.stringify(c.request)}</span></li>)}</ul>
            </details>
          )}
          <label className="stack">{tr('เหตุผล (บันทึกใน Audit)', 'Reason (recorded in the audit log)')}<input aria-label={tr('เหตุผล', 'Reason')} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {open.kind === 'service' && <label className="stack">{tr('ค่าที่กรอกเอง เมื่อข้ามขั้นตอนนี้ (JSON)', 'Manual values when skipping this step (JSON)')}<textarea aria-label={tr('ค่าที่กรอกเอง', 'Manual values')} rows={2} value={manual} onChange={(e) => setManual(e.target.value)} /></label>}
          <div className="row">
            <button className="primary" disabled={!reason.trim()} onClick={() => resolve('retry')}>{tr('ลองใหม่', 'Retry')}</button>
            {open.kind === 'service' && <button disabled={!reason.trim()} onClick={() => resolve('skip')}>{tr('ข้ามพร้อมค่าที่กรอก', 'Skip with manual values')}</button>}
            <button disabled={!reason.trim()} onClick={() => resolve('cancel')}>{tr('ยกเลิกงานนี้', 'Cancel this item')}</button>
            <button onClick={() => setOpen(null)}>{tr('ปิด', 'Close')}</button>
          </div>
        </section>
      )}

      <h3>{tr('งานทั้งหมด', 'All work')}</h3>
      <div className="status-tabs" role="tablist" aria-label={tr('สถานะงาน', 'Work status')}>
        {TABS.map((x) => <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'active' : ''} onClick={() => setTab(x.id)}>{tr(x.th, x.en)}</button>)}
        <input type="search" aria-label={tr('ค้นหางาน', 'Search work')} placeholder={tr('ค้นหา: ชื่องาน รหัส หรือค่าที่กรอก', 'Search: title, id or filled-in value')} value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <table aria-label={tab === 'running' ? tr('งานที่กำลังทำ', 'Work in progress') : tr('รายการงาน', 'Work list')}>
        <thead><tr><th>{tr('งาน', 'Item')}</th><th>Workflow</th><th>{tr('สถานะ', 'Status')}</th><th>{tr('อยู่ที่', 'At')}</th><th>SLA</th><th>{tr('เริ่ม', 'Started')}</th><th>{tr('เสร็จ', 'Finished')}</th><th>{tr('ใช้เวลา', 'Duration')}</th><th /></tr></thead>
        <tbody>
          {list.length === 0 && <tr><td colSpan={9} className="muted">{search.trim() ? tr('ไม่พบงานที่ตรงกับคำค้น', 'No work matches the search') : tab === 'running' ? tr('ไม่มีงานที่กำลังทำ', 'No work in progress') : tr('ไม่มีงานในสถานะนี้', 'No work with this status')}</td></tr>}
          {list.map((i) => (
            <tr key={i.id}>
              <td><a href="#/ops" onClick={(e) => { e.preventDefault(); void showInstance(i.id); }}>{i.title ?? i.id.slice(0, 8)}</a>{i.title && <div className="small muted mono">{i.id.slice(0, 8)}</div>}</td>
              <td><code>{i.workflow}</code> #{i.release}</td><td>{status(i.status)}</td><td>{i.atLabels.join(', ') || '—'}</td>
              <td className={i.sla === 'breached' ? 'late' : i.sla === 'warning' ? 'warn-text' : ''}>{sla(i.sla)}</td><td>{fmt(i.startedAt)}</td>
              <td>{fmt(i.endedAt)}</td><td title={i.endedAt ? undefined : tr('นับถึงตอนนี้', 'Counted up to now')}>{formatDuration(i.totalSeconds, tr)}{!i.endedAt && ' …'}</td>
              <td><button onClick={() => showInstance(i.id)}>{tr('ดูเส้นทาง', 'View path')}</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {inst && (
        <section className="card" aria-label={tr('เส้นทางของงาน', 'Path of the item')}>
          <h3>{inst.title ?? `${tr('งาน', 'Item')} ${inst.id.slice(0, 8)}`}{inst.title && <span className="muted mono small"> {inst.id.slice(0, 8)}</span>} · <code>{inst.workflow}</code> · {status(inst.status)}</h3>
          <p>{tr('อยู่ที่', 'At')}: {inst.at.map((a) => a.label).join(', ') || '—'}</p>
          {(inst.status === 'running' || inst.status === 'suspended') && (
            <div className="row">
              <input aria-label={tr('เหตุผลของการสั่งงาน', 'Reason for the action')} placeholder={tr('เหตุผล (บันทึกใน Audit)', 'Reason (recorded in the audit log)')} value={instReason} onChange={(e) => setInstReason(e.target.value)} />
              {inst.status === 'running' && <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'suspend')}>{tr('พักงาน', 'Suspend')}</button>}
              {inst.status === 'suspended' && <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'resume')}>{tr('ทำต่อ', 'Resume')}</button>}
              <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'cancel')}>{tr('ยกเลิกงาน', 'Cancel item')}</button>
            </div>
          )}
          <ItemTimes inst={inst} fmt={fmt} />
          <FlowProgress flow={inst.flow} times={stepTimes(inst, tr)} height={460} />
          <p className="small muted flow-legend">
            <span className="chip done">✓ {tr('ผ่านแล้ว', 'Done')}</span> <span className="chip now">{tr('อยู่ที่นี่', 'Here now')}</span> <span>{tr('เส้นเขียว = ทางที่งานนี้เดินผ่าน', 'Green line = the path this item took')}</span> <span>⏱ {tr('= เวลาที่ใช้ในขั้นตอนนั้น (แดง = นานที่สุด)', '= time spent at that step (red = the slowest)')}</span>
          </p>
          <table aria-label={tr('ขั้นตอนของงาน', 'Steps of the item')} className="small">
            <thead><tr><th>{tr('ขั้นตอน', 'Step')}</th><th>{tr('ทีม', 'Team')}</th><th>{tr('ผู้รับ', 'Assignee')}</th><th>{tr('สถานะ', 'Status')}</th><th>SLA</th><th>{tr('กำหนด', 'Due')}</th></tr></thead>
            <tbody>{inst.tasks.map((t) => (
              <tr key={t.id}><td>{t.label}</td><td>{t.team ?? '—'}</td><td>{t.claimedBy ?? t.completedBy ?? '—'}</td><td>{t.status}</td><td>{sla(t.sla)}</td><td>{fmt(t.dueAt)}</td></tr>
            ))}</tbody>
          </table>
          <ol className="small timeline">{inst.timeline.map((e, i) => <li key={i}>{fmt(e.at)} · {e.type}{e.label ? ` · ${e.label}` : ''} · {e.actor}{e.reason ? ` · ${tr('เหตุผล', 'Reason')}: ${e.reason}` : ''}</li>)}</ol>
        </section>
      )}
    </section>
  );
}
