import { useEffect, useState } from 'react';
import { api } from '../api';

interface ImpactItem { severity: 'broken' | 'suggestion'; where: string; nodeId: string; screen?: string; path: string; message: string; candidates?: string[] }
interface Report { changes: string[]; items: ImpactItem[]; screens: Array<{ nodeId: string; screen: string; status: string }>; upstream: Record<string, { before: string[]; after: string[] }> }
export interface Impact { kind: string; key: string; workflows: Array<{ key: string; report: Report }> }

const STATUS_TH: Record<string, string> = { unchanged: 'ไม่กระทบ', affected: 'ได้รับผลกระทบ', added: 'เพิ่มใหม่', removed: 'ถูกนำออก' };

/** Impact analysis of one change request: what breaks, what to add, which screens stay as they are, before/after. */
export function ImpactView({ impact }: { impact: Impact }) {
  if (!impact.workflows.length) return <p className="muted">ยังไม่มี Workflow ที่เผยแพร่แล้วใช้หน้าจอนี้</p>;
  return (
    <section className="impact" aria-label="ผลกระทบ">
      <h4>ผลกระทบ (Impact Analysis)</h4>
      {impact.workflows.map(({ key, report }) => {
        const broken = report.items.filter((i) => i.severity === 'broken');
        const add = report.items.filter((i) => i.severity === 'suggestion');
        const moved = Object.entries(report.upstream).filter(([, u]) => u.before.join() !== u.after.join());
        return (
          <div key={key}>
            {impact.kind === 'screen' && <p className="muted">ใน Workflow <code>{key}</code></p>}
            {broken.length === 0 && add.length === 0 && <p className="ok">ไม่พบข้อมูลที่ขาดหลังการเปลี่ยนแปลงนี้</p>}
            {broken.length > 0 && (
              <ul className="impact-list" aria-label="ต้องแก้">
                {broken.map((i) => (
                  <li key={`${i.where}${i.nodeId}${i.path}`} className="del">
                    <strong>ต้องแก้:</strong> {i.message}
                    {i.candidates && <span className="muted"> · ใช้แทนได้: {i.candidates.map((c) => <code key={c}>{c}</code>)}</span>}
                  </li>
                ))}
              </ul>
            )}
            {add.length > 0 && (
              <ul className="impact-list" aria-label="ควรเพิ่ม">
                {add.map((i) => <li key={`${i.nodeId}${i.path}`} className="add"><strong>ควรเพิ่ม:</strong> {i.message}</li>)}
              </ul>
            )}
            <table className="grid">
              <thead><tr><th>หน้าจอ</th><th>ขั้นตอน</th><th>สถานะ</th></tr></thead>
              <tbody>
                {report.screens.map((s) => (
                  <tr key={s.nodeId}><td><code>{s.screen}</code></td><td>{s.nodeId}</td><td className={`st-${s.status}`}>{STATUS_TH[s.status] ?? s.status}</td></tr>
                ))}
              </tbody>
            </table>
            {moved.length > 0 && (
              <table className="grid" aria-label="ก่อนและหลัง">
                <thead><tr><th>ขั้นตอน</th><th>ข้อมูลที่มีแน่นอน: ก่อน</th><th>หลัง</th></tr></thead>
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
    <section className="impact" aria-label="ผลทดสอบ Regression">
      <h4>ทดสอบจำลอง (Regression)</h4>
      {rows && rows.length === 0 && <p className="muted">ยังไม่ได้รันกับฉบับนี้</p>}
      {rows && rows.length > 0 && (
        <>
          <p className={passed === rows.length ? 'ok' : 'error'}>ผ่าน {passed}/{rows.length} กรณี</p>
          <ul className="impact-list">
            {rows.filter((r) => !r.passed).map((r) => <li key={r.workflow + r.case} className="del"><strong>{r.workflow} · {r.case}:</strong> {r.failed}</li>)}
          </ul>
        </>
      )}
      {err && <p className="error">{err}</p>}
      <button disabled={busy} onClick={run}>{busy ? 'กำลังจำลอง…' : 'รันชุดทดสอบ'}</button>
    </section>
  );
}

interface CR { id: string; title: string; source: string; requested_by: string; kind: string; key: string; version: number; version_id: string; created_at: string }

export function Reviews() {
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

  const review = async (c: CR, decision: 'approve' | 'reject') => {
    const comment = window.prompt(decision === 'approve' ? 'ความเห็น (ถ้ามี)' : 'เหตุผลที่ไม่อนุมัติ') ?? undefined;
    if (decision === 'reject' && !comment) return;
    try {
      const r = await api('POST', `/api/change-requests/${c.id}/review`, { decision, comment });
      setMsg({ text: decision === 'approve' ? `เผยแพร่แล้ว${r.releaseId ? ' (สร้าง Release ใหม่)' : ''}` : 'ส่งกลับแล้ว' });
      load();
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };

  return (
    <section className="pad">
      <h2>คำขอเปลี่ยนแปลงที่รออนุมัติ</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {rows.length === 0 && <p className="muted">ไม่มีคำขอที่รออยู่</p>}
      {rows.map((c) => (
        <article key={c.id} className="card">
          <h3>{c.title}</h3>
          <p className="muted">{c.kind} <code>{c.key}</code> v{c.version} · ขอโดย {c.requested_by}{c.source === 'ai' ? ' · เสนอโดย AI' : ''}</p>
          <ul className="diff">{(diff[c.id] ?? []).map((l) => <li key={l} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'chg'}>{l}</li>)}</ul>
          {impact[c.id] && <ImpactView impact={impact[c.id]!} />}
          <RegressionView versionId={c.version_id} />
          <div className="row">
            <a href={`#/builder/${c.version_id}`}>ดูแบบเต็ม</a>
            <span className="spacer" />
            <button onClick={() => review(c, 'reject')}>ไม่อนุมัติ</button>
            <button className="primary" onClick={() => review(c, 'approve')}>อนุมัติและเผยแพร่</button>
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
  const [rows, setRows] = useState<Registration[]>([]);
  const [result, setResult] = useState<{ key: string; regression: Regression[] } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const load = () => api<Registration[]>('GET', '/api/components/registrations').then(setRows).catch(() => setRows([]));
  useEffect(() => void load(), []);
  const review = async (r: Registration, decision: 'approve' | 'reject') => {
    const note = decision === 'reject' ? window.prompt('เหตุผลที่ไม่อนุมัติ') : undefined;
    if (decision === 'reject' && !note) return;
    try {
      const out = await api('POST', `/api/components/${r.id}/review`, { decision, note });
      setMsg({ text: decision === 'approve' ? `เผยแพร่ ${r.key} ${r.version} แล้ว` : 'ไม่อนุมัติแล้ว' });
      if (out.regression) setResult({ key: r.key, regression: out.regression });
      load();
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };
  const pending = rows.filter((r) => r.status === 'in_review');
  if (!pending.length && !result && !msg) return null;
  return (
    <section aria-label="Component ที่รออนุมัติ">
      <h2>Component ที่รออนุมัติ</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {pending.map((r) => (
        <article key={r.id} className="card">
          <h3>{r.manifest.name.th} <code>{r.key}</code> {r.version}</h3>
          <p className="muted">ลงทะเบียนโดย {r.submittedBy} · ข้อมูลที่รับ {r.manifest.binds.join(', ')} · ชั้นข้อมูลสูงสุด {r.manifest.permissions.dataClassMax}
            · อุปกรณ์ {r.manifest.compatibility.devices.join(', ')} · เครือข่ายภายนอก {r.manifest.security.network.length ? r.manifest.security.network.join(', ') : 'ไม่มี'}</p>
          <p className={r.contract.length ? 'error' : 'ok'}>{r.contract.length ? `Contract Test ไม่ผ่าน: ${r.contract.join('; ')}` : '✓ ผ่าน Contract Test (Manifest, ค่าตัวอย่าง, สิทธิ์ต่อช่อง, การบันทึกที่ Server, การแสดงผลไทย/อังกฤษ)'}</p>
          <div className="row">
            <span className="spacer" />
            <button onClick={() => review(r, 'reject')}>ไม่อนุมัติ</button>
            <button className="primary" onClick={() => review(r, 'approve')}>อนุมัติและเผยแพร่</button>
          </div>
        </article>
      ))}
      {result && (
        <article className="card" aria-label="Regression หลังเผยแพร่ Component">
          <h3>Regression ของ Workflow ที่เผยแพร่แล้วทั้งหมด หลังเพิ่ม <code>{result.key}</code></h3>
          <p className={result.regression.every((x) => x.passed === x.total) ? 'ok' : 'error'}>
            ผ่าน {result.regression.reduce((s, x) => s + x.passed, 0)}/{result.regression.reduce((s, x) => s + x.total, 0)} กรณีใน {result.regression.length} Workflow
          </p>
          <table className="grid">
            <thead><tr><th>Workflow</th><th>ผ่าน</th><th>ไม่ผ่าน</th></tr></thead>
            <tbody>{result.regression.filter((x) => x.total > 0).map((x) => <tr key={x.workflow}><td><code>{x.workflow}</code></td><td>{x.passed}/{x.total}</td><td>{x.failed.join(', ') || '—'}</td></tr>)}</tbody>
          </table>
        </article>
      )}
    </section>
  );
}
