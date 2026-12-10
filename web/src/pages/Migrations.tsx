import { useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Moving running work to another release (Phase 5, AT-22): write a plan, simulate it on every
 * instance that would move, have someone else approve it, then move instances one at a time.
 */

interface Plan {
  id: string; workflow: string; fromRelease: number; toRelease: number; nodeMap: Record<string, string>; transform: unknown[];
  note: string | null; status: 'proposed' | 'approved' | 'rejected'; createdBy: string; decidedBy: string | null; migrated: number;
}
interface SimInstance {
  instanceId: string; businessKey: string | null; status: string; moves: Array<{ from: string; to: string }>;
  writes: Array<{ path: string; old: unknown; value: unknown }>; problems: string[];
}
interface Simulation { plan: Plan; problems: string[]; instances: SimInstance[] }

const STATUS_TH = { proposed: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ' };
const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

export function Migrations({ me, canApprove, canEdit }: { me: string; canApprove: boolean; canEdit: boolean }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [sim, setSim] = useState<Simulation | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [form, setForm] = useState({ workflow: '', fromRelease: '1', toRelease: '2', nodeMap: '{}', transform: '[]', note: '' });
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, error: true });
  const load = () => api<Plan[]>('GET', '/api/migrations').then(setPlans).catch(fail);
  useEffect(() => void load(), []);

  const simulate = async (id: string) => {
    try { setSim(await api<Simulation>('GET', `/api/migrations/${id}/simulate`)); } catch (e) { fail(e); }
  };
  const create = async () => {
    try {
      const r = await api<{ plan: Plan; problems: string[] }>('POST', '/api/migrations', {
        workflow: form.workflow, fromRelease: Number(form.fromRelease), toRelease: Number(form.toRelease),
        nodeMap: JSON.parse(form.nodeMap || '{}'), transform: JSON.parse(form.transform || '[]'), note: form.note || undefined,
      });
      setMsg({ text: r.problems.length ? `บันทึกแผนแล้ว แต่มีข้อสังเกต: ${r.problems.join(' · ')}` : 'บันทึกแผนแล้ว' });
      await load();
      await simulate(r.plan.id);
    } catch (e) { fail(e); }
  };
  const review = async (p: Plan, decision: 'approve' | 'reject') => {
    try {
      await api('POST', `/api/migrations/${p.id}/review`, { decision });
      setMsg({ text: decision === 'approve' ? 'อนุมัติแผนแล้ว' : 'ไม่อนุมัติแผน' });
      await load();
      if (sim?.plan.id === p.id) await simulate(p.id);
    } catch (e) { fail(e); }
  };
  const move = async (planId: string, instanceId: string) => {
    try {
      await api('POST', `/api/migrations/${planId}/instances/${instanceId}`);
      setMsg({ text: `ย้ายงาน ${instanceId.slice(0, 8)} แล้ว` });
      await load();
      await simulate(planId);
    } catch (e) { fail(e); }
  };

  return (
    <section className="pad">
      <h2>ย้ายงานที่ค้างไปเวอร์ชันใหม่</h2>
      <p className="muted">งานที่เริ่มแล้วจะทำต่อบนเวอร์ชันเดิมเสมอ หน้านี้ใช้ย้ายงานไปเวอร์ชันใหม่ทีละรายการ: เขียนแผน → จำลองผล → ผู้อื่นอนุมัติ → ย้ายทีละงาน</p>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}

      <table aria-label="แผนการย้ายงาน">
        <thead><tr><th>Workflow</th><th>จาก → ไป</th><th>Node Map</th><th>หมายเหตุ</th><th>สถานะ</th><th>ย้ายแล้ว</th><th /></tr></thead>
        <tbody>
          {plans.length === 0 && <tr><td colSpan={7} className="muted">ยังไม่มีแผน</td></tr>}
          {plans.map((p) => (
            <tr key={p.id}>
              <td><code>{p.workflow}</code></td>
              <td>Release #{p.fromRelease} → #{p.toRelease}</td>
              <td className="mono">{Object.entries(p.nodeMap).map(([a, b]) => `${a} → ${b}`).join(', ') || '—'}</td>
              <td>{p.note ?? '—'}</td>
              <td>{STATUS_TH[p.status]}{p.decidedBy ? ` (${p.decidedBy})` : ''}</td>
              <td>{p.migrated}</td>
              <td className="row">
                <button onClick={() => simulate(p.id)}>จำลองผล</button>
                {canApprove && p.status === 'proposed' && p.createdBy !== me && <>
                  <button onClick={() => review(p, 'reject')}>ไม่อนุมัติ</button>
                  <button className="primary" onClick={() => review(p, 'approve')}>อนุมัติแผน</button>
                </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {sim && (
        <section aria-label="ผลการจำลอง" className="card">
          <h3>ผลการจำลอง: <code>{sim.plan.workflow}</code> Release #{sim.plan.fromRelease} → #{sim.plan.toRelease}</h3>
          {sim.problems.length > 0 && <ul className="impact-list">{sim.problems.map((x) => <li key={x} className="del">{x}</li>)}</ul>}
          <table aria-label="งานที่จะย้าย">
            <thead><tr><th>งาน</th><th>สถานะ</th><th>ขั้นตอน</th><th>ข้อมูลที่แปลง</th><th>ผล</th><th /></tr></thead>
            <tbody>
              {sim.instances.length === 0 && <tr><td colSpan={6} className="muted">ไม่มีงานที่ค้างบน Release นี้</td></tr>}
              {sim.instances.map((i) => (
                <tr key={i.instanceId}>
                  <td className="mono">{i.businessKey ?? i.instanceId.slice(0, 8)}</td>
                  <td>{i.status}</td>
                  <td>{i.moves.map((m) => (m.from === m.to ? m.from : `${m.from} → ${m.to}`)).join(', ') || '—'}</td>
                  <td>{i.writes.map((w) => `${w.path}: ${show(w.old)} → ${show(w.value)}`).join(', ') || '—'}</td>
                  <td>{i.problems.length ? <span className="error">{i.problems.join(' · ')}</span> : <span className="ok">ย้ายได้</span>}</td>
                  <td>{canEdit && sim.plan.status === 'approved' && !i.problems.length && <button onClick={() => move(sim.plan.id, i.instanceId)}>ย้ายงานนี้</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {canEdit && <>
        <h3>เขียนแผนใหม่</h3>
        <div className="row">
          <input aria-label="Workflow" placeholder="workflow key" value={form.workflow} onChange={(e) => setForm({ ...form, workflow: e.target.value })} />
          <label>จาก Release <input aria-label="จาก Release" type="number" min={1} value={form.fromRelease} onChange={(e) => setForm({ ...form, fromRelease: e.target.value })} /></label>
          <label>ไป Release <input aria-label="ไป Release" type="number" min={1} value={form.toRelease} onChange={(e) => setForm({ ...form, toRelease: e.target.value })} /></label>
          <input aria-label="หมายเหตุ" placeholder="เหตุผล" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </div>
        <div className="row">
          <label className="stack">Node Map (JSON: ขั้นตอนเดิม → ขั้นตอนใหม่)<textarea aria-label="Node Map" rows={3} value={form.nodeMap} onChange={(e) => setForm({ ...form, nodeMap: e.target.value })} /></label>
          <label className="stack">แปลงข้อมูล (Mapping rules JSON)<textarea aria-label="แปลงข้อมูล" rows={3} value={form.transform} onChange={(e) => setForm({ ...form, transform: e.target.value })} /></label>
        </div>
        <button className="primary" onClick={create}>บันทึกแผนและจำลองผล</button>
      </>}
    </section>
  );
}
