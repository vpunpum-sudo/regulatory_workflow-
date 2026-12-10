import { useEffect, useState } from 'react';
import { api } from '../api';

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
interface InstanceRow { id: string; businessKey: string | null; status: string; workflow: string; release: number; startedAt: string; at: string[]; openIncidents: number; sla: string }
interface InstanceView {
  id: string; workflow: string; status: string;
  at: Array<{ nodeId: string; label: string }>;
  tasks: Array<{ id: string; label: string; status: string; sla: string; dueAt: string | null; team: string | null; claimedBy: string | null; createdAt: string; completedBy: string | null }>;
  timeline: Array<{ type: string; label: string | null; actor: string; at: string; reason: string | null }>;
}

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const dur = (s: number | null) => (s === null ? '—' : s < 3600 ? `${Math.round(s / 60)} นาที` : `${(s / 3600).toFixed(1)} ชม.`);
const SLA_TH: Record<string, string> = { ok: 'ปกติ', warning: 'ใกล้ครบกำหนด', breached: 'เกิน SLA' };
const STATUS_TH: Record<string, string> = { running: 'กำลังทำ', suspended: 'พักไว้', completed: 'เสร็จ', cancelled: 'ยกเลิก', failed: 'ล้มเหลว' };
const ACTION_TH: Record<string, string> = { retry: 'ลองใหม่', skip: 'ข้ามพร้อมค่าที่กรอก', cancel: 'ยกเลิกงาน' };

export function Operations() {
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [instances, setInstances] = useState<InstanceRow[]>([]);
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
        api<InstanceRow[]>('GET', '/api/ops/instances?status=running'),
      ]);
      const s = await api<InstanceRow[]>('GET', '/api/ops/instances?status=suspended');
      setDash(d); setIncidents(i); setInstances([...s, ...n]);
    } catch (e) { fail(e); }
  };
  useEffect(() => void load(), []);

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
      setMsg({ text: `${ACTION_TH[action]}แล้ว: ${open.label} (${open.workflow})` });
      setOpen(null);
      await load();
    } catch (e) { fail(e); }
  };
  const showInstance = async (id: string) => {
    try { setInst(await api<InstanceView>('GET', `/api/ops/instances/${id}`)); } catch (e) { fail(e); }
  };
  const [instReason, setInstReason] = useState('');
  const act = async (id: string, action: 'suspend' | 'resume' | 'cancel') => {
    try {
      await api('POST', `/api/ops/instances/${id}/${action}`, { reason: instReason });
      setMsg({ text: action === 'suspend' ? 'พักงานแล้ว' : action === 'resume' ? 'ให้งานทำต่อแล้ว' : 'ยกเลิกงานแล้ว' });
      setInstReason('');
      await load();
      await showInstance(id);
    } catch (e) { fail(e); }
  };

  return (
    <section className="pad">
      <h2>ติดตามงานและจัดการข้อขัดข้อง</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}

      {dash && (
        <section aria-label="ภาพรวม" className="ops-grid">
          {dash.workflows.map((w) => (
            <div key={w.key} className="card" data-testid={`wf-${w.key}`}>
              <h3><code>{w.key}</code></h3>
              <div className="stats">
                <span>กำลังทำ <b>{w.instances.running}</b></span>
                <span>พักไว้ <b>{w.instances.suspended}</b></span>
                <span>เสร็จ <b>{w.instances.completed}</b></span>
                <span className={w.openTasks.warning ? 'warn-text' : ''}>ใกล้ครบ SLA <b>{w.openTasks.warning}</b></span>
                <span className={w.openTasks.breached ? 'late' : ''}>เกิน SLA <b>{w.openTasks.breached}</b></span>
                <span className={w.openIncidents ? 'late' : ''}>ข้อขัดข้อง <b>{w.openIncidents}</b></span>
              </div>
              {w.steps.length > 0 && (
                <table aria-label={`เวลาต่อขั้นตอน ${w.key}`} className="small">
                  <thead><tr><th>ขั้นตอน</th><th>เสร็จแล้ว</th><th>เฉลี่ย</th><th>นานสุด</th></tr></thead>
                  <tbody>{w.steps.slice(0, 5).map((s) => <tr key={s.nodeId}><td>{s.nodeId}</td><td>{s.completed}</td><td>{dur(s.avgSeconds)}</td><td>{dur(s.maxSeconds)}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          ))}
          <div className="card">
            <h3>งานค้างตามทีม</h3>
            <table aria-label="งานค้างตามทีม" className="small">
              <thead><tr><th>ทีม</th><th>ค้าง</th><th>ยังไม่มีผู้รับ</th><th>เกิน SLA</th></tr></thead>
              <tbody>
                {dash.teams.length === 0 && <tr><td colSpan={4} className="muted">ไม่มีงานค้าง</td></tr>}
                {dash.teams.map((t) => <tr key={t.team}><td>{t.team}</td><td>{t.open}</td><td>{t.unclaimed}</td><td className={t.breached ? 'late' : ''}>{t.breached}</td></tr>)}
              </tbody>
            </table>
            {dash.integrations.length > 0 && <>
              <h3>การเชื่อมต่อ 24 ชม.</h3>
              <ul className="small">{dash.integrations.map((c) => <li key={c.connector}>{c.connector}: {c.calls24h} ครั้ง, ล้มเหลว {c.failed24h} ({Math.round(c.errorRate * 100)}%)</li>)}</ul>
            </>}
          </div>
        </section>
      )}

      <h3>ข้อขัดข้องที่รอจัดการ ({incidents.length})</h3>
      <table aria-label="ข้อขัดข้อง">
        <thead><tr><th>เมื่อ</th><th>Workflow</th><th>งาน</th><th>ขั้นตอน</th><th>สาเหตุ</th><th>ลองแล้ว</th><th /></tr></thead>
        <tbody>
          {incidents.length === 0 && <tr><td colSpan={7} className="muted">ไม่มีข้อขัดข้อง</td></tr>}
          {incidents.map((x) => (
            <tr key={x.id} className={open?.id === x.id ? 'sel' : ''}>
              <td>{fmt(x.createdAt)}</td><td><code>{x.workflow}</code></td>
              <td className="mono"><a href="#/ops" onClick={(e) => { e.preventDefault(); void showInstance(x.instanceId); }}>{x.businessKey ?? x.instanceId.slice(0, 8)}</a></td>
              <td>{x.label}</td><td className="error">{x.message}</td><td>{x.attempts ?? (x.kind === 'loop_guard' ? 'วนซ้ำเกินกำหนด' : '—')}</td>
              <td><button onClick={() => pick(x)}>จัดการ</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {open && (
        <section className="card" aria-label="จัดการข้อขัดข้อง">
          <h3>{open.label} · <code>{open.workflow}</code></h3>
          <p className="error">{open.message}</p>
          {detail && detail.calls.length > 0 && (
            <details open>
              <summary>การเรียกระบบภายนอกล่าสุด (ข้อมูลลับถูกปิดไว้)</summary>
              <ul className="small mono">{detail.calls.map((c, i) => <li key={i}>#{c.attempt} {c.method} {c.url} → {c.status ?? c.error} <span className="muted">{JSON.stringify(c.request)}</span></li>)}</ul>
            </details>
          )}
          <label className="stack">เหตุผล (บันทึกใน Audit)<input aria-label="เหตุผล" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {open.kind === 'service' && <label className="stack">ค่าที่กรอกเอง เมื่อข้ามขั้นตอนนี้ (JSON)<textarea aria-label="ค่าที่กรอกเอง" rows={2} value={manual} onChange={(e) => setManual(e.target.value)} /></label>}
          <div className="row">
            <button className="primary" disabled={!reason.trim()} onClick={() => resolve('retry')}>ลองใหม่</button>
            {open.kind === 'service' && <button disabled={!reason.trim()} onClick={() => resolve('skip')}>ข้ามพร้อมค่าที่กรอก</button>}
            <button disabled={!reason.trim()} onClick={() => resolve('cancel')}>ยกเลิกงานนี้</button>
            <button onClick={() => setOpen(null)}>ปิด</button>
          </div>
        </section>
      )}

      <h3>งานที่กำลังทำ</h3>
      <table aria-label="งานที่กำลังทำ">
        <thead><tr><th>งาน</th><th>Workflow</th><th>สถานะ</th><th>อยู่ที่</th><th>SLA</th><th>เริ่ม</th><th /></tr></thead>
        <tbody>
          {instances.length === 0 && <tr><td colSpan={7} className="muted">ไม่มีงานที่กำลังทำ</td></tr>}
          {instances.map((i) => (
            <tr key={i.id}>
              <td className="mono"><a href="#/ops" onClick={(e) => { e.preventDefault(); void showInstance(i.id); }}>{i.businessKey ?? i.id.slice(0, 8)}</a></td>
              <td><code>{i.workflow}</code> #{i.release}</td><td>{STATUS_TH[i.status] ?? i.status}</td><td>{i.at.join(', ') || '—'}</td>
              <td className={i.sla === 'breached' ? 'late' : i.sla === 'warning' ? 'warn-text' : ''}>{SLA_TH[i.sla]}</td><td>{fmt(i.startedAt)}</td>
              <td><button onClick={() => showInstance(i.id)}>ดูเส้นทาง</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {inst && (
        <section className="card" aria-label="เส้นทางของงาน">
          <h3>งาน {inst.id.slice(0, 8)} · <code>{inst.workflow}</code> · {STATUS_TH[inst.status] ?? inst.status}</h3>
          <p>อยู่ที่: {inst.at.map((a) => a.label).join(', ') || '—'}</p>
          {(inst.status === 'running' || inst.status === 'suspended') && (
            <div className="row">
              <input aria-label="เหตุผลของการสั่งงาน" placeholder="เหตุผล (บันทึกใน Audit)" value={instReason} onChange={(e) => setInstReason(e.target.value)} />
              {inst.status === 'running' && <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'suspend')}>พักงาน</button>}
              {inst.status === 'suspended' && <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'resume')}>ทำต่อ</button>}
              <button disabled={!instReason.trim()} onClick={() => act(inst.id, 'cancel')}>ยกเลิกงาน</button>
            </div>
          )}
          <table aria-label="ขั้นตอนของงาน" className="small">
            <thead><tr><th>ขั้นตอน</th><th>ทีม</th><th>ผู้รับ</th><th>สถานะ</th><th>SLA</th><th>กำหนด</th></tr></thead>
            <tbody>{inst.tasks.map((t) => (
              <tr key={t.id}><td>{t.label}</td><td>{t.team ?? '—'}</td><td>{t.claimedBy ?? t.completedBy ?? '—'}</td><td>{t.status}</td><td>{SLA_TH[t.sla]}</td><td>{fmt(t.dueAt)}</td></tr>
            ))}</tbody>
          </table>
          <ol className="small timeline">{inst.timeline.map((e, i) => <li key={i}>{fmt(e.at)} · {e.type}{e.label ? ` · ${e.label}` : ''} · {e.actor}{e.reason ? ` · เหตุผล: ${e.reason}` : ''}</li>)}</ol>
        </section>
      )}
    </section>
  );
}
