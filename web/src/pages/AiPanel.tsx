import { useT } from '../locale';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { ImpactView, type Impact } from './Reviews';

/**
 * AI Assistant in the Builder and the Screen Designer (Phase 5). The designer describes a change;
 * the AI answers with a Change Set that the platform has already checked, with its impact and the
 * regression suite run against it. Only the designer can apply it to the draft, and the draft still
 * goes to someone else for review. When the AI is off or unavailable, editing by hand goes on.
 */

interface Status { provider: string; enabled: boolean; budget: { used: number; limit: number }; userBudget?: { used: number; limit: number } | null }
interface Proposal {
  id: string; status: string; template: string; provider: string; attempts: number; request: string; createdAt: string; createdBy: string;
  summary?: string; review: string[]; assumptions: string[]; questions: string[]; problems: string[];
  impact?: Impact['workflows']; regression?: Array<{ workflow: string; total: number; passed: number; failed: string[] }>;
}

const STATUS: Record<string, [string, string]> = {
  proposed: ['ผ่านการตรวจ รอคุณตัดสินใจ', 'Checked, waiting for your decision'],
  needs_clarification: ['AI ต้องการข้อมูลเพิ่ม', 'The AI needs more information'],
  invalid: ['AI ตอบไม่ผ่านการตรวจ', 'The AI answer failed the checks'],
  unavailable: ['AI ใช้งานไม่ได้', 'The AI is unavailable'],
  budget_exceeded: ['ครบโควตาแล้ว', 'Quota used up'],
  applied: ['นำไปใช้แล้ว', 'Applied'],
  discarded: ['ไม่ใช้', 'Not used'],
};

export function AiPanel({ versionId, kind, editable, dirty, onApplied }: {
  versionId: string; kind: 'workflow' | 'screen'; editable: boolean; dirty: boolean; onApplied: () => void;
}) {
  const tr = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [rows, setRows] = useState<Proposal[]>([]);
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  const load = useCallback(async () => {
    const [s, list] = await Promise.all([api<Status>('GET', '/api/ai/status'), api<Proposal[]>('GET', `/api/versions/${versionId}/ai/proposals`)]);
    setStatus(s);
    setRows(list);
  }, [versionId]);
  useEffect(() => { load().catch((e) => setMsg({ text: (e as Error).message, error: true })); }, [load]);

  const ask = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api('POST', `/api/versions/${versionId}/ai/proposals`, { request });
      await load();
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  const decide = async (p: Proposal, action: 'apply' | 'discard') => {
    try {
      await api('POST', `/api/ai/proposals/${p.id}/${action}`);
      setMsg({ text: action === 'apply' ? tr('นำข้อเสนอไปใช้กับฉบับร่างแล้ว ตรวจดูแล้วส่งขออนุมัติตามปกติ', 'The suggestion was applied to the draft. Check it, then submit for approval as usual.') : tr('ไม่ใช้ข้อเสนอนี้', 'The suggestion was discarded') });
      await load();
      if (action === 'apply') onApplied();
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    }
  };

  const off = status && !status.enabled;
  return (
    <section className="ai-panel" aria-label={tr('ผู้ช่วย AI', 'AI assistant')}>
      <h3>{tr('ผู้ช่วย AI', 'AI assistant')}</h3>
      <p className="muted">
        {tr('AI เสนอการเปลี่ยนแปลงเป็น Change Set ระบบตรวจก่อนแสดง และคุณเป็นผู้ตัดสินใจนำไปใช้ AI ส่งขออนุมัติหรือเผยแพร่เองไม่ได้', 'The AI proposes changes as a change set. The system checks it before showing it, and you decide whether to apply it. The AI cannot submit for approval or publish by itself.')}
        {status && <> · Provider <code>{status.provider}</code> · {tr('ใช้ไป', 'Used')} {status.budget.used.toLocaleString()} / {status.budget.limit.toLocaleString()} {tr('token เดือนนี้', 'tokens this month')}{status.userBudget && <> · {tr('ของคุณ', 'yours')} {status.userBudget.used.toLocaleString()} / {status.userBudget.limit.toLocaleString()}</>}</>}
      </p>
      {off && <p className="warn bar">{tr('ผู้ช่วย AI ปิดอยู่ในสภาพแวดล้อมนี้ แก้ไขด้วยตนเองได้ตามปกติ', 'The AI assistant is off in this environment. You can still edit by hand as usual.')}</p>}
      {editable && !off && (
        <div className="ai-ask">
          <textarea aria-label={tr('สิ่งที่ต้องการเปลี่ยน', 'What you want to change')} rows={2} value={request} onChange={(e) => setRequest(e.target.value)}
            placeholder={kind === 'workflow' ? tr('เช่น ถ้าทีม C ไม่อนุมัติ ให้ส่งงานกลับไปทีม B', 'e.g. If team C does not approve, send the work back to team B') : tr('เช่น เพิ่มช่องวันที่สำรวจ ให้ทีม B กรอก', 'e.g. Add a survey date field for team B to fill in')} />
          <button className="primary" onClick={ask} disabled={busy || !request.trim()}>{busy ? tr('กำลังถาม AI…', 'Asking the AI…') : tr('ขอข้อเสนอจาก AI', 'Ask the AI for a suggestion')}</button>
        </div>
      )}
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {rows.map((p, i) => (
        <article key={p.id} className={`ai-proposal ${p.status}`} aria-label={tr(`ข้อเสนอ AI: ${p.request}`, `AI suggestion: ${p.request}`)}>
          <header>
            <span className={`badge ${p.status === 'proposed' || p.status === 'applied' ? 'published' : p.status === 'needs_clarification' || p.status === 'discarded' ? 'draft' : 'rejected'}`}>{STATUS[p.status] ? tr(...STATUS[p.status]!) : p.status}</span>
            <strong>{p.request}</strong>
            <span className="muted">{p.createdBy} · {p.template}{p.attempts > 1 ? tr(` · ถาม ${p.attempts} รอบ`, ` · ${p.attempts} rounds`) : ''}</span>
          </header>
          {i === 0 || p.status === 'proposed' ? (
            <>
              {p.summary && <p>{p.summary}</p>}
              {p.review.length > 0 && <ul className="diff">{p.review.map((l) => <li key={l} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'chg'}>{l}</li>)}</ul>}
              {p.assumptions.length > 0 && <><h4>{tr('สิ่งที่ AI สมมติ', 'What the AI assumed')}</h4><ul>{p.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
              {p.questions.length > 0 && <><h4>{tr('คำถามจาก AI', 'Questions from the AI')}</h4><ul>{p.questions.map((q) => <li key={q}>{q}</li>)}</ul></>}
              {p.problems.length > 0 && <div className="problems"><ul>{p.problems.map((q) => <li key={q}>{q}</li>)}</ul></div>}
              {p.regression && p.regression.map((r) => (
                <p key={r.workflow} className={r.total === 0 ? 'muted' : r.passed === r.total ? 'ok' : 'error'} aria-label={tr('ผล Regression ของข้อเสนอ', 'Regression result of the suggestion')}>
                  Regression <code>{r.workflow}</code>: {r.total === 0 ? tr('ยังไม่มีกรณีทดสอบที่บันทึกไว้', 'No saved test cases yet') : tr(`ผ่าน ${r.passed}/${r.total}`, `${r.passed}/${r.total} passed`)}{r.failed.length ? tr(` · ไม่ผ่าน: ${r.failed.join(', ')}`, ` · failed: ${r.failed.join(', ')}`) : ''}
                </p>
              ))}
              {p.impact && <ImpactView impact={{ kind, key: '', workflows: p.impact }} />}
              {p.status === 'proposed' && editable && (
                <div className="row">
                  {dirty && <span className="muted">{tr('บันทึกฉบับร่างก่อนนำข้อเสนอไปใช้', 'Save the draft before applying the suggestion')}</span>}
                  <span className="spacer" />
                  <button onClick={() => decide(p, 'discard')}>{tr('ไม่ใช้', 'Not used')}</button>
                  <button className="primary" disabled={dirty} onClick={() => decide(p, 'apply')}>{tr('นำไปใช้กับฉบับร่าง', 'Apply to the draft')}</button>
                </div>
              )}
            </>
          ) : null}
        </article>
      ))}
    </section>
  );
}
