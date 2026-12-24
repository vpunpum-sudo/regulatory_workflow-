import { useCallback, useEffect, useState } from 'react';
import { Flash } from '../flash';
import { confirmDialog } from '../confirm';
import { api } from '../api';
import { useT } from '../locale';
import { FieldHistory } from './FieldHistory';

/**
 * Shared data (Phase 4, FR-DM-01 / FR-DM-10): the Data Dictionary and Reference Datasets.
 * Designers and approvers read; a designer changes what their team owns (the server decides).
 */

interface DictField { key: string; labelTh: string; labelEn: string | null; dataType: string; format: string | null; classification: string; ownerTeam: string; description: string | null }
interface Dataset { key: string; name: string; recordSchema: { properties?: Record<string, unknown>; required?: string[] }; labelField: string; classification: string; ownerTeam: string; archived?: boolean }
interface Rec { code: string; data: Record<string, unknown>; validFrom: string; validTo: string | null }

const TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'geojson-point', 'geojson-features', 'array', 'object'];
const CLASS: Record<string, [string, string]> = { public: ['เปิดเผย', 'Public'], internal: ['ภายใน', 'Internal'], confidential: ['ลับ', 'Confidential'], personal: ['ข้อมูลส่วนบุคคล', 'Personal data'] };
const today = () => new Date().toISOString().slice(0, 10);
const blankField = { key: '', labelTh: '', labelEn: '', dataType: 'string', classification: 'internal', ownerTeam: '', description: '' };

export function SharedData() {
  const tr = useT();
  const cls = (k: string) => (CLASS[k] ? tr(...CLASS[k]!) : k);
  const [fields, setFields] = useState<DictField[]>([]);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [form, setForm] = useState(blankField);
  const [dsForm, setDsForm] = useState({ key: '', name: '', columns: 'name', classification: 'public', ownerTeam: '' });
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [f, d] = await Promise.all([api<DictField[]>('GET', '/api/data/fields'), api<Dataset[]>('GET', '/api/data/datasets')]);
    setFields(f);
    setDatasets(d);
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);
  useEffect(() => {
    api<{ teams: string[] }>('GET', '/api/me').then((me) => {
      const t = me.teams[0] ?? '';
      setForm((f) => ({ ...f, ownerTeam: f.ownerTeam || t }));
      setDsForm((f) => ({ ...f, ownerTeam: f.ownerTeam || t }));
    }).catch(() => undefined);
  }, []);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try { setMsg(null); await fn(); await load(); setMsg({ text: label }); } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };
  const saveField = () => run(tr(`บันทึก ${form.key} แล้ว`, `Saved ${form.key}`), async () => {
    await api('PUT', `/api/data/fields/${encodeURIComponent(form.key)}`, { ...form, labelEn: form.labelEn || null, description: form.description || null });
    setForm({ ...blankField, ownerTeam: form.ownerTeam });
  });
  const createDataset = () => run(tr(`สร้างชุดข้อมูล ${dsForm.key} แล้ว`, `Created dataset ${dsForm.key}`), async () => {
    const cols = dsForm.columns.split(',').map((c) => c.trim()).filter(Boolean);
    await api('POST', '/api/data/datasets', {
      key: dsForm.key, name: dsForm.name, classification: dsForm.classification, ownerTeam: dsForm.ownerTeam, labelField: cols[0] ?? 'name',
      recordSchema: { type: 'object', properties: Object.fromEntries(cols.map((c) => [c, { type: 'string' }])), required: cols.slice(0, 1), additionalProperties: false },
    });
    setOpen(dsForm.key);
  });

  const archiveDataset = async (d: Dataset) => {
    const msg = d.archived
      ? tr(`กู้คืนชุดข้อมูล “${d.name}” (${d.key})?`, `Restore dataset “${d.name}” (${d.key})?`)
      : tr(`เก็บถาวรชุดข้อมูล “${d.name}” (${d.key})? หน้าจอที่ใช้อยู่ยังแสดงรายการได้ แต่เลือกชุดนี้ใน Designer และเพิ่มรายการใหม่ไม่ได้ กู้คืนได้ภายหลัง`,
          `Archive dataset “${d.name}” (${d.key})? Screens that already use it keep working, but it can no longer be picked in the Designer or get new entries. You can restore it later.`);
    if (!(await confirmDialog(msg))) return;
    void run(d.archived ? tr(`กู้คืน ${d.key} แล้ว`, `Restored ${d.key}`) : tr(`เก็บถาวร ${d.key} แล้ว`, `Archived ${d.key}`), () => api('PUT', `/api/data/datasets/${d.key}/archive`, { archived: !d.archived }));
  };
  const deleteDataset = async (d: Dataset) => {
    if (!(await confirmDialog(tr(`ลบชุดข้อมูล “${d.name}” (${d.key}) พร้อมรายการทั้งหมดและประวัติ? ลบแล้วกู้คืนไม่ได้ (ถ้ามีหน้าจอใช้อยู่ ระบบจะไม่ให้ลบ ให้เก็บถาวรแทน)`,
      `Delete dataset “${d.name}” (${d.key}) with all its entries and history? This cannot be undone. If a screen uses it, deleting is refused: archive it instead.`)))) return;
    void run(tr(`ลบชุดข้อมูล ${d.key} แล้ว`, `Deleted dataset ${d.key}`), async () => {
      await api('DELETE', `/api/data/datasets/${d.key}`);
      if (open === d.key) setOpen(null);
    });
  };

  return (
    <section className="pad shared-data">
      <h2>{tr('ข้อมูลกลาง', 'Shared data')}</h2>
      <p className="muted">{tr('พจนานุกรมข้อมูล (Data Dictionary) และข้อมูลอ้างอิง (Reference Data) ที่ใช้ร่วมกันทุก Workflow · แก้ไขได้เฉพาะทีมเจ้าของ', 'The data dictionary and reference data shared by every workflow. Only the owner team can edit.')}</p>
      <Flash msg={msg} bar />

      <h3>{tr('พจนานุกรมข้อมูล', 'Data dictionary')}</h3>
      <table>
        <thead><tr><th>Key</th><th>{tr('ชื่อ', 'Name')}</th><th>{tr('ชนิด', 'Type')}</th><th>{tr('ความลับ', 'Classification')}</th><th>{tr('ทีมเจ้าของ', 'Owner team')}</th><th>{tr('คำอธิบาย', 'Description')}</th><th /></tr></thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.key}>
              <td><code>{f.key}</code></td><td>{f.labelTh}{f.labelEn ? <span className="muted"> · {f.labelEn}</span> : null}</td><td>{f.dataType}</td>
              <td><span className={`badge ${f.classification === 'personal' || f.classification === 'confidential' ? 'warn' : ''}`}>{cls(f.classification)}</span></td>
              <td>{f.ownerTeam}</td><td className="muted">{f.description}</td>
              <td><button className="small" onClick={() => setForm({ ...f, labelEn: f.labelEn ?? '', description: f.description ?? '' })}>{tr('แก้ไข', 'Edit')}</button> <button className="small" onClick={() => setHistory(f.key)}>{tr('ประวัติ', 'History')}</button></td>
            </tr>
          ))}
          {!fields.length && <tr><td colSpan={7} className="muted">{tr('ยังไม่มีรายการ', 'No entries yet')}</td></tr>}
        </tbody>
      </table>
      {history && <FieldHistory fieldKey={history} onClose={() => setHistory(null)} />}
      <div className="row wrap" aria-label={tr('เพิ่มหรือแก้รายการพจนานุกรม', 'Add or edit a dictionary entry')}>
        <input aria-label={tr('key ของข้อมูล', 'Data key')} placeholder={tr('key เช่น customer.phone', 'key, e.g. customer.phone')} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        <input aria-label={tr('ชื่อ (ไทย)', 'Name (Thai)')} placeholder={tr('ชื่อ (ไทย)', 'Name (Thai)')} value={form.labelTh} onChange={(e) => setForm({ ...form, labelTh: e.target.value })} />
        <input aria-label={tr('ชื่อ (อังกฤษ)', 'Name (English)')} placeholder={tr('ชื่อ (อังกฤษ)', 'Name (English)')} value={form.labelEn} onChange={(e) => setForm({ ...form, labelEn: e.target.value })} />
        <select aria-label={tr('ชนิดข้อมูล', 'Data type')} value={form.dataType} onChange={(e) => setForm({ ...form, dataType: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        <select aria-label={tr('ระดับความลับ', 'Classification level')} value={form.classification} onChange={(e) => setForm({ ...form, classification: e.target.value })}>
          {Object.keys(CLASS).map((k) => <option key={k} value={k}>{cls(k)}</option>)}
        </select>
        <input aria-label={tr('ทีมเจ้าของข้อมูล', 'Data owner team')} placeholder={tr('ทีมเจ้าของ', 'Owner team')} value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })} />
        <input aria-label={tr('คำอธิบาย', 'Description')} placeholder={tr('คำอธิบาย', 'Description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <button className="primary" onClick={saveField}>{tr('บันทึกรายการ', 'Save entry')}</button>
      </div>

      <h3>{tr('ข้อมูลอ้างอิง', 'Reference data')}</h3>
      <table>
        <thead><tr><th>Key</th><th>{tr('ชื่อ', 'Name')}</th><th>{tr('ช่องของรายการ', 'Columns')}</th><th>{tr('ความลับ', 'Classification')}</th><th>{tr('ทีมเจ้าของ', 'Owner team')}</th><th /></tr></thead>
        <tbody>
          {datasets.map((d) => (
            <tr key={d.key}>
              <td><code>{d.key}</code></td><td>{d.name}{d.archived && <> <span className="muted">({tr('เก็บถาวร', 'archived')})</span></>}</td><td>{Object.keys(d.recordSchema.properties ?? {}).join(', ')}</td>
              <td>{cls(d.classification)}</td><td>{d.ownerTeam}</td>
              <td><div className="row wrap">
                <button className="small" onClick={() => setOpen(open === d.key ? null : d.key)}>{open === d.key ? tr('ซ่อนรายการ', 'Hide entries') : tr('ดูรายการ', 'View entries')}</button>
                <button className="small" onClick={() => archiveDataset(d)}>{d.archived ? tr('กู้คืน', 'Restore') : tr('เก็บถาวร', 'Archive')}</button>
                <button className="small" onClick={() => deleteDataset(d)}>{tr('ลบชุดข้อมูล', 'Delete dataset')}</button>
              </div></td>
            </tr>
          ))}
          {!datasets.length && <tr><td colSpan={6} className="muted">{tr('ยังไม่มีชุดข้อมูล', 'No datasets yet')}</td></tr>}
        </tbody>
      </table>
      <div className="row wrap" aria-label={tr('สร้างชุดข้อมูลอ้างอิง', 'Create reference dataset')}>
        <input aria-label={tr('key ของชุดข้อมูล', 'Dataset key')} placeholder={tr('key เช่น districts', 'key, e.g. districts')} value={dsForm.key} onChange={(e) => setDsForm({ ...dsForm, key: e.target.value })} />
        <input aria-label={tr('ชื่อชุดข้อมูล', 'Dataset name')} placeholder={tr('ชื่อชุดข้อมูล', 'Dataset name')} value={dsForm.name} onChange={(e) => setDsForm({ ...dsForm, name: e.target.value })} />
        <input aria-label={tr('ช่องของรายการ', 'Columns')} placeholder={tr('ช่อง คั่นด้วย , (ช่องแรกคือชื่อที่แสดง)', 'Columns separated by , (the first is the display name)')} value={dsForm.columns} onChange={(e) => setDsForm({ ...dsForm, columns: e.target.value })} />
        <select aria-label={tr('ระดับความลับของชุดข้อมูล', 'Dataset classification level')} value={dsForm.classification} onChange={(e) => setDsForm({ ...dsForm, classification: e.target.value })}>
          {Object.keys(CLASS).map((k) => <option key={k} value={k}>{cls(k)}</option>)}
        </select>
        <input aria-label={tr('ทีมเจ้าของชุดข้อมูล', 'Dataset owner team')} placeholder={tr('ทีมเจ้าของ', 'Owner team')} value={dsForm.ownerTeam} onChange={(e) => setDsForm({ ...dsForm, ownerTeam: e.target.value })} />
        <button className="primary" onClick={createDataset}>{tr('สร้างชุดข้อมูล', 'Create dataset')}</button>
      </div>
      {open && datasets.find((d) => d.key === open) && <Records ds={datasets.find((d) => d.key === open)!} onMsg={setMsg} />}

      <InstanceSearch onMsg={setMsg} />
    </section>
  );
}

function Records({ ds, onMsg }: { ds: Dataset; onMsg: (m: { text: string; error?: boolean }) => void }) {
  const tr = useT();
  const cols = Object.keys(ds.recordSchema.properties ?? {});
  const [on, setOn] = useState(today());
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Rec[]>([]);
  const [rec, setRec] = useState<{ code: string; validFrom: string; data: Record<string, string> }>({ code: '', validFrom: today(), data: {} });
  const load = useCallback(async () => {
    setRows(await api<Rec[]>('GET', `/api/data/datasets/${ds.key}/records?${all ? 'all=true' : `on=${on}`}`));
  }, [ds.key, on, all]);
  useEffect(() => { load().catch((e) => onMsg({ text: e.message, error: true })); }, [load, onMsg]);
  const put = async (code: string, data: Record<string, unknown> | null, validFrom: string) => {
    try {
      await api('PUT', `/api/data/datasets/${ds.key}/records/${encodeURIComponent(code)}`, { data, validFrom });
      onMsg({ text: data ? tr(`บันทึก ${code} (มีผล ${validFrom}) แล้ว`, `Saved ${code} (effective ${validFrom})`) : tr(`เลิกใช้ ${code} ตั้งแต่ ${validFrom} แล้ว`, `Retired ${code} from ${validFrom}`) });
      await load();
    } catch (e) { onMsg({ text: (e as Error).message, error: true }); }
  };
  const remove = async (code: string) => {
    if (!(await confirmDialog(tr(`ลบรายการ ${code} ออกจากชุด “${ds.name}” ทุกฉบับรวมประวัติ? ลบแล้วกู้คืนไม่ได้ (ถ้าแค่ไม่ต้องการให้เลือกอีก ให้ใช้ “เลิกใช้ตั้งแต่” แทน เพื่อเก็บประวัติ)`,
      `Delete entry ${code} from “${ds.name}”, including all its versions? This cannot be undone. To only stop offering it, use “Retire from” instead and keep the history.`)))) return;
    try {
      await api('DELETE', `/api/data/datasets/${ds.key}/records/${encodeURIComponent(code)}`);
      onMsg({ text: tr(`ลบรายการ ${code} แล้ว`, `Deleted entry ${code}`) });
      await load();
    } catch (e) { onMsg({ text: (e as Error).message, error: true }); }
  };
  return (
    <div className="card" data-dataset={ds.key}>
      <h4>{tr('รายการของ', 'Entries of')} {ds.name} (<code>{ds.key}</code>)</h4>
      <div className="row">
        <label>{tr('ณ วันที่', 'As of')} <input type="date" aria-label={tr('รายการที่มีผล ณ วันที่', 'Entries effective on date')} value={on} disabled={all} onChange={(e) => setOn(e.target.value)} /></label>
        <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {tr('แสดงทุกฉบับ (ประวัติ)', 'Show all versions (history)')}</label>
      </div>
      <table>
        <thead><tr><th>{tr('รหัส', 'Code')}</th>{cols.map((c) => <th key={c}>{c}</th>)}<th>{tr('มีผลตั้งแต่', 'Effective from')}</th><th>{tr('ถึง', 'To')}</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.code}@${r.validFrom}`}>
              <td><code>{r.code}</code></td>{cols.map((c) => <td key={c}>{String(r.data[c] ?? '')}</td>)}<td>{r.validFrom}</td><td>{r.validTo ?? '—'}</td>
              <td><div className="row wrap">
                {!r.validTo && !ds.archived && <button className="small" onClick={() => put(r.code, null, rec.validFrom)}>{tr('เลิกใช้ตั้งแต่', 'Retire from')} {rec.validFrom}</button>}
                {!ds.archived && <button className="small" aria-label={tr(`ลบรายการ ${r.code}`, `Delete entry ${r.code}`)} onClick={() => remove(r.code)}>{tr('ลบ', 'Delete')}</button>}
              </div></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={cols.length + 4} className="muted">{tr('ไม่มีรายการ', 'No entries')}</td></tr>}
        </tbody>
      </table>
      {ds.archived && <p className="muted">{tr('ชุดข้อมูลนี้เก็บถาวรอยู่ กู้คืนก่อนจึงจะเพิ่มหรือแก้รายการได้', 'This dataset is archived. Restore it to add or change entries.')}</p>}
      {!ds.archived && <div className="row wrap" aria-label={tr('เพิ่มหรือเปลี่ยนรายการ', 'Add or change an entry')}>
        <input aria-label={tr('รหัสรายการ', 'Entry code')} placeholder={tr('รหัส', 'Code')} value={rec.code} onChange={(e) => setRec({ ...rec, code: e.target.value })} />
        {cols.map((c) => <input key={c} aria-label={tr(`ค่า ${c}`, `Value ${c}`)} placeholder={c} value={rec.data[c] ?? ''} onChange={(e) => setRec({ ...rec, data: { ...rec.data, [c]: e.target.value } })} />)}
        <label>{tr('มีผลตั้งแต่', 'Effective from')} <input type="date" aria-label={tr('มีผลตั้งแต่', 'Effective from')} value={rec.validFrom} onChange={(e) => setRec({ ...rec, validFrom: e.target.value })} /></label>
        <button className="primary" onClick={() => put(rec.code, Object.fromEntries(Object.entries(rec.data).filter(([, v]) => v !== '')), rec.validFrom)}>{tr('บันทึกรายการ', 'Save entry')}</button>
      </div>}
    </div>
  );
}

interface Hit { instanceId: string; businessKey: string | null; status: string; startedAt: string; fields: Record<string, string> }
interface InstanceData {
  lineage: Array<{ path: string; nodeId: string; sources: string[]; expression: unknown; workflow: string; version: number }>;
  history: Array<{ path: string; old: unknown; value: unknown; nodeId: string; actor: string; at: string }>;
}

/** Search instances by a projected field (FR-DM-11) and see where each mapped value came from (FR-DM-07/08). */
function InstanceSearch({ onMsg }: { onMsg: (m: { text: string; error?: boolean }) => void }) {
  const tr = useT();
  const [q, setQ] = useState({ workflow: '', path: '', eq: '', from: '', to: '' });
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [detail, setDetail] = useState<{ id: string; data: InstanceData } | null>(null);
  const search = async () => {
    try {
      const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v.trim() !== ''));
      setHits(await api<Hit[]>('GET', `/api/data/search?${params}`));
      setDetail(null);
    } catch (e) { onMsg({ text: (e as Error).message, error: true }); }
  };
  const show = async (id: string) => {
    try { setDetail({ id, data: await api<InstanceData>('GET', `/api/instances/${id}/data`) }); } catch (e) { onMsg({ text: (e as Error).message, error: true }); }
  };
  const fmt = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));
  return (
    <>
      <h3>{tr('ค้นหางานจากข้อมูล', 'Find work by data')}</h3>
      <p className="muted">{tr('ค้นได้เฉพาะฟิลด์ที่ Workflow กำหนดให้ใช้ค้นหา · ข้อมูลส่วนบุคคลและข้อมูลลับเห็นเฉพาะทีมเจ้าของ', 'Only fields that the workflow marks as searchable can be searched. Personal and confidential data is visible to the owner team only.')}</p>
      <div className="row wrap" aria-label={tr('ค้นหางาน', 'Find work')}>
        <input aria-label="Workflow" placeholder={tr('Workflow เช่น scenario_c', 'Workflow, e.g. scenario_c')} value={q.workflow} onChange={(e) => setQ({ ...q, workflow: e.target.value })} />
        <input aria-label={tr('ฟิลด์', 'Field')} placeholder={tr('ฟิลด์ เช่น design.route_length_m', 'Field, e.g. design.route_length_m')} value={q.path} onChange={(e) => setQ({ ...q, path: e.target.value })} />
        <input aria-label={tr('เท่ากับ', 'Equals')} placeholder={tr('เท่ากับ', 'Equals')} value={q.eq} onChange={(e) => setQ({ ...q, eq: e.target.value })} />
        <input aria-label={tr('ตั้งแต่', 'From')} placeholder={tr('ตั้งแต่ (ตัวเลข/วันที่)', 'From (number/date)')} value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value })} />
        <input aria-label={tr('ถึง', 'To')} placeholder={tr('ถึง', 'To')} value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} />
        <button className="primary" onClick={search}>{tr('ค้นหา', 'Search')}</button>
      </div>
      {hits && (
        <table aria-label={tr('ผลการค้นหา', 'Search results')}>
          <thead><tr><th>{tr('งาน', 'Item')}</th><th>{tr('สถานะ', 'Status')}</th><th>{tr('ฟิลด์', 'Field')}</th><th /></tr></thead>
          <tbody>
            {hits.map((h) => (
              <tr key={h.instanceId}>
                <td><code>{h.businessKey ?? h.instanceId.slice(0, 8)}</code></td><td>{h.status}</td>
                <td>{Object.entries(h.fields).map(([k, v]) => <div key={k}><code>{k}</code> = {v}</div>)}</td>
                <td><button className="small" onClick={() => show(h.instanceId)}>{tr('ที่มาของข้อมูล', 'Data origin')}</button></td>
              </tr>
            ))}
            {!hits.length && <tr><td colSpan={4} className="muted">{tr('ไม่พบงาน', 'No work found')}</td></tr>}
          </tbody>
        </table>
      )}
      {detail && (
        <div className="card" aria-label={tr('ที่มาของข้อมูล', 'Data origin')}>
          <h4>{tr('ที่มาของข้อมูล (Lineage)', 'Data origin (lineage)')}</h4>
          <table className="lineage">
            <thead><tr><th>{tr('ฟิลด์', 'Field')}</th><th>{tr('เขียนโดยขั้นตอน', 'Written by step')}</th><th>{tr('มาจาก', 'Comes from')}</th><th>Workflow</th></tr></thead>
            <tbody>
              {detail.data.lineage.map((l) => (
                <tr key={l.path}><td><code>{l.path}</code></td><td>{l.nodeId}</td><td>{l.sources.join(', ') || tr('(ค่าคงที่)', '(constant)')}</td><td>{l.workflow} v{l.version}</td></tr>
              ))}
            </tbody>
          </table>
          <h4>{tr('ประวัติการเปลี่ยนค่า', 'Value change history')}</h4>
          <table className="lineage">
            <thead><tr><th>{tr('เวลา', 'Time')}</th><th>{tr('ฟิลด์', 'Field')}</th><th>{tr('ค่าเดิม', 'Old value')}</th><th>{tr('ค่าใหม่', 'New value')}</th><th>{tr('โดย', 'By')}</th></tr></thead>
            <tbody>
              {detail.data.history.map((h, i) => (
                <tr key={i}><td>{new Date(h.at).toLocaleString('th-TH')}</td><td><code>{h.path}</code></td><td>{fmt(h.old)}</td><td>{fmt(h.value)}</td><td>{h.actor} ({h.nodeId})</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
