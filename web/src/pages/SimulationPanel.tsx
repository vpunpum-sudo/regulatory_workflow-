import { useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Simulation in the Builder (Phase 5): try a case on the saved version, keep cases as the
 * workflow's regression suite, run the whole suite. Runs leave no work behind.
 */

interface Step { index: number; step: string; ok: boolean; message?: string }
export interface SimReport {
  case: string; passed: boolean; steps: Step[]; status: string; outcome: string | null; visited: string[];
  openTasks: string[]; incidents: string[]; elapsedMinutes: number;
}
interface Case { name: string; body: unknown }
interface Suite { workflow: string; total: number; passed: number; results: Array<{ case: string; passed: boolean; report: SimReport }> }

const TEMPLATE = {
  name: 'กรณีทดสอบใหม่',
  input: {},
  mocks: {},
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: {} },
    { do: 'expect', openTasks: [] },
  ],
  expect: { status: 'completed' },
};

const minutes = (m: number) => (m >= 1440 ? `${Math.floor(m / 1440)} วัน ${Math.round((m % 1440) / 60)} ชม.` : m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที`);

export function ReportView({ r }: { r: SimReport }) {
  return (
    <div className={`sim-report ${r.passed ? 'pass' : 'fail'}`} aria-label={`ผลจำลอง ${r.case}`}>
      <h4>{r.passed ? '✓ ผ่าน' : '✗ ไม่ผ่าน'}: {r.case}</h4>
      <ol>
        {r.steps.map((s) => <li key={s.index} className={s.ok ? 'ok' : 'error'}>{s.ok ? '✓' : '✗'} {s.step}{s.message ? `: ${s.message}` : ''}</li>)}
      </ol>
      <p className="muted">
        สถานะ {r.status}{r.outcome ? ` (${r.outcome})` : ''} · เส้นทาง {r.visited.join(' → ')}
        {r.openTasks.length ? ` · งานที่เปิดอยู่ ${r.openTasks.join(', ')}` : ''} · เวลาจำลอง {minutes(r.elapsedMinutes)}
      </p>
      {r.incidents.length > 0 && <p className="error">Incident: {r.incidents.join(' · ')}</p>}
    </div>
  );
}

export function SimulationPanel({ versionId, workflow, canEdit, dirty }: { versionId: string; workflow: string; canEdit: boolean; dirty: boolean }) {
  const [cases, setCases] = useState<Case[]>([]);
  const [text, setText] = useState(JSON.stringify(TEMPLATE, null, 2));
  const [report, setReport] = useState<SimReport | null>(null);
  const [suite, setSuite] = useState<Suite | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<Case[]>('GET', `/api/workflows/${workflow}/sim-cases`).then(setCases).catch((e) => setMsg({ text: e.message, error: true }));
  useEffect(() => void load(), [workflow]);

  const parse = () => { try { return JSON.parse(text); } catch { setMsg({ text: 'กรณีทดสอบไม่ใช่ JSON ที่ถูกต้อง', error: true }); return null; } };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ text: (e as Error).message, error: true }); } finally { setBusy(false); }
  };
  const run = (c: unknown) => act(async () => { setSuite(null); setReport(await api<SimReport>('POST', `/api/versions/${versionId}/simulate`, { case: c })); });
  const save = () => act(async () => {
    const c = parse(); if (!c) return;
    await api('PUT', `/api/workflows/${workflow}/sim-cases`, { case: c });
    setMsg({ text: `บันทึกกรณี "${c.name}" ในชุดทดสอบแล้ว` });
    await load();
  });
  const remove = (name: string) => act(async () => { await api('DELETE', `/api/workflows/${workflow}/sim-cases/${encodeURIComponent(name)}`); await load(); });
  const regression = () => act(async () => { setReport(null); setSuite((await api<Suite[]>('POST', `/api/versions/${versionId}/regression`))[0] ?? null); });

  return (
    <section className="sim-panel" aria-label="ทดสอบจำลอง">
      <div className="sim-cols">
        <div>
          <h3>ชุดทดสอบ (Regression) ของ <code>{workflow}</code></h3>
          <p className="muted">จำลองจากฉบับที่บันทึกแล้ว{dirty ? ' (มีการแก้ที่ยังไม่บันทึก)' : ''} · ไม่สร้างงานจริง · API ภายนอกตอบจาก Mock เท่านั้น</p>
          <table aria-label="กรณีทดสอบ">
            <tbody>
              {cases.length === 0 && <tr><td className="muted">ยังไม่มีกรณีทดสอบ</td></tr>}
              {cases.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="row">
                    <button disabled={busy} onClick={() => run(c.body)}>รัน</button>
                    <button disabled={busy} onClick={() => setText(JSON.stringify(c.body, null, 2))}>เปิด</button>
                    {canEdit && <button disabled={busy} onClick={() => remove(c.name)}>ลบ</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="primary" disabled={busy || !cases.length} onClick={regression}>รันทั้งชุด</button>
          {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
          {suite && (
            <div aria-label="ผลทั้งชุด">
              <h4 className={suite.passed === suite.total ? 'ok' : 'error'}>ผ่าน {suite.passed}/{suite.total} กรณี</h4>
              {suite.results.map((r) => <ReportView key={r.case} r={r.report} />)}
            </div>
          )}
          {report && <ReportView r={report} />}
        </div>
        <div>
          <label className="stack">กรณีทดสอบ (JSON: input, mocks, steps, expect)
            <textarea aria-label="กรณีทดสอบ JSON" rows={16} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button disabled={busy} onClick={() => { const c = parse(); if (c) run(c); }}>ทดลองรัน</button>
            {canEdit && <button disabled={busy} onClick={save}>บันทึกเข้าชุดทดสอบ</button>}
          </div>
        </div>
      </div>
    </section>
  );
}
