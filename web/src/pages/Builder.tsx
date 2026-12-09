import { useCallback, useEffect, useMemo, useState } from 'react';
import { Background, Controls, MiniMap, Position, ReactFlow, addEdge, type Connection } from '@xyflow/react';
import { api, ApiError } from '../api';
import { NODE_TYPES, fromFlow, nodeLabel, relabel, toFlow, uniqueId, type FlowEdge, type FlowNode, type WorkflowBody } from '../graph';
import type { WorkflowNode } from '../../../src/runtime/types';

interface ArtifactRow { kind: string; key: string; name: string; owner_team: string; published_version: number | null; latest: { id: string; version: number; status: string } }
interface Version { id: string; kind: string; key: string; version: number; status: string; body: any; rowVersion: number; lock: { username: string } | null }

export function Builder({ versionId }: { versionId?: string }) {
  return versionId ? <Editor versionId={versionId} /> : <ArtifactList />;
}

function ArtifactList() {
  const [rows, setRows] = useState<ArtifactRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ key: '', name: '', ownerTeam: 'platform' });
  const load = () => api<ArtifactRow[]>('GET', '/api/artifacts').then(setRows).catch((e) => setMsg(e.message));
  useEffect(() => void load(), []);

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
  const draft = async (r: ArtifactRow) => {
    try {
      const v = r.latest.status === 'draft' ? r.latest : await api('POST', `/api/artifacts/${r.kind}/${r.key}/drafts`);
      window.location.hash = `#/builder/${v.id}`;
    } catch (e) { setMsg((e as Error).message); }
  };
  const importFile = async (f: File) => {
    try {
      const v = await api('POST', '/api/artifacts/import', { file: JSON.parse(await f.text()), ownerTeam: form.ownerTeam });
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
          {rows.map((r) => (
            <tr key={`${r.kind}:${r.key}`}>
              <td>{r.kind === 'workflow' ? 'Workflow' : 'หน้าจอ'}</td><td><code>{r.key}</code></td><td>{r.name}</td><td>{r.owner_team}</td>
              <td>{r.published_version ? `v${r.published_version}` : '—'}</td>
              <td><a href={`#/builder/${r.latest.id}`}>v{r.latest.version} · {r.latest.status}</a></td>
              <td>{r.kind === 'workflow' && r.latest.status !== 'in_review' && <button onClick={() => draft(r)}>{r.latest.status === 'draft' ? 'แก้ไขต่อ' : 'สร้างฉบับร่างใหม่'}</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>สร้าง Workflow ใหม่</h3>
      <div className="row">
        <input placeholder="key เช่น site_survey" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        <input placeholder="ชื่อ" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="ทีมเจ้าของ" value={form.ownerTeam} onChange={(e) => setForm({ ...form, ownerTeam: e.target.value })} />
        <button className="primary" onClick={create}>สร้าง</button>
        <label className="file">นำเข้าไฟล์ <input type="file" accept="application/json" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} /></label>
      </div>
    </section>
  );
}

function Editor({ versionId }: { versionId: string }) {
  const [v, setV] = useState<Version | null>(null);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [edges, setEdges] = useState<FlowEdge[]>([]);
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [me, setMe] = useState<string>('');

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
    }
    setDirty(false);
  }, [versionId]);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);

  const editable = v?.status === 'draft' && v.lock?.username === me;
  const body = useMemo(() => fromFlow(nodes, edges, (v?.body as WorkflowBody | undefined)?.screens), [nodes, edges, v]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      setMsg(null);
      await fn();
      setMsg({ text: label });
    } catch (e) {
      setMsg({ text: e instanceof ApiError && e.status === 409 ? `${e.message} — โหลดใหม่เพื่อดูฉบับล่าสุด` : (e as Error).message, error: true });
    }
  };
  const save = () => run('บันทึกแล้ว', async () => {
    const saved = await api<Version>('PUT', `/api/versions/${versionId}`, { body, rowVersion: v!.rowVersion });
    setV({ ...v!, rowVersion: saved.rowVersion, body });
    setDirty(false);
  });
  const validate = () => run('ตรวจแล้ว', async () => {
    if (dirty) await save();
    setProblems((await api('POST', `/api/versions/${versionId}/validate`)).problems);
  });
  const submit = () => run('ส่งขออนุมัติแล้ว', async () => {
    if (dirty) throw new Error('บันทึกก่อนส่ง');
    const title = window.prompt('ชื่อคำขอเปลี่ยนแปลง', `${v!.key} v${v!.version}`);
    if (!title) return;
    await api('POST', `/api/versions/${versionId}/submit`, { title });
    await load();
  });
  const exportFile = () => run('ส่งออกแล้ว', async () => {
    const file = await api('GET', `/api/versions/${versionId}/export`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    a.download = `${file.key}-v${file.version}.json`;
    a.click();
  });

  const addNode = (type: WorkflowNode['type']) => {
    const id = uniqueId(type, nodes.map((n) => n.id));
    const node = { id, type, ...(type === 'timer' ? { durationMs: 86_400_000 } : {}), ...(type === 'join' ? { policy: 'all' } : {}), ...(type === 'service' ? { handler: '' } : {}) } as WorkflowNode;
    setNodes((ns) => [...ns, { id, position: { x: 120 + ns.length * 30, y: 260 + ns.length * 10 }, data: { node, label: nodeLabel(node) }, className: `wf-node wf-${type}`, sourcePosition: Position.Right, targetPosition: Position.Left }]);
    setSelected({ kind: 'node', id });
    setDirty(true);
  };
  const onConnect = useCallback((c: Connection) => {
    setEdges((es) => addEdge({ ...c, id: uniqueId('e', es.map((e) => e.id)), data: { edge: { id: '', from: c.source, to: c.target } } }, es) as FlowEdge[]);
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
    return <section className="pad"><h2>หน้าจอ {v.key} v{v.version} ({v.status})</h2><pre>{JSON.stringify(v.body, null, 2)}</pre></section>;
  }
  return (
    <div className="builder">
      <div className="toolbar">
        <a href="#/builder">← รายการ</a>
        <strong>{v.key} v{v.version}</strong>
        <span className={`badge ${v.status}`}>{v.status}</span>
        {v.lock && v.lock.username !== me && <span className="badge warn">{v.lock.username} กำลังแก้ไข (อ่านอย่างเดียว)</span>}
        {editable && NODE_TYPES.map((t) => <button key={t.type} onClick={() => addNode(t.type)}>+ {t.th}</button>)}
        <span className="spacer" />
        {editable && <button onClick={save} disabled={!dirty}>บันทึก{dirty ? ' *' : ''}</button>}
        <button onClick={validate}>ตรวจความถูกต้อง</button>
        {editable && <button className="primary" onClick={submit}>ส่งขออนุมัติ</button>}
        <button onClick={exportFile}>ส่งออก</button>
      </div>
      {msg && <p className={msg.error ? 'error bar' : 'ok bar'}>{msg.text}</p>}
      <div className="canvas-area">
        <div className="canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={(c) => { setNodes((ns) => c.applyTo(ns) as FlowNode[]); if (editable) setDirty(true); }}
            onEdgesChange={(c) => { setEdges((es) => c.applyTo(es) as FlowEdge[]); if (editable) setDirty(true); }}
            onConnect={editable ? onConnect : undefined}
            onNodeClick={(_, n) => setSelected({ kind: 'node', id: n.id })}
            onEdgeClick={(_, e) => setSelected({ kind: 'edge', id: e.id })}
            onPaneClick={() => setSelected(null)}
            nodesDraggable={editable}
            nodesConnectable={editable}
            elementsSelectable
            deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
            fitView
          >
            <Background />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <aside className="inspector">
          {selNode && <NodeInspector node={selNode.data.node} disabled={!editable} onChange={patchNode} />}
          {selEdge && <EdgeInspector edge={selEdge.data?.edge} disabled={!editable} onChange={patchEdge} />}
          {!selected && <p className="muted">เลือก Node หรือเส้นเพื่อแก้คุณสมบัติ · ลากจากจุดเชื่อมเพื่อสร้างเส้น · กด Delete เพื่อลบ</p>}
          {problems && (
            <div className={problems.length ? 'problems' : 'ok'}>
              <h4>{problems.length ? `พบ ${problems.length} ปัญหา` : 'ไม่พบปัญหา'}</h4>
              <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function NodeInspector({ node, disabled, onChange }: { node: WorkflowNode; disabled: boolean; onChange: (p: Record<string, unknown>) => void }) {
  const n = node as Record<string, any>;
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
      <p className="muted">id: <code>{node.id}</code> · ชนิด: {node.type}</p>
      {node.type === 'task' && (
        <>
          {text('label', 'ชื่อขั้นตอน')}{text('assignee', 'ทีมที่รับผิดชอบ')}{num('slaMs', 'SLA (ชั่วโมง)', 3_600_000)}
          <Field label="นับ SLA แบบ">
            <select disabled={disabled} value={n.slaCalendar ?? 'elapsed'} onChange={(e) => onChange({ slaCalendar: e.target.value === 'elapsed' ? undefined : e.target.value })}>
              <option value="elapsed">นับเวลาต่อเนื่อง</option>
              <option value="business">นับเฉพาะเวลาทำการ (จ.–ศ. 08:30–16:30 ไม่รวมวันหยุด)</option>
            </select>
          </Field>
          {num('maxVisits', 'ทำซ้ำได้สูงสุด (ครั้ง, ค่าเริ่มต้น 20)')}
          <Field label="เกิน SLA แล้วส่งต่อให้ทีม">
            <input disabled={disabled} placeholder="ไม่ส่งต่อ" value={n.escalateTo ?? ''} onChange={(e) => onChange({ escalateTo: e.target.value || undefined })} />
          </Field>
        </>
      )}
      {node.type === 'service' && <>{text('handler', 'Handler')}{num('maxAttempts', 'จำนวนครั้งที่ลองสูงสุด')}{num('timeoutMs', 'Timeout (วินาที)', 1000)}</>}
      {node.type === 'timer' && num('durationMs', 'รอ (ชั่วโมง)', 3_600_000)}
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

function EdgeInspector({ edge, disabled, onChange }: { edge?: any; disabled: boolean; onChange: (p: Record<string, unknown>) => void }) {
  const [draft, setDraft] = useState(edge?.condition !== undefined ? JSON.stringify(edge.condition) : '');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setDraft(edge?.condition !== undefined ? JSON.stringify(edge.condition) : ''), [edge?.id]);
  if (!edge) return null;
  return (
    <div>
      <h4>เส้นทาง {edge.from} → {edge.to}</h4>
      <Field label="เป็นทางค่าเริ่มต้นของทางเลือก">
        <input type="checkbox" disabled={disabled} checked={!!edge.default} onChange={(e) => onChange({ default: e.target.checked })} />
      </Field>
      <Field label='เงื่อนไข (JSON Logic) เช่น {"==":[{"var":"c_approve.decision"},"approved"]}'>
        <textarea disabled={disabled} rows={4} value={draft} onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (!draft.trim()) { setErr(null); onChange({ condition: undefined }); return; }
            try { onChange({ condition: JSON.parse(draft) }); setErr(null); } catch { setErr('JSON ไม่ถูกต้อง'); }
          }} />
      </Field>
      {err && <p className="error">{err}</p>}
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
