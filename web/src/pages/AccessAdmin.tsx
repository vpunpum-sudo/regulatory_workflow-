import { useEffect, useState } from 'react';
import { api } from '../api';
import { TeamsAdmin, type AdminTeam } from './TeamsAdmin';

/**
 * สิทธิ์ผู้ใช้ (platform admin only): who may sign in, their roles and teams. Changes apply at once
 * and are written to the audit log. A person appears in the table before they first sign in; roles
 * and teams can be set after that first sign-in.
 */

interface Row {
  email: string | null; userId: string | null; name: string | null; allowed: boolean; bootstrap: boolean; active: boolean;
  note: string | null; lastLogin: string | null; roles: string[]; teams: string[];
}

const ROLES: Array<[string, string]> = [
  ['platform_admin', 'ผู้ดูแลระบบ'], ['workflow_designer', 'ผู้ออกแบบ Workflow'], ['change_approver', 'ผู้อนุมัติการเปลี่ยนแปลง'],
  ['task_worker', 'ผู้ปฏิบัติงาน'], ['process_owner', 'เจ้าของกระบวนการ'], ['auditor', 'ผู้ตรวจสอบ'],
];
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : 'ยังไม่เคยเข้า');

export function AccessAdmin() {
  const [rows, setRows] = useState<Row[]>([]);
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const [selfApproval, setSelfApproval] = useState<boolean | null>(null);

  const load = async () => {
    try {
      setRows(await api<Row[]>('GET', '/api/admin/access'));
      setTeams(await api<AdminTeam[]>('GET', '/api/admin/teams'));
      setSelfApproval((await api<{ allowSelfApproval: boolean }>('GET', '/api/admin/settings')).allowSelfApproval);
      setError(null);
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), []);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); setSaved(what); setError(null); await load(); setChanges((n) => n + 1); } catch (e) { setError((e as Error).message); setSaved(null); }
  };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <section className="pad">
      <h2>สิทธิ์ผู้ใช้</h2>
      <p className="muted small">เฉพาะอีเมลในรายชื่อนี้ (และผู้ดูแลระบบเริ่มต้น) เท่านั้นที่เข้าระบบได้ แม้จะมีบัญชีกลางแล้วก็ตาม การเปลี่ยนแปลงมีผลทันทีและถูกบันทึกใน Audit Log</p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="ok" role="status">{saved}</p>}
      <div className="card">
        <label className="chip-check">
          <input type="checkbox" checked={selfApproval ?? false} disabled={selfApproval === null}
            onChange={(e) => { const on = e.target.checked; void run(on ? 'อนุญาตให้อนุมัติคำขอของตัวเองแล้ว' : 'ต้องให้ผู้อื่นอนุมัติแล้ว', () => api('PUT', '/api/admin/settings', { allowSelfApproval: on })); }} />
          {' '}ผู้อนุมัติอนุมัติคำขอเปลี่ยนแปลงของตัวเองได้
        </label>
        <p className="muted small">เมื่อเปิด ผู้ที่มีบทบาทผู้อนุมัติการเปลี่ยนแปลงจะอนุมัติงานที่ตัวเองส่งได้ ทุกครั้งที่อนุมัติตัวเองจะถูกบันทึกใน Audit Log ว่า “อนุมัติตัวเอง” ปิดเพื่อบังคับให้คนอื่นอนุมัติ (Separation of Duties)</p>
      </div>
      <form className="card row" onSubmit={(e) => { e.preventDefault(); void run(`อนุญาต ${email} แล้ว`, async () => { await api('POST', '/api/admin/access', { email, note: note || undefined }); setEmail(''); setNote(''); }); }}>
        <input type="email" required aria-label="อีเมลที่จะอนุญาต" placeholder="อีเมลที่จะอนุญาต" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input aria-label="หมายเหตุ" placeholder="หมายเหตุ (ไม่บังคับ)" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="primary" type="submit">อนุญาตให้เข้าระบบ</button>
      </form>
      <table aria-label="รายชื่อผู้ใช้" className="small">
        <thead><tr><th>อีเมล</th><th>สถานะ</th><th>เข้าล่าสุด</th><th>บทบาท</th><th>ทีม</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.email ?? r.userId}>
              <td>{r.email}{r.name ? <><br /><span className="muted">{r.name}</span></> : null}{r.note ? <><br /><span className="muted">{r.note}</span></> : null}</td>
              <td>{r.bootstrap ? 'ผู้ดูแลเริ่มต้น' : r.allowed && r.active ? 'อนุญาต' : r.allowed ? 'ถูกปิดใช้งาน' : 'ไม่อยู่ในรายชื่อ'}</td>
              <td>{fmt(r.lastLogin)}</td>
              <td>
                <div className="chips">{r.userId ? ROLES.map(([k, th]) => (
                  <label key={k} className="chip-check">
                    <input type="checkbox" checked={r.roles.includes(k)}
                      onChange={() => run(`บันทึกบทบาทของ ${r.email} แล้ว`, () => api('PUT', `/api/admin/users/${r.userId}/roles`, { roles: toggle(r.roles, k) }))} /> {th}
                  </label>
                )) : <span className="muted">กำหนดได้หลังเข้าระบบครั้งแรก</span>}</div>
              </td>
              <td>
                <div className="chips">{r.userId ? teams.filter((t) => t.active || r.teams.includes(t.key)).map((t) => (
                  <label key={t.key} className="chip-check">
                    <input type="checkbox" checked={r.teams.includes(t.key)}
                      onChange={() => run(`บันทึกทีมของ ${r.email} แล้ว`, () => api('PUT', `/api/admin/users/${r.userId}/teams`, { teams: toggle(r.teams, t.key) }))} /> {t.name}{t.active ? '' : ' (ปิดใช้งาน)'}
                  </label>
                )) : null}
                {r.userId && !teams.length ? <span className="muted">ยังไม่มีทีม สร้างได้ที่ส่วน “ทีม” ด้านล่าง</span> : null}</div>
              </td>
              <td>
                {r.allowed && !r.bootstrap && r.email && (
                  <button onClick={() => { if (window.confirm(`เพิกถอนสิทธิ์ของ ${r.email}?`)) void run(`เพิกถอน ${r.email} แล้ว`, () => api('DELETE', `/api/admin/access/${encodeURIComponent(r.email!)}`)); }}>เพิกถอน</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <TeamsAdmin refresh={changes} onChanged={() => void load()} />
    </section>
  );
}
