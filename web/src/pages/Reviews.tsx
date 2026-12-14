import { useEffect, useState } from 'react';
import { useLive } from '../live';
import { api } from '../api';
import { useT } from '../locale';

interface ImpactItem { severity: 'broken' | 'suggestion'; where: string; nodeId: string; screen?: string; path: string; message: string; candidates?: string[] }
interface Report { changes: string[]; items: ImpactItem[]; screens: Array<{ nodeId: string; screen: string; status: string }>; upstream: Record<string, { before: string[]; after: string[] }> }
export interface Impact { kind: string; key: string; workflows: Array<{ key: string; report: Report }> }

const STATUS: Record<string, [string, string]> = { unchanged: ['ไม่กระทบ', 'Not affected'], affected: ['ได้รับผลกระทบ', 'Affected'], added: ['เพิ่มใหม่', 'Added'], removed: ['ถูกนำออก', 'Removed'] };

/** Impact analysis of one change request: what breaks, what to add, which screens stay as they are, before/after. */
export function ImpactView({ impact }: { impact: Impact }) {
  const t = useT();
  if (!impact.workflows.length) return <p className="muted">{t('ยังไม่มี Workflow ที่เผยแพร่แล้วใช้หน้าจอนี้', 'No published workflow uses this screen yet')}</p>;
  return (
    <section className="impact" aria-label={t('ผลกระทบ', 'Impact')}>
      <h4>{t('ผลกระทบ (Impact Analysis)', 'Impact analysis')}</h4>
      {impact.workflows.map(({ key, report }) => {
        const broken = report.items.filter((i) => i.severity === 'broken');
        const add = report.items.filter((i) => i.severity === 'suggestion');
        const moved = Object.entries(report.upstream).filter(([, u]) => u.before.join() !== u.after.join());
        return (
          <div key={key}>
            {impact.kind === 'screen' && <p className="muted">{t('ใน Workflow', 'In workflow')} <code>{key}</code></p>}
            {broken.length === 0 && add.length === 0 && <p className="ok">{t('ไม่พบข้อมูลที่ขาดหลังการเปลี่ยนแปลงนี้', 'No data goes missing after this change')}</p>}
            {broken.length > 0 && (
              <ul className="impact-list" aria-label={t('ต้องแก้', 'Must fix')}>
                {broken.map((i) => (
                  <li key={`${i.where}${i.nodeId}${i.path}`} className="del">
                    <strong>{t('ต้องแก้', 'Must fix')}:</strong> {i.message}
                    {i.candidates && <span className="muted"> · {t('ใช้แทนได้', 'Can use instead')}: {i.candidates.map((c) => <code key={c}>{c}</code>)}</span>}
                  </li>
                ))}
              </ul>
            )}
            {add.length > 0 && (
              <ul className="impact-list" aria-label={t('ควรเพิ่ม', 'Should add')}>
                {add.map((i) => <li key={`${i.nodeId}${i.path}`} className="add"><strong>{t('ควรเพิ่ม', 'Should add')}:</strong> {i.message}</li>)}
              </ul>
            )}
            <table className="grid">
              <thead><tr><th>{t('หน้าจอ', 'Screen')}</th><th>{t('ขั้นตอน', 'Step')}</th><th>{t('สถานะ', 'Status')}</th></tr></thead>
              <tbody>
                {report.screens.map((s) => (
                  <tr key={s.nodeId}><td><code>{s.screen}</code></td><td>{s.nodeId}</td><td className={`st-${s.status}`}>{STATUS[s.status] ? t(...STATUS[s.status]!) : s.status}</td></tr>
                ))}
              </tbody>
            </table>
            {moved.length > 0 && (
              <table className="grid" aria-label={t('ก่อนและหลัง', 'Before and after')}>
                <thead><tr><th>{t('ขั้นตอน', 'Step')}</th><th>{t('ข้อมูลที่มีแน่นอน: ก่อน', 'Data guaranteed: before')}</th><th>{t('หลัง', 'After')}</th></tr></thead>
                <tbody>
                  {moved.map(([id, u]) => (
                    <tr key={id}><td>{id}</td><td>{u.before.join(', ') || '—'}</td><td>{u.after.join(', ') || '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </section>
  );
}

interface RegRow { workflow: string; case: string; passed: boolean; failed?: string }

/** Regression results of the version under review; the reviewer can run the suite again. */
function RegressionView({ versionId }: { versionId: string }) {
  const t = useT();
  const [rows, setRows] = useState<RegRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<RegRow[]>('GET', `/api/versions/${versionId}/regression`).then(setRows).catch((e) => setErr(e.message));
  useEffect(() => void load(), [versionId]);
  const run = async () => {
    setBusy(true); setErr(null);
    try { await api('POST', `/api/versions/${versionId}/regression`); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const passed = rows?.filter((r) => r.passed).length ?? 0;
  return (
    <section className="impact" aria-label={t('ผลทดสอบ Regression', 'Regression test results')}>
      <h4>{t('ทดสอบจำลอง (Regression)', 'Simulated tests (regression)')}</h4>
      {rows && rows.length === 0 && <p className="muted">{t('ยังไม่ได้รันกับฉบับนี้', 'Not run on this version yet')}</p>}
      {rows && rows.length > 0 && (
        <>
          <p className={passed === rows.length ? 'ok' : 'error'}>{t(`ผ่าน ${passed}/${rows.length} กรณี`, `${passed}/${rows.length} cases passed`)}</p>
          <ul className="impact-list">
            {rows.filter((r) => !r.passed).map((r) => <li key={r.workflow + r.case} className="del"><strong>{r.workflow} · {r.case}:</strong> {r.failed}</li>)}
          </ul>
        </>
      )}
      {err && <p className="error">{err}</p>}
      <button disabled={busy} onClick={run}>{busy ? t('กำลังจำลอง…', 'Simulating…') : t('รันชุดทดสอบ', 'Run the tests')}</button>
    </section>
  );
}

interface CR { id: string; title: string; source: string; requested_by: string; kind: string; key: string; version: number; version_id: string; created_at: string }

/** Turn a policy denial on publish into a sentence that says what to do (the raw reason stays in the audit log). */
export function reviewErrorText(message: string, t: (th: string, en: string) => string): string {
  if (message.includes('needs change_approver')) return t(
    'บัญชีนี้ยังไม่มีบทบาท "ผู้อนุมัติการเปลี่ยนแปลง" (change_approver): แม้เป็นผู้ดูแลระบบก็ต้องได้รับบทบาทนี้จึงจะเผยแพร่ได้ ให้ผู้ดูแลระบบเพิ่มบทบาทนี้ที่หน้าจัดการสิทธิ์ หรือใช้บัญชีของผู้อนุมัติ',
    'This account does not hold the Change approver role. Even platform admins need it to publish. Add the role on the Access page, or use an approver account.');
  if (message.includes('separation of duties')) return t(
    'ผู้ขอกับผู้อนุมัติต้องเป็นคนละคน: ให้ผู้อนุมัติอีกคนเป็นผู้อนุมัติคำขอนี้ หรือเปิดการอนุมัติด้วยตนเองในหน้าจัดการสิทธิ์',
    'The requester and the approver must be different people. Ask another approver, or enable self-approval on the Access page.');
  return message;
}

export function Reviews() {
  const t = useT();
  const [rows, setRows] = useState<CR[]>([]);
  const [diff, setDiff] = useState<Record<string, string[]>>({});
  const [impact, setImpact] = useState<Record<string, Impact>>({});
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const load = () => api<CR[]>('GET', '/api/change-requests').then(async (crs) => {
    setRows(crs);
    const d: Record<string, string[]> = {};
    const im: Record<string, Impact> = {};
    for (const c of crs) {
      d[c.id] = (await api('GET', `/api/change-requests/${c.id}/diff`)).lines;
      im[c.id] = await api<Impact>('GET', `/api/versions/${c.version_id}/impact`);
    }
    setDiff(d);
    setImpact(im);
  }).catch((e) => setMsg({ text: e.message, error: true }));
  useEffect(() => void load(), []);
  useLive(load, true, ['reviews', 'design']);

  const review = async (c: CR, decision: 'approve' | 'reject') => {
    const comment = window.prompt(decision === 'approve' ? t('ความเห็น (ถ้ามี)', 'Comment (optional)') : t('เหตุผลที่ไม่อนุมัติ', 'Reason for rejecting')) ?? undefined;
    if (decision === 'reject' && !comment) return;
    try {
      const r = await api('POST', `/api/change-requests/${c.id}/review`, { decision, comment });
      setMsg({ text: decision === 'approve' ? `${t('เผยแพร่แล้ว', 'Published')}${r.releaseId ? t(' (สร้าง Release ใหม่)', ' (new release created)') : ''}` : t('ส่งกลับแล้ว', 'Sent back') });
      load();
    } catch (e) { setMsg({ text: reviewErrorText((e as Error).message, t), error: true }); }
  };

  return (
    <section className="pad">
      <h2>{t('คำขอเปลี่ยนแปลงที่รออนุมัติ', 'Change requests awaiting approval')}</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {rows.length === 0 && <p className="muted">{t('ไม่มีคำขอที่รออยู่', 'No pending requests')}</p>}
      {rows.map((c) => (
        <article key={c.id} className="card">
          <h3>{c.title}</h3>
          <p className="muted">{c.kind} <code>{c.key}</code> v{c.version} · {t('ขอโดย', 'requested by')} {c.requested_by}{c.source === 'ai' ? t(' · เสนอโดย AI', ' · proposed by AI') : ''}</p>
          <ul className="diff">{(diff[c.id] ?? []).map((l) => <li key={l} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'chg'}>{l}</li>)}</ul>
          {impact[c.id] && <ImpactView impact={impact[c.id]!} />}
          <RegressionView versionId={c.version_id} />
          <div className="row">
            <a href={`#/builder/${c.version_id}`}>{t('ดูแบบเต็ม', 'View in full')}</a>
            <span className="spacer" />
            <button onClick={() => review(c, 'reject')}>{t('ไม่อนุมัติ', 'Reject')}</button>
            <button className="primary" onClick={() => review(c, 'approve')}>{t('อนุมัติและเผยแพร่', 'Approve and publish')}</button>
          </div>
        </article>
      ))}
      <ComponentReviews />
    </section>
  );
}

interface Registration {
  id: string; key: string; version: string; status: string; submittedBy: string; contract: string[];
  manifest: { name: { th: string }; binds: string[]; security: { network: string[]; sandbox: string }; permissions: { dataClassMax: string }; compatibility: { devices: string[] } };
}
interface Regression { workflow: string; total: number; passed: number; failed: string[] }

/** Component registrations waiting for review (Scenario E): contract result, then approve to publish. */
function ComponentReviews() {
  const t = useT();
  const [rows, setRows] = useState<Registration[]>([]);
  const [result, setResult] = useState<{ key: string; regression: Regression[] } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const load = () => api<Registration[]>('GET', '/api/components/registrations').then(setRows).catch(() => setRows([]));
  useEffect(() => void load(), []);
  const review = async (r: Registration, decision: 'approve' | 'reject') => {
    const note = decision === 'reject' ? window.prompt(t('เหตุผลที่ไม่อนุมัติ', 'Reason for rejecting')) : undefined;
    if (decision === 'reject' && !note) return;
    try {
      const out = await api('POST', `/api/components/${r.id}/review`, { decision, note });
      setMsg({ text: decision === 'approve' ? t(`เผยแพร่ ${r.key} ${r.version} แล้ว`, `Published ${r.key} ${r.version}`) : t('ไม่อนุมัติแล้ว', 'Rejected') });
      if (out.regression) setResult({ key: r.key, regression: out.regression });
      load();
    } catch (e) { setMsg({ text: reviewErrorText((e as Error).message, t), error: true }); }
  };
  const pending = rows.filter((r) => r.status === 'in_review');
  if (!pending.length && !result && !msg) return null;
  return (
    <section aria-label={t('Component ที่รออนุมัติ', 'Components awaiting approval')}>
      <h2>{t('Component ที่รออนุมัติ', 'Components awaiting approval')}</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {pending.map((r) => (
        <article key={r.id} className="card">
          <h3>{r.manifest.name.th} <code>{r.key}</code> {r.version}</h3>
          <p className="muted">{t('ลงทะเบียนโดย', 'Registered by')} {r.submittedBy} · {t('ข้อมูลที่รับ', 'Binds')} {r.manifest.binds.join(', ')} · {t('ชั้นข้อมูลสูงสุด', 'Highest data class')} {r.manifest.permissions.dataClassMax}
            · {t('อุปกรณ์', 'Devices')} {r.manifest.compatibility.devices.join(', ')} · {t('เครือข่ายภายนอก', 'External network')} {r.manifest.security.network.length ? r.manifest.security.network.join(', ') : t('ไม่มี', 'none')}</p>
          <p className={r.contract.length ? 'error' : 'ok'}>{r.contract.length ? t(`Contract Test ไม่ผ่าน: ${r.contract.join('; ')}`, `Contract test failed: ${r.contract.join('; ')}`) : t('✓ ผ่าน Contract Test (Manifest, ค่าตัวอย่าง, สิทธิ์ต่อช่อง, การบันทึกที่ Server, การแสดงผลไทย/อังกฤษ)', '✓ Contract test passed (manifest, sample values, per-field permissions, server-side saving, Thai/English rendering)')}</p>
          <div className="row">
            <span className="spacer" />
            <button onClick={() => review(r, 'reject')}>{t('ไม่อนุมัติ', 'Reject')}</button>
            <button className="primary" onClick={() => review(r, 'approve')}>{t('อนุมัติและเผยแพร่', 'Approve and publish')}</button>
          </div>
        </article>
      ))}
      {result && (
        <article className="card" aria-label={t('Regression หลังเผยแพร่ Component', 'Regression after publishing the component')}>
          <h3>{t('Regression ของ Workflow ที่เผยแพร่แล้วทั้งหมด หลังเพิ่ม', 'Regression of all published workflows after adding')} <code>{result.key}</code></h3>
          <p className={result.regression.every((x) => x.passed === x.total) ? 'ok' : 'error'}>
            {t(`ผ่าน ${result.regression.reduce((s, x) => s + x.passed, 0)}/${result.regression.reduce((s, x) => s + x.total, 0)} กรณีใน ${result.regression.length} Workflow`, `${result.regression.reduce((s, x) => s + x.passed, 0)}/${result.regression.reduce((s, x) => s + x.total, 0)} cases passed in ${result.regression.length} workflow(s)`)}
          </p>
          <table className="grid">
            <thead><tr><th>Workflow</th><th>{t('ผ่าน', 'Passed')}</th><th>{t('ไม่ผ่าน', 'Failed')}</th></tr></thead>
            <tbody>{result.regression.filter((x) => x.total > 0).map((x) => <tr key={x.workflow}><td><code>{x.workflow}</code></td><td>{x.passed}/{x.total}</td><td>{x.failed.join(', ') || '—'}</td></tr>)}</tbody>
          </table>
        </article>
      )}
    </section>
  );
}
