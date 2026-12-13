import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Integrations (Phase 4, FR-INT): connectors, secrets, the egress allow-list and the call log.
 * Dev/Test: connectors call a Mock (fixtures) or a local Test API only. Secret values go in and
 * never come back; the server masks them everywhere.
 */

interface Connector { key: string; name: string; ownerTeam: string; config: any; rowVersion: number }
interface Secret { key: string; ownerTeam: string; value: string; expiresAt: string | null }
interface Schedule { key: string; name: string; ownerTeam: string; spec: any; enabled: boolean; nextRunAt: string; lastRunAt: string | null; lastResult: unknown; lastError: string | null }
interface Host { host: string; note: string | null }
interface Call { id: number; connector: string; operation: string; mode: string; method: string; url: string; request: unknown; status: number | null; response: unknown; error: string | null; durationMs: number; at: string; attempt: number | null; nodeId: string | null }

const AUTH_TH: Record<string, string> = { none: 'ไม่มี', api_key: 'API Key', basic: 'Basic', oauth2_cc: 'OAuth2 Client Credentials', hmac: 'ลายเซ็น HMAC (Webhook ขาออก)' };
const example = {
  baseUrl: 'http://127.0.0.1:4010',
  mode: 'mock',
  auth: { type: 'none' },
  operations: { get_survey: { method: 'POST', path: '/sites/{site}/survey', response: [{ target: 'length_m', expr: { to_number: [{ var: 'body.length_m' }] } }] } },
  fixtures: [{ operation: 'get_survey', status: 200, body: { length_m: '1200' } }],
};

export function Integrations() {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [sched, setSched] = useState({ key: '', name: '', ownerTeam: '', spec: JSON.stringify({ action: 'start', workflow: '', dailyAt: '08:00' }, null, 2) });
  const [roles, setRoles] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [form, setForm] = useState({ key: '', name: '', ownerTeam: '', config: JSON.stringify(example, null, 2), rowVersion: undefined as number | undefined });
  const [secret, setSecret] = useState({ key: '', value: '', ownerTeam: '', expiresAt: '' });
  const [host, setHost] = useState({ host: '', note: '' });
  const [trial, setTrial] = useState({ connector: '', operation: '', input: '{}' });
  const [result, setResult] = useState<{ ok: boolean; result?: unknown; error?: string } | null>(null);

  const load = useCallback(async () => {
    const [c, s, h, l, sc] = await Promise.all([
      api<Connector[]>('GET', '/api/integration/connectors'), api<Secret[]>('GET', '/api/integration/secrets'),
      api<Host[]>('GET', '/api/integration/egress'), api<Call[]>('GET', '/api/integration/calls'),
      api<Schedule[]>('GET', '/api/integration/schedules'),
    ]);
    setConnectors(c); setSecrets(s); setHosts(h); setCalls(l); setSchedules(sc);
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);
  useEffect(() => {
    api<{ teams: string[]; roles: string[] }>('GET', '/api/me').then((me) => {
      setRoles(me.roles);
      const t = me.teams[0] ?? '';
      setForm((f) => ({ ...f, ownerTeam: f.ownerTeam || t }));
      setSecret((f) => ({ ...f, ownerTeam: f.ownerTeam || t }));
      setSched((f) => ({ ...f, ownerTeam: f.ownerTeam || t }));
    }).catch(() => undefined);
  }, []);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try { setMsg(null); await fn(); await load(); setMsg({ text: label }); } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };
  const edit = (c: Connector) => setForm({ key: c.key, name: c.name, ownerTeam: c.ownerTeam, config: JSON.stringify(c.config, null, 2), rowVersion: c.rowVersion });
  const saveConnector = () => run(`บันทึก Connector ${form.key} แล้ว`, async () => {
    let config: unknown;
    try { config = JSON.parse(form.config); } catch { throw new Error('การตั้งค่าไม่ใช่ JSON ที่ถูกต้อง'); }
    const saved = await api<Connector>('PUT', `/api/integration/connectors/${encodeURIComponent(form.key)}`, { name: form.name, ownerTeam: form.ownerTeam, config, rowVersion: form.rowVersion });
    setForm((f) => ({ ...f, rowVersion: saved.rowVersion }));
  });
  const saveSecret = () => run(`บันทึก Secret ${secret.key} แล้ว (เก็บแบบเข้ารหัส)`, async () => {
    await api('PUT', `/api/integration/secrets/${encodeURIComponent(secret.key)}`, { value: secret.value, ownerTeam: secret.ownerTeam, expiresAt: secret.expiresAt || null });
    setSecret((s) => ({ ...s, key: '', value: '', expiresAt: '' }));
  });
  const saveSchedule = () => run(`บันทึกกำหนดการ ${sched.key} แล้ว`, async () => {
    let spec: unknown;
    try { spec = JSON.parse(sched.spec); } catch { throw new Error('กำหนดการไม่ใช่ JSON ที่ถูกต้อง'); }
    await api('PUT', `/api/integration/schedules/${encodeURIComponent(sched.key)}`, { name: sched.name, ownerTeam: sched.ownerTeam, spec });
  });
  const addHost = () => run(`อนุญาต ${host.host} แล้ว`, async () => {
    await api('POST', '/api/integration/egress', { host: host.host, note: host.note || null });
    setHost({ host: '', note: '' });
  });
  const removeHost = (h: string) => run(`เอา ${h} ออกแล้ว`, () => api('DELETE', `/api/integration/egress/${encodeURIComponent(h)}`));
  const test = () => run('เรียกทดสอบแล้ว', async () => {
    let input: unknown;
    try { input = JSON.parse(trial.input || '{}'); } catch { throw new Error('ข้อมูลทดสอบไม่ใช่ JSON ที่ถูกต้อง'); }
    setResult(await api('POST', `/api/integration/connectors/${encodeURIComponent(trial.connector)}/test`, { operation: trial.operation, input }));
  });
  const ops = Object.keys(connectors.find((c) => c.key === trial.connector)?.config.operations ?? {});
  const admin = roles.includes('platform_admin');

  return (
    <section className="pad integrations">
      <h2>การเชื่อมต่อระบบภายนอก</h2>
      <p className="muted">Dev/Test: เรียกได้เฉพาะ Mock (Fixture) หรือ Test API ในเครื่อง และเฉพาะ Host ที่อยู่ในรายการอนุญาต · ค่า Secret ไม่แสดงกลับและไม่ถูกบันทึกใน Log</p>
      {msg && <p className={msg.error ? 'error bar' : 'ok bar'} style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</p>}

      <h3>Connector</h3>
      <table aria-label="รายการ Connector">
        <thead><tr><th>Key</th><th>ชื่อ</th><th>โหมด</th><th>ปลายทาง</th><th>ยืนยันตัวตน</th><th>Operation</th><th>ทีมเจ้าของ</th><th /></tr></thead>
        <tbody>
          {connectors.map((c) => (
            <tr key={c.key}>
              <td><code>{c.key}</code></td><td>{c.name}</td>
              <td><span className={`badge ${c.config.mode === 'mock' ? '' : 'warn'}`}>{c.config.mode === 'mock' ? 'Mock' : 'Live'}</span></td>
              <td><code>{c.config.baseUrl}</code></td><td>{AUTH_TH[c.config.auth.type]}{c.config.auth.secret ? ` (${c.config.auth.secret})` : ''}</td>
              <td>{Object.keys(c.config.operations).join(', ')}</td><td>{c.ownerTeam}</td>
              <td><button className="small" onClick={() => edit(c)}>แก้ไข</button></td>
            </tr>
          ))}
          {!connectors.length && <tr><td colSpan={8} className="muted">ยังไม่มี Connector</td></tr>}
        </tbody>
      </table>
      <div className="card" aria-label="แก้ไข Connector">
        <div className="row wrap">
          <input aria-label="key ของ Connector" placeholder="key เช่น survey_api" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value, rowVersion: undefined })} />
          <input aria-label="ชื่อ Connector" placeholder="ชื่อ" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input aria-label="ทีมเจ้าของ Connector" placeholder="ทีมเจ้าของ" value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })} />
        </div>
        <label className="field"><span>การตั้งค่า (JSON): baseUrl, mode (live/mock), auth, operations, fixtures</span>
          <textarea aria-label="การตั้งค่า Connector" rows={14} className="mono" value={form.config} onChange={(e) => setForm({ ...form, config: e.target.value })} />
        </label>
        <button className="primary" onClick={saveConnector}>บันทึก Connector</button>
      </div>

      <h3>ทดสอบเรียก</h3>
      <div className="row wrap" aria-label="ทดสอบเรียก">
        <select aria-label="Connector ที่จะทดสอบ" value={trial.connector} onChange={(e) => setTrial({ ...trial, connector: e.target.value, operation: '' })}>
          <option value="">— เลือก Connector —</option>
          {connectors.map((c) => <option key={c.key} value={c.key}>{c.key}</option>)}
        </select>
        <select aria-label="Operation ที่จะทดสอบ" value={trial.operation} onChange={(e) => setTrial({ ...trial, operation: e.target.value })}>
          <option value="">— เลือก Operation —</option>
          {ops.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        <input aria-label="ข้อมูลทดสอบ (JSON)" className="mono" style={{ minWidth: 320 }} value={trial.input} onChange={(e) => setTrial({ ...trial, input: e.target.value })} />
        <button className="primary" onClick={test} disabled={!trial.connector || !trial.operation}>ทดสอบเรียก</button>
      </div>
      {result && (
        <pre className={result.ok ? 'ok bar' : 'error bar'} aria-label="ผลการทดสอบ">{result.ok ? JSON.stringify(result.result, null, 2) : result.error}</pre>
      )}

      <h3>Secret</h3>
      <table aria-label="รายการ Secret">
        <thead><tr><th>Key</th><th>ค่า</th><th>ทีมเจ้าของ</th><th>หมดอายุ</th></tr></thead>
        <tbody>
          {secrets.map((s) => (
            <tr key={s.key}><td><code>{s.key}</code></td><td>{s.value}</td><td>{s.ownerTeam}</td><td>{s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('th-TH') : '—'}</td></tr>
          ))}
          {!secrets.length && <tr><td colSpan={4} className="muted">ยังไม่มี Secret</td></tr>}
        </tbody>
      </table>
      <div className="row wrap" aria-label="ตั้งค่า Secret">
        <input aria-label="key ของ Secret" placeholder="key เช่น survey_key" value={secret.key} onChange={(e) => setSecret({ ...secret, key: e.target.value })} />
        <input aria-label="ค่าของ Secret" type="password" autoComplete="new-password" placeholder="ค่า (ใช้ค่าทดสอบเท่านั้น)" value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} />
        <input aria-label="ทีมเจ้าของ Secret" placeholder="ทีมเจ้าของ" value={secret.ownerTeam} onChange={(e) => setSecret({ ...secret, ownerTeam: e.target.value })} />
        <input aria-label="วันหมดอายุของ Secret" type="date" value={secret.expiresAt} onChange={(e) => setSecret({ ...secret, expiresAt: e.target.value })} />
        <button className="primary" onClick={saveSecret}>บันทึก Secret</button>
      </div>

      <h3>กำหนดการ (Scheduled Integration)</h3>
      <p className="muted small">เริ่ม Workflow หรือเรียก Connector ทุก N นาที (everyMinutes) หรือทุกวันตามเวลา (dailyAt, เวลาประเทศไทย)</p>
      <table aria-label="รายการกำหนดการ">
        <thead><tr><th>Key</th><th>ชื่อ</th><th>ทำอะไร</th><th>เมื่อไร</th><th>รอบถัดไป</th><th>ผลล่าสุด</th></tr></thead>
        <tbody>
          {schedules.map((x) => (
            <tr key={x.key}>
              <td><code>{x.key}</code></td><td>{x.name}</td>
              <td>{x.spec.action === 'start' ? `เริ่ม ${x.spec.workflow}` : `เรียก ${x.spec.connector}.${x.spec.operation}`}</td>
              <td>{x.spec.everyMinutes ? `ทุก ${x.spec.everyMinutes} นาที` : `ทุกวัน ${x.spec.dailyAt} น.`}{x.enabled ? '' : ' (ปิดอยู่)'}</td>
              <td>{new Date(x.nextRunAt).toLocaleString('th-TH')}</td>
              <td>{x.lastRunAt ? (x.lastError ? <span className="error">{x.lastError}</span> : <code>{JSON.stringify(x.lastResult)}</code>) : '—'}</td>
            </tr>
          ))}
          {!schedules.length && <tr><td colSpan={6} className="muted">ยังไม่มีกำหนดการ</td></tr>}
        </tbody>
      </table>
      <div className="card" aria-label="แก้ไขกำหนดการ">
        <div className="row wrap">
          <input aria-label="key ของกำหนดการ" placeholder="key เช่น nightly_sync" value={sched.key} onChange={(e) => setSched({ ...sched, key: e.target.value })} />
          <input aria-label="ชื่อกำหนดการ" placeholder="ชื่อ" value={sched.name} onChange={(e) => setSched({ ...sched, name: e.target.value })} />
          <input aria-label="ทีมเจ้าของกำหนดการ" placeholder="ทีมเจ้าของ" value={sched.ownerTeam} onChange={(e) => setSched({ ...sched, ownerTeam: e.target.value })} />
        </div>
        <textarea aria-label="กำหนดการ (JSON)" rows={5} className="mono" value={sched.spec} onChange={(e) => setSched({ ...sched, spec: e.target.value })} />
        <button className="primary" onClick={saveSchedule}>บันทึกกำหนดการ</button>
      </div>

      <h3>Host ที่อนุญาตให้เรียก (Egress Allow-list)</h3>
      <table aria-label="Host ที่อนุญาต">
        <thead><tr><th>Host</th><th>หมายเหตุ</th><th /></tr></thead>
        <tbody>
          {hosts.map((h) => (
            <tr key={h.host}><td><code>{h.host}</code></td><td>{h.note}</td><td>{admin && <button className="small" onClick={() => removeHost(h.host)}>เอาออก</button>}</td></tr>
          ))}
          {!hosts.length && <tr><td colSpan={3} className="muted">ยังไม่อนุญาต Host ใด · Connector แบบ Live จะเรียกไม่ได้</td></tr>}
        </tbody>
      </table>
      {admin ? (
        <div className="row wrap" aria-label="อนุญาต Host">
          <input aria-label="Host" placeholder="host หรือ host:port เช่น 127.0.0.1:4010" value={host.host} onChange={(e) => setHost({ ...host, host: e.target.value })} />
          <input aria-label="หมายเหตุของ Host" placeholder="หมายเหตุ" value={host.note} onChange={(e) => setHost({ ...host, note: e.target.value })} />
          <button className="primary" onClick={addHost}>อนุญาต</button>
        </div>
      ) : <p className="muted small">เพิ่มหรือเอา Host ออกได้เฉพาะผู้ดูแลแพลตฟอร์ม</p>}

      <h3>บันทึกการเรียก (Call Log)</h3>
      <table aria-label="บันทึกการเรียก" className="lineage">
        <thead><tr><th>เวลา</th><th>Connector</th><th>โหมด</th><th>คำขอ</th><th>ผล</th><th>เวลาที่ใช้</th></tr></thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.id}>
              <td>{new Date(c.at).toLocaleString('th-TH')}</td>
              <td><code>{c.connector}.{c.operation}</code>{c.nodeId ? <div className="muted small">ขั้นตอน {c.nodeId} ครั้งที่ {c.attempt}</div> : null}</td>
              <td>{c.mode}</td>
              <td><details><summary>{c.method} {c.url}</summary><pre>{JSON.stringify(c.request, null, 2)}</pre></details></td>
              <td>{c.status !== null ? <details><summary>HTTP {c.status}</summary><pre>{JSON.stringify(c.response, null, 2)}</pre></details> : <span className="error">{c.error}</span>}</td>
              <td>{c.durationMs} ms</td>
            </tr>
          ))}
          {!calls.length && <tr><td colSpan={6} className="muted">ยังไม่มีการเรียก</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
