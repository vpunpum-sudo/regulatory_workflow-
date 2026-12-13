import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { FieldHistory } from './FieldHistory';

/**
 * Shared data (Phase 4, FR-DM-01 / FR-DM-10): the Data Dictionary and Reference Datasets.
 * Designers and approvers read; a designer changes what their team owns (the server decides).
 */

interface DictField { key: string; labelTh: string; labelEn: string | null; dataType: string; format: string | null; classification: string; ownerTeam: string; description: string | null }
interface Dataset { key: string; name: string; recordSchema: { properties?: Record<string, unknown>; required?: string[] }; labelField: string; classification: string; ownerTeam: string }
interface Rec { code: string; data: Record<string, unknown>; validFrom: string; validTo: string | null }

const TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'geojson-point', 'geojson-features', 'array', 'object'];
const CLASS_TH: Record<string, string> = { public: 'เปิดเผย', internal: 'ภายใน', confidential: 'ลับ', personal: 'ข้อมูลส่วนบุคคล' };
const today = () => new Date().toISOString().slice(0, 10);
const blankField = { key: '', labelTh: '', labelEn: '', dataType: 'string', classification: 'internal', ownerTeam: '', description: '' };

export function SharedData() {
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
  const saveField = () => run(`บันทึก ${form.key} แล้ว`, async () => {
    await api('PUT', `/api/data/fields/${encodeURIComponent(form.key)}`, { ...form, labelEn: form.labelEn || null, description: form.description || null });
    setForm({ ...blankField, ownerTeam: form.ownerTeam });
  });
  const createDataset = () => run(`สร้างชุดข้อมูล ${dsForm.key} แล้ว`, async () => {
    const cols = dsForm.columns.split(',').map((c) => c.trim()).filter(Boolean);
    await api('POST', '/api/data/datasets', {
      key: dsForm.key, name: dsForm.name, classification: dsForm.classification, ownerTeam: dsForm.ownerTeam, labelField: cols[0] ?? 'name',
      recordSchema: { type: 'object', properties: Object.fromEntries(cols.map((c) => [c, { type: 'string' }])), required: cols.slice(0, 1), additionalProperties: false },
    });
    setOpen(dsForm.key);
  });

  return (
    <section className="pad shared-data">
      <h2>ข้อมูลกลาง</h2>
      <p className="muted">พจนานุกรมข้อมูล (Data Dictionary) และข้อมูลอ้างอิง (Reference Data) ที่ใช้ร่วมกันทุก Workflow · แก้ไขได้เฉพาะทีมเจ้าของ</p>
      {msg && <p className={msg.error ? 'error bar' : 'ok bar'}>{msg.text}</p>}

      <h3>พจนานุกรมข้อมูล</h3>
      <table>
        <thead><tr><th>Key</th><th>ชื่อ</th><th>ชนิด</th><th>ความลับ</th><th>ทีมเจ้าของ</th><th>คำอธิบาย</th><th /></tr></thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.key}>
              <td><code>{f.key}</code></td><td>{f.labelTh}{f.labelEn ? <span className="muted"> · {f.labelEn}</span> : null}</td><td>{f.dataType}</td>
              <td><span className={`badge ${f.classification === 'personal' || f.classification === 'confidential' ? 'warn' : ''}`}>{CLASS_TH[f.classification]}</span></td>
              <td>{f.ownerTeam}</td><td className="muted">{f.description}</td>
              <td><button className="small" onClick={() => setForm({ ...f, labelEn: f.labelEn ?? '', description: f.description ?? '' })}>แก้ไข</button> <button className="small" onClick={() => setHistory(f.key)}>ประวัติ</button></td>
            </tr>
          ))}
          {!fields.length && <tr><td colSpan={7} className="muted">ยังไม่มีรายการ</td></tr>}
        </tbody>
      </table>
      {history && <FieldHistory fieldKey={history} onClose={() => setHistory(null)} />}
      <div className="row wrap" aria-label="เพิ่มหรือแก้รายการพจนานุกรม">
        <input aria-label="key ของข้อมูล" placeholder="key เช่น customer.phone" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        <input aria-label="ชื่อ (ไทย)" placeholder="ชื่อ (ไทย)" value={form.labelTh} onChange={(e) => setForm({ ...form, labelTh: e.target.value })} />
        <input aria-label="ชื่อ (อังกฤษ)" placeholder="ชื่อ (อังกฤษ)" value={form.labelEn} onChange={(e) => setForm({ ...form, labelEn: e.target.value })} />
        <select aria-label="ชนิดข้อมูล" value={form.dataType} onChange={(e) => setForm({ ...form, dataType: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        <select aria-label="ระดับความลับ" value={form.classification} onChange={(e) => setForm({ ...form, classification: e.target.value })}>
          {Object.entries(CLASS_TH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input aria-label="ทีมเจ้าของข้อมูล" placeholder="ทีมเจ้าของ" value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })} />
        <input aria-label="คำอธิบาย" placeholder="คำอธิบาย" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <button className="primary" onClick={saveField}>บันทึกรายการ</button>
      </div>

      <h3>ข้อมูลอ้างอิง</h3>
      <table>
        <thead><tr><th>Key</th><th>ชื่อ</th><th>ช่องของรายการ</th><th>ความลับ</th><th>ทีมเจ้าของ</th><th /></tr></thead>
        <tbody>
          {datasets.map((d) => (
            <tr key={d.key}>
              <td><code>{d.key}</code></td><td>{d.name}</td><td>{Object.keys(d.recordSchema.properties ?? {}).join(', ')}</td>
              <td>{CLASS_TH[d.classification]}</td><td>{d.ownerTeam}</td>
              <td><button className="small" onClick={() => setOpen(open === d.key ? null : d.key)}>{open === d.key ? 'ซ่อนรายการ' : 'ดูรายการ'}</button></td>
            </tr>
          ))}
          {!datasets.length && <tr><td colSpan={6} className="muted">ยังไม่มีชุดข้อมูล</td></tr>}
        </tbody>
      </table>
      <div className="row wrap" aria-label="สร้างชุดข้อมูลอ้างอิง">
        <input aria-label="key ของชุดข้อมูล" placeholder="key เช่น districts" value={dsForm.key} onChange={(e) => setDsForm({ ...dsForm, key: e.target.value })} />
        <input aria-label="ชื่อชุดข้อมูล" placeholder="ชื่อชุดข้อมูล" value={dsForm.name} onChange={(e) => setDsForm({ ...dsForm, name: e.target.value })} />
        <input aria-label="ช่องของรายการ" placeholder="ช่อง คั่นด้วย , (ช่องแรกคือชื่อที่แสดง)" value={dsForm.columns} onChange={(e) => setDsForm({ ...dsForm, columns: e.target.value })} />
        <select aria-label="ระดับความลับของชุดข้อมูล" value={dsForm.classification} onChange={(e) => setDsForm({ ...dsForm, classification: e.target.value })}>
          {Object.entries(CLASS_TH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input aria-label="ทีมเจ้าของชุดข้อมูล" placeholder="ทีมเจ้าของ" value={dsForm.ownerTeam} onChange={(e) => setDsForm({ ...dsForm, ownerTeam: e.target.value })} />
        <button className="primary" onClick={createDataset}>สร้างชุดข้อมูล</button>
      </div>
      {open && datasets.find((d) => d.key === open) && <Records ds={datasets.find((d) => d.key === open)!} onMsg={setMsg} />}

      <InstanceSearch onMsg={setMsg} />
    </section>
  );
}

function Records({ ds, onMsg }: { ds: Dataset; onMsg: (m: { text: string; error?: boolean }) => void }) {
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
      onMsg({ text: data ? `บันทึก ${code} (มีผล ${validFrom}) แล้ว` : `เลิกใช้ ${code} ตั้งแต่ ${validFrom} แล้ว` });
      await load();
    } catch (e) { onMsg({ text: (e as Error).message, error: true }); }
  };
  return (
    <div className="card" data-dataset={ds.key}>
      <h4>รายการของ {ds.name} (<code>{ds.key}</code>)</h4>
      <div className="row">
        <label>ณ วันที่ <input type="date" aria-label="รายการที่มีผล ณ วันที่" value={on} disabled={all} onChange={(e) => setOn(e.target.value)} /></label>
        <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> แสดงทุกฉบับ (ประวัติ)</label>
      </div>
      <table>
        <thead><tr><th>รหัส</th>{cols.map((c) => <th key={c}>{c}</th>)}<th>มีผลตั้งแต่</th><th>ถึง</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.code}@${r.validFrom}`}>
              <td><code>{r.code}</code></td>{cols.map((c) => <td key={c}>{String(r.data[c] ?? '')}</td>)}<td>{r.validFrom}</td><td>{r.validTo ?? '—'}</td>
              <td>{!r.validTo && <button className="small" onClick={() => put(r.code, null, rec.validFrom)}>เลิกใช้ตั้งแต่ {rec.validFrom}</button>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={cols.length + 4} className="muted">ไม่มีรายการ</td></tr>}
        </tbody>
      </table>
      <div className="row wrap" aria-label="เพิ่มหรือเปลี่ยนรายการ">
        <input aria-label="รหัสรายการ" placeholder="รหัส" value={rec.code} onChange={(e) => setRec({ ...rec, code: e.target.value })} />
        {cols.map((c) => <input key={c} aria-label={`ค่า ${c}`} placeholder={c} value={rec.data[c] ?? ''} onChange={(e) => setRec({ ...rec, data: { ...rec.data, [c]: e.target.value } })} />)}
        <label>มีผลตั้งแต่ <input type="date" aria-label="มีผลตั้งแต่" value={rec.validFrom} onChange={(e) => setRec({ ...rec, validFrom: e.target.value })} /></label>
        <button className="primary" onClick={() => put(rec.code, Object.fromEntries(Object.entries(rec.data).filter(([, v]) => v !== '')), rec.validFrom)}>บันทึกรายการ</button>
      </div>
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
      <h3>ค้นหางานจากข้อมูล</h3>
      <p className="muted">ค้นได้เฉพาะฟิลด์ที่ Workflow กำหนดให้ใช้ค้นหา · ข้อมูลส่วนบุคคลและข้อมูลลับเห็นเฉพาะทีมเจ้าของ</p>
      <div className="row wrap" aria-label="ค้นหางาน">
        <input aria-label="Workflow" placeholder="Workflow เช่น scenario_c" value={q.workflow} onChange={(e) => setQ({ ...q, workflow: e.target.value })} />
        <input aria-label="ฟิลด์" placeholder="ฟิลด์ เช่น design.route_length_m" value={q.path} onChange={(e) => setQ({ ...q, path: e.target.value })} />
        <input aria-label="เท่ากับ" placeholder="เท่ากับ" value={q.eq} onChange={(e) => setQ({ ...q, eq: e.target.value })} />
        <input aria-label="ตั้งแต่" placeholder="ตั้งแต่ (ตัวเลข/วันที่)" value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value })} />
        <input aria-label="ถึง" placeholder="ถึง" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} />
        <button className="primary" onClick={search}>ค้นหา</button>
      </div>
      {hits && (
        <table aria-label="ผลการค้นหา">
          <thead><tr><th>งาน</th><th>สถานะ</th><th>ฟิลด์</th><th /></tr></thead>
          <tbody>
            {hits.map((h) => (
              <tr key={h.instanceId}>
                <td><code>{h.businessKey ?? h.instanceId.slice(0, 8)}</code></td><td>{h.status}</td>
                <td>{Object.entries(h.fields).map(([k, v]) => <div key={k}><code>{k}</code> = {v}</div>)}</td>
                <td><button className="small" onClick={() => show(h.instanceId)}>ที่มาของข้อมูล</button></td>
              </tr>
            ))}
            {!hits.length && <tr><td colSpan={4} className="muted">ไม่พบงาน</td></tr>}
          </tbody>
        </table>
      )}
      {detail && (
        <div className="card" aria-label="ที่มาของข้อมูล">
          <h4>ที่มาของข้อมูล (Lineage)</h4>
          <table className="lineage">
            <thead><tr><th>ฟิลด์</th><th>เขียนโดยขั้นตอน</th><th>มาจาก</th><th>Workflow</th></tr></thead>
            <tbody>
              {detail.data.lineage.map((l) => (
                <tr key={l.path}><td><code>{l.path}</code></td><td>{l.nodeId}</td><td>{l.sources.join(', ') || '(ค่าคงที่)'}</td><td>{l.workflow} v{l.version}</td></tr>
              ))}
            </tbody>
          </table>
          <h4>ประวัติการเปลี่ยนค่า</h4>
          <table className="lineage">
            <thead><tr><th>เวลา</th><th>ฟิลด์</th><th>ค่าเดิม</th><th>ค่าใหม่</th><th>โดย</th></tr></thead>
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
