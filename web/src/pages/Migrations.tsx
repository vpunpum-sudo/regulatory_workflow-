import { useEffect, useState } from 'react';
import { api } from '../api';
import { useT } from '../locale';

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

const STATUS: Record<Plan['status'], [string, string]> = { proposed: ['รออนุมัติ', 'Awaiting approval'], approved: ['อนุมัติแล้ว', 'Approved'], rejected: ['ไม่อนุมัติ', 'Rejected'] };
const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

export function Migrations({ me, canApprove, canEdit }: { me: string; canApprove: boolean; canEdit: boolean }) {
  const t = useT();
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
      setMsg({ text: r.problems.length ? t(`บันทึกแผนแล้ว แต่มีข้อสังเกต: ${r.problems.join(' · ')}`, `Plan saved, with remarks: ${r.problems.join(' · ')}`) : t('บันทึกแผนแล้ว', 'Plan saved') });
      await load();
      await simulate(r.plan.id);
    } catch (e) { fail(e); }
  };
  const review = async (p: Plan, decision: 'approve' | 'reject') => {
    try {
      await api('POST', `/api/migrations/${p.id}/review`, { decision });
      setMsg({ text: decision === 'approve' ? t('อนุมัติแผนแล้ว', 'Plan approved') : t('ไม่อนุมัติแผน', 'Plan rejected') });
      await load();
      if (sim?.plan.id === p.id) await simulate(p.id);
    } catch (e) { fail(e); }
  };
  const move = async (planId: string, instanceId: string) => {
    try {
      await api('POST', `/api/migrations/${planId}/instances/${instanceId}`);
      setMsg({ text: t(`ย้ายงาน ${instanceId.slice(0, 8)} แล้ว`, `Moved instance ${instanceId.slice(0, 8)}`) });
      await load();
      await simulate(planId);
    } catch (e) { fail(e); }
  };

  return (
    <section className="pad">
      <h2>{t('ย้ายงานที่ค้างไปเวอร์ชันใหม่', 'Move open work to a new release')}</h2>
      <p className="muted">{t('งานที่เริ่มแล้วจะทำต่อบนเวอร์ชันเดิมเสมอ หน้านี้ใช้ย้ายงานไปเวอร์ชันใหม่ทีละรายการ: เขียนแผน → จำลองผล → ผู้อื่นอนุมัติ → ย้ายทีละงาน', 'Work that has started always continues on its original release. Use this page to move work to a new release one item at a time: write a plan → simulate → someone else approves → move each item.')}</p>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}

      <table aria-label={t('แผนการย้ายงาน', 'Migration plans')}>
        <thead><tr><th>Workflow</th><th>{t('จาก → ไป', 'From → to')}</th><th>Node Map</th><th>{t('หมายเหตุ', 'Note')}</th><th>{t('สถานะ', 'Status')}</th><th>{t('ย้ายแล้ว', 'Moved')}</th><th /></tr></thead>
        <tbody>
          {plans.length === 0 && <tr><td colSpan={7} className="muted">{t('ยังไม่มีแผน', 'No plans yet')}</td></tr>}
          {plans.map((p) => (
            <tr key={p.id}>
              <td><code>{p.workflow}</code></td>
              <td>Release #{p.fromRelease} → #{p.toRelease}</td>
              <td className="mono">{Object.entries(p.nodeMap).map(([a, b]) => `${a} → ${b}`).join(', ') || '—'}</td>
              <td>{p.note ?? '—'}</td>
              <td>{t(...STATUS[p.status])}{p.decidedBy ? ` (${p.decidedBy})` : ''}</td>
              <td>{p.migrated}</td>
              <td className="row">
                <button onClick={() => simulate(p.id)}>{t('จำลองผล', 'Simulate')}</button>
                {canApprove && p.status === 'proposed' && p.createdBy !== me && <>
                  <button onClick={() => review(p, 'reject')}>{t('ไม่อนุมัติ', 'Reject')}</button>
                  <button className="primary" onClick={() => review(p, 'approve')}>{t('อนุมัติแผน', 'Approve plan')}</button>
                </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {sim && (
        <section aria-label={t('ผลการจำลอง', 'Simulation result')} className="card">
          <h3>{t('ผลการจำลอง', 'Simulation result')}: <code>{sim.plan.workflow}</code> Release #{sim.plan.fromRelease} → #{sim.plan.toRelease}</h3>
          {sim.problems.length > 0 && <ul className="impact-list">{sim.problems.map((x) => <li key={x} className="del">{x}</li>)}</ul>}
          <table aria-label={t('งานที่จะย้าย', 'Work to move')}>
            <thead><tr><th>{t('งาน', 'Item')}</th><th>{t('สถานะ', 'Status')}</th><th>{t('ขั้นตอน', 'Steps')}</th><th>{t('ข้อมูลที่แปลง', 'Converted data')}</th><th>{t('ผล', 'Result')}</th><th /></tr></thead>
            <tbody>
              {sim.instances.length === 0 && <tr><td colSpan={6} className="muted">{t('ไม่มีงานที่ค้างบน Release นี้', 'No open work on this release')}</td></tr>}
              {sim.instances.map((i) => (
                <tr key={i.instanceId}>
                  <td className="mono">{i.businessKey ?? i.instanceId.slice(0, 8)}</td>
                  <td>{i.status}</td>
                  <td>{i.moves.map((m) => (m.from === m.to ? m.from : `${m.from} → ${m.to}`)).join(', ') || '—'}</td>
                  <td>{i.writes.map((w) => `${w.path}: ${show(w.old)} → ${show(w.value)}`).join(', ') || '—'}</td>
                  <td>{i.problems.length ? <span className="error">{i.problems.join(' · ')}</span> : <span className="ok">{t('ย้ายได้', 'Can move')}</span>}</td>
                  <td>{canEdit && sim.plan.status === 'approved' && !i.problems.length && <button onClick={() => move(sim.plan.id, i.instanceId)}>{t('ย้ายงานนี้', 'Move this item')}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {canEdit && <>
        <h3>{t('เขียนแผนใหม่', 'Write a new plan')}</h3>
        <div className="row">
          <input aria-label="Workflow" placeholder="workflow key" value={form.workflow} onChange={(e) => setForm({ ...form, workflow: e.target.value })} />
          <label>{t('จาก Release', 'From release')} <input aria-label={t('จาก Release', 'From release')} type="number" min={1} value={form.fromRelease} onChange={(e) => setForm({ ...form, fromRelease: e.target.value })} /></label>
          <label>{t('ไป Release', 'To release')} <input aria-label={t('ไป Release', 'To release')} type="number" min={1} value={form.toRelease} onChange={(e) => setForm({ ...form, toRelease: e.target.value })} /></label>
          <input aria-label={t('หมายเหตุ', 'Note')} placeholder={t('เหตุผล', 'Reason')} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </div>
        <div className="row">
          <label className="stack">{t('Node Map (JSON: ขั้นตอนเดิม → ขั้นตอนใหม่)', 'Node Map (JSON: old step → new step)')}<textarea aria-label="Node Map" rows={3} value={form.nodeMap} onChange={(e) => setForm({ ...form, nodeMap: e.target.value })} /></label>
          <label className="stack">{t('แปลงข้อมูล (Mapping rules JSON)', 'Data conversion (mapping rules JSON)')}<textarea aria-label={t('แปลงข้อมูล', 'Data conversion')} rows={3} value={form.transform} onChange={(e) => setForm({ ...form, transform: e.target.value })} /></label>
        </div>
        <button className="primary" onClick={create}>{t('บันทึกแผนและจำลองผล', 'Save plan and simulate')}</button>
      </>}
    </section>
  );
}
