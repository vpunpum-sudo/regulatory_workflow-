import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, ConnectionMode, Controls, MiniMap, NodeChangeset, Position, ReactFlow, addEdge, type Connection, type ReactFlowInstance } from '@xyflow/react';
import { api, ApiError } from '../api';
import { EDGE_MARKER, NODE_TYPES, edgeLabel, fromFlow, nodeLabel, relabel, toFlow, uniqueId, type FlowEdge, type FlowNode, type WorkflowBody } from '../graph';
import type { WorkflowEdge, WorkflowNode } from '../../../src/runtime/types';
import { MappingRules, ProjectionPicker, type DictEntry, type Source } from './MappingEditor';
import { ScreenDesigner } from './ScreenDesigner';
import { SimulationPanel } from './SimulationPanel';
import { AiPanel } from './AiPanel';
import { describeProblems, type Problem } from '../problems';
import { ConditionEditor } from './ConditionEditor';
import { conditionText, type FieldInfo } from '../conditions';
import { NOTE, NO_TEAM, laneAt, layeredPositions, layoutSwimlanes, shapeOf, sides, yesNo } from '../swimlane';
import { UndoHistory } from '../history';
import { diagramPicture, printPicture } from '../diagram-export';
import { DRAG_TYPE, ShapePalette } from './ShapePalette';
import { SWIMLANE_NODE_TYPES, type ShapeData } from './SwimlaneNodes';

type View = 'lanes' | 'free';
const VIEW_KEY = 'builder.view';
const LANE_PREFIX = '__lane:';
const NOTE_PREFIX = '__note:';
/** Lanes and notes are drawn on the diagram but are not steps (step ids start with a-z). */
const isDecor = (id: string) => id.startsWith('__');

interface ArtifactRow { kind: string; key: string; name: string; owner_team: string; taskNodes?: string[]; published_version: number | null; latest: { id: string; version: number; status: string } }
interface Team { key: string; name: string; orgUnit: string }
interface ScreenOption { key: string; name: string; published: boolean }

/** Teams that can be chosen for new work (active only), from the same list the admin manages. */
function useTeams(): Team[] | null {
  const [teams, setTeams] = useState<Team[] | null>(null);
  useEffect(() => { api<Team[]>('GET', '/api/teams').then(setTeams).catch(() => setTeams([])); }, []);
  return teams;
}

/** A team picker fed from the team list. A value that is no longer offered (deactivated or unknown) stays visible. */
function TeamSelect({ value, onChange, teams, label, empty, disabled }: {
  value: string; onChange: (v: string) => void; teams: Team[] | null; label: string; empty: string; disabled?: boolean;
}) {
  const known = teams?.some((t) => t.key === value);
  return (
    <select aria-label={label} disabled={disabled || teams === null} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{teams === null ? 'กำลังโหลดทีม…' : teams.length ? empty : '— ยังไม่มีทีม —'}</option>
      {value && !known && <option value={value}>{value} (ไม่พบหรือปิดใช้งาน)</option>}
      {teams?.map((t) => <option key={t.key} value={t.key}>{t.name} ({t.key})</option>)}
    </select>
  );
}

function NoTeamsHint({ teams }: { teams: Team[] | null }) {
  if (!teams || teams.length) return null;
  return <p className="warn-text small">ยังไม่มีทีมในระบบ ผู้ดูแลระบบสร้างทีมได้ที่เมนู <a href="#/access">สิทธิ์ผู้ใช้</a> ส่วน “ทีม” (No teams yet: an admin creates them under สิทธิ์ผู้ใช้)</p>;
}

interface Version { id: string; kind: string; key: string; name?: string; version: number; status: string; body: any; rowVersion: number; lock: { username: string } | null }

export function Builder({ versionId }: { versionId?: string }) {
  return versionId ? <Editor versionId={versionId} /> : <ArtifactList />;
}

interface HistoryRow {
  id: string; version: number; status: string; created_by: string; published_at: string | null; published_by: string | null;
  based_on: number | null; title: string | null; source: string | null; release_no: number | null; active_instances: number;
}

const STATUS_TH: Record<string, string> = { draft: 'ฉบับร่าง', in_review: 'รออนุมัติ', published: 'ใช้งานอยู่', archived: 'เลิกใช้แล้ว', rejected: 'ไม่อนุมัติ' };

/** Version history of one artifact, with rollback to an earlier published version (AT-23). */
function History({ row, onError }: { row: ArtifactRow; onError: (m: string) => void }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useEffect(() => { api<HistoryRow[]>('GET', `/api/artifacts/${row.kind}/${row.key}/history`).then(setRows).catch((e) => onError(e.message)); }, [row.kind, row.key]);
  const open = row.latest.status === 'draft' || row.latest.status === 'in_review';
  const rollback = async (h: HistoryRow) => {
    try {
      const v = await api('POST', `/api/artifacts/${row.kind}/${row.key}/rollback`, { toVersion: h.version });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { onError((e as Error).message); }
  };
  if (!rows) return null;
  return (
    <table className="history" aria-label={`ประวัติ ${row.key}`}>
      <thead><tr><th>ฉบับ</th><th>สถานะ</th><th>คำขอเปลี่ยนแปลง</th><th>สร้างโดย</th><th>Release</th><th>งานที่ยังทำอยู่</th><th /></tr></thead>
      <tbody>
        {rows.map((h) => (
          <tr key={h.id}>
            <td>v{h.version}{h.based_on && h.based_on !== h.version - 1 ? <span className="muted"> (จาก v{h.based_on})</span> : null}</td>
            <td>{STATUS_TH[h.status] ?? h.status}</td>
            <td>{h.title ?? '—'}{h.source === 'ai' ? ' · AI' : ''}</td>
            <td>{h.created_by}</td>
            <td>{h.release_no ? `#${h.release_no}` : '—'}</td>
            <td>{h.release_no ? h.active_instances : '—'}</td>
            <td>{h.status === 'archived' && <button disabled={open} title={open ? 'มีฉบับร่างหรือคำขอที่รออยู่' : undefined} onClick={() => rollback(h)}>ย้อนกลับเป็นฉบับนี้</button>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Another org unit takes a published workflow as its own (AT-31): new keys, an owner team of the
 * unit, and a team of the unit for every team the template names. The copies are drafts that go
 * through review as usual.
 */
function CopyTemplate({ from, onError }: { from: string; onError: (m: string) => void }) {
  const [tpl, setTpl] = useState<{ version: number; teams: string[]; screens: string[] } | null>(null);
  const [teams, setTeams] = useState<{ key: string; name: string; orgUnit: string }[]>([]);
  const [myUnits, setMyUnits] = useState<string[]>([]);
  const [form, setForm] = useState({ key: '', name: '', ownerTeam: '', screenPrefix: '' });
  const [map, setMap] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    api<{ version: number; teams: string[]; screens: string[] }>('GET', `/api/artifacts/workflow/${from}/template`).then(setTpl).catch((e) => onError(e.message));
    api<{ key: string; name: string; orgUnit: string }[]>('GET', '/api/teams').then(setTeams).catch(() => setTeams([]));
    api<{ orgUnits?: string[] }>('GET', '/api/me').then((m) => setMyUnits(m.orgUnits ?? [])).catch(() => setMyUnits([]));
  }, [from]);
  const unit = teams.find((t) => t.key === form.ownerTeam)?.orgUnit;
  const choices = teams.filter((t) => (unit ? t.orgUnit === unit : myUnits.includes(t.orgUnit)));
  const copy = async () => {
    try {
      const r = await api<{ workflow: { versionId: string }; screens: { key: string }[] }>('POST', '/api/artifacts/copy', {
        from, ...form, screenPrefix: form.screenPrefix || undefined, teamMap: map,
      });
      setDone(`คัดลอกแล้ว: Workflow และหน้าจอ ${r.screens.length} หน้า เป็นฉบับร่าง ส่งหน้าจอเข้ารีวิวก่อน แล้วจึงส่ง Workflow`);
      window.location.hash = `#/builder/${r.workflow.versionId}`;
    } catch (e) { onError((e as Error).message); }
  };
  if (!tpl) return <p className="muted">กำลังโหลด…</p>;
  return (
    <div className="copy-template" aria-label={`ใช้ ${from} เป็นต้นแบบ`}>
      <p className="small muted">ต้นแบบ: <code>{from}</code> v{tpl.version} พร้อมหน้าจอ {tpl.screens.length} หน้า ต้นฉบับไม่ถูกแก้</p>
      <div className="row">
        <input aria-label="key ใหม่" placeholder="key ใหม่ เช่น north_engineering" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        <input aria-label="ชื่อใหม่" placeholder="ชื่อ" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select aria-label="ทีมเจ้าของ" value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })}>
          <option value="">ทีมเจ้าของ…</option>
          {teams.filter((t) => myUnits.includes(t.orgUnit)).map((t) => <option key={t.key} value={t.key}>{t.name} ({t.orgUnit})</option>)}
        </select>
        <input aria-label="คำนำหน้า key หน้าจอ" placeholder="คำนำหน้า key หน้าจอ (ไม่บังคับ)" value={form.screenPrefix} onChange={(e) => setForm({ ...form, screenPrefix: e.target.value })} />
      </div>
      <table className="team-map">
        <thead><tr><th>ทีมในต้นแบบ</th><th>ทีมของหน่วยงานนี้</th></tr></thead>
        <tbody>
          {tpl.teams.map((t) => (
            <tr key={t}>
              <td><code>{t}</code></td>
              <td>
                <select aria-label={`ทีมแทน ${t}`} value={map[t] ?? ''} onChange={(e) => setMap({ ...map, [t]: e.target.value })}>
                  <option value="">เลือกทีม…</option>
                  {choices.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="primary" disabled={!form.key || !form.name || !form.ownerTeam || tpl.teams.some((t) => !map[t])} onClick={copy}>คัดลอกเป็นฉบับร่าง</button>
      {done && <p className="ok">{done}</p>}
    </div>
  );
}

function ArtifactList() {
  const [rows, setRows] = useState<ArtifactRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const teams = useTeams();
  const [form, setForm] = useState({ key: '', name: '', ownerTeam: '' });
  const [screenForm, setScreenForm] = useState({ key: '', name: '', nodeId: '', team: '' });
  const [shown, setShown] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const load = () => api<ArtifactRow[]>('GET', '/api/artifacts').then(setRows).catch((e) => setMsg(e.message));
  useEffect(() => void load(), []);
  // Default owner team: the user's own team if they have one, else the first team.
  const defaultOwner = async (): Promise<string> => {
    const [list, me] = await Promise.all([teams ?? api<Team[]>('GET', '/api/teams'), api<{ teams: string[] }>('GET', '/api/me')]);
    return (list.find((t) => me.teams.includes(t.key)) ?? list[0])?.key ?? '';
  };
  useEffect(() => {
    if (!teams?.length || form.ownerTeam) return;
    defaultOwner().then((k) => setForm((f) => (f.ownerTeam ? f : { ...f, ownerTeam: k }))).catch(() => undefined);
  }, [teams]);
  const workflowNodes = useMemo(() => [...new Set(rows.filter((r) => r.kind === 'workflow').flatMap((r) => r.taskNodes ?? []))].sort(), [rows]);

  const create = async () => {
    try {
      const body: WorkflowBody = {
        graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ id: 'e_1', from: 'start', to: 'end' }] },
        layout: { start: { x: 80, y: 120 }, end: { x: 480, y: 120 } },
      };
      const v = await api('POST', '/api/artifacts', { kind: 'workflow', ...form, body });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };
  const createScreen = async () => {
    try {
      const { key, name, nodeId, team } = screenForm;
      const body = { nodeId, dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: team ? [team] : ['*'] }] };
      const v = await api('POST', '/api/artifacts', { kind: 'screen', key, name, ownerTeam: form.ownerTeam, body });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };
  const draft = async (r: ArtifactRow) => {
    try {
      const v = r.latest.status === 'draft' ? r.latest : await api('POST', `/api/artifacts/${r.kind}/${r.key}/drafts`);
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };
  const importFile = async (f: File) => {
    try {
      // The file may be chosen before the default owner team has loaded.
      const ownerTeam = form.ownerTeam || await defaultOwner();
      if (!ownerTeam) throw new Error('ยังไม่มีทีม ให้ผู้ดูแลระบบสร้างทีมก่อน (no teams yet)');
      const v = await api('POST', '/api/artifacts/import', { file: JSON.parse(await f.text()), ownerTeam });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };

  return (
    <section className="pad">
      <h2>Workflow และหน้าจอ</h2>
      {msg && <p className="error">{msg}</p>}
      <table>
        <thead><tr><th>ชนิด</th><th>Key</th><th>ชื่อ</th><th>ทีมเจ้าของ</th><th>ฉบับใช้งาน</th><th>ฉบับล่าสุด</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => {
            const id = `${r.kind}:${r.key}`;
            return [
              <tr key={id}>
                <td>{r.kind === 'workflow' ? 'Workflow' : 'หน้าจอ'}</td><td><code>{r.key}</code></td><td>{r.name}</td><td>{r.owner_team}</td>
                <td>{r.published_version ? `v${r.published_version}` : '—'}</td>
                <td><a href={`#/builder/${r.latest.id}`}>v{r.latest.version} · {r.latest.status}</a></td>
                <td className="row">
                  {r.latest.status !== 'in_review' && <button onClick={() => draft(r)}>{r.latest.status === 'draft' ? 'แก้ไขต่อ' : 'สร้างฉบับร่างใหม่'}</button>}
                  <button aria-expanded={shown === id} onClick={() => setShown(shown === id ? null : id)}>ประวัติ</button>
                  {r.kind === 'workflow' && r.published_version && <button aria-expanded={copying === r.key} onClick={() => setCopying(copying === r.key ? null : r.key)}>ใช้เป็นต้นแบบ</button>}
                </td>
              </tr>,
              shown === id && <tr key={`${id}:h`}><td colSpan={7}><History row={r} onError={setMsg} /></td></tr>,
              copying === r.key && <tr key={`${id}:c`}><td colSpan={7}><CopyTemplate from={r.key} onError={setMsg} /></td></tr>,
            ];
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="muted">ยังไม่มี Workflow หรือหน้าจอ เริ่มสร้างได้จากด้านล่าง</p>}
      <h3>สร้าง Workflow ใหม่</h3>
      <NoTeamsHint teams={teams} />
      <div className="row">
        <input aria-label="key ของ Workflow" placeholder="key เช่น site_survey" value={form.key} onChange={(e) => setForm((f) => ({ ...f, key: e.target.value }))} />
        <input aria-label="ชื่อ Workflow" placeholder="ชื่อ" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        <TeamSelect label="ทีมเจ้าของ" empty="— เลือกทีมเจ้าของ —" teams={teams} value={form.ownerTeam} onChange={(v) => setForm((f) => ({ ...f, ownerTeam: v }))} />
        <button className="primary" disabled={!form.key || !form.name || !form.ownerTeam} onClick={create}>สร้าง</button>
        <label className="file">นำเข้าไฟล์ <input type="file" accept="application/json" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} /></label>
      </div>
      <h3>สร้างหน้าจอใหม่</h3>
      <div className="row">
        <input aria-label="key ของหน้าจอ" placeholder="key เช่น scr_survey" value={screenForm.key} onChange={(e) => setScreenForm((f) => ({ ...f, key: e.target.value }))} />
        <input aria-label="ชื่อหน้าจอ" placeholder="ชื่อหน้าจอ" value={screenForm.name} onChange={(e) => setScreenForm((f) => ({ ...f, name: e.target.value }))} />
        <input aria-label="รหัสขั้นตอน" list="task-node-ids" placeholder="รหัสขั้นตอน (node id)" value={screenForm.nodeId} onChange={(e) => setScreenForm((f) => ({ ...f, nodeId: e.target.value }))} />
        <datalist id="task-node-ids">{workflowNodes.map((n) => <option key={n} value={n} />)}</datalist>
        <TeamSelect label="ทีมที่ทำขั้นตอนนี้" empty="— ทุกทีม (ตามทีมของขั้นตอน) —" teams={teams} value={screenForm.team} onChange={(v) => setScreenForm((f) => ({ ...f, team: v }))} />
        <button className="primary" disabled={!screenForm.key || !screenForm.name || !screenForm.nodeId || !form.ownerTeam} onClick={createScreen}>สร้างหน้าจอ</button>
      </div>
      <p className="muted small">หน้าจอใช้ทีมเจ้าของเดียวกับที่เลือกในส่วน “สร้าง Workflow ใหม่” · รหัสขั้นตอนเลือกได้จากขั้นตอนงานใน Workflow ที่มีอยู่ หรือพิมพ์ใหม่ · หน้าจอเดียวใช้กับหลายขั้นตอนได้ ข้อมูลที่กรอกจะแยกเก็บตามขั้นตอน</p>
    </section>
  );
}

function Editor({ versionId }: { versionId: string }) {
  const [v, setV] = useState<Version | null>(null);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null);
  const [problems, setProblems] = useState<Problem[] | null>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<FlowNode, FlowEdge> | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [simOpen, setSimOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  // Bumped on every load so the canvas remounts and fits the (possibly changed) graph.
  const [generation, setGeneration] = useState(0);
  // How the diagram is drawn: team lanes with flowchart shapes (default), or free placement as before.
  const [view, setViewState] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'free' ? 'free' : 'lanes'));
  const setView = (to: View) => { localStorage.setItem(VIEW_KEY, to); setViewState(to); setSelected(null); };
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [me, setMe] = useState<string>('');
  const [screens, setScreens] = useState<Record<string, string>>({});
  const [screenOptions, setScreenOptions] = useState<ScreenOption[] | null>(null);
  const teams = useTeams();
  const [projection, setProjection] = useState<string[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [dictionary, setDictionary] = useState<DictEntry[]>([]);
  const loadSources = useCallback(() => {
    api<Source[]>('GET', `/api/versions/${versionId}/data-sources`).then(setSources).catch(() => setSources([]));
  }, [versionId]);
  useEffect(() => {
    api<DictEntry[]>('GET', '/api/data/fields').then(setDictionary).catch(() => setDictionary([]));
  }, []);
  useEffect(() => {
    api<{ key: string; name: string; published_version: number | null }[]>('GET', '/api/artifacts?kind=screen')
      .then((list) => setScreenOptions(list.map((x) => ({ key: x.key, name: x.name, published: !!x.published_version }))))
      .catch(() => setScreenOptions([]));
  }, []);

  // Undo/redo: whole-draft snapshots, taken a moment after each change so one drag is one step.
  const history = useRef(new UndoHistory(''));
  const historyReset = useRef(true);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const savedState = useRef('');
  const [, setHistoryTick] = useState(0);
  const load = useCallback(async () => {
    const [ver, who] = await Promise.all([api<Version>('GET', `/api/versions/${versionId}`), api('GET', '/api/me')]);
    setMe(who.username);
    if (ver.status === 'draft' && (!ver.lock || ver.lock.username === who.username)) {
      await api('POST', `/api/versions/${versionId}/lock`).catch(() => undefined);
      ver.lock = { username: who.username };
    }
    setV(ver);
    if (ver.kind === 'workflow') {
      const f = toFlow(ver.body as WorkflowBody);
      setNodes(f.nodes);
      setEdges(f.edges);
      setScreens({ ...((ver.body as WorkflowBody).screens ?? {}) });
      setProjection([...((ver.body as WorkflowBody).graph.projection ?? [])]);
      setNotes({ ...((ver.body as WorkflowBody).notes ?? {}) });
      loadSources();
    }
    setDirty(false);
    historyReset.current = true;
    setGeneration((g) => g + 1);
  }, [versionId, loadSources]);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);

  const editable = v?.status === 'draft' && v.lock?.username === me;
  const body = useMemo(() => fromFlow(nodes, edges, screens, projection, notes), [nodes, edges, screens, projection, notes]);

  const run = async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      setMsg(null);
      await fn();
      setMsg({ text: label });
      return true;
    } catch (e) {
      setMsg({ text: e instanceof ApiError && e.status === 409 ? `${e.message} — โหลดใหม่เพื่อดูฉบับล่าสุด` : (e as Error).message, error: true });
      return false;
    }
  };
  const bodyJson = useMemo(() => JSON.stringify(body), [body]);
  useEffect(() => {
    if (historyReset.current) {
      historyReset.current = false;
      history.current.reset(bodyJson);
      savedState.current = bodyJson;
      setHistoryTick((t) => t + 1);
      return;
    }
    const t = setTimeout(() => { if (history.current.record(bodyJson)) setHistoryTick((x) => x + 1); }, 400);
    return () => clearTimeout(t);
  }, [bodyJson]);
  const restore = (state: string | null) => {
    if (state === null) return;
    const b = JSON.parse(state) as WorkflowBody;
    const f = toFlow(b);
    setNodes(f.nodes);
    setEdges(f.edges);
    setScreens({ ...(b.screens ?? {}) });
    setProjection([...(b.graph.projection ?? [])]);
    setNotes({ ...(b.notes ?? {}) });
    setSelected((sel) => (sel && (sel.kind === 'node' ? f.nodes : f.edges).some((x) => x.id === sel.id) ? sel : null));
    setDirty(state !== savedState.current);
    setHistoryTick((t) => t + 1);
  };
  const undo = () => {
    // A change still waiting to be recorded counts as the latest step.
    history.current.record(bodyJson);
    restore(history.current.undo());
  };
  const redo = () => restore(history.current.redo());
  const keys = useRef({ undo, redo, editable: false });
  keys.current = { undo, redo, editable: !!editable };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!keys.current.editable || !(e.ctrlKey || e.metaKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); keys.current.undo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); keys.current.redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const save = () => run('บันทึกแล้ว', async () => {
    const saved = await api<Version>('PUT', `/api/versions/${versionId}`, { body, rowVersion: v!.rowVersion });
    setV({ ...v!, rowVersion: saved.rowVersion, body });
    savedState.current = bodyJson;
    setDirty(false);
    loadSources();
  });
  // Live checks: the unsaved graph is checked a moment after each change, nothing is stored.
  // Moving a step does not change what is checked, so only the graph, screens and projection count.
  const checkKey = useMemo(() => JSON.stringify([body.graph, body.screens ?? null]), [body]);
  const checkSeq = useRef(0);
  const check = useCallback(async (): Promise<Problem[]> => {
    const seq = ++checkSeq.current;
    const r = await api<{ problems: string[] }>('POST', `/api/versions/${versionId}/validate`, { body });
    const found = describeProblems(r.problems, body.graph.nodes.map((n) => n.id), body.graph.edges.map((e) => e.id));
    if (seq === checkSeq.current) setProblems(found);
    return found;
  }, [versionId, checkKey]);
  useEffect(() => {
    if (v?.kind !== 'workflow') return;
    const t = setTimeout(() => { check().catch(() => undefined); }, 700);
    return () => clearTimeout(t);
  }, [check, v?.kind]);
  const validate = async () => {
    try {
      // As before: pressing the button also saves the draft, so what was checked is what is stored.
      if (dirty && editable && !(await save())) return;
      const found = await check();
      // Say the outcome next to the toolbar, as well as in the list under the canvas.
      setMsg(found.length ? { text: `ตรวจแล้ว: พบ ${found.length} ปัญหา ดูรายการใต้แผนภาพ`, error: true } : { text: 'ตรวจแล้ว ผ่านทุกข้อ' });
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };
  /** Select the step or path a problem is about and bring it into view. */
  const focusProblem = (p: Problem) => {
    if (p.nodeId && nodes.some((n) => n.id === p.nodeId)) {
      setSelected({ kind: 'node', id: p.nodeId });
      flow?.fitView({ nodes: [{ id: p.nodeId }], duration: 300, maxZoom: 1.2 });
    } else if (p.edgeId) {
      const e = edges.find((x) => x.id === p.edgeId);
      if (!e) return;
      setSelected({ kind: 'edge', id: e.id });
      flow?.fitView({ nodes: [{ id: e.source }, { id: e.target }], duration: 300, maxZoom: 1.2 });
    }
  };
  const fields = useMemo(() => new Map<string, FieldInfo>(sources.map((x) => [x.path, x as FieldInfo])), [sources]);
  const badNodes = useMemo(() => new Set((problems ?? []).flatMap((p) => (p.nodeId ? [p.nodeId] : []))), [problems]);
  const badEdges = useMemo(() => new Set((problems ?? []).flatMap((p) => (p.edgeId ? [p.edgeId] : []))), [problems]);
  const shownNodes = useMemo(() => nodes.map((n) => (badNodes.has(n.id) ? { ...n, className: `${n.className ?? ''} has-problem` } : n)), [nodes, badNodes]);
  const shownEdges = useMemo(() => edges.map((e) => ({
    ...e,
    label: e.data ? edgeLabel(e.data.edge, fields) : e.label,
    ...(badEdges.has(e.id) ? { className: 'has-problem' } : {}),
  })), [edges, badEdges, fields]);
  // Swimlane view: drawn from the workflow itself, nothing about it is saved.
  const noteKey = JSON.stringify(body.notes ?? {});
  const lanes = useMemo(() => layoutSwimlanes(body.graph.nodes, body.graph.edges, new Set(Object.keys(body.notes ?? {}))), [checkKey, noteKey]);
  const teamName = (key: string) => (key === NO_TEAM ? 'ยังไม่ระบุทีม' : teams?.find((t) => t.key === key)?.name ?? key);
  const answers = useMemo(() => yesNo(body.graph.edges, new Set(body.graph.nodes.filter((n) => n.type === 'exclusive').map((n) => n.id))), [checkKey]);
  const noteNode = (id: string, x: number, y: number) => ({
    id: `${NOTE_PREFIX}${id}`, type: 'note', position: { x, y }, width: NOTE.w, height: NOTE.h, data: { text: body.notes![id] },
    draggable: false, deletable: false, connectable: false, focusable: false, className: 'sl-note-wrap',
  }) as unknown as FlowNode;
  const laneNodes = useMemo((): FlowNode[] => {
    // Notes are drawn in the lanes view, where each lane keeps a column for them.
    if (view !== 'lanes') return shownNodes;
    const bg = lanes.lanes.map((l) => ({
      id: `${LANE_PREFIX}${l.key}`, type: 'lane', position: { x: l.x, y: 0 }, width: l.width, height: lanes.height,
      data: { name: teamName(l.key), empty: l.key === NO_TEAM }, draggable: false, selectable: false, deletable: false,
      connectable: false, focusable: false, zIndex: -1, className: 'sl-lane-wrap',
    })) as unknown as FlowNode[];
    const shapes = shownNodes.map((n) => {
      const p = lanes.nodes.get(n.id);
      if (!p) return n;
      const at = dragPos?.id === n.id ? dragPos : p;
      const problem = n.className?.includes('has-problem') ? ' has-problem' : '';
      return { ...n, type: 'shape', position: { x: at.x, y: at.y }, width: p.w, height: p.h, className: `sl-node${problem}`,
        data: shapeData(n.data.node, body.graph.edges, answers, fields) as unknown as FlowNode['data'] };
    });
    const extra = [...lanes.notes].map(([id, p]) => noteNode(id, p.x, p.y));
    return [...bg, ...shapes, ...extra];
  }, [view, shownNodes, lanes, dragPos, teams, answers, fields, noteKey]);
  const laneEdges = useMemo((): FlowEdge[] => {
    if (view !== 'lanes') return shownEdges;
    return shownEdges.map((e) => {
      const a = lanes.nodes.get(e.source);
      const b = lanes.nodes.get(e.target);
      if (!a || !b) return e;
      const s = sides(a, b, lanes.back.has(e.id));
      const yn = answers.get(e.id);
      const ret = e.data?.edge.return;
      const cls = [e.className, yn ? `sl-${yn}` : '', ret ? 'sl-return' : ''].filter(Boolean).join(' ');
      return { ...e, type: 'smoothstep', sourceHandle: s.source, targetHandle: s.target,
        pathOptions: { borderRadius: 8, offset: 24 }, className: cls, ...(yn ? { zIndex: 1 } : {}),
        // A return is already shown by the dashed line, so Yes/No stays short.
        label: yn ? (yn === 'yes' ? 'ใช่' : 'ไม่ใช่') : e.label } as FlowEdge;
    });
  }, [view, shownEdges, lanes, answers]);
  /** Dropping a human step in another lane gives it to that team. Other steps follow the step before them. */
  const dropInLane = (id: string, x: number) => {
    const p = lanes.nodes.get(id);
    setDragPos(null);
    if (!p) return;
    const target = laneAt(lanes.lanes, x + p.w / 2);
    if (!target || target.key === p.lane) return;
    const n = nodes.find((x) => x.id === id);
    if (!n) return;
    if (n.data.node.type !== 'task') {
      setMsg({ text: 'ขั้นตอนนี้อยู่ช่องเดียวกับขั้นตอนก่อนหน้าโดยอัตโนมัติ ย้ายช่องได้เฉพาะ "งานของคน"', error: true });
      return;
    }
    setNodes((ns) => ns.map((m) => {
      if (m.id !== id) return m;
      const node = { ...m.data.node } as WorkflowNode & { assignee?: string };
      if (target.key === NO_TEAM) delete node.assignee; else node.assignee = target.key;
      return { ...m, data: { node, label: nodeLabel(node) } };
    }));
    setDirty(true);
    setMsg({ text: `ย้าย "${(n.data.node as { label?: string }).label ?? id}" ไปช่อง ${teamName(target.key)} แล้ว (ยังไม่บันทึก)` });
  };
  const submit = () => run('ส่งขออนุมัติแล้ว', async () => {
    if (dirty) throw new Error('บันทึกก่อนส่ง');
    const title = window.prompt('ชื่อคำขอเปลี่ยนแปลง', `${v!.key} v${v!.version}`);
    if (!title) return;
    await api('POST', `/api/versions/${versionId}/submit`, { title });
    await load();
  });
  /** The diagram as a picture with the workflow's name on top: a PNG file, or a print page to save as PDF. */
  const exportPicture = (as: 'png' | 'pdf') => run(as === 'png' ? 'ส่งออกรูปภาพแล้ว' : 'เปิดหน้าพิมพ์แล้ว เลือก "บันทึกเป็น PDF" ได้', async () => {
    if (!flow || !canvasRef.current) throw new Error('แผนภาพยังไม่พร้อม');
    const viewport = canvasRef.current.querySelector<HTMLElement>('.react-flow__viewport');
    if (!viewport) throw new Error('แผนภาพยังไม่พร้อม');
    const title = `${v!.name ?? v!.key} · ฉบับที่ ${v!.version}${dirty ? ' (ยังไม่บันทึก)' : ''}`;
    const url = await diagramPicture(viewport, flow.getNodesBounds(flow.getNodes()), title);
    if (as === 'png') {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${v!.key}-v${v!.version}.png`;
      a.click();
    } else {
      printPicture(url, title);
    }
  });
  const exportFile = () => run('ส่งออกแล้ว', async () => {
    const file = await api('GET', `/api/versions/${versionId}/export`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    a.download = `${file.key}-v${file.version}.json`;
    a.click();
  });

  /**
   * Adds a step. From the palette it may land at a point (free view) or in a lane (that team, for a
   * human step), and be joined to the step that was selected.
   */
  const addNode = (type: WorkflowNode['type'], opts: { at?: { x: number; y: number }; team?: string; after?: string } = {}) => {
    const id = uniqueId(type, nodes.map((n) => n.id));
    const node = { id, type, ...(type === 'timer' ? { durationMs: 86_400_000 } : {}), ...(type === 'join' ? { policy: 'all' } : {}), ...(type === 'service' ? { handler: '' } : {}), ...(type === 'wait' ? { event: '', correlate: { var: 'input.ref' } } : {}) } as WorkflowNode;
    // New steps go on a free row below the existing diagram, left to right, so they never overlap.
    if (type === 'task' && opts.team) (node as { assignee?: string }).assignee = opts.team;
    setNodes((ns) => [...ns, { id, position: opts.at ?? nextFreeSpot(ns), data: { node, label: nodeLabel(node) }, className: `wf-node wf-${type}`, sourcePosition: Position.Right, targetPosition: Position.Left }]);
    const after = opts.after;
    if (after && nodes.some((n) => n.id === after && n.data.node.type !== 'end')) {
      setEdges((es) => [...es, { id: uniqueId('e', es.map((e) => e.id)), source: after, target: id, markerEnd: EDGE_MARKER, data: { edge: { id: '', from: after, to: id } } }]);
    }
    setSelected({ kind: 'node', id });
    setDirty(true);
  };
  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_TYPE) as WorkflowNode['type'];
    if (!type || !editable || !flow) return;
    e.preventDefault();
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const after = selected?.kind === 'node' ? selected.id : undefined;
    if (view === 'lanes') {
      const lane = laneAt(lanes.lanes, p.x);
      addNode(type, { team: lane && lane.key !== NO_TEAM ? lane.key : undefined, after });
    } else {
      addNode(type, { at: { x: Math.round(p.x - 80), y: Math.round(p.y - 25) }, after });
    }
  };
  /** Free view: tidy every step into columns that follow the flow. */
  const autoLayout = () => {
    const pos = layeredPositions(body.graph.nodes, body.graph.edges);
    setNodes((ns) => ns.map((n) => (pos[n.id] ? { ...n, position: pos[n.id]! } : n)));
    setDirty(true);
    requestAnimationFrame(() => requestAnimationFrame(() => { flow?.fitView({ duration: 300, padding: 0.06 }); }));
  };
  const onConnect = useCallback((c: Connection) => {
    setEdges((es) => addEdge({ ...c, id: uniqueId('e', es.map((e) => e.id)), markerEnd: EDGE_MARKER, data: { edge: { id: '', from: c.source, to: c.target } } }, es) as FlowEdge[]);
    setDirty(true);
  }, []);

  const selNode = selected?.kind === 'node' ? nodes.find((n) => n.id === selected.id) : undefined;
  const selEdge = selected?.kind === 'edge' ? edges.find((e) => e.id === selected.id) : undefined;
  const patchNode = (patch: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => {
      if (n.id !== selNode!.id) return n;
      const node = { ...n.data.node, ...patch } as WorkflowNode;
      for (const [k, val] of Object.entries(patch)) if (val === '' || val === undefined) delete (node as unknown as Record<string, unknown>)[k];
      return { ...n, data: { node, label: nodeLabel(node) } };
    }));
    setDirty(true);
  };
  const bindScreen = (key: string) => {
    setScreens((sc) => {
      const next = { ...sc };
      if (key) next[selNode!.id] = key; else delete next[selNode!.id];
      return next;
    });
    setDirty(true);
  };
  const renameNode = (to: string) => {
    const from = selNode!.id;
    if (to === from) return;
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(to)) { setMsg({ text: 'รหัสขั้นตอนต้องเป็น a-z, 0-9, _ และขึ้นต้นด้วยตัวอักษร', error: true }); return; }
    if (nodes.some((n) => n.id === to)) { setMsg({ text: `มีรหัส ${to} อยู่แล้ว`, error: true }); return; }
    setNodes((ns) => ns.map((n) => (n.id === from ? { ...n, id: to, data: { node: { ...n.data.node, id: to }, label: nodeLabel({ ...n.data.node, id: to }) } } : n)));
    setEdges((es) => es.map((e) => {
      if (e.source !== from && e.target !== from) return e;
      const source = e.source === from ? to : e.source;
      const target = e.target === from ? to : e.target;
      return { ...e, source, target, data: e.data ? { edge: { ...e.data.edge, from: source, to: target } } : e.data };
    }));
    setScreens((sc) => {
      if (!(from in sc)) return sc;
      const { [from]: key, ...rest } = sc;
      return { ...rest, [to]: key! };
    });
    setNotes((nt) => {
      if (!(from in nt)) return nt;
      const { [from]: text, ...rest } = nt;
      return { ...rest, [to]: text! };
    });
    setSelected({ kind: 'node', id: to });
    setMsg(null);
    setDirty(true);
  };
  const patchEdge = (patch: Record<string, unknown>) => {
    setEdges((es) => es.map((e) => {
      if (e.id !== selEdge!.id) return e;
      const edge: any = { ...(e.data?.edge ?? { id: e.id, from: e.source, to: e.target }), ...patch };
      for (const [k, val] of Object.entries(patch)) if (val === undefined || val === false) delete edge[k];
      return relabel({ ...e, data: { edge } });
    }));
    setDirty(true);
  };

  if (!v) return <p className="pad">{msg?.text ?? 'กำลังโหลด…'}</p>;
  if (v.kind !== 'workflow') {
    return <ScreenDesigner versionId={versionId} />;
  }
  return (
    <div className="builder">
      <div className="toolbar">
        <a href="#/builder">← รายการ</a>
        <strong>{v.key} v{v.version}</strong>
        <span className={`badge ${v.status}`}>{v.status}</span>
        {v.lock && v.lock.username !== me && <span className="badge warn">{v.lock.username} กำลังแก้ไข (อ่านอย่างเดียว)</span>}
        <span className="seg-toggle" role="group" aria-label="รูปแบบแผนภาพ">
          <button aria-pressed={view === 'lanes'} onClick={() => setView('lanes')}>ช่องทีม</button>
          <button aria-pressed={view === 'free'} onClick={() => setView('free')}>อิสระ</button>
        </span>
        {editable && <button onClick={undo} disabled={!history.current.canUndo && bodyJson === history.current.state} title="ย้อนกลับ (Ctrl+Z)">↶ ย้อนกลับ</button>}
        {editable && <button onClick={redo} disabled={!history.current.canRedo} title="ทำซ้ำ (Ctrl+Shift+Z)">↷ ทำซ้ำ</button>}
        {editable && view === 'free' && <button onClick={autoLayout}>จัดวางอัตโนมัติ</button>}
        <span className="spacer" />
        {editable && <button onClick={save} disabled={!dirty}>บันทึก{dirty ? ' *' : ''}</button>}
        <button onClick={validate}>ตรวจความถูกต้อง</button>
        <button aria-pressed={aiOpen} onClick={() => setAiOpen(!aiOpen)}>ผู้ช่วย AI</button>
        <button aria-pressed={simOpen} onClick={() => setSimOpen(!simOpen)}>ทดสอบจำลอง</button>
        {editable && <button className="primary" onClick={submit}>ส่งขออนุมัติ</button>}
        <button onClick={() => exportPicture('png')} title="ดาวน์โหลดแผนภาพเป็นไฟล์รูปภาพ">ส่งออกรูปภาพ</button>
        <button onClick={() => exportPicture('pdf')} title="เปิดหน้าพิมพ์ แล้วเลือกบันทึกเป็น PDF">พิมพ์ / PDF</button>
        <button onClick={exportFile} title="ไฟล์ Workflow สำหรับนำเข้าระบบอื่น">ส่งออกไฟล์</button>
      </div>
      {msg && <p className={msg.error ? 'error bar' : 'ok bar'}>{msg.text}</p>}
      <div className="canvas-area">
        {editable && <ShapePalette onAdd={(t) => addNode(t)} />}
        <div className="canvas-col">
        <div className="canvas" ref={canvasRef} onDragOver={(e) => { if (editable && e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={onDrop}>
          <ReactFlow
            key={`${generation}-${view}`}
            className={view === 'lanes' ? 'swimlanes' : undefined}
            nodes={laneNodes}
            edges={laneEdges}
            nodeTypes={SWIMLANE_NODE_TYPES}
            connectionMode={view === 'lanes' ? ConnectionMode.Loose : ConnectionMode.Strict}
            onInit={setFlow}
            onNodesChange={(c) => {
              // In lanes the layout is worked out, so moves are not kept; lanes themselves never change.
              const list = view === 'lanes' ? c.toArray().filter((x) => x.type !== 'position' && !('id' in x && isDecor(String(x.id)))) : c.toArray().filter((x) => !('id' in x && isDecor(String(x.id))));
              setNodes((ns) => new NodeChangeset(list as never).applyTo(ns) as FlowNode[]);
              if (editable && changesContent(list)) setDirty(true);
            }}
            onNodeDrag={view === 'lanes' ? (_, n) => setDragPos({ id: n.id, x: n.position.x, y: n.position.y }) : undefined}
            onNodeDragStop={view === 'lanes' ? (_, n) => dropInLane(n.id, n.position.x) : undefined}
            onEdgesChange={(c) => { setEdges((es) => c.applyTo(es) as FlowEdge[]); if (editable && changesContent(c.toArray())) setDirty(true); }}
            onConnect={editable ? onConnect : undefined}
            onNodeClick={(_, n) => {
              if (n.id.startsWith(NOTE_PREFIX)) setSelected({ kind: 'node', id: n.id.slice(NOTE_PREFIX.length) });
              else if (!isDecor(n.id)) setSelected({ kind: 'node', id: n.id });
            }}
            onEdgeClick={(_, e) => setSelected({ kind: 'edge', id: e.id })}
            onPaneClick={() => setSelected(null)}
            nodesDraggable={editable}
            nodesConnectable={editable}
            elementsSelectable
            deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
            fitView
            fitViewOptions={{ padding: 0.06 }}
            minZoom={0.2}
          >
            <Background />
            <Controls />
            <MiniMap pannable zoomable nodeClassName={(n) => (n.type === 'lane' ? 'mm-lane' : n.type === 'note' ? 'mm-note' : '')} />
          </ReactFlow>
        </div>
        <ProblemList problems={problems} onFocus={focusProblem} />
        </div>
        <aside className="inspector">
          {selNode && (
            <NodeInspector key={selNode.id} node={selNode.data.node} disabled={!editable} onChange={patchNode} onRename={renameNode}
              note={notes[selNode.id] ?? ''} onNote={(t) => { setNotes((nt) => ({ ...nt, [selNode.id]: t })); setDirty(true); }}
              screen={screens[selNode.id] ?? ''} screenOptions={screenOptions} teams={teams} onBindScreen={bindScreen} sources={sources} dictionary={dictionary} />
          )}
          {selEdge && <EdgeInspector key={selEdge.id} edge={selEdge.data?.edge ?? { id: selEdge.id, from: selEdge.source, to: selEdge.target }} disabled={!editable} onChange={patchEdge} fields={sources as FieldInfo[]} />}
          {!selected && <p className="muted">เลือก Node หรือเส้นเพื่อแก้คุณสมบัติ · ลากจากจุดเชื่อมเพื่อสร้างเส้น · กด Delete เพื่อลบ</p>}
          {!selected && view === 'lanes' && <p className="muted">แบบช่องทีม: แต่ละช่องคือทีมที่รับผิดชอบ ระบบจัดวางให้อัตโนมัติ · ลาก "งานของคน" ไปช่องอื่นเพื่อเปลี่ยนทีม · เปลี่ยนทีมที่ยังไม่มีช่องได้จากช่อง "ทีม" เมื่อเลือกขั้นตอน</p>}
          {!selected && <ProjectionPicker projection={projection} sources={sources} disabled={!editable} onChange={(p) => { setProjection(p); setDirty(true); }} />}
        </aside>
      </div>
      {aiOpen && <AiPanel versionId={versionId} kind="workflow" editable={editable} dirty={dirty} onApplied={() => { load().catch((e) => setMsg({ text: e.message, error: true })); }} />}
      {simOpen && <SimulationPanel versionId={versionId} workflow={v.key} canEdit dirty={dirty} />}
    </div>
  );
}

const fmtDuration = (ms: number) => {
  const h = Math.round(ms / 3_600_000);
  if (h >= 24 && h % 24 === 0) return `${h / 24} วัน`;
  if (h >= 1) return `${h} ชั่วโมง`;
  return `${Math.max(1, Math.round(ms / 60_000))} นาที`;
};

/** What a step shows in the swimlane view: its shape, a short title, and a hint for automatic steps. */
function shapeData(n: WorkflowNode, edges: WorkflowEdge[], answers: Map<string, 'yes' | 'no'>, fields: Map<string, FieldInfo>): ShapeData {
  const own = (n as { label?: string }).label;
  const base = { shape: shapeOf(n.type), kind: n.type };
  switch (n.type) {
    case 'start': return { ...base, title: own ?? 'เริ่ม' };
    case 'end': return { ...base, title: own ?? 'จบ', ...(n.outcome ? { sub: n.outcome } : {}) };
    case 'service': return { ...base, title: own ?? n.id, sub: 'งานอัตโนมัติ' };
    case 'timer': return { ...base, title: own ?? n.id, sub: `รอเวลา ${fmtDuration(n.durationMs)}` };
    case 'wait': return { ...base, title: own ?? n.id, sub: 'รอเหตุการณ์' };
    case 'parallel': return { ...base, title: own ?? 'แยกทำพร้อมกัน' };
    case 'join': return { ...base, title: own ?? 'รอรวม' };
    case 'exclusive': {
      // The question is the condition of the "ใช่" way, so Yes/No on the arrows reads naturally.
      const yes = edges.find((e) => e.from === n.id && answers.get(e.id) === 'yes');
      const q = yes?.condition !== undefined ? conditionText(yes.condition, fields) : null;
      return { ...base, title: own ?? (q ? `${q} ?` : 'ตัดสินใจ') };
    }
    default: return { ...base, title: own ?? n.id };
  }
}

/** Measuring and selecting do not change the workflow; only these change what is saved. */
function changesContent(changes: Array<{ type: string }>): boolean {
  return changes.some((x) => x.type !== 'dimensions' && x.type !== 'select');
}

function nextFreeSpot(ns: FlowNode[]): { x: number; y: number } {
  const bottom = ns.length ? Math.max(...ns.map((n) => n.position.y)) : 0;
  const row = ns.filter((n) => n.position.y === bottom);
  return row.length && bottom > 0 && row.length < 5
    ? { x: Math.max(...row.map((n) => n.position.x)) + 260, y: bottom }
    : { x: 80, y: bottom + 160 };
}

/** The checks' findings under the canvas; a click selects the step or path and brings it into view. */
function ProblemList({ problems, onFocus }: { problems: Problem[] | null; onFocus: (p: Problem) => void }) {
  const [open, setOpen] = useState(true);
  if (!problems) return null;
  if (!problems.length) return <div className="problem-bar ok" role="status">✓ ไม่พบปัญหา พร้อมส่งขออนุมัติ</div>;
  return (
    <div className="problem-bar bad" role="status">
      <button className="link-plain" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} พบ {problems.length} ปัญหา{open ? '' : ' (กดเพื่อดู)'}
      </button>
      {open && (
        <ul>
          {problems.map((p, i) => (
            <li key={`${i}:${p.original}`}>
              {p.nodeId || p.edgeId
                ? <button className="link-plain" title={p.original} onClick={() => onFocus(p)}>{p.text}</button>
                : <span title={p.original}>{p.text}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function NodeInspector({ node, disabled, onChange, onRename, note, onNote, screen, screenOptions, teams, onBindScreen, sources, dictionary }: {
  node: WorkflowNode; disabled: boolean; onChange: (p: Record<string, unknown>) => void; onRename: (id: string) => void;
  note: string; onNote: (text: string) => void;
  screen: string; screenOptions: ScreenOption[] | null; teams: Team[] | null; onBindScreen: (key: string) => void; sources: Source[]; dictionary: DictEntry[];
}) {
  const n = node as Record<string, any>;
  const [idDraft, setIdDraft] = useState(node.id);
  const num = (k: string, label: string, unit = 1) => (
    <Field label={label}>
      <input type="number" disabled={disabled} value={n[k] !== undefined ? n[k] / unit : ''} onChange={(e) => onChange({ [k]: e.target.value === '' ? undefined : Math.round(Number(e.target.value) * unit) })} />
    </Field>
  );
  const text = (k: string, label: string) => (
    <Field label={label}><input disabled={disabled} value={n[k] ?? ''} onChange={(e) => onChange({ [k]: e.target.value })} /></Field>
  );
  return (
    <div>
      <h4>{nodeLabel(node)}</h4>
      <p className="muted">ชนิด: {node.type}</p>
      <Field label="รหัสขั้นตอน (id)">
        <input disabled={disabled} value={idDraft} onChange={(e) => setIdDraft(e.target.value)} onBlur={() => onRename(idDraft.trim())}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </Field>
      <Field label="หมายเหตุในแผนภาพ">
        <textarea rows={2} disabled={disabled} value={note} placeholder="เช่น เอกสารที่ต้องแนบ หรือระยะเวลา" onChange={(e) => onNote(e.target.value)} />
      </Field>
      <p className="muted small">หมายเหตุแสดงข้างขั้นตอนในแบบ "ช่องทีม" และในรูปที่ส่งออก ไม่มีผลกับการทำงานของ Workflow</p>
      {node.type === 'task' && (
        <>
          {text('label', 'ชื่อขั้นตอน')}
          <Field label="ทีมที่รับผิดชอบ">
            <TeamSelect label="ทีมที่รับผิดชอบ" empty="— เลือกทีม —" teams={teams} disabled={disabled} value={n.assignee ?? ''} onChange={(v) => onChange({ assignee: v || undefined })} />
          </Field>
          <NoTeamsHint teams={teams} />
          <Field label="หน้าจอของขั้นตอน">
            <select aria-label="หน้าจอของขั้นตอน" disabled={disabled || screenOptions === null} value={screen} onChange={(e) => onBindScreen(e.target.value)}>
              <option value="">{screenOptions === null ? 'กำลังโหลดหน้าจอ…' : screenOptions.length ? '— ไม่มี —' : '— ยังไม่มีหน้าจอ —'}</option>
              {screen && !screenOptions?.some((o) => o.key === screen) && <option value={screen}>{screen} (ไม่พบ)</option>}
              {screenOptions?.map((o) => (
                <option key={o.key} value={o.key} disabled={!o.published && o.key !== screen}>
                  {o.name} ({o.key}){o.published ? '' : ' · ยังไม่อนุมัติ'}
                </option>
              ))}
            </select>
          </Field>
          {screenOptions && !screenOptions.length && <p className="muted small">สร้างหน้าจอได้ที่หน้ารายการ “ออกแบบ Workflow” แล้วส่งอนุมัติ จึงจะเลือกที่นี่ได้</p>}
          {screenOptions?.some((o) => !o.published) && <p className="muted small">หน้าจอที่ยังไม่อนุมัติจะเลือกได้หลังได้รับอนุมัติแล้ว</p>}
          {num('slaMs', 'SLA (ชั่วโมง)', 3_600_000)}
          <Field label="นับ SLA แบบ">
            <select disabled={disabled} value={n.slaCalendar ?? 'elapsed'} onChange={(e) => onChange({ slaCalendar: e.target.value === 'elapsed' ? undefined : e.target.value })}>
              <option value="elapsed">นับเวลาต่อเนื่อง</option>
              <option value="business">นับเฉพาะเวลาทำการ (จ.–ศ. 08:30–16:30 ไม่รวมวันหยุด)</option>
            </select>
          </Field>
          {num('maxVisits', 'ทำซ้ำได้สูงสุด (ครั้ง, ค่าเริ่มต้น 20)')}
          <Field label="เกิน SLA แล้วส่งต่อให้ทีม">
            <TeamSelect label="เกิน SLA แล้วส่งต่อให้ทีม" empty="ไม่ส่งต่อ" teams={teams} disabled={disabled} value={n.escalateTo ?? ''} onChange={(v) => onChange({ escalateTo: v || undefined })} />
          </Field>
        </>
      )}
      {node.type === 'service' && <>{text('handler', 'Handler')}{num('maxAttempts', 'จำนวนครั้งที่ลองสูงสุด')}{num('timeoutMs', 'Timeout (วินาที)', 1000)}</>}
      {node.type === 'service' && (
        <MappingRules title="ข้อมูลที่ส่งให้ Handler (Input)" input rules={n.input ?? []} sources={sources} dictionary={dictionary} disabled={disabled}
          onChange={(r) => onChange({ input: r })} />
      )}
      {(node.type === 'task' || node.type === 'service' || node.type === 'wait') && (
        <MappingRules title="Data Mapping หลังจบขั้นตอน" rules={n.mapping ?? []} sources={sources} dictionary={dictionary} disabled={disabled}
          onChange={(r) => onChange({ mapping: r })} />
      )}
      {node.type === 'timer' && num('durationMs', 'รอ (ชั่วโมง)', 3_600_000)}
      {node.type === 'wait' && (
        <>
          {text('event', 'เหตุการณ์ (connector.event)')}
          <JsonField label="Key ที่ใช้จับคู่เหตุการณ์ (JSON Logic) เช่น {&quot;var&quot;:&quot;a_request.ref&quot;}" value={n.correlate} disabled={disabled} onChange={(v) => onChange({ correlate: v })} />
        </>
      )}
      {node.type === 'join' && (
        <>
          <Field label="นโยบาย">
            <select disabled={disabled} value={n.policy} onChange={(e) => onChange({ policy: e.target.value })}>
              <option value="all">รอครบทุกสาย</option>
              <option value="n_of_m">รอ N จาก M สาย</option>
            </select>
          </Field>
          {n.policy === 'n_of_m' && num('n', 'N')}
        </>
      )}
      {node.type === 'end' && text('outcome', 'ผลลัพธ์')}
    </div>
  );
}

function JsonField({ label, value, disabled, onChange }: { label: string; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const [draft, setDraft] = useState(value === undefined ? '' : JSON.stringify(value));
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <Field label={label}>
        <textarea rows={2} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { try { onChange(draft.trim() ? JSON.parse(draft) : undefined); setErr(null); } catch { setErr('JSON ไม่ถูกต้อง'); } }} />
      </Field>
      {err && <p className="error">{err}</p>}
    </>
  );
}

function EdgeInspector({ edge, disabled, onChange, fields }: { edge: any; disabled: boolean; onChange: (p: Record<string, unknown>) => void; fields: FieldInfo[] }) {
  return (
    <div>
      <h4>เส้นทาง {edge.from} → {edge.to}</h4>
      <Field label="เป็นทางค่าเริ่มต้นของทางเลือก (ใช้เมื่อไม่มีเงื่อนไขอื่นเป็นจริง)">
        <input type="checkbox" disabled={disabled} checked={!!edge.default} onChange={(e) => onChange({ default: e.target.checked })} />
      </Field>
      {(!edge.default || edge.condition !== undefined) && (
        <ConditionEditor value={edge.condition} fields={fields} disabled={disabled} onChange={(c) => onChange({ condition: c })} />
      )}
      <Field label="เป็นทางส่งกลับแก้ไข (Return)">
        <input type="checkbox" disabled={disabled} checked={!!edge.return} onChange={(e) => onChange({ return: e.target.checked, ...(e.target.checked ? {} : { onReturn: undefined }) })} />
      </Field>
      {edge.return && (
        <Field label="ถ้าส่งกลับจากในงานคู่ขนาน งานสาขาอื่น">
          <select disabled={disabled} value={edge.onReturn ?? 'cancel_siblings'} onChange={(e) => onChange({ onReturn: e.target.value === 'cancel_siblings' ? undefined : e.target.value })}>
            <option value="cancel_siblings">ยกเลิก แล้วเริ่มคู่ขนานใหม่ทั้งหมด</option>
            <option value="keep_siblings">เก็บผลไว้ ทำใหม่เฉพาะสาขาที่ส่งกลับ</option>
          </select>
        </Field>
      )}
    </div>
  );
}
