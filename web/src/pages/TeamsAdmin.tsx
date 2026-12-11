import { useEffect, useState } from 'react';
import { api } from '../api';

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
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [units, setUnits] = useState<OrgUnit[]>([]);
  const [form, setForm] = useState({ key: '', name: '', orgUnit: '' });
  const [unit, setUnit] = useState({ key: '', name: '' });
  const [editing, setEditing] = useState<{ key: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = async () => {
    try {
      const [t, u] = await Promise.all([api<AdminTeam[]>('GET', '/api/admin/teams'), api<OrgUnit[]>('GET', '/api/org-units')]);
      setTeams(t);
      setUnits(u);
      setForm((f) => (f.orgUnit || !u.length ? f : { ...f, orgUnit: u[0]!.key }));
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), [refresh]);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); setSaved(what); setError(null); await load(); onChanged?.(); } catch (e) { setError((e as Error).message); setSaved(null); }
  };

  return (
    <section aria-labelledby="teams-h">
      <h2 id="teams-h">ทีม <span className="muted">(Teams)</span></h2>
      <p className="muted small">
        ทีมใช้กำหนดว่างานในแต่ละขั้นของ Workflow ไปถึงใคร · รหัสทีม (key) เปลี่ยนไม่ได้หลังสร้าง ·
        ทีมที่มีสมาชิกหรือ Workflow ใช้อยู่จะลบไม่ได้ ให้ปิดใช้งานแทน (สมาชิกเดิมและงานที่ค้างอยู่ยังทำต่อได้ แต่เลือกทีมนี้ให้งานใหม่ไม่ได้)
        <br />Team keys are permanent. A team in use is deactivated instead of deleted.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="ok" role="status">{saved}</p>}

      <details className="card" open={units.length === 0}>
        <summary>{units.length === 0 ? 'เริ่มจากเพิ่มหน่วยงานก่อน (Add an org unit first)' : `หน่วยงาน (Org units): ${units.map((u) => u.name).join(', ')}`}</summary>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void run(`เพิ่มหน่วยงาน ${unit.name} แล้ว`, async () => { await api('POST', '/api/admin/org-units', unit); setForm((f) => ({ ...f, orgUnit: unit.key })); setUnit({ key: '', name: '' }); }); }}>
          <input required pattern={KEY} aria-label="รหัสหน่วยงาน" placeholder="รหัสหน่วยงาน เช่น org" title="a-z, 0-9, _ ขึ้นต้นด้วยตัวอักษร" value={unit.key} onChange={(e) => setUnit({ ...unit, key: e.target.value.trim() })} />
          <input required maxLength={120} aria-label="ชื่อหน่วยงาน" placeholder="ชื่อหน่วยงาน" value={unit.name} onChange={(e) => setUnit({ ...unit, name: e.target.value })} />
          <button type="submit">เพิ่มหน่วยงาน</button>
        </form>
      </details>

      <form className="card row" aria-label="สร้างทีม" onSubmit={(e) => { e.preventDefault(); void run(`สร้างทีม ${form.name} แล้ว`, async () => { await api('POST', '/api/admin/teams', form); setForm({ ...form, key: '', name: '' }); }); }}>
        <input required pattern={KEY} aria-label="รหัสทีม" placeholder="รหัสทีม เช่น licensing" title="a-z, 0-9, _ ขึ้นต้นด้วยตัวอักษร (เปลี่ยนไม่ได้ภายหลัง)" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.trim() })} />
        <input required maxLength={120} aria-label="ชื่อทีม" placeholder="ชื่อทีม เช่น ทีมขอใบอนุญาต" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select required aria-label="หน่วยงานของทีม" value={form.orgUnit} onChange={(e) => setForm({ ...form, orgUnit: e.target.value })} disabled={!units.length}>
          {units.map((u) => <option key={u.key} value={u.key}>{u.name} ({u.key})</option>)}
        </select>
        <button className="primary" type="submit" disabled={!units.length}>สร้างทีม</button>
      </form>

      <table aria-label="รายชื่อทีม" className="small">
        <thead><tr><th>รหัส</th><th>ชื่อทีม</th><th>หน่วยงาน</th><th>สมาชิก</th><th>Workflow</th><th>สถานะ</th><th /></tr></thead>
        <tbody>
          {teams.length === 0 && <tr><td colSpan={7} className="muted">ยังไม่มีทีม สร้างทีมแรกได้จากแบบฟอร์มด้านบน (No teams yet)</td></tr>}
          {teams.map((t) => (
            <tr key={t.key} className={t.active ? '' : 'muted'}>
              <td className="mono">{t.key}</td>
              <td>
                {editing?.key === t.key ? (
                  <form className="row" onSubmit={(e) => { e.preventDefault(); void run(`เปลี่ยนชื่อทีม ${t.key} แล้ว`, async () => { await api('PATCH', `/api/admin/teams/${t.key}`, { name: editing.name }); setEditing(null); }); }}>
                    <input required autoFocus maxLength={120} aria-label={`ชื่อใหม่ของทีม ${t.key}`} value={editing.name} onChange={(e) => setEditing({ key: t.key, name: e.target.value })} />
                    <button className="primary" type="submit">บันทึก</button>
                    <button type="button" onClick={() => setEditing(null)}>ยกเลิก</button>
                  </form>
                ) : t.name}
              </td>
              <td>{t.orgUnitName}</td>
              <td>{t.members}</td>
              <td>{t.workflows}</td>
              <td><span className={t.active ? 'badge published' : 'badge'}>{t.active ? 'ใช้งาน' : 'ปิดใช้งาน'}</span></td>
              <td><div className="row">
                {editing?.key !== t.key && <button onClick={() => setEditing({ key: t.key, name: t.name })}>เปลี่ยนชื่อ</button>}
                {t.active
                  ? <button onClick={() => { if (window.confirm(`ปิดใช้งานทีม ${t.name}? สมาชิกและงานเดิมยังอยู่ แต่เลือกทีมนี้ให้งานใหม่ไม่ได้`)) void run(`ปิดใช้งานทีม ${t.name} แล้ว`, () => api('PATCH', `/api/admin/teams/${t.key}`, { active: false })); }}>ปิดใช้งาน</button>
                  : <button onClick={() => void run(`เปิดใช้งานทีม ${t.name} อีกครั้งแล้ว`, () => api('PATCH', `/api/admin/teams/${t.key}`, { active: true }))}>เปิดใช้งานอีกครั้ง</button>}
                {t.members === 0 && t.workflows === 0 && (
                  <button onClick={() => { if (window.confirm(`ลบทีม ${t.name} (${t.key})? ลบแล้วกู้คืนไม่ได้`)) void run(`ลบทีม ${t.name} แล้ว`, () => api('DELETE', `/api/admin/teams/${t.key}`)); }}>ลบ</button>
                )}
              </div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
