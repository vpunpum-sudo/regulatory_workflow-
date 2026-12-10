import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { ImpactView, type Impact } from './Reviews';

/**
 * AI Assistant in the Builder and the Screen Designer (Phase 5). The designer describes a change;
 * the AI answers with a Change Set that the platform has already checked, with its impact and the
 * regression suite run against it. Only the designer can apply it to the draft, and the draft still
 * goes to someone else for review. When the AI is off or unavailable, editing by hand goes on.
 */

interface Status { provider: string; enabled: boolean; budget: { used: number; limit: number } }
interface Proposal {
  id: string; status: string; template: string; provider: string; attempts: number; request: string; createdAt: string; createdBy: string;
  summary?: string; review: string[]; assumptions: string[]; questions: string[]; problems: string[];
  impact?: Impact['workflows']; regression?: Array<{ workflow: string; total: number; passed: number; failed: string[] }>;
}

const STATUS_TH: Record<string, string> = {
  proposed: 'ผ่านการตรวจ รอคุณตัดสินใจ',
  needs_clarification: 'AI ต้องการข้อมูลเพิ่ม',
  invalid: 'AI ตอบไม่ผ่านการตรวจ',
  unavailable: 'AI ใช้งานไม่ได้',
  budget_exceeded: 'ครบโควตาแล้ว',
  applied: 'นำไปใช้แล้ว',
  discarded: 'ไม่ใช้',
};

export function AiPanel({ versionId, kind, editable, dirty, onApplied }: {
  versionId: string; kind: 'workflow' | 'screen'; editable: boolean; dirty: boolean; onApplied: () => void;
}) {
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
      setMsg({ text: action === 'apply' ? 'นำข้อเสนอไปใช้กับฉบับร่างแล้ว ตรวจดูแล้วส่งขออนุมัติตามปกติ' : 'ไม่ใช้ข้อเสนอนี้' });
      await load();
      if (action === 'apply') onApplied();
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    }
  };

  const off = status && !status.enabled;
  return (
    <section className="ai-panel" aria-label="ผู้ช่วย AI">
      <h3>ผู้ช่วย AI</h3>
      <p className="muted">
        AI เสนอการเปลี่ยนแปลงเป็น Change Set ระบบตรวจก่อนแสดง และคุณเป็นผู้ตัดสินใจนำไปใช้ AI ส่งขออนุมัติหรือเผยแพร่เองไม่ได้
        {status && <> · Provider <code>{status.provider}</code> · ใช้ไป {status.budget.used.toLocaleString()} / {status.budget.limit.toLocaleString()} token เดือนนี้</>}
      </p>
      {off && <p className="warn bar">ผู้ช่วย AI ปิดอยู่ในสภาพแวดล้อมนี้ แก้ไขด้วยตนเองได้ตามปกติ</p>}
      {editable && !off && (
        <div className="ai-ask">
          <textarea aria-label="สิ่งที่ต้องการเปลี่ยน" rows={2} value={request} onChange={(e) => setRequest(e.target.value)}
            placeholder={kind === 'workflow' ? 'เช่น ถ้าทีม C ไม่อนุมัติ ให้ส่งงานกลับไปทีม B' : 'เช่น เพิ่มช่องวันที่สำรวจ ให้ทีม B กรอก'} />
          <button className="primary" onClick={ask} disabled={busy || !request.trim()}>{busy ? 'กำลังถาม AI…' : 'ขอข้อเสนอจาก AI'}</button>
        </div>
      )}
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {rows.map((p, i) => (
        <article key={p.id} className={`ai-proposal ${p.status}`} aria-label={`ข้อเสนอ AI: ${p.request}`}>
          <header>
            <span className={`badge ${p.status === 'proposed' || p.status === 'applied' ? 'published' : p.status === 'needs_clarification' || p.status === 'discarded' ? 'draft' : 'rejected'}`}>{STATUS_TH[p.status] ?? p.status}</span>
            <strong>{p.request}</strong>
            <span className="muted">{p.createdBy} · {p.template}{p.attempts > 1 ? ` · ถาม ${p.attempts} รอบ` : ''}</span>
          </header>
          {i === 0 || p.status === 'proposed' ? (
            <>
              {p.summary && <p>{p.summary}</p>}
              {p.review.length > 0 && <ul className="diff">{p.review.map((l) => <li key={l} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'chg'}>{l}</li>)}</ul>}
              {p.assumptions.length > 0 && <><h4>สิ่งที่ AI สมมติ</h4><ul>{p.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
              {p.questions.length > 0 && <><h4>คำถามจาก AI</h4><ul>{p.questions.map((q) => <li key={q}>{q}</li>)}</ul></>}
              {p.problems.length > 0 && <div className="problems"><ul>{p.problems.map((q) => <li key={q}>{q}</li>)}</ul></div>}
              {p.regression && p.regression.map((r) => (
                <p key={r.workflow} className={r.total === 0 ? 'muted' : r.passed === r.total ? 'ok' : 'error'} aria-label="ผล Regression ของข้อเสนอ">
                  Regression <code>{r.workflow}</code>: {r.total === 0 ? 'ยังไม่มีกรณีทดสอบที่บันทึกไว้' : `ผ่าน ${r.passed}/${r.total}`}{r.failed.length ? ` · ไม่ผ่าน: ${r.failed.join(', ')}` : ''}
                </p>
              ))}
              {p.impact && <ImpactView impact={{ kind, key: '', workflows: p.impact }} />}
              {p.status === 'proposed' && editable && (
                <div className="row">
                  {dirty && <span className="muted">บันทึกฉบับร่างก่อนนำข้อเสนอไปใช้</span>}
                  <span className="spacer" />
                  <button onClick={() => decide(p, 'discard')}>ไม่ใช้</button>
                  <button className="primary" disabled={dirty} onClick={() => decide(p, 'apply')}>นำไปใช้กับฉบับร่าง</button>
                </div>
              )}
            </>
          ) : null}
        </article>
      ))}
    </section>
  );
}
