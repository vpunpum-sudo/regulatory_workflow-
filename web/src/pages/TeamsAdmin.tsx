import { useEffect, useState } from 'react';
import { useLive } from '../live';
import { api } from '../api';
import { useT } from '../locale';

/**
 * ทีม (Teams), platform admin only: create, rename, deactivate and reactivate teams from the web, so a
 * new installation does not need teams seeded in the database. The key is fixed once created because
 * workflows refer to it. A team in use (members or workflows) is deactivated, never deleted; only an
 * unused team can be deleted. Every change is written to the audit log.
 */

export interface AdminTeam {
  key: string; name: string; orgUnit: string; orgUnitName: string; active: boolean; members: number; workflows: number;
}
interface OrgUnit { key: string; name: string; parent: string | null }

const KEY = '[a-z][a-z0-9_]{0,62}';

/** refresh: bump to reload (member counts change when the user table changes a membership). */
export function TeamsAdmin({ onChanged, refresh = 0 }: { onChanged?: () => void; refresh?: number }) {
  const t = useT();
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [units, setUnits] = useState<OrgUnit[]>([]);
  const [form, setForm] = useState({ key: '', name: '', orgUnit: '' });
  const [unit, setUnit] = useState({ key: '', name: '' });
  const [editing, setEditing] = useState<{ key: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = async () => {
    try {
      const [tl, u] = await Promise.all([api<AdminTeam[]>('GET', '/api/admin/teams'), api<OrgUnit[]>('GET', '/api/org-units')]);
      setTeams(tl);
      setUnits(u);
      setForm((f) => (f.orgUnit || !u.length ? f : { ...f, orgUnit: u[0]!.key }));
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), [refresh]);
  useLive(load, true, ['teams']);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); setSaved(what); setError(null); await load(); onChanged?.(); } catch (e) { setError((e as Error).message); setSaved(null); }
  };

  return (
    <section aria-labelledby="teams-h">
      <h2 id="teams-h">{t('ทีม', 'Teams')} <span className="muted">{t('(Teams)', '(ทีม)')}</span></h2>
      <p className="muted small">
        {t('ทีมใช้กำหนดว่างานในแต่ละขั้นของ Workflow ไปถึงใคร · รหัสทีม (key) เปลี่ยนไม่ได้หลังสร้าง · ทีมที่มีสมาชิกหรือ Workflow ใช้อยู่จะลบไม่ได้ ให้ปิดใช้งานแทน (สมาชิกเดิมและงานที่ค้างอยู่ยังทำต่อได้ แต่เลือกทีมนี้ให้งานใหม่ไม่ได้)',
          'Teams decide who receives the work at each workflow step. A team key cannot change after it is created. A team that has members or is used by a workflow cannot be deleted; deactivate it instead (existing members and open work continue, but the team cannot be chosen for new work).')}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="ok" role="status">{saved}</p>}

      <details className="card" open={units.length === 0}>
        <summary>{units.length === 0 ? t('เริ่มจากเพิ่มหน่วยงานก่อน (Add an org unit first)', 'Add an org unit first') : `${t('หน่วยงาน (Org units)', 'Org units')}: ${units.map((u) => u.name).join(', ')}`}</summary>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void run(t(`เพิ่มหน่วยงาน ${unit.name} แล้ว`, `Added org unit ${unit.name}`), async () => { await api('POST', '/api/admin/org-units', unit); setForm((f) => ({ ...f, orgUnit: unit.key })); setUnit({ key: '', name: '' }); }); }}>
          <input required pattern={KEY} aria-label={t('รหัสหน่วยงาน', 'Org unit key')} placeholder={t('รหัสหน่วยงาน เช่น org', 'Org unit key, e.g. org')} title={t('a-z, 0-9, _ ขึ้นต้นด้วยตัวอักษร', 'a-z, 0-9, _ starting with a letter')} value={unit.key} onChange={(e) => setUnit({ ...unit, key: e.target.value.trim() })} />
          <input required maxLength={120} aria-label={t('ชื่อหน่วยงาน', 'Org unit name')} placeholder={t('ชื่อหน่วยงาน', 'Org unit name')} value={unit.name} onChange={(e) => setUnit({ ...unit, name: e.target.value })} />
          <button type="submit">{t('เพิ่มหน่วยงาน', 'Add org unit')}</button>
        </form>
      </details>

      <form className="card row" aria-label={t('สร้างทีม', 'Create team')} onSubmit={(e) => { e.preventDefault(); void run(t(`สร้างทีม ${form.name} แล้ว`, `Created team ${form.name}`), async () => { await api('POST', '/api/admin/teams', form); setForm({ ...form, key: '', name: '' }); }); }}>
        <input required pattern={KEY} aria-label={t('รหัสทีม', 'Team key')} placeholder={t('รหัสทีม เช่น licensing', 'Team key, e.g. licensing')} title={t('a-z, 0-9, _ ขึ้นต้นด้วยตัวอักษร (เปลี่ยนไม่ได้ภายหลัง)', 'a-z, 0-9, _ starting with a letter (cannot be changed later)')} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.trim() })} />
        <input required maxLength={120} aria-label={t('ชื่อทีม', 'Team name')} placeholder={t('ชื่อทีม เช่น ทีมขอใบอนุญาต', 'Team name, e.g. Licensing team')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select required aria-label={t('หน่วยงานของทีม', 'Org unit of the team')} value={form.orgUnit} onChange={(e) => setForm({ ...form, orgUnit: e.target.value })} disabled={!units.length}>
          {units.map((u) => <option key={u.key} value={u.key}>{u.name} ({u.key})</option>)}
        </select>
        <button className="primary" type="submit" disabled={!units.length}>{t('สร้างทีม', 'Create team')}</button>
      </form>

      <table aria-label={t('รายชื่อทีม', 'Teams')} className="small">
        <thead><tr><th>{t('รหัส', 'Key')}</th><th>{t('ชื่อทีม', 'Team name')}</th><th>{t('หน่วยงาน', 'Org unit')}</th><th>{t('สมาชิก', 'Members')}</th><th>Workflow</th><th>{t('สถานะ', 'Status')}</th><th /></tr></thead>
        <tbody>
          {teams.length === 0 && <tr><td colSpan={7} className="muted">{t('ยังไม่มีทีม สร้างทีมแรกได้จากแบบฟอร์มด้านบน', 'No teams yet. Create the first one with the form above.')}</td></tr>}
          {teams.map((tm) => (
            <tr key={tm.key} className={tm.active ? '' : 'muted'}>
              <td className="mono">{tm.key}</td>
              <td>
                {editing?.key === tm.key ? (
                  <form className="row" onSubmit={(e) => { e.preventDefault(); void run(t(`เปลี่ยนชื่อทีม ${tm.key} แล้ว`, `Renamed team ${tm.key}`), async () => { await api('PATCH', `/api/admin/teams/${tm.key}`, { name: editing.name }); setEditing(null); }); }}>
                    <input required autoFocus maxLength={120} aria-label={t(`ชื่อใหม่ของทีม ${tm.key}`, `New name of team ${tm.key}`)} value={editing.name} onChange={(e) => setEditing({ key: tm.key, name: e.target.value })} />
                    <button className="primary" type="submit">{t('บันทึก', 'Save')}</button>
                    <button type="button" onClick={() => setEditing(null)}>{t('ยกเลิก', 'Cancel')}</button>
                  </form>
                ) : tm.name}
              </td>
              <td>{tm.orgUnitName}</td>
              <td>{tm.members}</td>
              <td>{tm.workflows}</td>
              <td><span className={tm.active ? 'badge published' : 'badge'}>{tm.active ? t('ใช้งาน', 'Active') : t('ปิดใช้งาน', 'Inactive')}</span></td>
              <td><div className="row">
                {editing?.key !== tm.key && <button onClick={() => setEditing({ key: tm.key, name: tm.name })}>{t('เปลี่ยนชื่อ', 'Rename')}</button>}
                {tm.active
                  ? <button onClick={() => { if (window.confirm(t(`ปิดใช้งานทีม ${tm.name}? สมาชิกและงานเดิมยังอยู่ แต่เลือกทีมนี้ให้งานใหม่ไม่ได้`, `Deactivate team ${tm.name}? Members and open work stay, but the team cannot be chosen for new work.`))) void run(t(`ปิดใช้งานทีม ${tm.name} แล้ว`, `Deactivated team ${tm.name}`), () => api('PATCH', `/api/admin/teams/${tm.key}`, { active: false })); }}>{t('ปิดใช้งาน', 'Deactivate')}</button>
                  : <button onClick={() => void run(t(`เปิดใช้งานทีม ${tm.name} อีกครั้งแล้ว`, `Reactivated team ${tm.name}`), () => api('PATCH', `/api/admin/teams/${tm.key}`, { active: true }))}>{t('เปิดใช้งานอีกครั้ง', 'Reactivate')}</button>}
                {tm.members === 0 && tm.workflows === 0 ? (
                  <button onClick={() => { if (window.confirm(t(`ลบทีม ${tm.name} (${tm.key})? ลบแล้วกู้คืนไม่ได้`, `Delete team ${tm.name} (${tm.key})? This cannot be undone.`))) void run(t(`ลบทีม ${tm.name} แล้ว`, `Deleted team ${tm.name}`), () => api('DELETE', `/api/admin/teams/${tm.key}`)); }}>{t('ลบ', 'Delete')}</button>
                ) : (
                  <button disabled title={t(
                    `ลบไม่ได้: ทีมนี้มีสมาชิก ${tm.members} คน และถูกใช้ใน ${tm.workflows} Workflow/หน้าจอ — ย้ายสมาชิกออกและเลิกใช้ในงานออกแบบก่อน หรือใช้ "ปิดใช้งาน" แทน`,
                    `Cannot delete: ${tm.members} member(s) and ${tm.workflows} workflow(s)/screen(s) use this team. Remove them first, or deactivate instead.`)}>{t('ลบ', 'Delete')}</button>
                )}
              </div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
