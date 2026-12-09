import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, download, upload } from '../api';
import { ScreenRenderer, screenCss, type FileApi } from '../../../src/ui/renderer';
import { ComponentRegistry } from '../../../src/ui/registry';
import type { ScreenProjection } from '../../../src/ui/types';

interface Item { taskId: string; instanceId: string; nodeId: string; workflowKey: string; label: string | null; team: string | null; claimedBy: string | null; dueAt: string | null; slaState: string }
interface Comment { id: string; author: string; body: string; at: string }

const registry = new ComponentRegistry();
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

function setPath(obj: Record<string, any>, path: string, value: unknown) {
  const parts = path.split('.');
  let o = obj;
  for (const p of parts.slice(0, -1)) o = o[p] ??= {};
  o[parts.at(-1)!] = value;
}

export function Inbox() {
  const [view, setView] = useState<'mine' | 'team'>('team');
  const [items, setItems] = useState<Item[]>([]);
  const [me, setMe] = useState('');
  const [open, setOpen] = useState<Item | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => {
    const [list, who] = await Promise.all([api<Item[]>('GET', `/api/tasks${view === 'team' ? '?view=team' : ''}`), api('GET', '/api/me')]);
    setItems(list);
    setMe(who.userId ?? who.username);
  };
  useEffect(() => { load().catch((e) => setMsg(e.message)); }, [view]);

  const act = async (fn: () => Promise<unknown>) => {
    try { setMsg(null); await fn(); await load(); } catch (e) { setMsg((e as Error).message); }
  };
  const [teams, setTeams] = useState<string[]>([]);
  const [startable, setStartable] = useState<{ key: string; name: string; release: number; startTeams: string[] }[]>([]);
  useEffect(() => {
    Promise.all([api('GET', '/api/me'), api<typeof startable>('GET', '/api/workflows')])
      .then(([who, wfs]) => { setTeams(who.teams ?? []); setStartable(wfs); })
      .catch(() => setStartable([]));
  }, []);
  const mineToStart = startable.filter((w) => w.startTeams.some((t) => teams.includes(t)));
  const start = (key: string) => act(async () => {
    await api('POST', `/api/workflows/${key}/instances`, { input: {}, idempotencyKey: crypto.randomUUID() });
    setView('team');
  });

  return (
    <div className="inbox">
      <section className="list">
        <div className="tabs">
          <button className={view === 'team' ? 'active' : ''} onClick={() => setView('team')}>คิวของทีม</button>
          <button className={view === 'mine' ? 'active' : ''} onClick={() => setView('mine')}>งานที่ฉันรับ</button>
        </div>
        {mineToStart.length > 0 && (
          <div className="start-new">
            <span className="muted small">เริ่มงานใหม่:</span>
            {mineToStart.map((w) => <button key={w.key} onClick={() => start(w.key)}>+ {w.name}</button>)}
          </div>
        )}
        {msg && <p className="error">{msg}</p>}
        {items.length === 0 && <p className="muted pad">ไม่มีงาน</p>}
        <ul>
          {items.map((t) => (
            <li key={t.taskId} className={`${open?.taskId === t.taskId ? 'sel' : ''} ${t.slaState === 'breached' ? 'late' : ''}`} onClick={() => setOpen(t)}>
              <strong>{t.label ?? t.nodeId}</strong> <span className="muted">· {t.team}</span>
              <div className="muted small"><code>{t.workflowKey}</code> · {t.nodeId}</div>
              <div className="muted small">กำหนด {fmt(t.dueAt)} {t.slaState === 'breached' && <b className="late">เกิน SLA</b>} {t.claimedBy ? '· มีผู้รับแล้ว' : '· ยังไม่มีผู้รับ'}</div>
            </li>
          ))}
        </ul>
      </section>
      <section className="detail">
        {open ? <TaskDetail key={open.taskId} item={open} onDone={() => { setOpen(null); load(); }} act={act} /> : <p className="muted pad">เลือกงานจากรายการ</p>}
      </section>
      <style>{screenCss}</style>
    </div>
  );
}

function TaskDetail({ item, onDone, act }: { item: Item; onDone: () => void; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [screen, setScreen] = useState<ScreenProjection | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<Array<{ path: string; message: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => {
    api<ScreenProjection>('GET', `/api/tasks/${item.taskId}/screen`).then(setScreen).catch((e) => setMsg(e.message));
    api<Comment[]>('GET', `/api/tasks/${item.taskId}/comments`).then(setComments).catch(() => undefined);
  };
  useEffect(load, [item.taskId]);
  const files = useMemo<FileApi>(() => ({
    list: () => api('GET', `/api/tasks/${item.taskId}/files`),
    upload: (field, file) => upload(`/api/tasks/${item.taskId}/files?field=${encodeURIComponent(field)}&name=${encodeURIComponent(file.name)}`, file),
    open: async (id) => URL.createObjectURL(await download(`/api/tasks/${item.taskId}/files/${id}`)),
  }), [item.taskId]);

  const submit = async (form: HTMLFormElement) => {
    const data: Record<string, any> = {};
    for (const f of screen!.fields.filter((x) => x.mode === 'edit')) {
      const el = form.elements.namedItem(f.path) as HTMLInputElement | HTMLSelectElement | null;
      if (!el) continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') setPath(data, f.path, el.checked);
      else if (el instanceof HTMLInputElement && el.type === 'number') { if (el.value !== '') setPath(data, f.path, Number(el.value)); }
      else if (el instanceof HTMLInputElement && el.dataset.kind === 'file-ids') setPath(data, f.path, JSON.parse(el.value));
      else if (el.value !== '') setPath(data, f.path, el.value);
    }
    try {
      setErrors([]);
      await api('POST', `/api/tasks/${item.taskId}/complete`, { data });
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else setMsg((e as Error).message);
    }
  };

  return (
    <div className="pad">
      <h3>{item.nodeId}</h3>
      <div className="row">
        <button onClick={() => act(() => api('POST', `/api/tasks/${item.taskId}/claim`))}>รับงาน</button>
        <button onClick={() => act(() => api('POST', `/api/tasks/${item.taskId}/release`))}>คืนงานเข้าคิว</button>
        <button onClick={() => { const u = window.prompt('ส่งต่อให้ (username ในทีมเดียวกัน)'); if (u) act(() => api('POST', `/api/tasks/${item.taskId}/delegate`, { username: u })); }}>ส่งต่อ</button>
      </div>
      {msg && <p className="error">{msg}</p>}
      {errors.length > 0 && <ul className="error">{errors.map((e) => <li key={e.path}><code>{e.path}</code>: {e.message}</li>)}</ul>}
      {screen && (
        <div onSubmit={(e) => { e.preventDefault(); submit(e.target as HTMLFormElement); }}>
          <ScreenRenderer projection={screen} registry={registry} files={files} />
        </div>
      )}
      <h4>ความคิดเห็น</h4>
      <ul className="comments">{comments.map((c) => <li key={c.id}><b>{c.author}</b> <span className="muted small">{fmt(c.at)}</span><div>{c.body}</div></li>)}</ul>
      <div className="row">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="เขียนความคิดเห็น" />
        <button disabled={!text.trim()} onClick={async () => { await api('POST', `/api/tasks/${item.taskId}/comments`, { body: text }); setText(''); load(); }}>ส่ง</button>
      </div>
    </div>
  );
}
