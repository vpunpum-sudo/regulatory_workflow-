import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useT } from '../locale';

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

const AUTH: Record<string, [string, string]> = { none: ['ไม่มี', 'None'], api_key: ['API Key', 'API Key'], basic: ['Basic', 'Basic'], oauth2_cc: ['OAuth2 Client Credentials', 'OAuth2 Client Credentials'], hmac: ['ลายเซ็น HMAC (Webhook ขาออก)', 'HMAC signature (outbound webhook)'] };
const example = {
  baseUrl: 'http://127.0.0.1:4010',
  mode: 'mock',
  auth: { type: 'none' },
  operations: { get_survey: { method: 'POST', path: '/sites/{site}/survey', response: [{ target: 'length_m', expr: { to_number: [{ var: 'body.length_m' }] } }] } },
  fixtures: [{ operation: 'get_survey', status: 200, body: { length_m: '1200' } }],
};

export function Integrations() {
  const tr = useT();
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [sched, setSched] = useState({ key: '', name: '', ownerTeam: '', spec: JSON.stringify({ action: 'start', workflow: '', dailyAt: '08:00' }, null, 2) });
  const [roles, setRoles] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [form, setForm] = useState({ key: '', name: '', ownerTeam: '', config: JSON.stringify(example, null, 2), rowVersion: undefined as number | undefined });
  const [oas, setOas] = useState({ text: '', warnings: [] as string[], problems: [] as string[] });
  const [aiAsk, setAiAsk] = useState('');
  const [aiNote, setAiNote] = useState<{ summary: string; questions: string[]; problems: string[] } | null>(null);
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
  /** FR-AI-04: turn an OpenAPI document into a draft connector in the form below. Nothing is saved or called. */
  const importOpenApi = () => run(tr('สร้างฉบับร่าง Connector จาก OpenAPI แล้ว ตรวจในฟอร์มด้านล่างก่อนบันทึก', 'Draft connector made from the OpenAPI document. Check it in the form below before saving.'), async () => {
    let spec: unknown;
    try { spec = JSON.parse(oas.text); } catch { throw new Error(tr('เอกสาร OpenAPI ต้องเป็น JSON (ยังไม่รองรับ YAML)', 'The OpenAPI document must be JSON (YAML is not supported yet)')); }
    const d = await api<{ title: string; config: unknown; warnings: string[]; problems: string[] }>('POST', '/api/integration/connectors/import-openapi', { spec });
    setOas((o) => ({ ...o, warnings: d.warnings, problems: d.problems }));
    const key = d.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(?![a-z])/, 'api_').slice(0, 40);
    setForm((f) => ({ ...f, key, name: d.title, config: JSON.stringify(d.config, null, 2), rowVersion: undefined }));
  });
  /** FR-AI-04: the AI picks and names the operations of the OpenAPI document; the result only fills the form. */
  const aiNames = () => run(tr('AI เสนอชื่อ operation แล้ว ตรวจในฟอร์มด้านล่างก่อนบันทึก', 'The AI suggested operation names. Check them in the form below before saving.'), async () => {
    let spec: unknown;
    try { spec = JSON.parse(oas.text); } catch { throw new Error(tr('เอกสาร OpenAPI ต้องเป็น JSON (ยังไม่รองรับ YAML)', 'The OpenAPI document must be JSON (YAML is not supported yet)')); }
    const r = await api<{ status: string; summary: string; problems: string[]; questions: string[]; draft: { title: string; config: unknown; warnings: string[]; problems: string[] } | null }>(
      'POST', '/api/ai/connector-draft', { spec, request: aiAsk.trim() });
    setAiNote({ summary: r.summary, questions: r.questions, problems: r.status === 'suggested' ? [] : r.problems });
    if (r.status !== 'suggested' || !r.draft) throw new Error(r.problems[0] ?? tr('AI ยังไม่ได้ผลลัพธ์', 'The AI gave no result'));
    const d = r.draft;
    setOas((o) => ({ ...o, warnings: d.warnings, problems: d.problems }));
    const key = d.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(?![a-z])/, 'api_').slice(0, 40);
    setForm((f) => ({ ...f, key, name: d.title, config: JSON.stringify(d.config, null, 2), rowVersion: undefined }));
  });
  const saveConnector = () => run(tr(`บันทึก Connector ${form.key} แล้ว`, `Saved connector ${form.key}`), async () => {
    let config: unknown;
    try { config = JSON.parse(form.config); } catch { throw new Error(tr('การตั้งค่าไม่ใช่ JSON ที่ถูกต้อง', 'The settings are not valid JSON')); }
    const saved = await api<Connector>('PUT', `/api/integration/connectors/${encodeURIComponent(form.key)}`, { name: form.name, ownerTeam: form.ownerTeam, config, rowVersion: form.rowVersion });
    setForm((f) => ({ ...f, rowVersion: saved.rowVersion }));
  });
  const saveSecret = () => run(tr(`บันทึก Secret ${secret.key} แล้ว (เก็บแบบเข้ารหัส)`, `Saved secret ${secret.key} (stored encrypted)`), async () => {
    await api('PUT', `/api/integration/secrets/${encodeURIComponent(secret.key)}`, { value: secret.value, ownerTeam: secret.ownerTeam, expiresAt: secret.expiresAt || null });
    setSecret((s) => ({ ...s, key: '', value: '', expiresAt: '' }));
  });
  const saveSchedule = () => run(tr(`บันทึกกำหนดการ ${sched.key} แล้ว`, `Saved schedule ${sched.key}`), async () => {
    let spec: unknown;
    try { spec = JSON.parse(sched.spec); } catch { throw new Error(tr('กำหนดการไม่ใช่ JSON ที่ถูกต้อง', 'The schedule is not valid JSON')); }
    await api('PUT', `/api/integration/schedules/${encodeURIComponent(sched.key)}`, { name: sched.name, ownerTeam: sched.ownerTeam, spec });
  });
  const addHost = () => run(tr(`อนุญาต ${host.host} แล้ว`, `Allowed ${host.host}`), async () => {
    await api('POST', '/api/integration/egress', { host: host.host, note: host.note || null });
    setHost({ host: '', note: '' });
  });
  const removeHost = (h: string) => run(tr(`เอา ${h} ออกแล้ว`, `Removed ${h}`), () => api('DELETE', `/api/integration/egress/${encodeURIComponent(h)}`));
  const test = () => run(tr('เรียกทดสอบแล้ว', 'Test call made'), async () => {
    let input: unknown;
    try { input = JSON.parse(trial.input || '{}'); } catch { throw new Error(tr('ข้อมูลทดสอบไม่ใช่ JSON ที่ถูกต้อง', 'The test input is not valid JSON')); }
    setResult(await api('POST', `/api/integration/connectors/${encodeURIComponent(trial.connector)}/test`, { operation: trial.operation, input }));
  });
  const ops = Object.keys(connectors.find((c) => c.key === trial.connector)?.config.operations ?? {});
  const admin = roles.includes('platform_admin');

  return (
    <section className="pad integrations">
      <h2>{tr('การเชื่อมต่อระบบภายนอก', 'External connections')}</h2>
      <p className="muted">{tr('Dev/Test: เรียกได้เฉพาะ Mock (Fixture) หรือ Test API ในเครื่อง และเฉพาะ Host ที่อยู่ในรายการอนุญาต · ค่า Secret ไม่แสดงกลับและไม่ถูกบันทึกใน Log', 'Dev/Test: only a mock (fixture) or a local test API can be called, and only hosts on the allow-list. Secret values are never shown again or written to logs.')}</p>
      {msg && <p className={msg.error ? 'error bar' : 'ok bar'} style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</p>}

      <h3>Connector</h3>
      <table aria-label={tr('รายการ Connector', 'Connectors')}>
        <thead><tr><th>Key</th><th>{tr('ชื่อ', 'Name')}</th><th>{tr('โหมด', 'Mode')}</th><th>{tr('ปลายทาง', 'Endpoint')}</th><th>{tr('ยืนยันตัวตน', 'Authentication')}</th><th>Operation</th><th>{tr('ทีมเจ้าของ', 'Owner team')}</th><th /></tr></thead>
        <tbody>
          {connectors.map((c) => (
            <tr key={c.key}>
              <td><code>{c.key}</code></td><td>{c.name}</td>
              <td><span className={`badge ${c.config.mode === 'mock' ? '' : 'warn'}`}>{c.config.mode === 'mock' ? 'Mock' : 'Live'}</span></td>
              <td><code>{c.config.baseUrl}</code></td><td>{AUTH[c.config.auth.type] ? tr(...AUTH[c.config.auth.type]!) : c.config.auth.type}{c.config.auth.secret ? ` (${c.config.auth.secret})` : ''}</td>
              <td>{Object.keys(c.config.operations).join(', ')}</td><td>{c.ownerTeam}</td>
              <td><button className="small" onClick={() => edit(c)}>{tr('แก้ไข', 'Edit')}</button></td>
            </tr>
          ))}
          {!connectors.length && <tr><td colSpan={8} className="muted">{tr('ยังไม่มี Connector', 'No connectors yet')}</td></tr>}
        </tbody>
      </table>
      <div className="card" aria-label={tr('นำเข้าจาก OpenAPI', 'Import from OpenAPI')}>
        <h4>{tr('นำเข้าจาก OpenAPI (JSON)', 'Import from OpenAPI (JSON)')}</h4>
        <p className="muted">{tr('สร้างฉบับร่างในฟอร์มด้านล่าง เป็นโหมด Mock ไม่มี Auth ไม่เรียก API จริงและยังไม่บันทึก คุณต้องตั้ง Secret และสลับเป็น Live เอง', 'Fills the form below with a draft: mock mode, no auth, no real call and nothing saved. You set the secret and switch to live yourself.')}</p>
        <textarea aria-label={tr('เอกสาร OpenAPI', 'OpenAPI document')} rows={4} value={oas.text} onChange={(e) => setOas({ ...oas, text: e.target.value })} />
        <div className="row"><button disabled={!oas.text.trim()} onClick={importOpenApi}>{tr('สร้างฉบับร่าง', 'Make a draft')}</button></div>
        <div className="row">
          <input aria-label={tr('บอก AI ว่าต้องใช้ operation อะไร', 'Tell the AI which operations you need')} placeholder={tr('เช่น ใช้แค่ดูสถานะ ไม่เอาของแอดมิน', 'e.g. only status lookups, no admin calls')} value={aiAsk} onChange={(e) => setAiAsk(e.target.value)} />
          <button disabled={!oas.text.trim() || !aiAsk.trim()} onClick={aiNames}>{tr('ให้ AI เลือกและตั้งชื่อ operation', 'AI: pick and name operations')}</button>
        </div>
        {aiNote && <div className="muted">{aiNote.summary}{aiNote.questions.map((q) => <div key={q}>? {q}</div>)}</div>}
        {oas.warnings.length > 0 && <ul className="warn">{oas.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        {oas.problems.length > 0 && <ul className="error">{oas.problems.map((w) => <li key={w}>{w}</li>)}</ul>}
      </div>
      <div className="card" aria-label={tr('แก้ไข Connector', 'Edit connector')}>
        <div className="row wrap">
          <input aria-label={tr('key ของ Connector', 'Connector key')} placeholder={tr('key เช่น survey_api', 'key, e.g. survey_api')} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value, rowVersion: undefined })} />
          <input aria-label={tr('ชื่อ Connector', 'Connector name')} placeholder={tr('ชื่อ', 'Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input aria-label={tr('ทีมเจ้าของ Connector', 'Connector owner team')} placeholder={tr('ทีมเจ้าของ', 'Owner team')} value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })} />
        </div>
        <label className="field"><span>{tr('การตั้งค่า (JSON): baseUrl, mode (live/mock), auth, operations, fixtures', 'Settings (JSON): baseUrl, mode (live/mock), auth, operations, fixtures')}</span>
          <textarea aria-label={tr('การตั้งค่า Connector', 'Connector settings')} rows={14} className="mono" value={form.config} onChange={(e) => setForm({ ...form, config: e.target.value })} />
        </label>
        <button className="primary" onClick={saveConnector}>{tr('บันทึก Connector', 'Save connector')}</button>
      </div>

      <h3>{tr('ทดสอบเรียก', 'Test call')}</h3>
      <div className="row wrap" aria-label={tr('ทดสอบเรียก', 'Test call')}>
        <select aria-label={tr('Connector ที่จะทดสอบ', 'Connector to test')} value={trial.connector} onChange={(e) => setTrial({ ...trial, connector: e.target.value, operation: '' })}>
          <option value="">{tr('— เลือก Connector —', '— Select a connector —')}</option>
          {connectors.map((c) => <option key={c.key} value={c.key}>{c.key}</option>)}
        </select>
        <select aria-label={tr('Operation ที่จะทดสอบ', 'Operation to test')} value={trial.operation} onChange={(e) => setTrial({ ...trial, operation: e.target.value })}>
          <option value="">{tr('— เลือก Operation —', '— Select an operation —')}</option>
          {ops.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        <input aria-label={tr('ข้อมูลทดสอบ (JSON)', 'Test input (JSON)')} className="mono" style={{ minWidth: 320 }} value={trial.input} onChange={(e) => setTrial({ ...trial, input: e.target.value })} />
        <button className="primary" onClick={test} disabled={!trial.connector || !trial.operation}>{tr('ทดสอบเรียก', 'Test call')}</button>
      </div>
      {result && (
        <pre className={result.ok ? 'ok bar' : 'error bar'} aria-label={tr('ผลการทดสอบ', 'Test result')}>{result.ok ? JSON.stringify(result.result, null, 2) : result.error}</pre>
      )}

      <h3>Secret</h3>
      <table aria-label={tr('รายการ Secret', 'Secrets')}>
        <thead><tr><th>Key</th><th>{tr('ค่า', 'Value')}</th><th>{tr('ทีมเจ้าของ', 'Owner team')}</th><th>{tr('หมดอายุ', 'Expires')}</th></tr></thead>
        <tbody>
          {secrets.map((s) => (
            <tr key={s.key}><td><code>{s.key}</code></td><td>{s.value}</td><td>{s.ownerTeam}</td><td>{s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('th-TH') : '—'}</td></tr>
          ))}
          {!secrets.length && <tr><td colSpan={4} className="muted">{tr('ยังไม่มี Secret', 'No secrets yet')}</td></tr>}
        </tbody>
      </table>
      <div className="row wrap" aria-label={tr('ตั้งค่า Secret', 'Set a secret')}>
        <input aria-label={tr('key ของ Secret', 'Secret key')} placeholder={tr('key เช่น survey_key', 'key, e.g. survey_key')} value={secret.key} onChange={(e) => setSecret({ ...secret, key: e.target.value })} />
        <input aria-label={tr('ค่าของ Secret', 'Secret value')} type="password" autoComplete="new-password" placeholder={tr('ค่า (ใช้ค่าทดสอบเท่านั้น)', 'Value (test values only)')} value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} />
        <input aria-label={tr('ทีมเจ้าของ Secret', 'Secret owner team')} placeholder={tr('ทีมเจ้าของ', 'Owner team')} value={secret.ownerTeam} onChange={(e) => setSecret({ ...secret, ownerTeam: e.target.value })} />
        <input aria-label={tr('วันหมดอายุของ Secret', 'Secret expiry date')} type="date" value={secret.expiresAt} onChange={(e) => setSecret({ ...secret, expiresAt: e.target.value })} />
        <button className="primary" onClick={saveSecret}>{tr('บันทึก Secret', 'Save secret')}</button>
      </div>

      <h3>{tr('กำหนดการ (Scheduled Integration)', 'Schedules (scheduled integration)')}</h3>
      <p className="muted small">{tr('เริ่ม Workflow หรือเรียก Connector ทุก N นาที (everyMinutes) หรือทุกวันตามเวลา (dailyAt, เวลาประเทศไทย)', 'Start a workflow or call a connector every N minutes (everyMinutes) or daily at a set time (dailyAt, Thailand time).')}</p>
      <table aria-label={tr('รายการกำหนดการ', 'Schedules')}>
        <thead><tr><th>Key</th><th>{tr('ชื่อ', 'Name')}</th><th>{tr('ทำอะไร', 'Action')}</th><th>{tr('เมื่อไร', 'When')}</th><th>{tr('รอบถัดไป', 'Next run')}</th><th>{tr('ผลล่าสุด', 'Latest result')}</th></tr></thead>
        <tbody>
          {schedules.map((x) => (
            <tr key={x.key}>
              <td><code>{x.key}</code></td><td>{x.name}</td>
              <td>{x.spec.action === 'start' ? tr(`เริ่ม ${x.spec.workflow}`, `Start ${x.spec.workflow}`) : tr(`เรียก ${x.spec.connector}.${x.spec.operation}`, `Call ${x.spec.connector}.${x.spec.operation}`)}</td>
              <td>{x.spec.everyMinutes ? tr(`ทุก ${x.spec.everyMinutes} นาที`, `Every ${x.spec.everyMinutes} min`) : tr(`ทุกวัน ${x.spec.dailyAt} น.`, `Daily at ${x.spec.dailyAt}`)}{x.enabled ? '' : tr(' (ปิดอยู่)', ' (off)')}</td>
              <td>{new Date(x.nextRunAt).toLocaleString('th-TH')}</td>
              <td>{x.lastRunAt ? (x.lastError ? <span className="error">{x.lastError}</span> : <code>{JSON.stringify(x.lastResult)}</code>) : '—'}</td>
            </tr>
          ))}
          {!schedules.length && <tr><td colSpan={6} className="muted">{tr('ยังไม่มีกำหนดการ', 'No schedules yet')}</td></tr>}
        </tbody>
      </table>
      <div className="card" aria-label={tr('แก้ไขกำหนดการ', 'Edit schedule')}>
        <div className="row wrap">
          <input aria-label={tr('key ของกำหนดการ', 'Schedule key')} placeholder={tr('key เช่น nightly_sync', 'key, e.g. nightly_sync')} value={sched.key} onChange={(e) => setSched({ ...sched, key: e.target.value })} />
          <input aria-label={tr('ชื่อกำหนดการ', 'Schedule name')} placeholder={tr('ชื่อ', 'Name')} value={sched.name} onChange={(e) => setSched({ ...sched, name: e.target.value })} />
          <input aria-label={tr('ทีมเจ้าของกำหนดการ', 'Schedule owner team')} placeholder={tr('ทีมเจ้าของ', 'Owner team')} value={sched.ownerTeam} onChange={(e) => setSched({ ...sched, ownerTeam: e.target.value })} />
        </div>
        <textarea aria-label={tr('กำหนดการ (JSON)', 'Schedule (JSON)')} rows={5} className="mono" value={sched.spec} onChange={(e) => setSched({ ...sched, spec: e.target.value })} />
        <button className="primary" onClick={saveSchedule}>{tr('บันทึกกำหนดการ', 'Save schedule')}</button>
      </div>

      <h3>{tr('Host ที่อนุญาตให้เรียก (Egress Allow-list)', 'Hosts allowed to be called (egress allow-list)')}</h3>
      <table aria-label={tr('Host ที่อนุญาต', 'Allowed hosts')}>
        <thead><tr><th>Host</th><th>{tr('หมายเหตุ', 'Note')}</th><th /></tr></thead>
        <tbody>
          {hosts.map((h) => (
            <tr key={h.host}><td><code>{h.host}</code></td><td>{h.note}</td><td>{admin && <button className="small" onClick={() => removeHost(h.host)}>{tr('เอาออก', 'Remove')}</button>}</td></tr>
          ))}
          {!hosts.length && <tr><td colSpan={3} className="muted">{tr('ยังไม่อนุญาต Host ใด · Connector แบบ Live จะเรียกไม่ได้', 'No host is allowed yet. Live connectors cannot call out.')}</td></tr>}
        </tbody>
      </table>
      {admin ? (
        <div className="row wrap" aria-label={tr('อนุญาต Host', 'Allow a host')}>
          <input aria-label="Host" placeholder={tr('host หรือ host:port เช่น 127.0.0.1:4010', 'host or host:port, e.g. 127.0.0.1:4010')} value={host.host} onChange={(e) => setHost({ ...host, host: e.target.value })} />
          <input aria-label={tr('หมายเหตุของ Host', 'Host note')} placeholder={tr('หมายเหตุ', 'Note')} value={host.note} onChange={(e) => setHost({ ...host, note: e.target.value })} />
          <button className="primary" onClick={addHost}>{tr('อนุญาต', 'Allow')}</button>
        </div>
      ) : <p className="muted small">{tr('เพิ่มหรือเอา Host ออกได้เฉพาะผู้ดูแลแพลตฟอร์ม', 'Only platform admins can add or remove hosts')}</p>}

      <h3>{tr('บันทึกการเรียก (Call Log)', 'Call log')}</h3>
      <table aria-label={tr('บันทึกการเรียก', 'Call log')} className="lineage">
        <thead><tr><th>{tr('เวลา', 'Time')}</th><th>Connector</th><th>{tr('โหมด', 'Mode')}</th><th>{tr('คำขอ', 'Request')}</th><th>{tr('ผล', 'Result')}</th><th>{tr('เวลาที่ใช้', 'Duration')}</th></tr></thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.id}>
              <td>{new Date(c.at).toLocaleString('th-TH')}</td>
              <td><code>{c.connector}.{c.operation}</code>{c.nodeId ? <div className="muted small">{tr('ขั้นตอน', 'Step')} {c.nodeId} {tr('ครั้งที่', 'attempt')} {c.attempt}</div> : null}</td>
              <td>{c.mode}</td>
              <td><details><summary>{c.method} {c.url}</summary><pre>{JSON.stringify(c.request, null, 2)}</pre></details></td>
              <td>{c.status !== null ? <details><summary>HTTP {c.status}</summary><pre>{JSON.stringify(c.response, null, 2)}</pre></details> : <span className="error">{c.error}</span>}</td>
              <td>{c.durationMs} ms</td>
            </tr>
          ))}
          {!calls.length && <tr><td colSpan={6} className="muted">{tr('ยังไม่มีการเรียก', 'No calls yet')}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
