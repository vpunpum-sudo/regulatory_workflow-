import { useEffect, useState } from 'react';
import { useLive } from '../live';
import { api } from '../api';
import { dateLocale, useLocale, useT } from '../locale';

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
const PROBLEM: Record<string, [string, string]> = { changed: ['เนื้อหาถูกแก้', 'Content was changed'], missing: ['แถวหายไป', 'Row is missing'], broken: ['ห่วงโซ่ขาด', 'Chain is broken'], unsealed: ['ยังไม่ถูกผนึก', 'Not sealed yet'] };
const DECISION: Record<string, [string, string]> = { allow: ['อนุญาต', 'Allowed'], deny: ['ปฏิเสธ', 'Denied'], info: ['บันทึก', 'Info'] };

export function AuditLog() {
  const t = useT();
  const [locale] = useLocale();
  const fmt = (d: string) => new Date(d).toLocaleString(dateLocale(locale), { dateStyle: 'short', timeStyle: 'medium' });
  const [rows, setRows] = useState<Row[]>([]);
  const [check, setCheck] = useState<Check | null>(null);
  const [f, setF] = useState({ action: '', actor: '', resourceType: '', resourceId: '' });
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v.trim()) as Array<[string, string]>);
    try { setRows(await api<Row[]>('GET', `/api/audit?${q}`)); setError(null); } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), []);
  useLive(load, true, []); // audit rows are not pushed (reading a page writes one); this page polls
  const verify = async () => {
    try { setCheck(await api<Check>('GET', '/api/audit/verify')); } catch (e) { setError((e as Error).message); }
  };

  return (
    <section className="pad">
      <h2>{t('บันทึกการตรวจสอบ (Audit Log)', 'Audit log')}</h2>
      {error && <p className="error">{error}</p>}
      <div className="card" aria-label={t('ตรวจห่วงโซ่ Hash', 'Verify hash chain')}>
        <div className="row">
          <button className="primary" onClick={verify}>{t('ตรวจห่วงโซ่ Hash', 'Verify hash chain')}</button>
          {check && (check.ok
            ? <span className="ok">{t(`ห่วงโซ่ Hash ถูกต้อง: ผนึกแล้ว ${check.sealed} จาก ${check.rows} แถว`, `Hash chain is valid: ${check.sealed} of ${check.rows} rows sealed`)}</span>
            : <span className="error">{t(`พบปัญหา ${check.problems.length} จุด`, `${check.problems.length} problem(s) found`)}</span>)}
        </div>
        {check?.head && <p className="small muted mono">Head #{check.head.seq} {check.head.hash} · {fmt(check.head.sealedAt)} {t('(เก็บค่านี้นอกระบบเพื่อตรวจการเขียนทับทั้งห่วงโซ่)', '(keep this value outside the system to detect a rewrite of the whole chain)')}</p>}
        {check && check.problems.length > 0 && (
          <ul aria-label={t('ปัญหาที่พบ', 'Problems found')}>{check.problems.slice(0, 50).map((p) => <li key={`${p.logId}-${p.problem}`} className="error">{t('แถว', 'Row')} #{p.logId}: {t(...PROBLEM[p.problem]!)}</li>)}</ul>
        )}
      </div>
      <div className="card row filter-bar">
        <input aria-label="Action" placeholder={t('action เช่น incident.', 'action, e.g. incident.')} value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} />
        <input aria-label={t('ผู้ใช้', 'User')} placeholder="username" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} />
        <input aria-label={t('ชนิดทรัพยากร', 'Resource type')} placeholder="resource type" value={f.resourceType} onChange={(e) => setF({ ...f, resourceType: e.target.value })} />
        <input aria-label={t('รหัสทรัพยากร', 'Resource id')} placeholder="resource id" value={f.resourceId} onChange={(e) => setF({ ...f, resourceId: e.target.value })} />
        <button onClick={load}>{t('ค้นหา', 'Search')}</button>
      </div>
      <table aria-label={t('บันทึกการตรวจสอบ', 'Audit log')} className="small">
        <thead><tr><th>#</th><th>{t('เวลา', 'Time')}</th><th>{t('ผู้กระทำ', 'Actor')}</th><th>Action</th><th>{t('ทรัพยากร', 'Resource')}</th><th>{t('ผล', 'Result')}</th><th>{t('เหตุผล', 'Reason')}</th><th>{t('ผนึก', 'Sealed')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.id}</td><td>{fmt(r.at)}</td><td>{r.actor}</td><td className="mono">{r.action}</td>
              <td className="mono">{r.resourceType}{r.resourceId ? ` ${r.resourceId.slice(0, 12)}` : ''}</td>
              <td><span className={`badge ${r.decision === 'deny' ? 'warn' : r.decision === 'allow' ? 'published' : ''}`}>{t(...DECISION[r.decision]!)}</span>{(r.data as { selfApproved?: boolean } | null)?.selfApproved ? <> <span className="badge warn">{t('อนุมัติตัวเอง', 'Self-approved')}</span></> : null}</td><td>{r.reason ?? ''}</td><td className={r.sealed ? 'ok' : 'muted'} title={r.sealed ? t('ผนึกแล้ว', 'Sealed') : t('รอผนึก', 'Waiting to be sealed')}>{r.sealed ? '✓' : '…'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
