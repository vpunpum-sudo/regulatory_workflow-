import { useEffect, useState } from 'react';
import { useLive } from '../live';
import { api } from '../api';
import { TeamsAdmin, type AdminTeam } from './TeamsAdmin';
import { dateLocale, useLocale, useT } from '../locale';

/**
 * สิทธิ์ผู้ใช้ (platform admin only): who may sign in, their roles and teams. Changes apply at once
 * and are written to the audit log. A person appears in the table before they first sign in; roles
 * and teams can be set after that first sign-in.
 */

interface Row {
  email: string | null; userId: string | null; name: string | null; allowed: boolean; bootstrap: boolean; active: boolean;
  note: string | null; lastLogin: string | null; roles: string[]; teams: string[];
}

const ROLES: Array<[string, string, string]> = [
  ['platform_admin', 'ผู้ดูแลระบบ', 'Platform admin'], ['workflow_designer', 'ผู้ออกแบบ Workflow', 'Workflow designer'], ['change_approver', 'ผู้อนุมัติการเปลี่ยนแปลง', 'Change approver'],
  ['task_worker', 'ผู้ปฏิบัติงาน', 'Task worker'], ['process_owner', 'เจ้าของกระบวนการ', 'Process owner'], ['auditor', 'ผู้ตรวจสอบ', 'Auditor'],
];

export function AccessAdmin() {
  const t = useT();
  const [locale] = useLocale();
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleString(dateLocale(locale), { dateStyle: 'short', timeStyle: 'short' }) : t('ยังไม่เคยเข้า', 'Never signed in'));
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
  useLive(load, true, ['access', 'teams']);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); setSaved(what); setError(null); await load(); setChanges((n) => n + 1); } catch (e) { setError((e as Error).message); setSaved(null); }
  };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <section className="pad">
      <h2>{t('สิทธิ์ผู้ใช้', 'User access')}</h2>
      <p className="muted small">{t('เฉพาะอีเมลในรายชื่อนี้ (และผู้ดูแลระบบเริ่มต้น) เท่านั้นที่เข้าระบบได้ แม้จะมีบัญชีกลางแล้วก็ตาม การเปลี่ยนแปลงมีผลทันทีและถูกบันทึกใน Audit Log', 'Only the emails on this list (and the initial administrator) can sign in, even with a central account. Changes apply at once and are written to the audit log.')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="ok" role="status">{saved}</p>}
      <div className="card">
        <label className="chip-check">
          <input type="checkbox" checked={selfApproval ?? false} disabled={selfApproval === null}
            onChange={(e) => { const on = e.target.checked; void run(on ? t('อนุญาตให้อนุมัติคำขอของตัวเองแล้ว', 'Self-approval is now allowed') : t('ต้องให้ผู้อื่นอนุมัติแล้ว', 'Approval by someone else is now required'), () => api('PUT', '/api/admin/settings', { allowSelfApproval: on })); }} />
          {' '}{t('ผู้อนุมัติอนุมัติคำขอเปลี่ยนแปลงของตัวเองได้', 'Approvers may approve their own change requests')}
        </label>
        <p className="muted small">{t('เมื่อเปิด ผู้ที่มีบทบาทผู้อนุมัติการเปลี่ยนแปลงจะอนุมัติงานที่ตัวเองส่งได้ ทุกครั้งที่อนุมัติตัวเองจะถูกบันทึกใน Audit Log ว่า “อนุมัติตัวเอง” ปิดเพื่อบังคับให้คนอื่นอนุมัติ (Separation of Duties)', 'When on, a user with the change approver role can approve what they submitted themselves, and each self-approval is logged as “self-approved”. Turn it off to force someone else to approve (separation of duties).')}</p>
      </div>
      <form className="card row" onSubmit={(e) => { e.preventDefault(); void run(t(`อนุญาต ${email} แล้ว`, `${email} is now allowed`), async () => { await api('POST', '/api/admin/access', { email, note: note || undefined }); setEmail(''); setNote(''); }); }}>
        <input type="email" required aria-label={t('อีเมลที่จะอนุญาต', 'Email to allow')} placeholder={t('อีเมลที่จะอนุญาต', 'Email to allow')} value={email} onChange={(e) => setEmail(e.target.value)} />
        <input aria-label={t('หมายเหตุ', 'Note')} placeholder={t('หมายเหตุ (ไม่บังคับ)', 'Note (optional)')} value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="primary" type="submit">{t('อนุญาตให้เข้าระบบ', 'Allow sign-in')}</button>
      </form>
      <table aria-label={t('รายชื่อผู้ใช้', 'Users')} className="small">
        <thead><tr><th>{t('อีเมล', 'Email')}</th><th>{t('สถานะ', 'Status')}</th><th>{t('เข้าล่าสุด', 'Last sign-in')}</th><th>{t('บทบาท', 'Roles')}</th><th>{t('ทีม', 'Teams')}</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.email ?? r.userId}>
              <td>{r.email}{r.name ? <><br /><span className="muted">{r.name}</span></> : null}{r.note ? <><br /><span className="muted">{r.note}</span></> : null}</td>
              <td>{r.bootstrap ? t('ผู้ดูแลเริ่มต้น', 'Initial admin') : r.allowed && r.active ? (r.lastLogin ? t('อนุญาต', 'Allowed') : t('อนุญาต · รอเข้าระบบครั้งแรก', 'Allowed · awaiting first sign-in'))  : r.allowed ? t('ถูกปิดใช้งาน', 'Deactivated') : t('ไม่อยู่ในรายชื่อ', 'Not on the list')}</td>
              <td>{fmt(r.lastLogin)}</td>
              <td>
                <div className="chips">{r.userId ? ROLES.map(([k, th, en]) => {
                  // Platform admin covers every other role (publishing still needs a second approver), so those boxes
                  // show as covered. Nothing stored changes: unchecking admin reveals the real individual roles.
                  const covered = k !== 'platform_admin' && r.roles.includes('platform_admin');
                  return (
                  <label key={k} className="chip-check" title={covered ? t('รวมอยู่ในสิทธิ์ผู้ดูแลระบบแล้ว', 'Included in Platform admin') : undefined}>
                    <input type="checkbox" checked={covered || r.roles.includes(k)} disabled={covered}
                      onChange={() => run(t(`บันทึกบทบาทของ ${r.email} แล้ว`, `Saved roles of ${r.email}`), () => api('PUT', `/api/admin/users/${r.userId}/roles`, { roles: toggle(r.roles, k) }))} /> {t(th, en)}
                  </label>
                  );
                }) : <span className="muted">{t('กำหนดได้หลังเข้าระบบครั้งแรก', 'Can be set once the user exists')}</span>}</div>
                {r.userId && r.roles.includes('platform_admin') && (
                  <p className="muted small">{t('ผู้ดูแลระบบรวมทุกบทบาทอยู่แล้ว จึงไม่ต้องเลือกบทบาทอื่น (การ Publish ยังต้องให้ผู้อนุมัติอีกคน) ยกเลิกติ๊กผู้ดูแลระบบเพื่อกำหนดบทบาทแยกรายตัว', 'Platform admin includes every role, so no other role needs choosing (publishing still needs a second approver). Untick Platform admin to set individual roles.')}</p>
                )}
              </td>
              <td>
                <div className="chips">{r.userId ? teams.filter((tm) => tm.active || r.teams.includes(tm.key)).map((tm) => (
                  <label key={tm.key} className="chip-check">
                    <input type="checkbox" checked={r.teams.includes(tm.key)}
                      onChange={() => run(t(`บันทึกทีมของ ${r.email} แล้ว`, `Saved teams of ${r.email}`), () => api('PUT', `/api/admin/users/${r.userId}/teams`, { teams: toggle(r.teams, tm.key) }))} /> {tm.name}{tm.active ? '' : t(' (ปิดใช้งาน)', ' (deactivated)')}
                  </label>
                )) : null}
                {r.userId && !teams.length ? <span className="muted">{t('ยังไม่มีทีม สร้างได้ที่ส่วน “ทีม” ด้านล่าง', 'No teams yet. Create one in the “Teams” section below.')}</span> : null}</div>
              </td>
              <td>
                {r.allowed && !r.bootstrap && r.email && (
                  <button onClick={() => { if (window.confirm(t(`เพิกถอนสิทธิ์ของ ${r.email}?`, `Revoke access for ${r.email}?`))) void run(t(`เพิกถอน ${r.email} แล้ว`, `Revoked ${r.email}`), () => api('DELETE', `/api/admin/access/${encodeURIComponent(r.email!)}`)); }}>{t('เพิกถอน', 'Revoke')}</button>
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
