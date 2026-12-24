import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Skeleton } from '../skeleton';
import { Flash } from '../flash';
import { AiPanel } from './AiPanel';
import { ConditionEditor } from './ConditionEditor';
import type { FieldInfo } from '../conditions';
import { useT } from '../locale';
import { api, ApiError } from '../api';
import { ScreenRenderer, screenCss } from '../../../src/ui/renderer';
import { ComponentRegistry, type ComponentManifest } from '../../../src/ui/registry';
import { project } from '../../../src/ui/screen';
import { fromTemplate, moveField, newField, rebuildSchema, renameField, type ScreenBody } from '../../../src/ui/designer';
import { STATIC_COMPONENTS, type Device, type FieldAccess, type FieldDef } from '../../../src/ui/types';

/**
 * Screen Designer (UI_UX_SPEC S4): palette on the left, live preview in the middle (the real
 * renderer, per role and device), properties of the selected field or of the screen on the right.
 */

interface Version { id: string; kind: string; key: string; version: number; status: string; body: ScreenBody; rowVersion: number; lock: { username: string } | null }
interface DictEntry { key: string; labelTh: string; labelEn: string | null; dataType: string; classification: string }
interface ExternalField { screen: string; path: string; component: string; label: { th: string; en?: string }; config?: Record<string, unknown>; dictionaryKey?: string; schema: Record<string, unknown> }

// Core components ship with the app; published extension components (Scenario E) are added from the API.
const registry = new ComponentRegistry();
const DEVICE_WIDTH: Record<Device, number> = { desktop: 1240, tablet: 820, mobile: 380 };
const DEVICE: Record<Device, [string, string]> = { desktop: ['คอมพิวเตอร์', 'Desktop'], tablet: ['แท็บเล็ต', 'Tablet'], mobile: ['มือถือ', 'Mobile'] };
const ALL = '*';

export function ScreenDesigner({ versionId }: { versionId: string }) {
  const tr = useT();
  const [v, setV] = useState<Version | null>(null);
  const [body, setBody] = useState<ScreenBody | null>(null);
  const [external, setExternal] = useState<Record<string, Record<string, unknown>>>({});
  const [available, setAvailable] = useState<ExternalField[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [dictionary, setDictionary] = useState<DictEntry[]>([]);
  const [datasets, setDatasets] = useState<{ key: string; name: string; labelField?: string; archived?: boolean }[]>([]);
  // Entries of the reference datasets the screen binds to (all versions), so the preview shows real options.
  const [refRecords, setRefRecords] = useState<Record<string, Array<{ code: string; data: Record<string, unknown>; validFrom: string; validTo: string | null }> | 'error'>>({});
  const [screens, setScreens] = useState<Array<{ key: string; name: string; latest: { id: string; version: number } | null }>>([]);
  const [template, setTemplate] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [role, setRole] = useState<string>(ALL);
  const [device, setDevice] = useState<Device>('desktop');
  const [sample, setSample] = useState('{}');
  const [problems, setProblems] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [, setPaletteSize] = useState(0);
  const [me, setMe] = useState('');
  // The frame keeps the device's real width (container queries pick the layout) and is zoomed to fit.
  const previewRef = useRef<HTMLElement>(null);
  const [avail, setAvail] = useState(10000);
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth - 32));
    ro.observe(el);
    return () => ro.disconnect();
  });

  const load = useCallback(async () => {
    const [ver, who] = await Promise.all([api<Version>('GET', `/api/versions/${versionId}`), api('GET', '/api/me')]);
    setMe(who.username);
    if (ver.status === 'draft' && (!ver.lock || ver.lock.username === who.username)) {
      await api('POST', `/api/versions/${versionId}/lock`).catch(() => undefined);
      ver.lock = { username: who.username };
    }
    setV(ver);
    setBody(ver.body);
    setDirty(false);
  }, [versionId]);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);
  useEffect(() => {
    api<{ key: string }[]>('GET', '/api/teams').then((t) => setTeams(t.map((x) => x.key))).catch(() => setTeams([]));
    api<ExternalField[]>('GET', '/api/screen-fields').then(setAvailable).catch(() => setAvailable([]));
    api<DictEntry[]>('GET', '/api/data/fields').then(setDictionary).catch(() => setDictionary([]));
    api<{ key: string; name: string; labelField?: string; archived?: boolean }[]>('GET', '/api/data/datasets').then(setDatasets).catch(() => setDatasets([]));
    api<Array<{ key: string; name: string; latest: { id: string; version: number } | null }>>('GET', '/api/artifacts?kind=screen').then(setScreens).catch(() => setScreens([]));
    api<ComponentManifest[]>('GET', '/api/components').then((list) => {
      for (const m of list) if (!registry.get(m.key)) registry.register(m);
      setPaletteSize(registry.palette().length);
    }).catch(() => undefined);
  }, []);

  const editable = v?.status === 'draft' && v.lock?.username === me;
  const change = (next: ScreenBody) => {
    setBody({ ...next, dataSchema: rebuildSchema(next, external) });
    setDirty(true);
  };
  const field = body?.fields.find((f) => f.path === selected);
  const patchField = (patch: Partial<FieldDef>) => {
    if (!body || !field) return;
    change({ ...body, fields: body.fields.map((f) => (f.path === field.path ? { ...f, ...patch } : f)) });
  };
  const roles = useMemo(() => {
    const used = new Set<string>(teams);
    body?.fields.forEach((f) => Object.keys(f.access).forEach((r) => used.add(r)));
    body?.actions.forEach((a) => a.roles.forEach((r) => used.add(r)));
    used.delete(ALL);
    return [ALL, ...[...used].sort()];
  }, [teams, body]);
  // New fields start open to every team of the step (access follows the step's team); restrict per field if needed.
  const refKeys = useMemo(() => [...new Set((body?.fields ?? []).map((f) => f.config?.reference).filter((r): r is string => typeof r === 'string'))].sort().join(','), [body]);
  useEffect(() => {
    for (const k of refKeys ? refKeys.split(',') : []) {
      api<Array<{ code: string; data: Record<string, unknown>; validFrom: string; validTo: string | null }>>('GET', `/api/data/datasets/${k}/records?all=true`)
        .then((r) => setRefRecords((m) => ({ ...m, [k]: r })))
        .catch(() => setRefRecords((m) => ({ ...m, [k]: 'error' })));
    }
  }, [refKeys]);
  const ownerRoles = useMemo(() => { const r = body?.actions.flatMap((a) => a.roles) ?? []; return r.length ? r : [ALL]; }, [body]);

  const preview = useMemo(() => {
    if (!body || !v) return null;
    let data: Record<string, unknown> = {};
    try { data = JSON.parse(sample || '{}'); } catch { /* keep empty while typing */ }
    const today = new Date().toISOString().slice(0, 10);
    const withOptions = body.fields.map((f) => {
      const ref = f.config?.reference;
      if (typeof ref !== 'string') return f;
      const recs = refRecords[ref];
      const label = datasets.find((d) => d.key === ref)?.labelField ?? 'name';
      const options = Array.isArray(recs)
        ? recs.filter((r) => r.validFrom <= today && (!r.validTo || r.validTo > today))
            .map((r) => ({ value: r.code, label: String(r.data[label] ?? r.code) }))
            .sort((a, b) => a.label.localeCompare(b.label, 'th') || a.value.localeCompare(b.value))
        : [];
      return { ...f, config: { ...f.config, options } };
    });
    const screen = { ...body, fields: withOptions, key: v.key, version: v.version };
    if (role === ALL) {
      return project({ ...screen, fields: screen.fields.map((f) => ({ ...f, access: { [ALL]: f.path.startsWith(`${body.nodeId}.`) ? 'edit' : 'read' } })), actions: screen.actions.map((a) => ({ ...a, roles: [ALL] })) }, ALL, data);
    }
    return project(screen, role, data);
  }, [body, v, role, sample, refRecords, datasets]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try { setMsg(null); await fn(); setMsg({ text: label }); }
    catch (e) { setMsg({ text: e instanceof ApiError && e.status === 409 ? tr(`${e.message} — โหลดใหม่เพื่อดูฉบับล่าสุด`, `${e.message} — reload to see the latest version`) : (e as Error).message, error: true }); }
  };
  const save = () => run(tr('บันทึกแล้ว', 'Saved'), async () => {
    const saved = await api<Version>('PUT', `/api/versions/${versionId}`, { body, rowVersion: v!.rowVersion });
    setV({ ...v!, rowVersion: saved.rowVersion, body: body! });
    setDirty(false);
  });
  const validate = () => run(tr('ตรวจแล้ว', 'Validated'), async () => {
    if (dirty) await save();
    setProblems((await api('POST', `/api/versions/${versionId}/validate`)).problems);
  });
  const submit = () => run(tr('ส่งขออนุมัติแล้ว', 'Submitted for approval'), async () => {
    if (dirty) throw new Error(tr('บันทึกก่อนส่ง', 'Save before submitting'));
    const title = window.prompt(tr('ชื่อคำขอเปลี่ยนแปลง', 'Title of the change request'), tr(`หน้าจอ ${v!.key} v${v!.version}`, `Screen ${v!.key} v${v!.version}`));
    if (!title) throw new Error(tr('ยกเลิกการส่ง', 'Submission cancelled'));
    await api('POST', `/api/versions/${versionId}/submit`, { title });
    await load();
  });

  if (!v || !body) return (msg ? <p className="error pad" role="alert">{msg.text}</p> : <Skeleton label={tr('กำลังโหลด…', 'Loading…')} />);

  const addComponent = (key: string, name: string) => {
    const f = newField(body, key, name, ownerRoles.length ? [...new Set(ownerRoles)] : []);
    change({ ...body, fields: [...body.fields, f] });
    setSelected(f.path);
  };
  // Template (FR-UI-10): copy the fields another screen writes into this screen, as a whole screen or a section.
  const useTemplate = () => run(tr('ใส่ช่องจากแบบหน้าจอแล้ว', 'Fields added from the template'), async () => {
    const src = screens.find((x) => x.key === template)?.latest;
    if (!src) throw new Error(tr('เลือกแบบหน้าจอก่อน', 'Select a screen template first'));
    const source = await api<Version>('GET', `/api/versions/${src.id}`);
    const r = fromTemplate(body, source.body, ownerRoles.length ? [...new Set(ownerRoles)] : []);
    if (!r.added.length) throw new Error(r.skipped.length ? tr('ช่องในแบบนี้มีอยู่ในหน้าจอแล้วทั้งหมด', 'All fields of this template are already on the screen') : tr('แบบนี้ไม่มีช่องของตัวเอง', 'This template has no fields of its own'));
    change(r.body);
    setSelected(r.added[0]!);
    if (r.skipped.length) setTimeout(() => setMsg({ text: tr(`ใส่ ${r.added.length} ช่อง · ข้าม ${r.skipped.length} ช่องที่ชื่อซ้ำ: ${r.skipped.join(', ')}`, `Added ${r.added.length} field(s) · skipped ${r.skipped.length} with duplicate names: ${r.skipped.join(', ')}`) }), 0);
  });
  const addExternal = (x: ExternalField) => {
    if (body.fields.some((f) => f.path === x.path)) return;
    setExternal((e) => ({ ...e, [x.path]: x.schema }));
    const readers = Object.fromEntries((ownerRoles.length ? ownerRoles : roles).map((r) => [r, 'read' as const]));
    const f: FieldDef = { path: x.path, component: x.component, label: x.label, ...(x.dictionaryKey ? { dictionaryKey: x.dictionaryKey } : {}), ...(x.config ? { config: x.config } : {}), access: readers, layout: { desktop: { span: 6 }, tablet: { span: 12 } } };
    const next = { ...body, fields: [...body.fields, f] };
    setBody({ ...next, dataSchema: rebuildSchema(next, { ...external, [x.path]: x.schema }) });
    setDirty(true);
    setSelected(f.path);
  };
  // One entry per path: several published screens may write the same field (e.g. a new version under another key).
  const unused = [...new Map(available.map((x) => [x.path, x])).values()]
    .filter((x) => !x.path.startsWith(`${body.nodeId}.`) && !body.fields.some((f) => f.path === x.path));

  return (
    <div className="designer">
      <div className="toolbar">
        <a href="#/builder">{tr('← รายการ', '← List')}</a>
        <strong>{tr('หน้าจอ', 'Screen')} {v.key} v{v.version}</strong>
        <span className={`badge ${v.status}`}>{v.status}</span>
        <span className="muted" title={tr('หน้าจอนี้ใช้ได้กับหลายขั้นตอน ช่องที่กรอกจะถูกเก็บเป็นข้อมูลของขั้นตอนที่ใช้หน้าจอ', 'This screen can serve several steps. Entered values are stored as data of the step that uses the screen.')}>{tr('ขั้นตอนต้นแบบ', 'Template step')}: {body.nodeId ? <code>{body.nodeId}</code> : tr('ไม่ระบุ', 'not set')} · {tr('ใช้ได้กับหลายขั้นตอน', 'serves several steps')}</span>
        {v.lock && v.lock.username !== me && <span className="badge warn">{v.lock.username} {tr('กำลังแก้ไข (อ่านอย่างเดียว)', 'is editing (read only)')}</span>}
        <span className="spacer" />
        {editable && <button onClick={save} disabled={!dirty}>{tr('บันทึก', 'Save')}{dirty ? ' *' : ''}</button>}
        <button onClick={validate}>{tr('ตรวจความถูกต้อง', 'Validate')}</button>
        <button aria-pressed={aiOpen} onClick={() => setAiOpen(!aiOpen)}>{tr('ผู้ช่วย AI', 'AI assistant')}</button>
        {editable && <button className="primary" onClick={submit}>{tr('ส่งขออนุมัติ', 'Submit for approval')}</button>}
      </div>
      <Flash msg={msg} bar />
      <div className="designer-area">
        <aside className="palette">
          <h4>Component</h4>
          {registry.palette().map((c) => (
            <button key={c.key} disabled={!editable} onClick={() => addComponent(c.key, c.name.th)} title={c.compatibility.devices.includes('mobile') ? '' : tr('ไม่รองรับมือถือ', 'Not supported on mobile')}>
              + {c.name.th}{c.compatibility.devices.includes('mobile') ? '' : tr(' (ไม่รองรับมือถือ)', ' (no mobile)')}
            </button>
          ))}
          <h4>{tr('แบบหน้าจอ (Template)', 'Screen template')}</h4>
          <select aria-label={tr('แบบหน้าจอ', 'Screen template')} disabled={!editable} value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option value="">{tr('— เลือกหน้าจอ —', '— Select a screen —')}</option>
            {screens.filter((x) => x.key !== v.key && x.latest).map((x) => <option key={x.key} value={x.key}>{x.name} ({x.key})</option>)}
          </select>
          <button disabled={!editable || !template} className="small" onClick={useTemplate} title={tr('คัดลอกช่องของหน้าจอนั้นมาไว้ที่ขั้นตอนนี้ แก้ต่อได้', 'Copy that screen\'s fields into this step. You can keep editing them.')}>{tr('+ ใส่ช่องจากแบบนี้', '+ Add fields from this template')}</button>
          <h4>{tr('ข้อมูลจากขั้นตอนก่อนหน้า', 'Data from earlier steps')}</h4>
          {unused.length === 0 && <p className="muted small">{tr('ไม่มี', 'None')}</p>}
          {unused.map((x) => (
            <button key={x.path} disabled={!editable} className="small" onClick={() => addExternal(x)} title={x.screen}>
              + {x.label.th} <span className="muted">({x.path})</span>
            </button>
          ))}
        </aside>
        <main className="preview" ref={previewRef}>
          <div className="row">
            <label>{tr('มุมมองของ', 'View as')} <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value={ALL}>{tr('ทุกช่อง (ออกแบบ)', 'All fields (design)')}</option>
              {roles.filter((r) => r !== ALL).map((r) => <option key={r} value={r}>{r}</option>)}
            </select></label>
            <span className="segmented">
              {(Object.keys(DEVICE_WIDTH) as Device[]).map((d) => <button key={d} className={device === d ? 'active' : ''} onClick={() => setDevice(d)}>{tr(...DEVICE[d])}</button>)}
            </span>
          </div>
          <div className="frame" style={{ width: DEVICE_WIDTH[device], zoom: Math.min(1, avail / DEVICE_WIDTH[device]) }} data-device={device}>
            {preview && preview.fields.length === 0 && <p className="muted pad">{tr('ยังไม่มีช่องที่บทบาทนี้เห็น — เพิ่ม Component จากด้านซ้าย', 'No field is visible to this role yet. Add a component from the left.')}</p>}
            {preview && <ScreenRenderer projection={preview} registry={registry} teams={teams.map((k) => ({ key: k, name: k }))} onSelectField={setSelected} selectedPath={selected ?? undefined} />}
          </div>
          <details>
            <summary>{tr('ข้อมูลตัวอย่างสำหรับ Preview (JSON)', 'Sample data for the preview (JSON)')}</summary>
            <textarea rows={6} value={sample} onChange={(e) => setSample(e.target.value)} />
          </details>
        </main>
        <aside className="inspector">
          {field ? (
            <FieldPanel key={field.path} f={field} body={body} roles={roles} disabled={!editable} dictionary={dictionary} datasets={datasets} refRecords={refRecords}
              onPatch={patchField}
              onRename={(name) => { const next = renameField(body, field.path, name); if (!next) { setMsg({ text: tr('ชื่อช่องต้องเป็น a-z 0-9 _ และไม่ซ้ำ', 'A field name may only use a-z 0-9 _ and must be unique'), error: true }); return; } change(next); setSelected(`${body.nodeId}.${name}`); }}
              onMove={(by) => change(moveField(body, field.path, by))}
              onDelete={() => { change({ ...body, fields: body.fields.filter((f) => f.path !== field.path) }); setSelected(null); }}
              onClose={() => setSelected(null)} />
          ) : (
            <ScreenPanel body={body} roles={roles} disabled={!editable} onChange={change} />
          )}
          {problems && (
            <div className={problems.length ? 'problems' : 'ok'}>
              <h4>{problems.length ? tr(`พบ ${problems.length} ปัญหา`, `${problems.length} problem(s) found`) : tr('ไม่พบปัญหา', 'No problems found')}</h4>
              <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
        </aside>
      </div>
      {aiOpen && <AiPanel versionId={versionId} kind="screen" editable={editable} dirty={dirty} onApplied={() => { load().catch((e) => setMsg({ text: e.message, error: true })); }} />}
      <style>{screenCss}</style>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function FieldPanel({ f, body, roles, disabled, dictionary, datasets, refRecords, onPatch, onRename, onMove, onDelete, onClose }: {
  f: FieldDef; body: ScreenBody; roles: string[]; disabled: boolean; dictionary: DictEntry[]; datasets: { key: string; name: string; labelField?: string; archived?: boolean }[]; refRecords: Record<string, Array<{ code: string; validFrom: string; validTo: string | null }> | 'error'>;
  onPatch: (p: Partial<FieldDef>) => void; onRename: (name: string) => void; onMove: (by: -1 | 1) => void; onDelete: () => void; onClose: () => void;
}) {
  const tr = useT();
  const own = f.path.startsWith(`${body.nodeId}.`);
  const [name, setName] = useState(f.path.slice(body.nodeId.length + 1));
  const manifest = registry.get(f.component);
  const props = ((manifest?.configSchema as { properties?: Record<string, any> })?.properties) ?? {};
  const config = f.config ?? {};
  const setConfig = (k: string, val: unknown) => {
    const next = { ...config, [k]: val };
    if (val === undefined || val === '' || val === false) delete next[k];
    onPatch({ config: Object.keys(next).length ? next : undefined });
  };
  const span = (d: Device) => f.layout[d]?.span ?? (d === 'mobile' ? 12 : f.layout.desktop.span);
  const setSpan = (d: Device, n: number) => onPatch({ layout: { ...f.layout, [d]: { ...f.layout[d], span: Math.min(12, Math.max(1, n)) } } });
  const newRow = (d: Device) => (f.layout[d] ?? (d === 'mobile' ? undefined : f.layout.tablet ?? f.layout.desktop))?.newRow ?? false;
  // One button for the common case: put this field on a line of its own start (desktop and tablet together).
  const toggleNewLine = () => {
    const on = !newRow('desktop');
    const next = { ...f.layout };
    for (const d of ['desktop', 'tablet'] as const) {
      const { newRow: _drop, ...cell } = f.layout[d] ?? { span: span(d) };
      next[d] = on ? { ...cell, newRow: true } : cell;
    }
    onPatch({ layout: next });
  };
  const setNewRow = (d: Device, on: boolean) => {
    const { newRow: _drop, ...cell } = f.layout[d] ?? { span: span(d) };
    onPatch({ layout: { ...f.layout, [d]: on ? { ...cell, newRow: true } : cell } });
  };

  return (
    <div>
      <div className="row"><h4>{manifest?.name.th ?? f.component}</h4><span className="spacer" /><button className="small" onClick={onClose}>{tr('ปิด', 'Close')}</button></div>
      <div className="row">
        <button disabled={disabled} aria-pressed={newRow('desktop')} className={newRow('desktop') ? 'primary' : ''} onClick={toggleNewLine}
          title={tr('ให้ช่องนี้ขึ้นบรรทัดใหม่ (เริ่มที่คอลัมน์แรก) ช่องถัดไปจะตามมาในบรรทัดนี้', 'Put this field at the start of a new line; the next fields follow on that line.')}>{newRow('desktop') ? tr('✓ ขึ้นบรรทัดใหม่', '✓ On a new line') : tr('↵ ขึ้นบรรทัดใหม่', '↵ New line')}</button>
      </div>
      {own ? (
        <Field label={tr(`ชื่อช่อง (${body.nodeId}.…)`, `Field name (${body.nodeId}.…)`)}>
          <input disabled={disabled} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => onRename(name.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        </Field>
      ) : <p className="muted small">{tr('ข้อมูลจากขั้นตอนก่อนหน้า:', 'Data from an earlier step:')} <code>{f.path}</code></p>}
      <Field label={tr('ข้อมูลในพจนานุกรม', 'Data dictionary entry')}>
        <select disabled={disabled} value={f.dictionaryKey ?? ''} onChange={(e) => {
          const d = dictionary.find((x) => x.key === e.target.value);
          // Linking fills an empty or default label from the dictionary.
          const label = d && (!f.label.th || f.label.th === manifest?.name.th) ? { th: d.labelTh, ...(d.labelEn ? { en: d.labelEn } : {}) } : f.label;
          onPatch({ dictionaryKey: d?.key, label });
        }}>
          <option value="">{tr('— ไม่ผูก —', '— Not linked —')}</option>
          {dictionary.map((d) => <option key={d.key} value={d.key}>{d.key} · {d.labelTh} ({d.dataType})</option>)}
        </select>
      </Field>
      {(() => { const d = dictionary.find((x) => x.key === f.dictionaryKey); return d && (d.classification === 'personal' || d.classification === 'confidential')
        ? <p className="badge warn">{d.classification === 'personal' ? tr('ข้อมูลส่วนบุคคล', 'Personal data') : tr('ข้อมูลลับ', 'Confidential data')}: {tr('ให้สิทธิ์เฉพาะทีมที่จำเป็น', 'grant access only to the teams that need it')}</p> : null; })()}
      <Field label={tr('ป้ายชื่อ (ไทย)', 'Label (Thai)')}><input disabled={disabled} value={f.label.th} onChange={(e) => onPatch({ label: { ...f.label, th: e.target.value } })} /></Field>
      <Field label={tr('ป้ายชื่อ (อังกฤษ)', 'Label (English)')}><input disabled={disabled} value={f.label.en ?? ''} onChange={(e) => onPatch({ label: { ...f.label, en: e.target.value || undefined } })} /></Field>

      {Object.entries(props).map(([k, s]) => {
        if (k === 'reference') return (
          <Field key={k} label={tr('ตัวเลือกจากข้อมูลอ้างอิง', 'Options from reference data')}>
            <select disabled={disabled} value={(config.reference as string) ?? ''} onChange={(e) => {
              const next: Record<string, unknown> = { ...config, reference: e.target.value || undefined };
              if (e.target.value) delete next.options; else { delete next.reference; next.options = [{ value: 'option_1', label: 'ตัวเลือก 1' }]; }
              onPatch({ config: next });
            }}>
              <option value="">{tr('— กำหนดเอง —', '— Custom —')}</option>
              {datasets.filter((d) => !d.archived || d.key === config.reference).map((d) => <option key={d.key} value={d.key}>{d.name} ({d.key}){d.archived ? tr(' · เก็บถาวร', ' · archived') : ''}</option>)}
            </select>
            {typeof config.reference === 'string' && (() => {
              const recs = refRecords[config.reference as string];
              if (!recs) return <p className="muted small">{tr('กำลังโหลดรายการ…', 'Loading entries…')}</p>;
              if (recs === 'error') return <p className="badge warn">{tr('อ่านรายการของชุดนี้ไม่ได้ (ไม่มีสิทธิ์อ่านหรือชุดข้อมูลถูกลบ) Preview จึงไม่แสดงตัวเลือก', 'Cannot read this dataset (no permission, or it was deleted), so the preview shows no options.')}</p>;
              const day = new Date().toISOString().slice(0, 10);
              const now = new Set(recs.filter((r) => r.validFrom <= day && (!r.validTo || r.validTo > day)).map((r) => r.code)).size;
              const later = new Set(recs.filter((r) => r.validFrom > day).map((r) => r.code)).size;
              return now > 0
                ? <p className="muted small">{tr(`มี ${now} รายการที่มีผลวันนี้`, `${now} entries effective today`)}{later ? tr(` · อีก ${later} รายการเริ่มมีผลภายหลัง`, ` · ${later} more start later`) : ''}</p>
                : <p className="badge warn">{tr('ชุดนี้ไม่มีรายการที่มีผลวันนี้ dropdown จะว่างในหน้างานจริง', 'No entries are effective today, so the dropdown will be empty at run time.')}{later ? tr(` (มี ${later} รายการที่เริ่มมีผลภายหลัง)`, ` (${later} entries start later)`) : ''}</p>;
            })()}
          </Field>
        );
        if (k === 'options' && typeof config.reference === 'string') return null;
        if (k === 'options') return <OptionsEditor key={k} disabled={disabled} options={(config.options as any[]) ?? []} onChange={(o) => setConfig('options', o)} />;
        if (s.type === 'boolean') return <Field key={k} label={k}><input type="checkbox" disabled={disabled} checked={!!config[k]} onChange={(e) => setConfig(k, e.target.checked)} /></Field>;
        if (s.enum) return <Field key={k} label={k}><select disabled={disabled} value={(config[k] as string) ?? ''} onChange={(e) => setConfig(k, e.target.value || undefined)}><option value="">—</option>{s.enum.map((x: string) => <option key={x}>{x}</option>)}</select></Field>;
        if (s.type === 'number' || s.type === 'integer') return <Field key={k} label={k}><input type="number" disabled={disabled} value={(config[k] as number) ?? ''} onChange={(e) => setConfig(k, e.target.value === '' ? undefined : Number(e.target.value))} /></Field>;
        if (s.type === 'object' || (s.type === 'array' && s.items?.type === 'object')) return <JsonConfig key={k} name={k} disabled={disabled} value={config[k]} onChange={(v) => setConfig(k, v)} />;
        if (s.type === 'array' && s.items?.enum) return (
          <Field key={k} label={k}>
            <span className="row">{(s.items.enum as string[]).map((x) => (
              <label key={x}><input type="checkbox" disabled={disabled} checked={((config[k] as string[]) ?? []).includes(x)}
                onChange={(e) => { const cur = ((config[k] as string[]) ?? []).filter((y) => y !== x); setConfig(k, e.target.checked ? [...cur, x] : cur.length ? cur : undefined); }} /> {x}</label>
            ))}</span>
          </Field>
        );
        if (s.type === 'array') return <Field key={k} label={tr(`${k} (คั่นด้วย ,)`, `${k} (separated by ,)`)}><input disabled={disabled} value={((config[k] as string[]) ?? []).join(', ')} onChange={(e) => setConfig(k, e.target.value ? e.target.value.split(',').map((x) => x.trim()).filter(Boolean) : undefined)} /></Field>;
        return <Field key={k} label={k}><input disabled={disabled} value={(config[k] as string) ?? ''} onChange={(e) => setConfig(k, e.target.value || undefined)} /></Field>;
      })}

      {own && !STATIC_COMPONENTS.has(f.component) && f.component !== 'core.computed' && f.component !== 'core.chart' && <Field label={tr('ต้องกรอก', 'Required')}><input type="checkbox" disabled={disabled} checked={f.required === true} onChange={(e) => onPatch({ required: e.target.checked || undefined })} /></Field>}
      <h4>{tr('แสดงช่องนี้เมื่อ', 'Show this field when')}</h4>
      <p className="muted small">{tr('เลือกช่อง เงื่อนไข และค่า หรือแก้เป็น JSON Logic ในกล่องขั้นสูง (ไม่ตั้ง = แสดงเสมอ)', 'Pick a field, a comparison and a value, or edit the JSON Logic in the advanced box (empty = always shown).')}</p>
      <ConditionEditor key={f.path} showTitle={false} value={f.visibleWhen} fields={condFields(body, f.path)} disabled={disabled} onChange={(c) => onPatch({ visibleWhen: c as FieldDef['visibleWhen'] })} />

      <h4>{tr('สิทธิ์ต่อทีม', 'Permissions per team')}</h4>
      <table className="access">
        <tbody>
          {roles.map((r) => (
            <tr key={r}><td>{r === ALL ? tr('ทุกทีม', 'All teams') : r}</td><td>
              <select aria-label={tr(`สิทธิ์ ${r}`, `Access ${r}`)} disabled={disabled} value={f.access[r] ?? 'hidden'} onChange={(e) => {
                const access = { ...f.access };
                if (e.target.value === 'hidden') delete access[r]; else access[r] = e.target.value as FieldAccess;
                onPatch({ access });
              }}>
                {own && <option value="edit">{tr('แก้ไขได้', 'Editable')}</option>}
                <option value="read">{tr('อ่านอย่างเดียว', 'Read only')}</option>
                <option value="hidden">{tr('ซ่อน', 'Hidden')}</option>
              </select>
            </td></tr>
          ))}
        </tbody>
      </table>

      <h4>{tr('ขนาดช่อง (จาก 12 คอลัมน์)', 'Field width (out of 12 columns)')}</h4>
      {(['desktop', 'tablet', 'mobile'] as Device[]).map((d) => (
        <div key={d}>
          <Field label={tr(...DEVICE[d])}><input type="number" min={1} max={12} disabled={disabled} value={span(d)} onChange={(e) => setSpan(d, Number(e.target.value))} /></Field>
          {d !== 'mobile' && (
            <label className="check"><input type="checkbox" disabled={disabled} checked={newRow(d)} onChange={(e) => setNewRow(d, e.target.checked)} /> {tr('เริ่มบรรทัดใหม่', 'Start on a new row')}</label>
          )}
        </div>
      ))}
      <div className="row">
        <button disabled={disabled} onClick={() => onMove(-1)}>{tr('↑ เลื่อนขึ้น', '↑ Move up')}</button>
        <button disabled={disabled} onClick={() => onMove(1)}>{tr('↓ เลื่อนลง', '↓ Move down')}</button>
        <span className="spacer" />
        <button disabled={disabled} className="danger" onClick={onDelete}>{tr('ลบช่อง', 'Delete field')}</button>
      </div>
    </div>
  );
}

const COMPONENT_TYPE: Record<string, string> = { 'core.number': 'number', 'core.computed': 'number', 'core.checkbox': 'boolean', 'core.date': 'date', 'core.datetime': 'datetime' };
const NOT_COMPARABLE = new Set(['core.table', 'core.chart', 'core.multiselect', 'core.signature', 'doc.file', 'eng.map_point', 'eng.map_draw', 'core.heading', 'core.divider', 'core.help', 'core.image', 'core.section']);
/** The other fields of the screen a condition can compare (the designer's form reads their type and fixed options). */
function condFields(body: ScreenBody, self: string): FieldInfo[] {
  return body.fields.filter((x) => x.path !== self && !NOT_COMPARABLE.has(x.component)).map((x) => ({
    path: x.path, type: COMPONENT_TYPE[x.component] ?? 'string', label: x.label.th,
    ...(Array.isArray(x.config?.options) && !x.config?.reference ? { options: x.config!.options as Array<{ value: string; label: string }> } : {}),
  }));
}

function JsonConfig({ name, value, disabled, onChange }: { name: string; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const tr = useT();
  const [text, setText] = useState(value === undefined ? '' : JSON.stringify(value, null, 1));
  const [bad, setBad] = useState(false);
  const hint = name === 'expression' ? tr(' (JSON Logic เช่น {"*":[{"var":"q.price"},1.07]})', ' (JSON Logic, e.g. {"*":[{"var":"q.price"},1.07]})') : name === 'columns' ? tr(' (เช่น [{"key":"item","label":"รายการ","type":"text"}])', ' (e.g. [{"key":"item","label":"Item","type":"text"}])') : ' (JSON)';
  return (
    <Field label={`${name}${hint}`}>
      <textarea rows={4} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (!text.trim()) { setBad(false); onChange(undefined); return; } try { onChange(JSON.parse(text)); setBad(false); } catch { setBad(true); } }} />
      {bad && <span className="error">{tr('JSON ไม่ถูกต้อง', 'Invalid JSON')}</span>}
    </Field>
  );
}

function OptionsEditor({ options, disabled, onChange }: { options: Array<{ value: string; label: string }>; disabled: boolean; onChange: (o: Array<{ value: string; label: string }>) => void }) {
  const tr = useT();
  const set = (i: number, k: 'value' | 'label', val: string) => onChange(options.map((o, j) => (j === i ? { ...o, [k]: val } : o)));
  return (
    <div className="options">
      <span>{tr('ตัวเลือก (ค่า / ข้อความ)', 'Options (value / text)')}</span>
      {options.map((o, i) => (
        <div className="row" key={i}>
          <input aria-label={tr(`ค่าตัวเลือก ${i + 1}`, `Option value ${i + 1}`)} disabled={disabled} value={o.value} onChange={(e) => set(i, 'value', e.target.value)} />
          <input aria-label={tr(`ข้อความตัวเลือก ${i + 1}`, `Option text ${i + 1}`)} disabled={disabled} value={o.label} onChange={(e) => set(i, 'label', e.target.value)} />
          <button disabled={disabled} className="small" onClick={() => onChange(options.filter((_, j) => j !== i))}>{tr('ลบ', 'Delete')}</button>
        </div>
      ))}
      <button disabled={disabled} className="small" onClick={() => onChange([...options, { value: `option_${options.length + 1}`, label: `ตัวเลือก ${options.length + 1}` }])}>{tr('+ เพิ่มตัวเลือก', '+ Add option')}</button>
    </div>
  );
}

function ScreenPanel({ body, roles, disabled, onChange }: { body: ScreenBody; roles: string[]; disabled: boolean; onChange: (b: ScreenBody) => void }) {
  const tr = useT();
  const setAction = (i: number, patch: Partial<ScreenBody['actions'][number]>) =>
    onChange({ ...body, actions: body.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  return (
    <div>
      <h4>{tr('ปุ่มของหน้าจอ', 'Screen buttons')}</h4>
      <p className="muted small">{tr('“ทุกทีม” = ทีมที่ทำขั้นตอนนี้ (ตั้งที่ขั้นตอนใน Workflow) หรือเลือกจำกัดเฉพาะทีม · คลิกช่องในหน้าจอเพื่อแก้คุณสมบัติ', '“All teams” = the team doing this step (set on the step in the workflow), or pick one team to restrict. Click a field on the screen to edit its properties.')}</p>
      {body.actions.map((a, i) => (
        <div key={a.id} className="action">
          {a.kind === 'clear' && <p className="muted small">{tr('ปุ่มล้างข้อมูล: ล้างสิ่งที่กรอกบนหน้าจอเท่านั้น ไม่ส่งงาน', 'Clear button: only empties what was typed; it does not submit the work.')}</p>}
          <Field label={tr('ข้อความบนปุ่ม', 'Button text')}><input disabled={disabled} value={a.label.th} onChange={(e) => setAction(i, { label: { ...a.label, th: e.target.value } })} /></Field>
          <Field label={tr('ทีมที่กดได้', 'Teams who can press it')}>
            <select aria-label={tr('ทีมที่กดได้', 'Teams who can press it')} disabled={disabled} value={a.roles[0] ?? ''} onChange={(e) => setAction(i, { roles: e.target.value ? [e.target.value] : [] })}>
              <option value="">—</option>
              {roles.map((r) => <option key={r} value={r}>{r === ALL ? tr('ทุกทีม', 'All teams') : r}</option>)}
            </select>
          </Field>
          <button disabled={disabled || body.actions.length < 2} className="small" onClick={() => onChange({ ...body, actions: body.actions.filter((_, j) => j !== i) })}>{tr('ลบปุ่ม', 'Delete button')}</button>
        </div>
      ))}
      <div className="row">
        <button disabled={disabled} onClick={() => onChange({ ...body, actions: [...body.actions, { id: `action_${body.actions.length + 1}`, label: { th: 'ส่งงาน' }, roles: [ALL] }] })}>{tr('+ เพิ่มปุ่ม', '+ Add button')}</button>
        <button disabled={disabled} onClick={() => onChange({ ...body, actions: [...body.actions, { id: `clear_${body.actions.length + 1}`, kind: 'clear', label: { th: 'ล้างข้อมูล', en: 'Clear' }, roles: [ALL] }] })}>{tr('+ เพิ่มปุ่มล้างข้อมูล', '+ Add clear button')}</button>
      </div>
    </div>
  );
}
