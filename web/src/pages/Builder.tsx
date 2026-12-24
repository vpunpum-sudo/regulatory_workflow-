import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Skeleton } from '../skeleton';
import { Flash } from '../flash';
import { confirmDialog } from '../confirm';
import { Background, ConnectionMode, Controls, MiniMap, NodeChangeset, Panel, Position, ReactFlow, addEdge, type Connection, type ReactFlowInstance } from '@xyflow/react';
import { useT } from '../locale';
import { api, ApiError } from '../api';
import { EDGE_MARKER, PALETTE, edgeLabel, fromFlow, kindOf, newStep, nodeLabel, relabel, toFlow, uniqueId, type FlowEdge, type FlowNode, type StepKind, type WorkflowBody } from '../graph';
import type { WorkflowEdge, WorkflowNode } from '../../../src/runtime/types';
import { MappingRules, ProjectionPicker, type DictEntry, type Source } from './MappingEditor';
import { ScreenDesigner } from './ScreenDesigner';
import { SimulationPanel } from './SimulationPanel';
import { AiPanel } from './AiPanel';
import { describeProblems, type Problem } from '../problems';
import { ConditionEditor } from './ConditionEditor';
import { conditionText, type FieldInfo } from '../conditions';
import { NOTE, NO_TEAM, SIZE, laneAt, layeredPositions, layoutSwimlanes, shapeOf, sides, spreadPaths, yesNo } from '../swimlane';
import { UndoHistory } from '../history';
import { diagramPicture, printPicture } from '../diagram-export';
import { align, distribute, type AlignMode, type Axis } from '../align';
import { searchSteps } from '../search';
import { copySelection, loadClip, pasteClip, saveClip, type Clip } from '../clipboard';
import { DRAG_TYPE, ShapePalette } from './ShapePalette';
import { SWIMLANE_EDGE_TYPES, SWIMLANE_NODE_TYPES, type ShapeData } from './SwimlaneNodes';
import { GROUP_COLORS, frameAround, groupSteps, renameMember, type GroupColor, type Groups, type Rect } from '../groups';

type View = 'lanes' | 'free';
const VIEW_KEY = 'builder.view';
const SNAP_KEY = 'builder.snap';
/** Size of one grid square in the independent layout (also the background dots). */
const GRID = 20;
const LANE_PREFIX = '__lane:';
const NOTE_PREFIX = '__note:';
const GROUP_PREFIX = '__group:';
/** Lanes and notes are drawn on the diagram but are not steps (step ids start with a-z). */
const isDecor = (id: string) => id.startsWith('__');

interface ArtifactRow { kind: string; key: string; name: string; owner_team?: string | null; archived?: boolean; ever_published?: boolean; taskNodes?: string[]; published_version: number | null; latest: { id: string; version: number; status: string } }
interface Team { key: string; name: string; orgUnit: string }
interface ScreenOption { key: string; name: string; published: boolean }
interface WorkflowOption { key: string; name: string; version: number | null }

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
  const tr = useT();
  const known = teams?.some((t) => t.key === value);
  return (
    <select aria-label={label} disabled={disabled || teams === null} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{teams === null ? tr('กำลังโหลดทีม…', 'Loading teams…') : teams.length ? empty : tr('— ยังไม่มีทีม —', '— No teams yet —')}</option>
      {value && !known && <option value={value}>{value} {tr('(ไม่พบหรือปิดใช้งาน)', '(not found or inactive)')}</option>}
      {teams?.map((t) => <option key={t.key} value={t.key}>{t.name} ({t.key})</option>)}
    </select>
  );
}

function NoTeamsHint({ teams }: { teams: Team[] | null }) {
  const tr = useT();
  if (!teams || teams.length) return null;
  return <p className="warn-text small">{tr('ยังไม่มีทีมในระบบ ผู้ดูแลระบบสร้างทีมได้ที่เมนู', 'No teams in the system yet. An admin can create teams in the menu')} <a href="#/access">{tr('สิทธิ์ผู้ใช้', 'User access')}</a> {tr('ส่วน “ทีม”', 'section “Teams”')}</p>;
}

interface Version { id: string; kind: string; key: string; name?: string; version: number; status: string; body: any; rowVersion: number; lock: { username: string } | null }

export function Builder({ versionId }: { versionId?: string }) {
  return versionId ? <Editor versionId={versionId} /> : <ArtifactList />;
}

interface HistoryRow {
  id: string; version: number; status: string; created_by: string; published_at: string | null; published_by: string | null;
  based_on: number | null; title: string | null; source: string | null; release_no: number | null; active_instances: number;
}

const STATUS: Record<string, [string, string]> = { draft: ['ฉบับร่าง', 'Draft'], in_review: ['รออนุมัติ', 'In review'], published: ['ใช้งานอยู่', 'Live'], archived: ['เลิกใช้แล้ว', 'Archived'], rejected: ['ไม่อนุมัติ', 'Rejected'] };

/** Version history of one artifact, with rollback to an earlier published version (AT-23). */
function History({ row, onError }: { row: ArtifactRow; onError: (m: string) => void }) {
  const tr = useT();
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
    <table className="history" aria-label={tr(`ประวัติ ${row.key}`, `History ${row.key}`)}>
      <thead><tr><th>{tr('ฉบับ', 'Version')}</th><th>{tr('สถานะ', 'Status')}</th><th>{tr('คำขอเปลี่ยนแปลง', 'Change request')}</th><th>{tr('สร้างโดย', 'Created by')}</th><th>Release</th><th>{tr('งานที่ยังทำอยู่', 'Work in progress')}</th><th /></tr></thead>
      <tbody>
        {rows.map((h) => (
          <tr key={h.id}>
            <td>v{h.version}{h.based_on && h.based_on !== h.version - 1 ? <span className="muted"> {tr('(จาก', '(from')} v{h.based_on})</span> : null}</td>
            <td>{STATUS[h.status] ? tr(...STATUS[h.status]!) : h.status}</td>
            <td>{h.title ?? '—'}{h.source === 'ai' ? ' · AI' : ''}</td>
            <td>{h.created_by}</td>
            <td>{h.release_no ? `#${h.release_no}` : '—'}</td>
            <td>{h.release_no ? h.active_instances : '—'}</td>
            <td>{h.status === 'archived' && <button disabled={open} title={open ? 'มีฉบับร่างหรือคำขอที่รออยู่' : undefined} onClick={() => rollback(h)}>{tr('ย้อนกลับเป็นฉบับนี้', 'Roll back to this version')}</button>}</td>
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
  const tr = useT();
  const [tpl, setTpl] = useState<{ version: number; teams: string[]; screens: string[] } | null>(null);
  const [teams, setTeams] = useState<{ key: string; name: string; orgUnit: string }[]>([]);
  const [myUnits, setMyUnits] = useState<string[]>([]);
  const [form, setForm] = useState({ key: '', name: '', screenPrefix: '' });
  const [map, setMap] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    api<{ version: number; teams: string[]; screens: string[] }>('GET', `/api/artifacts/workflow/${from}/template`).then(setTpl).catch((e) => onError(e.message));
    api<{ key: string; name: string; orgUnit: string }[]>('GET', '/api/teams').then(setTeams).catch(() => setTeams([]));
    api<{ orgUnits?: string[] }>('GET', '/api/me').then((m) => setMyUnits(m.orgUnits ?? [])).catch(() => setMyUnits([]));
  }, [from]);
  const choices = teams.filter((t) => myUnits.includes(t.orgUnit));
  const copy = async () => {
    try {
      const r = await api<{ workflow: { versionId: string }; screens: { key: string }[] }>('POST', '/api/artifacts/copy', {
        from, ...form, key: form.key.trim() || undefined, screenPrefix: form.screenPrefix || undefined, teamMap: map,
      });
      setDone(tr(`คัดลอกแล้ว: Workflow และหน้าจอ ${r.screens.length} หน้า เป็นฉบับร่าง ส่งหน้าจอเข้ารีวิวก่อน แล้วจึงส่ง Workflow`, `Copied: the workflow and ${r.screens.length} screen(s) as drafts. Submit the screens for review first, then the workflow.`));
      window.location.hash = `#/builder/${r.workflow.versionId}`;
    } catch (e) { onError((e as Error).message); }
  };
  if (!tpl) return <p className="muted">{tr('กำลังโหลด…', 'Loading…')}</p>;
  return (
    <div className="copy-template" aria-label={tr(`ใช้ ${from} เป็นต้นแบบ`, `Use ${from} as a template`)}>
      <p className="small muted">{tr('ต้นแบบ:', 'Template:')} <code>{from}</code> v{tpl.version} พร้อมหน้าจอ {tpl.screens.length} หน้า ต้นฉบับไม่ถูกแก้</p>
      <div className="row">
        <input aria-label={tr('ชื่อใหม่', 'New name')} placeholder={tr('ชื่อ', 'Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <KeyOverride label={tr('key ใหม่', 'New key')} example="north_engineering" value={form.key} onChange={(v) => setForm({ ...form, key: v })} />
        <input aria-label={tr('คำนำหน้า key หน้าจอ', 'Screen key prefix')} placeholder={tr('คำนำหน้า key หน้าจอ (ไม่บังคับ)', 'Screen key prefix (optional)')} value={form.screenPrefix} onChange={(e) => setForm({ ...form, screenPrefix: e.target.value })} />
      </div>
      <table className="team-map">
        <thead><tr><th>{tr('ทีมในต้นแบบ', 'Teams in the template')}</th><th>{tr('ทีมของหน่วยงานนี้', 'Teams of this org unit')}</th></tr></thead>
        <tbody>
          {tpl.teams.map((t) => (
            <tr key={t}>
              <td><code>{t}</code></td>
              <td>
                <select aria-label={tr(`ทีมแทน ${t}`, `Replacement for team ${t}`)} value={map[t] ?? ''} onChange={(e) => setMap({ ...map, [t]: e.target.value })}>
                  <option value="">{tr('เลือกทีม…', 'Select a team…')}</option>
                  {choices.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="primary" disabled={!form.name.trim() || tpl.teams.some((t) => !map[t])} onClick={copy}>{tr('คัดลอกเป็นฉบับร่าง', 'Copy as a draft')}</button>
      {done && <p className="ok">{done}</p>}
    </div>
  );
}

/**
 * The key is made from the name when left empty (Thai names get a short generated key), so it sits
 * under "advanced" and is only typed to choose it. An existing key never changes.
 */
function KeyOverride({ label, example, value, onChange }: { label: string; example: string; value: string; onChange: (v: string) => void }) {
  const tr = useT();
  return (
    <details className="advanced" open={!!value}>
      <summary>{tr('ขั้นสูง: กำหนด key เอง', 'Advanced: set the key')}</summary>
      <input aria-label={label} placeholder={tr(`เว้นว่างให้ระบบสร้าง หรือพิมพ์ เช่น ${example}`, `Leave empty to generate, or type e.g. ${example}`)} value={value} onChange={(e) => onChange(e.target.value)} />
    </details>
  );
}

function ArtifactList() {
  const tr = useT();
  const [rows, setRows] = useState<ArtifactRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const teams = useTeams();
  const [form, setForm] = useState({ key: '', name: '' });
  const [screenForm, setScreenForm] = useState({ key: '', name: '', nodeId: '', team: '' });
  const [shown, setShown] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const load = () => api<ArtifactRow[]>('GET', '/api/artifacts?archived=include').then(setRows).catch((e) => setMsg(e.message));
  useEffect(() => void load(), []);
  const visible = rows.filter((r) => showArchived || !r.archived);
  const archivedCount = rows.filter((r) => r.archived).length;
  const kindName = (r: ArtifactRow) => (r.kind === 'workflow' ? 'Workflow' : tr('หน้าจอ', 'screen'));
  // Archive and delete are for the platform admin and process owners; the server enforces it.
  const act = async (done: string, fn: () => Promise<unknown>) => {
    try { await fn(); setMsg(null); setNote(done); await load(); } catch (e) { setNote(null); setMsg((e as Error).message); }
  };
  const archive = async (r: ArtifactRow, archived: boolean) => {
    const q = archived
      ? tr(`เก็บ ${kindName(r)} “${r.name}” (${r.key}) ถาวร? จะไม่แสดงตอนเริ่มงานใหม่และแก้ไขไม่ได้ แต่งานที่กำลังทำอยู่ยังทำต่อได้ตามฉบับที่ใช้งาน และกู้คืนได้ภายหลัง`,
            `Archive ${kindName(r)} “${r.name}” (${r.key})? It will not be offered for new work and cannot be edited. Work in progress continues on its live version, and you can restore it later.`)
      : null;
    if (q && !(await confirmDialog(q))) return;
    void act(archived ? tr(`เก็บ ${r.key} แล้ว`, `Archived ${r.key}`) : tr(`กู้คืน ${r.key} แล้ว`, `Restored ${r.key}`),
      () => api('PATCH', `/api/artifacts/${r.kind}/${r.key}`, { archived }));
  };
  const remove = async (r: ArtifactRow) => {
    if (!(await confirmDialog(tr(`ลบ ${kindName(r)} “${r.name}” (${r.key}) ทั้งฉบับร่าง? ลบแล้วกู้คืนไม่ได้`, `Delete ${kindName(r)} “${r.name}” (${r.key}) and its drafts? This cannot be undone.`)))) return;
    void act(tr(`ลบ ${r.key} แล้ว`, `Deleted ${r.key}`), () => api('DELETE', `/api/artifacts/${r.kind}/${r.key}`));
  };
  const workflowNodes = useMemo(() => [...new Set(rows.filter((r) => r.kind === 'workflow').flatMap((r) => r.taskNodes ?? []))].sort(), [rows]);

  const create = async () => {
    try {
      const body: WorkflowBody = {
        graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ id: 'e_1', from: 'start', to: 'end' }] },
        layout: { start: { x: 80, y: 120 }, end: { x: 480, y: 120 } },
      };
      const v = await api('POST', '/api/artifacts', { kind: 'workflow', name: form.name, key: form.key.trim() || undefined, body });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };
  const createScreen = async () => {
    try {
      const { key, name, nodeId, team } = screenForm;
      const body = { nodeId, dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: team ? [team] : ['*'] }] };
      const v = await api('POST', '/api/artifacts', { kind: 'screen', key: key.trim() || undefined, name, body });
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
      const v = await api('POST', '/api/artifacts/import', { file: JSON.parse(await f.text()) });
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };

  return (
    <section className="pad">
      <h2>{tr('Workflow และหน้าจอ', 'Workflows and screens')}</h2>
      {msg && <p className="error">{msg}</p>}
      {note && <p className="ok">{note}</p>}
      {archivedCount > 0 && <label className="small"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> {tr(`แสดงที่เก็บถาวร (${archivedCount})`, `Show archived (${archivedCount})`)}</label>}
      <table>
        <thead><tr><th>{tr('ชนิด', 'Type')}</th><th>Key</th><th>{tr('ชื่อ', 'Name')}</th><th>{tr('ฉบับใช้งาน', 'Live version')}</th><th>{tr('ฉบับล่าสุด', 'Latest version')}</th><th /></tr></thead>
        <tbody>
          {visible.map((r) => {
            const id = `${r.kind}:${r.key}`;
            return [
              <tr key={id} className={r.archived ? 'archived' : undefined}>
                <td>{r.kind === 'workflow' ? 'Workflow' : tr('หน้าจอ', 'Screen')}{r.archived && <span className="chip"> {tr('เก็บถาวร', 'Archived')}</span>}</td><td><code>{r.key}</code></td><td>{r.name}</td>
                <td>{r.published_version ? `v${r.published_version}` : '—'}</td>
                <td><a href={`#/builder/${r.latest.id}`}>v{r.latest.version} · {r.latest.status}</a></td>
                <td className="row">
                  {!r.archived && r.latest.status !== 'in_review' && <button onClick={() => draft(r)}>{r.latest.status === 'draft' ? tr('แก้ไขต่อ', 'Continue editing') : tr('สร้างฉบับร่างใหม่', 'Create a new draft')}</button>}
                  <button aria-expanded={shown === id} onClick={() => setShown(shown === id ? null : id)}>{tr('ประวัติ', 'History')}</button>
                  {r.archived
                    ? <button onClick={() => archive(r, false)}>{tr('กู้คืน', 'Restore')}</button>
                    : <button onClick={() => archive(r, true)}>{tr('เก็บถาวร', 'Archive')}</button>}
                  {r.ever_published
                    ? <button disabled title={tr('เคยอนุมัติใช้งานแล้ว ลบไม่ได้ ใช้ “เก็บถาวร” แทน', 'Already published, so it cannot be deleted. Use Archive instead.')}>{tr('ลบ', 'Delete')}</button>
                    : <button onClick={() => remove(r)}>{tr('ลบ', 'Delete')}</button>}
                  {!r.archived && r.kind === 'workflow' && r.published_version && <button aria-expanded={copying === r.key} onClick={() => setCopying(copying === r.key ? null : r.key)}>{tr('ใช้เป็นต้นแบบ', 'Use as template')}</button>}
                </td>
              </tr>,
              shown === id && <tr key={`${id}:h`}><td colSpan={6}><History row={r} onError={setMsg} /></td></tr>,
              copying === r.key && <tr key={`${id}:c`}><td colSpan={6}><CopyTemplate from={r.key} onError={setMsg} /></td></tr>,
            ];
          })}
        </tbody>
      </table>
      {visible.length === 0 && <p className="muted">{tr('ยังไม่มี Workflow หรือหน้าจอ เริ่มสร้างได้จากด้านล่าง', 'No workflows or screens yet. Start creating below.')}</p>}
      <h3>{tr('สร้าง Workflow ใหม่', 'Create a new workflow')}</h3>
      <div className="row">
        <input aria-label={tr('ชื่อ Workflow', 'Workflow name')} placeholder={tr('ชื่อ', 'Name')} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        <KeyOverride label={tr('key ของ Workflow', 'Workflow key')} example="site_survey" value={form.key} onChange={(v) => setForm((f) => ({ ...f, key: v }))} />
        <button className="primary" disabled={!form.name.trim()} onClick={create}>{tr('สร้าง', 'Create')}</button>
        <label className="file">{tr('นำเข้าไฟล์', 'Import file')} <input type="file" accept="application/json" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} /></label>
      </div>
      <h3>{tr('สร้างหน้าจอใหม่', 'Create a new screen')}</h3>
      <div className="row">
        <input aria-label={tr('ชื่อหน้าจอ', 'Screen name')} placeholder={tr('ชื่อหน้าจอ', 'Screen name')} value={screenForm.name} onChange={(e) => setScreenForm((f) => ({ ...f, name: e.target.value }))} />
        <input aria-label={tr('รหัสขั้นตอน', 'Step key')} list="task-node-ids" placeholder={tr('รหัสขั้นตอน (node id)', 'Step key (node id)')} value={screenForm.nodeId} onChange={(e) => setScreenForm((f) => ({ ...f, nodeId: e.target.value }))} />
        <datalist id="task-node-ids">{workflowNodes.map((n) => <option key={n} value={n} />)}</datalist>
        <TeamSelect label={tr('ทีมที่ทำขั้นตอนนี้', 'Team doing this step')} empty={tr('— ทุกทีม (ตามทีมของขั้นตอน) —', '— All teams (the step\'s team) —')} teams={teams} value={screenForm.team} onChange={(v) => setScreenForm((f) => ({ ...f, team: v }))} />
        <KeyOverride label={tr('key ของหน้าจอ', 'Screen key')} example="scr_survey" value={screenForm.key} onChange={(v) => setScreenForm((f) => ({ ...f, key: v }))} />
        <button className="primary" disabled={!screenForm.name.trim() || !screenForm.nodeId} onClick={createScreen}>{tr('สร้างหน้าจอ', 'Create screen')}</button>
      </div>
      <p className="muted small">{tr('ระบบสร้าง key ให้เองจากชื่อ · ผู้ที่มีบทบาทผู้ออกแบบ Workflow สร้างและแก้ไขได้ ไม่ต้องเลือกทีมเจ้าของ · รหัสขั้นตอนเลือกได้จากขั้นตอนงานใน Workflow ที่มีอยู่ หรือพิมพ์ใหม่ · หน้าจอเดียวใช้กับหลายขั้นตอนได้ ข้อมูลที่กรอกจะแยกเก็บตามขั้นตอน', 'The key is made for you from the name. Anyone with the workflow designer role can create and edit; no owner team is needed. The step key can be picked from the task steps of an existing workflow or typed in. One screen can serve several steps; entered data is stored per step.')}</p>
    </section>
  );
}

function Editor({ versionId }: { versionId: string }) {
  const tr = useT();
  const [v, setV] = useState<Version | null>(null);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge' | 'group'; id: string } | null>(null);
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
  const [snap, setSnapState] = useState(() => localStorage.getItem(SNAP_KEY) === 'on');
  const setSnap = (on: boolean) => { localStorage.setItem(SNAP_KEY, on ? 'on' : 'off'); setSnapState(on); };
  const [query, setQuery] = useState('');
  const [hitIdx, setHitIdx] = useState(0);
  const searchBox = useRef<HTMLInputElement>(null);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [me, setMe] = useState<string>('');
  const [screens, setScreens] = useState<Record<string, string>>({});
  const [screenOptions, setScreenOptions] = useState<ScreenOption[] | null>(null);
  const [workflowOptions, setWorkflowOptions] = useState<WorkflowOption[] | null>(null);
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

  useEffect(() => {
    api<{ key: string; name: string; published_version: number | null }[]>('GET', '/api/artifacts?kind=workflow')
      .then((list) => setWorkflowOptions(list.map((x) => ({ key: x.key, name: x.name, version: x.published_version }))))
      .catch(() => setWorkflowOptions([]));
  }, []);

  // Undo/redo: whole-draft snapshots, taken a moment after each change so one drag is one step.
  const history = useRef(new UndoHistory(''));
  const historyReset = useRef(true);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<Groups>({});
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
      setGroups(structuredClone((ver.body as WorkflowBody).groups ?? {}));
      loadSources();
    }
    setDirty(false);
    historyReset.current = true;
    setGeneration((g) => g + 1);
  }, [versionId, loadSources]);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);

  const editable = v?.status === 'draft' && v.lock?.username === me;
  const body = useMemo(() => fromFlow(nodes, edges, screens, projection, notes, groups), [nodes, edges, screens, projection, notes, groups]);

  const run = async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      setMsg(null);
      await fn();
      setMsg({ text: label });
      return true;
    } catch (e) {
      setMsg({ text: e instanceof ApiError && e.status === 409 ? tr(`${e.message} — โหลดใหม่เพื่อดูฉบับล่าสุด`, `${e.message} — reload to see the latest version`) : (e as Error).message, error: true });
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
    setGroups(structuredClone(b.groups ?? {}));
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
  const keys = useRef<Record<string, any>>({ editable: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      // Search works on a read-only draft too.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); k.focusSearch?.(); return; }
      if (!k.editable) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z' && !e.shiftKey) { e.preventDefault(); k.undo(); }
        else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); k.redo(); }
        else if (key === 'a') { e.preventDefault(); k.selectAll(); }
        else if (key === 'd') { e.preventDefault(); k.duplicate(); }
        else if (key === 'g' && k.hasSelection) { e.preventDefault(); k.group(); }
        // Copy and cut leave the browser's own behaviour alone when no step is selected.
        else if ((key === 'c' || key === 'x') && k.hasSelection) { e.preventDefault(); if (key === 'c') k.copy(); else k.cut(); }
        else if (key === 'v' && k.hasClip) { e.preventDefault(); k.paste(); }
      } else if (e.key.startsWith('Arrow') && k.hasSelection && k.canNudge) {
        e.preventDefault();
        const d = e.shiftKey ? 50 : 10;
        k.nudge(e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0);
      } else if (e.key === 'Escape' && k.hasSelection) k.selectNone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const save = () => run(tr('บันทึกแล้ว', 'Saved'), async () => {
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
      setMsg(found.length ? { text: tr(`ตรวจแล้ว: พบ ${found.length} ปัญหา ดูรายการใต้แผนภาพ`, `Validated: ${found.length} problem(s) found, see the list under the diagram`), error: true } : { text: tr('ตรวจแล้ว ผ่านทุกข้อ', 'Validated: all checks passed') });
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
  const hits = useMemo(() => searchSteps(body.graph.nodes, body.notes ?? {}, query), [checkKey, JSON.stringify(notes), query]);
  const hitSet = useMemo(() => new Set(hits), [hits]);
  const shownNodes = useMemo(() => nodes.map((n) => {
    const cls = `${n.className ?? ''}${badNodes.has(n.id) ? ' has-problem' : ''}${hitSet.has(n.id) ? ' search-hit' : ''}`;
    return cls === (n.className ?? '') ? n : { ...n, className: cls };
  }), [nodes, badNodes, hitSet]);
  const shownEdges = useMemo(() => edges.map((e) => ({
    ...e,
    label: e.data ? edgeLabel(e.data.edge, fields, tr) : e.label,
    ...(badEdges.has(e.id) ? { className: 'has-problem' } : {}),
  })), [edges, badEdges, fields, tr('th', 'en')]);
  // Swimlane view: drawn from the workflow itself, nothing about it is saved.
  const noteKey = JSON.stringify(body.notes ?? {});
  const lanes = useMemo(() => layoutSwimlanes(body.graph.nodes, body.graph.edges, new Set(Object.keys(body.notes ?? {}))), [checkKey, noteKey]);
  const teamName = (key: string) => (key === NO_TEAM ? tr('ยังไม่ระบุทีม', 'No team set') : teams?.find((t) => t.key === key)?.name ?? key);
  const answers = useMemo(() => yesNo(body.graph.edges, new Set(body.graph.nodes.filter((n) => n.type === 'exclusive').map((n) => n.id))), [checkKey]);
  const noteNode = (id: string, x: number, y: number) => ({
    id: `${NOTE_PREFIX}${id}`, type: 'note', position: { x, y }, width: NOTE.w, height: NOTE.h, data: { text: body.notes![id] },
    draggable: false, deletable: false, connectable: false, focusable: false, className: 'sl-note-wrap',
  }) as unknown as FlowNode;
  const laneNodes = useMemo((): FlowNode[] => {
    const rectOf = (id: string): Rect | null => {
      if (view === 'lanes') {
        const p = lanes.nodes.get(id);
        const at = dragPos?.id === id ? dragPos : p;
        return p && at ? { x: at.x, y: at.y, w: p.w, h: p.h } : null;
      }
      const n = nodes.find((x) => x.id === id);
      return n ? { x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? 160, h: n.measured?.height ?? n.height ?? 50 } : null;
    };
    const frames = Object.entries(groups).flatMap(([gid, g]) => {
      const f = frameAround(g.nodes.map(rectOf).filter((r): r is Rect => !!r));
      if (!f) return [];
      return [{ id: `${GROUP_PREFIX}${gid}`, type: 'frame', position: { x: f.x, y: f.y }, width: f.w, height: f.h,
        data: { name: g.name, color: g.color ?? 'blue', selected: selected?.kind === 'group' && selected.id === gid },
        draggable: false, selectable: false, deletable: false, connectable: false, focusable: false, zIndex: -1, className: 'wf-group-wrap' } as unknown as FlowNode];
    });
    // Notes are drawn in the lanes view, where each lane keeps a column for them.
    // Free placement draws the same flowchart shapes as the palette; only the position is the user's own.
    if (view !== 'lanes') {
      const drawn = shownNodes.map((n) => {
        const size = SIZE[shapeOf(n.data.node.type)];
        const problem = (n.className?.includes('has-problem') ? ' has-problem' : '') + (n.className?.includes('search-hit') ? ' search-hit' : '');
        return { ...n, type: 'shape', width: size.w, height: size.h, className: `sl-node${problem}`,
          data: shapeData(n.data.node, body.graph.edges, answers, fields, tr) as unknown as FlowNode['data'] };
      });
      return [...frames, ...drawn];
    }
    const bg = lanes.lanes.map((l) => ({
      id: `${LANE_PREFIX}${l.key}`, type: 'lane', position: { x: l.x, y: 0 }, width: l.width, height: lanes.height,
      data: { name: teamName(l.key), empty: l.key === NO_TEAM }, draggable: false, selectable: false, deletable: false,
      connectable: false, focusable: false, zIndex: -1, className: 'sl-lane-wrap',
    })) as unknown as FlowNode[];
    const shapes = shownNodes.map((n) => {
      const p = lanes.nodes.get(n.id);
      if (!p) return n;
      const at = dragPos?.id === n.id ? dragPos : p;
      const problem = (n.className?.includes('has-problem') ? ' has-problem' : '') + (n.className?.includes('search-hit') ? ' search-hit' : '');
      return { ...n, type: 'shape', position: { x: at.x, y: at.y }, width: p.w, height: p.h, className: `sl-node${problem}`,
        data: shapeData(n.data.node, body.graph.edges, answers, fields, tr) as unknown as FlowNode['data'] };
    });
    const extra = [...lanes.notes].map(([id, p]) => noteNode(id, p.x, p.y));
    return [...bg, ...frames, ...shapes, ...extra];
  }, [view, shownNodes, nodes, groups, selected, lanes, dragPos, teams, answers, fields, noteKey, tr('th', 'en')]);
  const laneEdges = useMemo((): FlowEdge[] => {
    if (view !== 'lanes') return shownEdges.map((e) => ({ ...e, sourceHandle: e.sourceHandle ?? 'r', targetHandle: e.targetHandle ?? 'l' }) as FlowEdge);
    const all = [...lanes.nodes.values()];
    const routed = shownEdges.flatMap((e) => {
      const a = lanes.nodes.get(e.source);
      const b = lanes.nodes.get(e.target);
      return a && b ? [{ id: e.id, from: e.source, to: e.target, ...sides(a, b, lanes.back.has(e.id), all) }] : [];
    });
    const shifts = spreadPaths(routed, lanes.nodes);
    const bySide = new Map(routed.map((r) => [r.id, r]));
    return shownEdges.map((e) => {
      const s = bySide.get(e.id);
      if (!s) return e;
      const yn = answers.get(e.id);
      const ret = e.data?.edge.return;
      const cls = [e.className, yn ? `sl-${yn}` : '', ret ? 'sl-return' : ''].filter(Boolean).join(' ');
      return { ...e, type: 'lane', sourceHandle: s.source, targetHandle: s.target, data: { ...e.data!, shift: shifts.get(e.id) },
        className: cls, ...(yn ? { zIndex: 1 } : {}),
        // A return is already shown by the dashed line, so Yes/No stays short.
        label: yn ? (yn === 'yes' ? tr('ใช่', 'Yes') : tr('ไม่ใช่', 'No')) : e.label } as FlowEdge;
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
      setMsg({ text: tr('ขั้นตอนนี้อยู่ช่องเดียวกับขั้นตอนก่อนหน้าโดยอัตโนมัติ ย้ายช่องได้เฉพาะ "งานของคน"', 'This step is automatically in the same lane as the step before it. Only “human tasks” can be moved to another lane.'), error: true });
      return;
    }
    setNodes((ns) => ns.map((m) => {
      if (m.id !== id) return m;
      const node = { ...m.data.node } as WorkflowNode & { assignee?: string };
      if (target.key === NO_TEAM) delete node.assignee; else node.assignee = target.key;
      return { ...m, data: { node, label: nodeLabel(node) } };
    }));
    setDirty(true);
    setMsg({ text: tr(`ย้าย "${(n.data.node as { label?: string }).label ?? id}" ไปช่อง ${teamName(target.key)} แล้ว (ยังไม่บันทึก)`, `Moved “${(n.data.node as { label?: string }).label ?? id}” to lane ${teamName(target.key)} (not saved yet)`) });
  };
  const submit = () => run(tr('ส่งขออนุมัติแล้ว', 'Submitted for approval'), async () => {
    if (dirty) throw new Error(tr('บันทึกก่อนส่ง', 'Save before submitting'));
    const title = window.prompt(tr('ชื่อคำขอเปลี่ยนแปลง', 'Title of the change request'), `${v!.key} v${v!.version}`);
    if (!title) return;
    await api('POST', `/api/versions/${versionId}/submit`, { title });
    await load();
  });
  /** The diagram as a picture with the workflow's name on top: a PNG file, or a print page to save as PDF. */
  const exportPicture = (as: 'png' | 'pdf') => run(as === 'png' ? tr('ส่งออกรูปภาพแล้ว', 'Image exported') : tr('เปิดหน้าพิมพ์แล้ว เลือก "บันทึกเป็น PDF" ได้', 'The print page is open. Choose “Save as PDF”.'), async () => {
    if (!flow || !canvasRef.current) throw new Error(tr('แผนภาพยังไม่พร้อม', 'The diagram is not ready'));
    const viewport = canvasRef.current.querySelector<HTMLElement>('.react-flow__viewport');
    if (!viewport) throw new Error(tr('แผนภาพยังไม่พร้อม', 'The diagram is not ready'));
    const title = `${v!.name ?? v!.key} · ${tr('ฉบับที่', 'version')} ${v!.version}${dirty ? tr(' (ยังไม่บันทึก)', ' (unsaved)') : ''}`;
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
  const exportFile = () => run(tr('ส่งออกแล้ว', 'Exported'), async () => {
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
  const addNode = (key: StepKind, opts: { at?: { x: number; y: number }; team?: string; after?: string } = {}) => {
    const item = PALETTE.find((p) => p.key === key)!;
    const id = uniqueId(key, nodes.map((n) => n.id));
    const node = newStep(item, id);
    // New steps go on a free row below the existing diagram, left to right, so they never overlap.
    if (node.type === 'task' && opts.team) node.assignee = opts.team;
    if (node.type === 'notify' && opts.team) node.team = opts.team;
    setNodes((ns) => [...ns, { id, position: opts.at ?? nextFreeSpot(ns), data: { node, label: nodeLabel(node) }, className: `wf-node wf-${key}`, sourcePosition: Position.Right, targetPosition: Position.Left }]);
    const after = opts.after;
    if (after && nodes.some((n) => n.id === after && n.data.node.type !== 'end')) {
      setEdges((es) => [...es, { id: uniqueId('e', es.map((e) => e.id)), source: after, target: id, markerEnd: EDGE_MARKER, data: { edge: { id: '', from: after, to: id } } }]);
    }
    setSelected({ kind: 'node', id });
    setDirty(true);
  };
  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_TYPE) as StepKind;
    if (!type || !PALETTE.some((p) => p.key === type) || !editable || !flow) return;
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
  // ---- Selecting, copying and moving several steps at once.
  const chosen = useMemo(() => nodes.filter((n) => n.selected && !isDecor(n.id)), [nodes]);
  const clip = useRef<Clip | null>(loadClip());
  const pastes = useRef(0);
  const [, setClipTick] = useState(0);
  const copy = (): boolean => {
    const c = copySelection(nodes, edges, new Set(chosen.map((n) => n.id)), notes, screens);
    if (!c.nodes.length) { setMsg({ text: tr('คัดลอกขั้นตอน "เริ่ม" ไม่ได้ เพราะแต่ละ Workflow มีจุดเริ่มได้จุดเดียว', 'The “Start” step cannot be copied: a workflow has only one start'), error: true }); return false; }
    clip.current = c; pastes.current = 0; saveClip(c); setClipTick((t) => t + 1);
    setMsg({ text: tr(`คัดลอก ${c.nodes.length} ขั้นตอนแล้ว วางได้ด้วย Ctrl+V`, `Copied ${c.nodes.length} step(s); paste with Ctrl+V`) });
    return true;
  };
  /** Adds the clip's steps (new ids, shifted so they do not sit on the originals) and selects them. */
  const place = (c: Clip, shift: number) => {
    const p = pasteClip(c, nodes.map((n) => n.id), edges.map((e) => e.id), { x: shift, y: shift });
    if (!p.nodes.length) return;
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), ...p.nodes]);
    setEdges((es) => [...es.map((e) => (e.selected ? { ...e, selected: false } : e)), ...p.edges]);
    setNotes((nt) => ({ ...nt, ...p.notes }));
    setScreens((sc) => ({ ...sc, ...p.screens }));
    setSelected(p.nodes.length === 1 ? { kind: 'node', id: p.nodes[0]!.id } : null);
    setDirty(true);
    setMsg({ text: tr(`วาง ${p.nodes.length} ขั้นตอนแล้ว (ยังไม่บันทึก)`, `Pasted ${p.nodes.length} step(s) (not saved yet)`) });
  };
  const paste = () => { const c = clip.current ?? loadClip(); if (c) place(c, 40 * ++pastes.current); };
  /** A copy of the selection, one step to the side, without touching what was copied before. */
  const duplicate = () => {
    const c = copySelection(nodes, edges, new Set(chosen.map((n) => n.id)), notes, screens);
    if (c.nodes.length) place(c, 40);
    else if (chosen.length) setMsg({ text: tr('คัดลอกขั้นตอน "เริ่ม" ไม่ได้ เพราะแต่ละ Workflow มีจุดเริ่มได้จุดเดียว', 'The “Start” step cannot be copied: a workflow has only one start'), error: true });
  };
  const removeChosen = () => {
    const ids = chosen.filter((n) => n.data.node.type !== 'start').map((n) => ({ id: n.id }));
    if (ids.length) void flow?.deleteElements({ nodes: ids });
  };
  const cut = () => { if (copy()) removeChosen(); };
  const selectAll = () => { setSelected(null); setNodes((ns) => ns.map((n) => (isDecor(n.id) ? n : { ...n, selected: true }))); };
  const selectNone = () => { setSelected(null); setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n))); setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e))); };
  /** Free view only: in team lanes the system places the steps. */
  const nudge = (dx: number, dy: number) => {
    setNodes((ns) => ns.map((n) => (n.selected && !isDecor(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)));
    setDirty(true);
  };
  const boxes = () => chosen.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? 160, h: n.measured?.height ?? n.height ?? 50 }));
  const moveTo = (moves: Map<string, { x: number; y: number }>) => {
    if (!moves.size) return;
    setNodes((ns) => ns.map((n) => (moves.has(n.id) ? { ...n, position: moves.get(n.id)! } : n)));
    setDirty(true);
  };
  const alignChosen = (mode: AlignMode) => moveTo(align(boxes(), mode));
  const distributeChosen = (axis: Axis) => moveTo(distribute(boxes(), axis));
  /** Brings a found step into view and selects it. */
  const goTo = (id: string) => {
    setNodes((ns) => ns.map((n) => (n.selected !== (n.id === id) ? { ...n, selected: n.id === id } : n)));
    setSelected({ kind: 'node', id });
    flow?.fitView({ nodes: [{ id }], duration: 300, maxZoom: 1.2 });
  };
  const nextHit = (back = false) => {
    if (!hits.length) return;
    const i = (hitIdx + (back ? hits.length - 1 : 1)) % hits.length;
    setHitIdx(i);
    goTo(hits[i]!);
  };
  /** Puts the selected steps in a new group (leaving any group they were in) and opens it to be named. */
  const groupChosen = () => {
    const ids = chosen.map((n) => n.id);
    if (!ids.length) return;
    const key = uniqueId('grp', Object.keys(groups));
    setGroups((g) => groupSteps(g, ids, `${tr('กลุ่ม', 'Group')} ${Object.keys(g).length + 1}`, key));
    setSelected({ kind: 'group', id: key });
    setDirty(true);
  };
  const patchGroup = (gid: string, patch: Partial<{ name: string; color: GroupColor }>) => {
    setGroups((g) => (g[gid] ? { ...g, [gid]: { ...g[gid]!, ...patch } } : g));
    setDirty(true);
  };
  const ungroup = (gid: string) => {
    setGroups((g) => Object.fromEntries(Object.entries(g).filter(([k]) => k !== gid)));
    setSelected(null);
    setDirty(true);
  };
  const selectMembers = (gid: string) => {
    const ids = new Set(groups[gid]?.nodes ?? []);
    setNodes((ns) => ns.map((n) => (n.selected !== ids.has(n.id) ? { ...n, selected: ids.has(n.id) } : n)));
    setSelected(null);
  };
  keys.current = { undo, redo, editable: !!editable, group: groupChosen, copy, cut, paste, duplicate, selectAll, selectNone, nudge,
    focusSearch: () => { searchBox.current?.focus(); searchBox.current?.select(); },
    hasSelection: chosen.length > 0, hasClip: !!clip.current || !!loadClip(), canNudge: view === 'free' };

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
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(to)) { setMsg({ text: tr('รหัสขั้นตอนต้องเป็น a-z, 0-9, _ และขึ้นต้นด้วยตัวอักษร', 'A step key may only use a-z, 0-9, _ and must start with a letter'), error: true }); return; }
    if (nodes.some((n) => n.id === to)) { setMsg({ text: tr(`มีรหัส ${to} อยู่แล้ว`, `The key ${to} already exists`), error: true }); return; }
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
    setGroups((g) => renameMember(g, from, to));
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

  if (!v) return (msg ? <p className="error pad" role="alert">{msg.text}</p> : <Skeleton label={tr('กำลังโหลด…', 'Loading…')} />);
  if (v.kind !== 'workflow') {
    return <ScreenDesigner versionId={versionId} />;
  }
  return (
    <div className="builder">
      <div className="toolbar">
        <a href="#/builder">{tr('← รายการ', '← List')}</a>
        <strong>{v.key} v{v.version}</strong>
        <span className={`badge ${v.status}`}>{v.status}</span>
        {v.lock && v.lock.username !== me && <span className="badge warn">{v.lock.username} {tr('กำลังแก้ไข (อ่านอย่างเดียว)', 'is editing (read only)')}</span>}
        <span className="seg-toggle" role="group" aria-label={tr('รูปแบบแผนภาพ', 'Diagram layout')}>
          <button aria-pressed={view === 'lanes'} onClick={() => setView('lanes')}>{tr('ช่องทีม', 'Team lanes')}</button>
          <button aria-pressed={view === 'free'} onClick={() => setView('free')}>{tr('อิสระ', 'Independent')}</button>
        </span>
        {editable && <button onClick={undo} disabled={!history.current.canUndo && bodyJson === history.current.state} title={tr('ย้อนกลับ (Ctrl+Z)', 'Undo (Ctrl+Z)')}>{tr('↶ ย้อนกลับ', '↶ Undo')}</button>}
        {editable && <button onClick={redo} disabled={!history.current.canRedo} title={tr('ทำซ้ำ (Ctrl+Shift+Z)', 'Redo (Ctrl+Shift+Z)')}>{tr('↷ ทำซ้ำ', '↷ Redo')}</button>}
        {view === 'free' && <button aria-pressed={snap} onClick={() => setSnap(!snap)} title={tr('ขั้นตอนที่ลากจะชิดเส้นตาราง', 'Steps you drag snap to the grid')}>{tr('ชิดตาราง', 'Snap to grid')}</button>}
        {editable && view === 'free' && <button onClick={autoLayout}>{tr('จัดวางอัตโนมัติ', 'Auto layout')}</button>}
        <span className="spacer" />
        {editable && <button onClick={save} disabled={!dirty}>{tr('บันทึก', 'Save')}{dirty ? ' *' : ''}</button>}
        <button onClick={validate}>{tr('ตรวจความถูกต้อง', 'Validate')}</button>
        <button aria-pressed={aiOpen} onClick={() => setAiOpen(!aiOpen)}>{tr('ผู้ช่วย AI', 'AI assistant')}</button>
        <button aria-pressed={simOpen} onClick={() => setSimOpen(!simOpen)}>{tr('ทดสอบจำลอง', 'Simulated tests')}</button>
        {editable && <button className="primary" onClick={submit}>{tr('ส่งขออนุมัติ', 'Submit for approval')}</button>}
        <button onClick={() => exportPicture('png')} title={tr('ดาวน์โหลดแผนภาพเป็นไฟล์รูปภาพ', 'Download the diagram as an image')}>{tr('ส่งออกรูปภาพ', 'Export image')}</button>
        <button onClick={() => exportPicture('pdf')} title={tr('เปิดหน้าพิมพ์ แล้วเลือกบันทึกเป็น PDF', 'Open the print page, then choose to save as PDF')}>{tr('พิมพ์ / PDF', 'Print / PDF')}</button>
        <button onClick={exportFile} title={tr('ไฟล์ Workflow สำหรับนำเข้าระบบอื่น', 'Workflow file to import into another system')}>{tr('ส่งออกไฟล์', 'Export file')}</button>
      </div>
      <Flash msg={msg} bar />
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
            edgeTypes={SWIMLANE_EDGE_TYPES}
            proOptions={{ hideAttribution: true }}
            connectionMode={ConnectionMode.Loose}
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
              if (n.id.startsWith(GROUP_PREFIX)) setSelected({ kind: 'group', id: n.id.slice(GROUP_PREFIX.length) });
              else if (n.id.startsWith(NOTE_PREFIX)) setSelected({ kind: 'node', id: n.id.slice(NOTE_PREFIX.length) });
              else if (!isDecor(n.id)) setSelected({ kind: 'node', id: n.id });
            }}
            onEdgeClick={(_, e) => setSelected({ kind: 'edge', id: e.id })}
            onPaneClick={() => setSelected(null)}
            nodesDraggable={editable}
            nodesConnectable={editable}
            elementsSelectable
            deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
            multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
            snapToGrid={view === 'free' && snap}
            snapGrid={[GRID, GRID]}
            fitView
            fitViewOptions={{ padding: 0.06 }}
            minZoom={0.2}
          >
            <Background gap={GRID} />
            <Panel position="top-right" className="wf-search">
              <input ref={searchBox} type="search" aria-label={tr('ค้นหาขั้นตอน', 'Find a step')} placeholder={tr('ค้นหาขั้นตอน (Ctrl+K)', 'Find a step (Ctrl+K)')} value={query}
                onChange={(e) => { setQuery(e.target.value); setHitIdx(-1); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); nextHit(e.shiftKey); }
                  else if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur(); }
                }} />
              {query.trim() && (
                <div className="wf-search-results" role="status">
                  {hits.length === 0 && <span className="muted small">{tr('ไม่พบขั้นตอน', 'No step found')}</span>}
                  {hits.length > 0 && <span className="muted small">{tr(`พบ ${hits.length} ขั้นตอน · Enter = ถัดไป`, `${hits.length} found · Enter = next`)}</span>}
                  <ul>
                    {hits.slice(0, 8).map((id) => {
                      const n = nodes.find((x) => x.id === id);
                      return n && <li key={id}><button className="link-plain" onClick={() => { setHitIdx(hits.indexOf(id)); goTo(id); }}>{n.data.label}</button></li>;
                    })}
                  </ul>
                </div>
              )}
            </Panel>
            <Controls />
            <MiniMap pannable zoomable nodeClassName={(n) => (n.type === 'lane' ? 'mm-lane' : n.type === 'note' ? 'mm-note' : '')} />
          </ReactFlow>
        </div>
        <ProblemList problems={problems} onFocus={focusProblem} />
        </div>
        <aside className="inspector">
          {chosen.length > 1 && selected?.kind !== 'group' && (
            <MultiPanel count={chosen.length} disabled={!editable} free={view === 'free'} onCopy={copy} onDuplicate={duplicate} onDelete={removeChosen} onAlign={alignChosen} onDistribute={distributeChosen} onGroup={groupChosen} />
          )}
          {chosen.length <= 1 && selNode && (
            <NodeInspector key={selNode.id} onDuplicate={duplicate} node={selNode.data.node} disabled={!editable} onChange={patchNode} onRename={renameNode}
              note={notes[selNode.id] ?? ''} onNote={(t) => { setNotes((nt) => ({ ...nt, [selNode.id]: t })); setDirty(true); }}
              screen={screens[selNode.id] ?? ''} screenOptions={screenOptions} workflowOptions={workflowOptions} selfKey={v.key} teams={teams} onBindScreen={bindScreen} sources={sources} dictionary={dictionary} />
          )}
          {selected?.kind === 'group' && groups[selected.id] && (
            <GroupInspector key={selected.id} group={groups[selected.id]!} disabled={!editable} onChange={(p) => patchGroup(selected.id, p)}
              onSelect={() => selectMembers(selected.id)} onUngroup={() => ungroup(selected.id)} />
          )}
          {chosen.length <= 1 && selEdge && <EdgeInspector key={selEdge.id} edge={selEdge.data?.edge ?? { id: selEdge.id, from: selEdge.source, to: selEdge.target }} disabled={!editable} onChange={patchEdge} fields={sources as FieldInfo[]} />}
          {!selected && chosen.length === 0 && clip.current && editable && <p><button onClick={paste}>{tr(`วาง ${clip.current.nodes.length} ขั้นตอนที่คัดลอกไว้`, `Paste ${clip.current.nodes.length} copied step(s)`)}</button></p>}
          {!selected && chosen.length === 0 && <p className="muted">{tr('เลือก Node หรือเส้นเพื่อแก้คุณสมบัติ · ลากจากจุดเชื่อมเพื่อสร้างเส้น · กด Delete เพื่อลบ', 'Select a node or edge to edit its properties · drag from a handle to draw an edge · press Delete to remove')}</p>}
          {!selected && chosen.length === 0 && editable && <p className="muted small">{tr('เลือกหลายขั้นตอน: กด Shift หรือ Ctrl ค้างแล้วคลิก หรือกด Shift ค้างแล้วลากเป็นกรอบ · Ctrl+A เลือกทั้งหมด · Ctrl+C / X / V คัดลอก ตัด วาง · Ctrl+D ทำซ้ำ · Ctrl+G จัดกลุ่ม · ลูกศรเลื่อนขั้นตอน (แบบอิสระ, Shift = เร็วขึ้น) · Esc ยกเลิกการเลือก', 'Select several steps: hold Shift or Ctrl and click, or hold Shift and drag a box · Ctrl+A select all · Ctrl+C / X / V copy, cut, paste · Ctrl+D duplicate · Ctrl+G group · arrow keys move steps (independent layout; Shift = faster) · Esc clears the selection')}</p>}
          {!selected && view === 'lanes' && <p className="muted">{tr('แบบช่องทีม: แต่ละช่องคือทีมที่รับผิดชอบ ระบบจัดวางให้อัตโนมัติ · ลาก "งานของคน" ไปช่องอื่นเพื่อเปลี่ยนทีม · เปลี่ยนทีมที่ยังไม่มีช่องได้จากช่อง "ทีม" เมื่อเลือกขั้นตอน', 'Team-lane layout: each lane is a responsible team and the system arranges the steps automatically · drag a human task to another lane to change its team · to use a team with no lane, set the “Team” field when a step is selected')}</p>}
          {!selected && <ProjectionPicker projection={projection} sources={sources} disabled={!editable} onChange={(p) => { setProjection(p); setDirty(true); }} />}
        </aside>
      </div>
      {aiOpen && <AiPanel versionId={versionId} kind="workflow" editable={editable} dirty={dirty} onApplied={() => { load().catch((e) => setMsg({ text: e.message, error: true })); }} />}
      {simOpen && <SimulationPanel versionId={versionId} workflow={v.key} canEdit dirty={dirty} />}
    </div>
  );
}

const fmtDuration = (ms: number, tr: (th: string, en: string) => string) => {
  const h = Math.round(ms / 3_600_000);
  if (h >= 24 && h % 24 === 0) return tr(`${h / 24} วัน`, `${h / 24} day(s)`);
  if (h >= 1) return tr(`${h} ชั่วโมง`, `${h} hour(s)`);
  return tr(`${Math.max(1, Math.round(ms / 60_000))} นาที`, `${Math.max(1, Math.round(ms / 60_000))} min`);
};

/** What a step shows in the swimlane view: its shape, a short title, and a hint for automatic steps. */
export function shapeData(n: WorkflowNode, edges: WorkflowEdge[], answers: Map<string, 'yes' | 'no'>, fields: Map<string, FieldInfo>, tr: (th: string, en: string) => string): ShapeData {
  const own = (n as { label?: string }).label;
  const base = { shape: shapeOf(n.type), kind: kindOf(n) as string };
  switch (n.type) {
    case 'start': return { ...base, title: own ?? tr('เริ่ม', 'Start') };
    case 'end': return { ...base, title: own ?? tr('จบ', 'End'), ...(n.outcome ? { sub: n.outcome } : {}) };
    case 'task': return { ...base, title: own ?? n.id, ...(n.kind === 'approval' ? { sub: tr('อนุมัติ', 'Approval') } : {}) };
    case 'service': return { ...base, title: own ?? n.id, sub: tr('งานอัตโนมัติ', 'Automatic task') };
    case 'notify': return { ...base, title: own ?? n.id, sub: tr('แจ้งเตือนทีม', 'Notify team') + (n.team ? ` ${n.team}` : '') };
    case 'subflow': return { ...base, title: own ?? n.id, sub: tr('Workflow ย่อย', 'Sub-workflow') + (n.workflow ? `: ${n.workflow}` : '') };
    case 'timer': return { ...base, title: own ?? n.id, sub: tr('รอเวลา', 'Wait') + ` ${fmtDuration(n.durationMs, tr)}` };
    case 'wait': return { ...base, title: own ?? n.id, sub: tr('รอเหตุการณ์', 'Wait for event') };
    case 'parallel': return { ...base, title: own ?? tr('แยกทำพร้อมกัน', 'Parallel split') };
    case 'join': return { ...base, title: own ?? tr('รอรวม', 'Join') };
    case 'exclusive': {
      // The question is the condition of the "ใช่" way, so Yes/No on the arrows reads naturally.
      const yes = edges.find((e) => e.from === n.id && answers.get(e.id) === 'yes');
      const q = yes?.condition !== undefined ? conditionText(yes.condition, fields, tr) : null;
      return { ...base, title: own ?? (q ? `${q} ?` : tr('ตัดสินใจ', 'Decision')) };
    }
    default: return { ...base, title: own ?? (n as WorkflowNode).id };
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
  const tr = useT();
  const [open, setOpen] = useState(true);
  if (!problems) return null;
  if (!problems.length) return <div className="problem-bar ok" role="status">{tr('✓ ไม่พบปัญหา พร้อมส่งขออนุมัติ', '✓ No problems found. Ready to submit for approval')}</div>;
  return (
    <div className="problem-bar bad" role="status">
      <button className="link-plain" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} {tr(`พบ ${problems.length} ปัญหา`, `${problems.length} problem(s) found`)}{open ? '' : tr(' (กดเพื่อดู)', ' (click to view)')}
      </button>
      {open && (
        <ul>
          {problems.map((p, i) => (
            <li key={`${i}:${p.original}`}>
              {p.nodeId || p.edgeId
                ? <button className="link-plain" title={p.original} onClick={() => onFocus(p)}>{tr(p.text, p.original)}</button>
                : <span title={p.original}>{tr(p.text, p.original)}</span>}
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

function NodeInspector({ onDuplicate, node, disabled, onChange, onRename, note, onNote, screen, screenOptions, workflowOptions, selfKey, teams, onBindScreen, sources, dictionary }: {
  onDuplicate: () => void; node: WorkflowNode; disabled: boolean; onChange: (p: Record<string, unknown>) => void; onRename: (id: string) => void;
  note: string; onNote: (text: string) => void;
  screen: string; screenOptions: ScreenOption[] | null; workflowOptions: WorkflowOption[] | null; selfKey: string; teams: Team[] | null; onBindScreen: (key: string) => void; sources: Source[]; dictionary: DictEntry[];
}) {
  const tr = useT();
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
      <p className="muted">{tr('ชนิด', 'Type')}: {kindOf(node)}</p>
      {!disabled && node.type !== 'start' && <p><button onClick={onDuplicate} title={tr('ทำซ้ำขั้นตอนนี้ (Ctrl+D)', 'Duplicate this step (Ctrl+D)')}>{tr('ทำซ้ำขั้นตอนนี้', 'Duplicate step')}</button></p>}
      <Field label={tr('รหัสขั้นตอน (id)', 'Step key (id)')}>
        <input disabled={disabled} value={idDraft} onChange={(e) => setIdDraft(e.target.value)} onBlur={() => onRename(idDraft.trim())}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </Field>
      <Field label={tr('หมายเหตุในแผนภาพ', 'Note in the diagram')}>
        <textarea rows={2} disabled={disabled} value={note} placeholder={tr('เช่น เอกสารที่ต้องแนบ หรือระยะเวลา', 'e.g. required attachments or duration')} onChange={(e) => onNote(e.target.value)} />
      </Field>
      <p className="muted small">{tr('หมายเหตุแสดงข้างขั้นตอนในแบบ "ช่องทีม" และในรูปที่ส่งออก ไม่มีผลกับการทำงานของ Workflow', 'The note is shown beside the step in the team-lane layout and in exported images. It does not affect how the workflow runs.')}</p>
      {node.type === 'task' && (
        <>
          {text('label', tr('ชื่อขั้นตอน', 'Step name'))}
          {n.kind === 'approval' && <p className="muted small">{tr('ขั้นตอนอนุมัติ: ผู้รับผิดชอบเลือก “อนุมัติ” หรือ “ไม่อนุมัติ” และใส่ความเห็นได้ ผลเก็บที่ รหัสขั้นตอน.decision ใช้ “ทางเลือก” ต่อท้ายเพื่อแยกทางตามผลนี้ (ไม่ต้องสร้างหน้าจอเองก็ได้)', 'Approval step: the assignee chooses Approve or Reject and may comment. The answer is stored as step-key.decision; put a Decision after it to route on the answer. No screen needs to be designed.')}</p>}
          <Field label={tr('ทีมที่รับผิดชอบ', 'Responsible team')}>
            <TeamSelect label={tr('ทีมที่รับผิดชอบ', 'Responsible team')} empty="— เลือกทีม —" teams={teams} disabled={disabled} value={n.assignee ?? ''} onChange={(v) => onChange({ assignee: v || undefined })} />
          </Field>
          <NoTeamsHint teams={teams} />
          <Field label={tr('หน้าจอของขั้นตอน', 'Screen of the step')}>
            <select aria-label={tr('หน้าจอของขั้นตอน', 'Screen of the step')} disabled={disabled || screenOptions === null} value={screen} onChange={(e) => onBindScreen(e.target.value)}>
              <option value="">{screenOptions === null ? tr('กำลังโหลดหน้าจอ…', 'Loading screens…') : screenOptions.length ? tr('— ไม่มี —', '— None —') : tr('— ยังไม่มีหน้าจอ —', '— No screens yet —')}</option>
              {screen && !screenOptions?.some((o) => o.key === screen) && <option value={screen}>{screen} {tr('(ไม่พบ)', '(not found)')}</option>}
              {screenOptions?.map((o) => (
                <option key={o.key} value={o.key} disabled={!o.published && o.key !== screen}>
                  {o.name} ({o.key}){o.published ? '' : tr(' · ยังไม่อนุมัติ', ' · not approved')}
                </option>
              ))}
            </select>
          </Field>
          {screenOptions && !screenOptions.length && <p className="muted small">{tr('สร้างหน้าจอได้ที่หน้ารายการ “ออกแบบ Workflow” แล้วส่งอนุมัติ จึงจะเลือกที่นี่ได้', 'Create screens on the “Design workflow” list page and submit them for approval; then they can be chosen here')}</p>}
          {screenOptions?.some((o) => !o.published) && <p className="muted small">{tr('หน้าจอที่ยังไม่อนุมัติจะเลือกได้หลังได้รับอนุมัติแล้ว', 'A screen that is not approved yet can be chosen once it is approved')}</p>}
          {num('slaMs', tr('SLA (ชั่วโมง)', 'SLA (hours)'), 3_600_000)}
          <Field label={tr('นับ SLA แบบ', 'Count SLA as')}>
            <select disabled={disabled} value={n.slaCalendar ?? 'elapsed'} onChange={(e) => onChange({ slaCalendar: e.target.value === 'elapsed' ? undefined : e.target.value })}>
              <option value="elapsed">{tr('นับเวลาต่อเนื่อง', 'Continuous time')}</option>
              <option value="business">{tr('นับเฉพาะเวลาทำการ (จ.–ศ. 08:30–16:30 ไม่รวมวันหยุด)', 'Business hours only (Mon–Fri 08:30–16:30, excluding holidays)')}</option>
            </select>
          </Field>
          {num('maxVisits', tr('ทำซ้ำได้สูงสุด (ครั้ง, ค่าเริ่มต้น 20)', 'Maximum repeats (times, default 20)'))}
          <Field label={tr('เกิน SLA แล้วส่งต่อให้ทีม', 'On SLA breach, escalate to team')}>
            <TeamSelect label={tr('เกิน SLA แล้วส่งต่อให้ทีม', 'On SLA breach, escalate to team')} empty="ไม่ส่งต่อ" teams={teams} disabled={disabled} value={n.escalateTo ?? ''} onChange={(v) => onChange({ escalateTo: v || undefined })} />
          </Field>
        </>
      )}
      {node.type === 'service' && <>{text('handler', 'Handler')}{num('maxAttempts', tr('จำนวนครั้งที่ลองสูงสุด', 'Maximum attempts'))}{num('timeoutMs', tr('Timeout (วินาที)', 'Timeout (seconds)'), 1000)}</>}
      {node.type === 'service' && (
        <MappingRules title={tr('ข้อมูลที่ส่งให้ Handler (Input)', 'Data sent to the handler (input)')} input rules={n.input ?? []} sources={sources} dictionary={dictionary} disabled={disabled}
          onChange={(r) => onChange({ input: r })} />
      )}
      {node.type === 'notify' && (
        <>
          {text('label', tr('ชื่อขั้นตอน', 'Step name'))}
          <Field label={tr('ส่งอีเมลถึงทีม', 'E-mail the team')}>
            <TeamSelect label={tr('ส่งอีเมลถึงทีม', 'E-mail the team')} empty={tr('— เลือกทีม —', '— Select a team —')} teams={teams} disabled={disabled} value={n.team ?? ''} onChange={(v) => onChange({ team: v })} />
          </Field>
          <NoTeamsHint teams={teams} />
          {text('subject', tr('หัวข้ออีเมล', 'E-mail subject'))}
          <Field label={tr('ข้อความ', 'Message')}><textarea rows={3} disabled={disabled} value={n.message ?? ''} onChange={(e) => onChange({ message: e.target.value })} /></Field>
          <p className="muted small">{tr('ส่งถึงสมาชิกที่ใช้งานอยู่ของทีม แล้ว Workflow เดินต่อทันทีโดยไม่รอการตอบกลับ · ข้อความเป็นข้อความตายตัว ไม่มีข้อมูลของคำขอในอีเมล', 'Sent to the active members of the team; the workflow carries on at once and does not wait for a reply. The text is fixed: no request data goes into the e-mail.')}</p>
        </>
      )}
      {node.type === 'subflow' && (
        <>
          {text('label', tr('ชื่อขั้นตอน', 'Step name'))}
          <Field label={tr('Workflow ที่เรียก', 'Workflow to call')}>
            <select aria-label={tr('Workflow ที่เรียก', 'Workflow to call')} disabled={disabled || workflowOptions === null} value={n.workflow ?? ''} onChange={(e) => onChange({ workflow: e.target.value })}>
              <option value="">{workflowOptions === null ? tr('กำลังโหลด…', 'Loading…') : tr('— เลือก Workflow —', '— Select a workflow —')}</option>
              {n.workflow && !workflowOptions?.some((o) => o.key === n.workflow) && <option value={n.workflow}>{n.workflow} {tr('(ไม่พบ)', '(not found)')}</option>}
              {workflowOptions?.map((o) => (
                <option key={o.key} value={o.key} disabled={o.version === null && o.key !== n.workflow}>
                  {o.name} ({o.key}){o.version === null ? tr(' · ยังไม่อนุมัติ', ' · not approved') : ` · v${o.version}`}
                </option>
              ))}
            </select>
          </Field>
          {n.workflow === selfKey && <p className="warn-text small">{tr('Workflow นี้เรียกตัวเอง ระบบจะหยุดเมื่อเรียกซ้อนกันเกิน 8 ชั้น', 'This workflow calls itself. The system stops when calls are nested more than 8 levels deep.')}</p>}
          {num('version', tr('ใช้ฉบับที่ (เว้นว่าง = ฉบับใช้งานล่าสุด)', 'Use version (empty = latest live version)'))}
          <MappingRules title={tr('ข้อมูลที่ส่งให้ Workflow ย่อย (Input)', 'Data sent to the sub-workflow (input)')} input rules={n.input ?? []} sources={sources} dictionary={dictionary} disabled={disabled}
            onChange={(r) => onChange({ input: r })} />
          <p className="muted small">{tr('Workflow เดินต่อเมื่อ Workflow ย่อยจบ ผลลัพธ์เก็บที่ รหัสขั้นตอน (outcome, data) และใช้ Data Mapping ด้านล่างนำไปใช้ต่อได้ · ถ้า Workflow ย่อยถูกยกเลิก จะเกิดเหตุขัดข้องให้ผู้ดูแลลองใหม่หรือยกเลิก', 'The workflow carries on when the sub-workflow ends. Its result is stored at step-key (outcome, data) and the data mapping below can use it. If the sub-workflow is cancelled, an incident lets an operator retry or cancel.')}</p>
        </>
      )}
      {(node.type === 'task' || node.type === 'service' || node.type === 'wait' || node.type === 'subflow') && (
        <MappingRules title={tr('Data Mapping หลังจบขั้นตอน', 'Data mapping after the step')} rules={n.mapping ?? []} sources={sources} dictionary={dictionary} disabled={disabled}
          onChange={(r) => onChange({ mapping: r })} />
      )}
      {node.type === 'timer' && num('durationMs', tr('รอ (ชั่วโมง)', 'Wait (hours)'), 3_600_000)}
      {node.type === 'wait' && (
        <>
          {text('event', tr('เหตุการณ์ (connector.event)', 'Event (connector.event)'))}
          <JsonField label={tr('Key ที่ใช้จับคู่เหตุการณ์ (JSON Logic) เช่น {"var":"a_request.ref"}', 'Key used to match the event (JSON Logic), e.g. {"var":"a_request.ref"}')} value={n.correlate} disabled={disabled} onChange={(v) => onChange({ correlate: v })} />
        </>
      )}
      {node.type === 'join' && (
        <>
          <Field label={tr('นโยบาย', 'Policy')}>
            <select disabled={disabled} value={n.policy} onChange={(e) => onChange({ policy: e.target.value })}>
              <option value="all">{tr('รอครบทุกสาย', 'Wait for all branches')}</option>
              <option value="n_of_m">{tr('รอ N จาก M สาย', 'Wait for N of M branches')}</option>
            </select>
          </Field>
          {n.policy === 'n_of_m' && num('n', 'N')}
        </>
      )}
      {node.type === 'end' && text('outcome', tr('ผลลัพธ์', 'Outcome'))}
    </div>
  );
}

const GROUP_COLOR_NAMES: Record<GroupColor, [string, string]> = { blue: ['ฟ้า', 'Blue'], green: ['เขียว', 'Green'], amber: ['เหลือง', 'Amber'], rose: ['ชมพู', 'Pink'], gray: ['เทา', 'Grey'] };

/** A group's name and colour, and the way to select its steps or take the frame away. */
function GroupInspector({ group, disabled, onChange, onSelect, onUngroup }: {
  group: Groups[string]; disabled: boolean; onChange: (p: Partial<{ name: string; color: GroupColor }>) => void; onSelect: () => void; onUngroup: () => void;
}) {
  const tr = useT();
  return (
    <div>
      <h4>{tr('กลุ่ม', 'Group')}: {group.name}</h4>
      <Field label={tr('ชื่อกลุ่ม', 'Group name')}><input disabled={disabled} value={group.name} onChange={(e) => onChange({ name: e.target.value })} /></Field>
      <Field label={tr('สี', 'Colour')}>
        <select disabled={disabled} value={group.color ?? 'blue'} onChange={(e) => onChange({ color: e.target.value as GroupColor })}>
          {GROUP_COLORS.map((c) => <option key={c} value={c}>{tr(...GROUP_COLOR_NAMES[c])}</option>)}
        </select>
      </Field>
      <p className="muted small">{tr(`มี ${group.nodes.length} ขั้นตอน`, `${group.nodes.length} step(s)`)}</p>
      <div className="row">
        <button onClick={onSelect}>{tr('เลือกขั้นตอนในกลุ่ม', 'Select its steps')}</button>
        <button disabled={disabled} onClick={onUngroup}>{tr('เลิกจัดกลุ่ม', 'Ungroup')}</button>
      </div>
      <p className="muted small">{tr('กลุ่มเป็นเพียงกรอบบนแผนภาพ ไม่มีผลกับการทำงานของ Workflow · เลือกขั้นตอนในกลุ่มแล้วลากเพื่อย้ายทั้งกลุ่ม (แบบอิสระ)', 'A group is only a frame on the diagram and does not affect how the workflow runs · select its steps and drag to move the whole group (independent layout)')}</p>
    </div>
  );
}

/** Shown instead of the step inspector while several steps are selected. */
const ALIGN: Array<[AlignMode, string, string, string]> = [
  ['left', '⇤', 'ชิดซ้าย', 'Align left'], ['center', '↔', 'กึ่งกลางแนวตั้ง', 'Align centres'], ['right', '⇥', 'ชิดขวา', 'Align right'],
  ['top', '⤒', 'ชิดบน', 'Align top'], ['middle', '↕', 'กึ่งกลางแนวนอน', 'Align middles'], ['bottom', '⤓', 'ชิดล่าง', 'Align bottom'],
];

function MultiPanel({ count, disabled, free, onCopy, onDuplicate, onDelete, onAlign, onDistribute, onGroup }: {
  count: number; disabled: boolean; free: boolean; onCopy: () => void; onDuplicate: () => void; onDelete: () => void;
  onAlign: (m: AlignMode) => void; onDistribute: (a: Axis) => void; onGroup: () => void;
}) {
  const tr = useT();
  return (
    <div>
      <h4>{tr(`เลือกอยู่ ${count} ขั้นตอน`, `${count} steps selected`)}</h4>
      <div className="row">
        <button disabled={disabled} onClick={onCopy} title="Ctrl+C">{tr('คัดลอก', 'Copy')}</button>
        <button disabled={disabled} onClick={onDuplicate} title="Ctrl+D">{tr('ทำซ้ำ', 'Duplicate')}</button>
        <button disabled={disabled} onClick={onDelete} title="Delete">{tr('ลบ', 'Delete')}</button>
        <button disabled={disabled} onClick={onGroup} title="Ctrl+G">{tr('จัดกลุ่ม', 'Group')}</button>
      </div>
      {free ? (
        <>
          <h5>{tr('จัดแนว', 'Align')}</h5>
          <div className="row">
            {ALIGN.map(([mode, icon, th, en]) => <button key={mode} disabled={disabled} aria-label={tr(th, en)} title={tr(th, en)} onClick={() => onAlign(mode)}>{icon}</button>)}
          </div>
          <div className="row">
            <button disabled={disabled || count < 3} onClick={() => onDistribute('x')}>{tr('กระจายแนวนอน', 'Distribute horizontally')}</button>
            <button disabled={disabled || count < 3} onClick={() => onDistribute('y')}>{tr('กระจายแนวตั้ง', 'Distribute vertically')}</button>
          </div>
        </>
      ) : <p className="muted small">{tr('จัดแนวและกระจายระยะใช้ได้ในแบบ "อิสระ" เท่านั้น เพราะแบบช่องทีมระบบจัดวางให้', 'Align and distribute work in the “Independent” layout only; team lanes are arranged by the system')}</p>}
      <p className="muted small">{tr('ลากขั้นตอนใดขั้นตอนหนึ่งเพื่อย้ายทั้งกลุ่ม (แบบอิสระ) · เส้นที่เชื่อมเฉพาะขั้นตอนที่เลือกจะถูกคัดลอกไปด้วย', 'Drag any selected step to move the whole group (independent layout) · paths that join only selected steps are copied with them')}</p>
    </div>
  );
}

function JsonField({ label, value, disabled, onChange }: { label: string; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const tr = useT();
  const [draft, setDraft] = useState(value === undefined ? '' : JSON.stringify(value));
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <Field label={label}>
        <textarea rows={2} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { try { onChange(draft.trim() ? JSON.parse(draft) : undefined); setErr(null); } catch { setErr(tr('JSON ไม่ถูกต้อง', 'Invalid JSON')); } }} />
      </Field>
      {err && <p className="error">{err}</p>}
    </>
  );
}

function EdgeInspector({ edge, disabled, onChange, fields }: { edge: any; disabled: boolean; onChange: (p: Record<string, unknown>) => void; fields: FieldInfo[] }) {
  const tr = useT();
  return (
    <div>
      <h4>{tr('เส้นทาง', 'Path')} {edge.from} → {edge.to}</h4>
      <Field label={tr('เป็นทางค่าเริ่มต้นของทางเลือก (ใช้เมื่อไม่มีเงื่อนไขอื่นเป็นจริง)', 'Default path of the choice (used when no other condition is true)')}>
        <input type="checkbox" disabled={disabled} checked={!!edge.default} onChange={(e) => onChange({ default: e.target.checked })} />
      </Field>
      {(!edge.default || edge.condition !== undefined) && (
        <ConditionEditor value={edge.condition} fields={fields} disabled={disabled} onChange={(c) => onChange({ condition: c })} />
      )}
      <Field label={tr('เป็นทางส่งกลับแก้ไข (Return)', 'Is a return path (send back for correction)')}>
        <input type="checkbox" disabled={disabled} checked={!!edge.return} onChange={(e) => onChange({ return: e.target.checked, ...(e.target.checked ? {} : { onReturn: undefined }) })} />
      </Field>
      {edge.return && (
        <Field label={tr('ถ้าส่งกลับจากในงานคู่ขนาน งานสาขาอื่น', 'If sent back from inside parallel work, the other branches')}>
          <select disabled={disabled} value={edge.onReturn ?? 'cancel_siblings'} onChange={(e) => onChange({ onReturn: e.target.value === 'cancel_siblings' ? undefined : e.target.value })}>
            <option value="cancel_siblings">{tr('ยกเลิก แล้วเริ่มคู่ขนานใหม่ทั้งหมด', 'Cancel and restart the whole parallel block')}</option>
            <option value="keep_siblings">{tr('เก็บผลไว้ ทำใหม่เฉพาะสาขาที่ส่งกลับ', 'Keep results; redo only the branch that was sent back')}</option>
          </select>
        </Field>
      )}
    </div>
  );
}
