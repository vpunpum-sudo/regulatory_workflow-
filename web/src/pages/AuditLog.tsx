import { useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Audit Log viewer (UI_UX_SPEC O4) with the hash-chain check (AT-30). For auditors and platform
 * admins; reading is itself audited.
 */

interface Row {
  id: number; at: string; actor: string; action: string; resourceType: string; resourceId: string | null;
  decision: 'allow' | 'deny' | 'info'; reason: string | null; data: unknown; sealed: boolean;
}
interface Check {
  ok: boolean; rows: number; sealed: number; head: { seq: number; hash: string; sealedAt: string } | null;
  problems: Array<{ seq: number | null; logId: number; problem: 'changed' | 'missing' | 'broken' | 'unsealed' }>;
}
const PROBLEM_TH = { changed: 'เนื้อหาถูกแก้', missing: 'แถวหายไป', broken: 'ห่วงโซ่ขาด', unsealed: 'ยังไม่ถูกผนึก' };
const DECISION_TH = { allow: 'อนุญาต', deny: 'ปฏิเสธ', info: 'บันทึก' };
const fmt = (d: string) => new Date(d).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'medium' });

export function AuditLog() {
  const [rows, setRows] = useState<Row[]>([]);
  const [check, setCheck] = useState<Check | null>(null);
  const [f, setF] = useState({ action: '', actor: '', resourceType: '', resourceId: '' });
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v.trim()) as Array<[string, string]>);
    try { setRows(await api<Row[]>('GET', `/api/audit?${q}`)); setError(null); } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), []);
  const verify = async () => {
    try { setCheck(await api<Check>('GET', '/api/audit/verify')); } catch (e) { setError((e as Error).message); }
  };

  return (
    <section className="pad">
      <h2>บันทึกการตรวจสอบ (Audit Log)</h2>
      {error && <p className="error">{error}</p>}
      <div className="card" aria-label="ตรวจห่วงโซ่ Hash">
        <div className="row">
          <button className="primary" onClick={verify}>ตรวจห่วงโซ่ Hash</button>
          {check && (check.ok
            ? <span className="ok">ห่วงโซ่ Hash ถูกต้อง: ผนึกแล้ว {check.sealed} จาก {check.rows} แถว</span>
            : <span className="error">พบปัญหา {check.problems.length} จุด</span>)}
        </div>
        {check?.head && <p className="small muted mono">Head #{check.head.seq} {check.head.hash} · {fmt(check.head.sealedAt)} (เก็บค่านี้นอกระบบเพื่อตรวจการเขียนทับทั้งห่วงโซ่)</p>}
        {check && check.problems.length > 0 && (
          <ul aria-label="ปัญหาที่พบ">{check.problems.slice(0, 50).map((p) => <li key={`${p.logId}-${p.problem}`} className="error">แถว #{p.logId}: {PROBLEM_TH[p.problem]}</li>)}</ul>
        )}
      </div>
      <div className="card row filter-bar">
        <input aria-label="Action" placeholder="action เช่น incident." value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} />
        <input aria-label="ผู้ใช้" placeholder="username" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} />
        <input aria-label="ชนิดทรัพยากร" placeholder="resource type" value={f.resourceType} onChange={(e) => setF({ ...f, resourceType: e.target.value })} />
        <input aria-label="รหัสทรัพยากร" placeholder="resource id" value={f.resourceId} onChange={(e) => setF({ ...f, resourceId: e.target.value })} />
        <button onClick={load}>ค้นหา</button>
      </div>
      <table aria-label="บันทึกการตรวจสอบ" className="small">
        <thead><tr><th>#</th><th>เวลา</th><th>ผู้กระทำ</th><th>Action</th><th>ทรัพยากร</th><th>ผล</th><th>เหตุผล</th><th>ผนึก</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.id}</td><td>{fmt(r.at)}</td><td>{r.actor}</td><td className="mono">{r.action}</td>
              <td className="mono">{r.resourceType}{r.resourceId ? ` ${r.resourceId.slice(0, 12)}` : ''}</td>
              <td><span className={`badge ${r.decision === 'deny' ? 'warn' : r.decision === 'allow' ? 'published' : ''}`}>{DECISION_TH[r.decision]}</span>{(r.data as { selfApproved?: boolean } | null)?.selfApproved ? <> <span className="badge warn">อนุมัติตัวเอง</span></> : null}</td><td>{r.reason ?? ''}</td><td className={r.sealed ? 'ok' : 'muted'} title={r.sealed ? 'ผนึกแล้ว' : 'รอผนึก'}>{r.sealed ? '✓' : '…'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
