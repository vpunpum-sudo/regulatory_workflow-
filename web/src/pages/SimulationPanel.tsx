import { useT } from '../locale';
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

interface Suggestions {
  status: string; summary: string; assumptions: string[]; questions: string[]; problems: string[];
  cases: Array<{ name: string; body: unknown; passed: boolean; failed: string[] }>;
}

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

const minutes = (m: number, tr: (th: string, en: string) => string) => (m >= 1440 ? tr(`${Math.floor(m / 1440)} วัน ${Math.round((m % 1440) / 60)} ชม.`, `${Math.floor(m / 1440)} d ${Math.round((m % 1440) / 60)} h`) : m >= 60 ? tr(`${Math.floor(m / 60)} ชม. ${m % 60} นาที`, `${Math.floor(m / 60)} h ${m % 60} min`) : tr(`${m} นาที`, `${m} min`));

export function ReportView({ r }: { r: SimReport }) {
  const tr = useT();
  return (
    <div className={`sim-report ${r.passed ? 'pass' : 'fail'}`} aria-label={tr(`ผลจำลอง ${r.case}`, `Simulation result ${r.case}`)}>
      <h4>{r.passed ? tr('✓ ผ่าน', '✓ Passed') : tr('✗ ไม่ผ่าน', '✗ Failed')}: {r.case}</h4>
      <ol>
        {r.steps.map((s) => <li key={s.index} className={s.ok ? 'ok' : 'error'}>{s.ok ? '✓' : '✗'} {s.step}{s.message ? `: ${s.message}` : ''}</li>)}
      </ol>
      <p className="muted">
        {tr('สถานะ', 'Status')} {r.status}{r.outcome ? ` (${r.outcome})` : ''} · {tr('เส้นทาง', 'Path')} {r.visited.join(' → ')}
        {r.openTasks.length ? ` · ${tr('งานที่เปิดอยู่', 'open tasks')} ${r.openTasks.join(', ')}` : ''} · {tr('เวลาจำลอง', 'simulated time')} {minutes(r.elapsedMinutes, tr)}
      </p>
      {r.incidents.length > 0 && <p className="error">Incident: {r.incidents.join(' · ')}</p>}
    </div>
  );
}

export function SimulationPanel({ versionId, workflow, canEdit, dirty }: { versionId: string; workflow: string; canEdit: boolean; dirty: boolean }) {
  const tr = useT();
  const [cases, setCases] = useState<Case[]>([]);
  const [text, setText] = useState(JSON.stringify(TEMPLATE, null, 2));
  const [report, setReport] = useState<SimReport | null>(null);
  const [suite, setSuite] = useState<Suite | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const load = () => api<Case[]>('GET', `/api/workflows/${workflow}/sim-cases`).then(setCases).catch((e) => setMsg({ text: e.message, error: true }));
  useEffect(() => void load(), [workflow]);

  const parse = () => { try { return JSON.parse(text); } catch { setMsg({ text: tr('กรณีทดสอบไม่ใช่ JSON ที่ถูกต้อง', 'The test case is not valid JSON'), error: true }); return null; } };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ text: (e as Error).message, error: true }); } finally { setBusy(false); }
  };
  const run = (c: unknown) => act(async () => { setSuite(null); setReport(await api<SimReport>('POST', `/api/versions/${versionId}/simulate`, { case: c })); });
  const save = () => act(async () => {
    const c = parse(); if (!c) return;
    await api('PUT', `/api/workflows/${workflow}/sim-cases`, { case: c });
    setMsg({ text: tr(`บันทึกกรณี "${c.name}" ในชุดทดสอบแล้ว`, `Saved case “${c.name}” to the suite`) });
    await load();
  });
  const suggest = () => act(async () => { setIdeas(await api<Suggestions>('POST', `/api/versions/${versionId}/ai/test-cases`, {})); });
  const keep = (c: { name: string; body: unknown }) => act(async () => {
    await api('PUT', `/api/workflows/${workflow}/sim-cases`, { case: c.body });
    setMsg({ text: tr(`บันทึกกรณี "${c.name}" ในชุดทดสอบแล้ว`, `Saved case “${c.name}” to the suite`) });
    await load();
  });
  const remove = (name: string) => act(async () => { await api('DELETE', `/api/workflows/${workflow}/sim-cases/${encodeURIComponent(name)}`); await load(); });
  const regression = () => act(async () => { setReport(null); setSuite((await api<Suite[]>('POST', `/api/versions/${versionId}/regression`))[0] ?? null); });

  return (
    <section className="sim-panel" aria-label={tr('ทดสอบจำลอง', 'Simulated tests')}>
      <div className="sim-cols">
        <div>
          <h3>{tr('ชุดทดสอบ (Regression) ของ', 'Regression suite of')} <code>{workflow}</code></h3>
          <p className="muted">{tr('จำลองจากฉบับที่บันทึกแล้ว', 'Simulated from the saved version')}{dirty ? tr(' (มีการแก้ที่ยังไม่บันทึก)', ' (there are unsaved edits)') : ''} · {tr('ไม่สร้างงานจริง · API ภายนอกตอบจาก Mock เท่านั้น', 'creates no real work · external APIs answer from mocks only')}</p>
          <table aria-label={tr('กรณีทดสอบ', 'Test cases')}>
            <tbody>
              {cases.length === 0 && <tr><td className="muted">{tr('ยังไม่มีกรณีทดสอบ', 'No test cases yet')}</td></tr>}
              {cases.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="row">
                    <button disabled={busy} onClick={() => run(c.body)}>{tr('รัน', 'Run')}</button>
                    <button disabled={busy} onClick={() => setText(JSON.stringify(c.body, null, 2))}>{tr('เปิด', 'Open')}</button>
                    {canEdit && <button disabled={busy} onClick={() => remove(c.name)}>{tr('ลบ', 'Delete')}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <button className="primary" disabled={busy || !cases.length} onClick={regression}>{tr('รันทั้งชุด', 'Run the whole suite')}</button>
            {canEdit && <button disabled={busy} onClick={suggest}>{tr('ขอ AI เสนอกรณีทดสอบ', 'Ask the AI for test cases')}</button>}
          </div>
          {ideas && (
            <div className="ai-proposal" aria-label={tr('กรณีทดสอบที่ AI เสนอ', 'Test cases suggested by the AI')}>
              <h4>{tr('กรณีทดสอบที่ AI เสนอ (ยังไม่บันทึก)', 'Test cases suggested by the AI (not saved yet)')}</h4>
              {ideas.summary && <p>{ideas.summary}</p>}
              {ideas.problems.length > 0 && <div className="problems"><ul>{ideas.problems.map((q) => <li key={q}>{q}</li>)}</ul></div>}
              {ideas.questions.length > 0 && <ul>{ideas.questions.map((q) => <li key={q}>{q}</li>)}</ul>}
              {ideas.assumptions.length > 0 && <><h4>{tr('สิ่งที่ AI สมมติ', 'What the AI assumed')}</h4><ul>{ideas.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
              <table><tbody>
                {ideas.cases.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}<br /><span className={c.passed ? 'ok' : 'error'}>{c.passed ? tr('ผ่านกับฉบับนี้', 'Passes on this version') : tr(`ไม่ผ่านกับฉบับนี้: ${c.failed.join('; ')}`, `Fails on this version: ${c.failed.join('; ')}`)}</span></td>
                    <td className="row">
                      <button disabled={busy} onClick={() => setText(JSON.stringify(c.body, null, 2))}>{tr('เปิด', 'Open')}</button>
                      {canEdit && <button disabled={busy} onClick={() => keep(c)}>{tr('บันทึกเข้าชุดทดสอบ', 'Save to the suite')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody></table>
            </div>
          )}
          {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
          {suite && (
            <div aria-label={tr('ผลทั้งชุด', 'Suite result')}>
              <h4 className={suite.passed === suite.total ? 'ok' : 'error'}>{tr(`ผ่าน ${suite.passed}/${suite.total} กรณี`, `${suite.passed}/${suite.total} cases passed`)}</h4>
              {suite.results.map((r) => <ReportView key={r.case} r={r.report} />)}
            </div>
          )}
          {report && <ReportView r={report} />}
        </div>
        <div>
          <label className="stack">{tr('กรณีทดสอบ (JSON: input, mocks, steps, expect)', 'Test case (JSON: input, mocks, steps, expect)')}
            <textarea aria-label={tr('กรณีทดสอบ JSON', 'Test case JSON')} rows={16} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button disabled={busy} onClick={() => { const c = parse(); if (c) run(c); }}>{tr('ทดลองรัน', 'Trial run')}</button>
            {canEdit && <button disabled={busy} onClick={save}>{tr('บันทึกเข้าชุดทดสอบ', 'Save to the suite')}</button>}
          </div>
        </div>
      </div>
    </section>
  );
}
