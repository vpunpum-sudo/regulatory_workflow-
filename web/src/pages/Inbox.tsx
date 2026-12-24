import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Inbox as InboxIcon } from 'lucide-react';
import { useLive } from '../live';
import { api, ApiError, download, upload } from '../api';
import { Annotator } from '../annotate/Annotator';
import { ScreenRenderer, checkForm, collectForm, screenCss, type FileApi } from '../../../src/ui/renderer';
import { useLocale } from '../locale';
import { ComponentRegistry, type ComponentManifest } from '../../../src/ui/registry';
import type { ScreenProjection } from '../../../src/ui/types';
import { FlowProgress, type FlowView } from './FlowProgress';

interface Item { taskId: string; instanceId: string; nodeId: string; workflowKey: string; label: string | null; team: string | null; claimedBy: string | null; dueAt: string | null; createdAt: string; claimedAt: string | null; claimedByName: string | null; slaState: string; deleteBlock: 'not_creator' | 'not_in_box' | 'forwarded' | null }
interface Comment { id: string; author: string; body: string; at: string }

const registry = new ComponentRegistry();
// Published extension components (Scenario E) come from the API.
let extensions: Promise<void> | null = null;
const loadExtensions = () => (extensions ??= api<ComponentManifest[]>('GET', '/api/components')
  .then((list) => { for (const m of list) if (!registry.get(m.key)) registry.register(m); })
  .catch(() => { extensions = null; }));
const fmt = (d: string | null, en = false) => (d ? new Date(d).toLocaleString(en ? 'en-GB' : 'th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** A centred pop-up over the page; Escape or a click outside closes it. */
function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  // Portal to <body>: the page's transition wrapper makes its own stacking context, which put the mobile bottom nav over the dialog.
  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><strong>{title}</strong><button type="button" className="modal-x" aria-label="×" onClick={onClose}>×</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Small picture of the workflow with the step this item is at highlighted; click to enlarge. */
function FlowThumb({ item, en }: { item: Item; en: boolean }) {
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [big, setBig] = useState(false);
  useEffect(() => {
    setFlow(null);
    api<FlowView>('GET', `/api/tasks/${item.taskId}/flow`).then(setFlow).catch(() => undefined);
  }, [item.taskId, item.nodeId]);
  if (!flow) return null;
  const title = en ? 'Where this work item is in the flow' : 'ตำแหน่งของงานนี้ใน Flow';
  return (
    <>
      <button type="button" className="flow-thumb" title={`${title} — ${en ? 'click to enlarge' : 'คลิกเพื่อขยาย'}`} aria-label={title} onClick={() => setBig(true)}>
        <FlowProgress flow={flow} height={120} />
      </button>
      {big && <Modal title={`${title} · ${item.workflowKey}`} wide onClose={() => setBig(false)}><FlowProgress flow={flow} height={460} /></Modal>}
    </>
  );
}

interface AskField { key: string; label: string; required?: boolean; placeholder?: string }
/** In-app replacement for window.prompt: a small form in the page's own dialog. */
function AskDialog({ title, hint, fields, submitLabel, onSubmit, onClose }: { title: string; hint?: string; fields: AskField[]; submitLabel: string; onSubmit: (v: Record<string, string>) => void; onClose: () => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [locale] = useLocale();
  const en = locale === 'en';
  const ok = fields.every((f) => !f.required || (vals[f.key] ?? '').trim());
  const go = () => { if (ok) { onSubmit(Object.fromEntries(fields.map((f) => [f.key, (vals[f.key] ?? '').trim()]))); onClose(); } };
  return (
    <Modal title={title} onClose={onClose}>
      <form className="ooo-form" onSubmit={(e) => { e.preventDefault(); go(); }}>
        {hint && <p className="muted small">{hint}</p>}
        {fields.map((f, i) => (
          <label key={f.key}>{f.label}<input autoFocus={i === 0} value={vals[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} /></label>
        ))}
        <div className="row">
          <button type="submit" className="primary" disabled={!ok}>{submitLabel}</button>
          <button type="button" onClick={onClose}>{en ? 'Cancel' : 'ยกเลิก'}</button>
        </div>
      </form>
    </Modal>
  );
}

interface Ooo { username: string; startsAt: string; endsAt: string; delegate: string | null; note: string | null; active: boolean }
/** datetime-local value (local time) for a Date. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Record a period away and who covers: work I hold is handed over automatically while it runs. */
function OutOfOfficeDialog({ en, current, onClose, onChanged }: { en: boolean; current: Ooo | null; onClose: () => void; onChanged: () => void }) {
  const now = new Date();
  const [from, setFrom] = useState(localInput(current ? new Date(current.startsAt) : now));
  const [to, setTo] = useState(localInput(current ? new Date(current.endsAt) : new Date(now.getTime() + 24 * 3_600_000)));
  const [delegate, setDelegate] = useState(current?.delegate ?? '');
  const [note, setNote] = useState(current?.note ?? '');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      setErr(null);
      await api('PUT', '/api/out-of-office', { startsAt: new Date(from).toISOString(), endsAt: new Date(to).toISOString(), delegate: delegate.trim() || null, note: note.trim() || null });
      onChanged(); onClose();
    } catch (e) { setErr((e as Error).message); }
  };
  const cancel = async () => {
    try { await api('DELETE', '/api/out-of-office'); onChanged(); onClose(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={en ? 'Out of office' : 'แจ้งลา / ไม่อยู่'} onClose={onClose}>
      <div className="ooo-form">
        <p className="muted small">{en
          ? 'While you are away, work you hold is handed to the colleague you name (same team), or returned to the team queue if you name no one.'
          : 'ระหว่างที่คุณไม่อยู่ งานที่คุณรับไว้จะถูกส่งต่อให้เพื่อนร่วมทีมที่ระบุ หรือคืนเข้าคิวของทีมหากไม่ระบุ'}</p>
        <label>{en ? 'From' : 'ตั้งแต่'}<input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>{en ? 'Until' : 'ถึง'}<input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label>{en ? 'Hand over to (username, optional)' : 'ส่งต่องานให้ (username, ไม่บังคับ)'}<input value={delegate} onChange={(e) => setDelegate(e.target.value)} placeholder={en ? 'e.g. somchai' : 'เช่น somchai'} /></label>
        <label>{en ? 'Note (optional)' : 'หมายเหตุ (ไม่บังคับ)'}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
        {err && <p className="error small">{err}</p>}
        <div className="row">
          <button className="primary" onClick={save} disabled={!from || !to}>{en ? 'Save' : 'บันทึก'}</button>
          {current && <button className="danger" onClick={cancel}>{en ? 'Cancel absence' : 'ยกเลิกการลา'}</button>}
        </div>
      </div>
    </Modal>
  );
}

export function Inbox() {
  const [view, setView] = useState<'mine' | 'team'>('team');
  const [items, setItems] = useState<Item[]>([]);
  const [owner, setOwner] = useState<'all' | 'mine' | 'free' | 'others'>('all');
  const [me, setMe] = useState('');
  const [open, setOpen] = useState<Item | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [isAdmin, setIsAdmin] = useState(false);
  const [oooOpen, setOooOpen] = useState(false);
  const [ooo, setOoo] = useState<{ mine: Ooo | null; team: Ooo[] }>({ mine: null, team: [] });
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);
  const loadOoo = () => api<{ mine: Ooo | null; team: Ooo[] }>('GET', '/api/out-of-office').then(setOoo).catch(() => undefined);
  // The open item follows the latest list, so claiming or releasing is reflected at once (buttons, delete state).
  const current = open ? (items.find((i) => i.taskId === open.taskId) ?? open) : null;
  const load = async () => {
    const [list, who] = await Promise.all([api<Item[]>('GET', `/api/tasks${view === 'team' ? '?view=team' : ''}`), api('GET', '/api/me')]);
    setItems(list);
    setPicked((cur) => new Set([...cur].filter((id) => list.some((i) => i.taskId === id))));
    setIsAdmin(Array.isArray(who.roles) && who.roles.includes('platform_admin'));
    setMe(who.userId ?? who.username);
  };
  useEffect(() => { loadExtensions().then(load).catch((e) => setMsg(e.message)); setPicked(new Set()); setBulkMsg(null); }, [view]);
  useEffect(() => { loadOoo(); }, []);
  useLive(() => { load(); loadOoo(); }, true, ['work']);

  const act = async (fn: () => Promise<unknown>) => {
    try { setMsg(null); await fn(); await load(); } catch (e) { setMsg((e as Error).message); }
  };
  const togglePick = (id: string) => setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ownerOf = (i: Item) => (i.claimedBy === me ? 'mine' : i.claimedBy ? 'others' : 'free');
  const shown = owner === 'all' ? items : items.filter((i) => ownerOf(i) === owner);
  const count = (o: 'mine' | 'free' | 'others') => items.filter((i) => ownerOf(i) === o).length;
  const allPicked = shown.length > 0 && shown.every((i) => picked.has(i.taskId));
  const bulk = async (action: 'claim' | 'release' | 'delegate' | 'reroute', extra: Record<string, string> = {}) => {
    try {
      setMsg(null); setBulkMsg(null);
      const res = await api<Array<{ taskId: string; ok: boolean; error?: string }>>('POST', '/api/tasks/bulk', { action, taskIds: [...picked], ...extra });
      const failed = res.filter((r) => !r.ok);
      const name = (id: string) => { const t = items.find((i) => i.taskId === id); return t ? (t.label ?? t.nodeId) : id; };
      setBulkMsg(en
        ? `${res.length - failed.length} of ${res.length} done${failed.length ? `. Not done: ${failed.map((f) => `${name(f.taskId)} (${f.error})`).join('; ')}` : ''}`
        : `สำเร็จ ${res.length - failed.length} จาก ${res.length} รายการ${failed.length ? ` · ไม่สำเร็จ: ${failed.map((f) => `${name(f.taskId)} (${f.error})`).join('; ')}` : ''}`);
      setPicked(new Set(failed.map((f) => f.taskId)));
      await load();
    } catch (e) { setMsg((e as Error).message); }
  };
  const [ask, setAsk] = useState<'delegate' | 'reroute' | null>(null);
  const bulkAsk = (action: 'delegate' | 'reroute') => setAsk(action);
  const [teams, setTeams] = useState<string[]>([]);
  const [startable, setStartable] = useState<{ key: string; name: string; release: number; startTeams: string[] }[] | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [locale] = useLocale();
  const en = locale === 'en';
  useEffect(() => {
    Promise.all([api('GET', '/api/me'), api<NonNullable<typeof startable>>('GET', '/api/workflows')])
      .then(([who, wfs]) => { setTeams(who.teams ?? []); setStartable(wfs); })
      .catch((e) => { setStartable([]); setStartError((e as Error).message); });
  }, []);
  // Workflows whose first task goes to one of my teams come first; the rest of my org unit's
  // published workflows follow, since the server allows any of them (instance.start).
  const all = startable ?? [];
  const mineToStart = all.filter((w) => w.startTeams.some((t) => teams.includes(t)));
  const otherToStart = all.filter((w) => !mineToStart.includes(w));
  const start = (key: string) => act(async () => {
    const r = await api<{ claimedTaskIds: string[] }>('POST', `/api/workflows/${key}/instances`, { input: {}, idempotencyKey: crypto.randomUUID() });
    setPicking(false);
    // The creator holds the first task already, so it is waiting under "my work".
    setView(r.claimedTaskIds?.length ? 'mine' : 'team');
  });
  const startButton = (w: (typeof all)[number]) => (
    <li key={w.key}>
      <button onClick={() => start(w.key)}>+ {w.name}</button>
      <span className="muted small"> <code>{w.key}</code> · {en ? 'first step' : 'ขั้นแรก'}: {w.startTeams.join(', ') || '—'}</span>
    </li>
  );

  return (
    <div className={`inbox${open ? ' has-open' : ''}`}>
      <section className="list">
        <div className="tabs">
          <button className={view === 'team' ? 'active' : ''} onClick={() => setView('team')}>{en ? 'Team queue' : 'คิวของทีม'}</button>
          <button className={view === 'mine' ? 'active' : ''} onClick={() => setView('mine')}>{en ? 'My work' : 'งานที่ฉันรับ'}</button>
        </div>
        <div className="start-new">
          <button className="primary" onClick={() => setPicking(true)} aria-haspopup="dialog">
            + {en ? 'New work item' : 'สร้างงานใหม่'}
          </button>
        </div>
        {picking && (
          <Modal title={en ? 'Choose a flow for the new work item' : 'เลือก Flow สำหรับงานใหม่'} onClose={() => setPicking(false)}>
            <div className="start-picker">
              {startable === null && <p className="muted small">{en ? 'Loading…' : 'กำลังโหลด…'}</p>}
              {startError && <p className="error small">{en ? 'Cannot list workflows' : 'โหลดรายการ workflow ไม่ได้'}: {startError}</p>}
              {startable !== null && !startError && all.length === 0 && (
                <p className="muted small">
                  {en
                    ? 'No published workflow yet. Design one and publish it (approved release) first.'
                    : 'ยังไม่มี workflow ที่เผยแพร่แล้ว ต้องออกแบบและเผยแพร่ (ผ่านการอนุมัติ) ก่อน'}{' '}
                  <a href="#/builder">{en ? 'Open Design' : 'ไปหน้าออกแบบ'}</a>
                </p>
              )}
              {mineToStart.length > 0 && (
                <>
                  <p className="muted small">{en ? 'Starts in my team' : 'เริ่มที่ทีมของฉัน'}</p>
                  <ul className="start-list">{mineToStart.map(startButton)}</ul>
                </>
              )}
              {otherToStart.length > 0 && (
                <>
                  <p className="muted small">{en ? 'Starts in another team' : 'เริ่มที่ทีมอื่น'}</p>
                  <ul className="start-list">{otherToStart.map(startButton)}</ul>
                </>
              )}
            </div>
          </Modal>
        )}
        <div className="ooo-bar">
          <button type="button" onClick={() => setOooOpen(true)}>{ooo.mine ? (en ? 'Out of office: edit' : 'แก้ไขการลา') : (en ? 'Out of office…' : 'แจ้งลา / ไม่อยู่…')}</button>
          {ooo.mine && (
            <span className={ooo.mine.active ? 'warn-text small' : 'muted small'}>
              {ooo.mine.active ? (en ? 'You are away' : 'คุณกำลังลา') : (en ? 'Away from' : 'จะลาตั้งแต่')} {fmt(ooo.mine.active ? ooo.mine.endsAt : ooo.mine.startsAt, en)}
              {ooo.mine.active ? (en ? ' (until)' : ' (ถึง)') : ''} · {ooo.mine.delegate ? (en ? `covered by ${ooo.mine.delegate}` : `ส่งงานให้ ${ooo.mine.delegate}`) : (en ? 'work returns to the queue' : 'งานคืนเข้าคิว')}
            </span>
          )}
          {ooo.team.filter((o) => o.username !== ooo.mine?.username).length > 0 && (
            <span className="muted small">{en ? 'Away in my team: ' : 'เพื่อนร่วมทีมที่ลา: '}{ooo.team.filter((o) => o.username !== ooo.mine?.username).map((o) => `${o.username} (${fmt(o.endsAt, en)})`).join(', ')}</span>
          )}
        </div>
        {ask === 'delegate' && <AskDialog title={en ? `Forward ${picked.size} selected` : `ส่งต่อ ${picked.size} รายการที่เลือก`} hint={en ? 'Name a colleague in the same team.' : 'ระบุเพื่อนร่วมทีมเดียวกัน'} fields={[{ key: 'username', label: en ? 'Username' : 'ชื่อผู้ใช้ (username)', required: true, placeholder: en ? 'e.g. somchai' : 'เช่น somchai' }]} submitLabel={en ? 'Forward' : 'ส่งต่อ'} onSubmit={(v) => void bulk('delegate', { username: v.username! })} onClose={() => setAsk(null)} />}
        {ask === 'reroute' && <AskDialog title={en ? `Move ${picked.size} selected to another team` : `ย้ายทีม ${picked.size} รายการที่เลือก`} fields={[{ key: 'team', label: en ? 'Team (key)' : 'ทีม (key)', required: true }, { key: 'reason', label: en ? 'Reason (required)' : 'เหตุผล (จำเป็นต้องระบุ)', required: true }]} submitLabel={en ? 'Move' : 'ย้ายทีม'} onSubmit={(v) => void bulk('reroute', { team: v.team!, reason: v.reason! })} onClose={() => setAsk(null)} />}
        {oooOpen && <OutOfOfficeDialog en={en} current={ooo.mine} onClose={() => setOooOpen(false)} onChanged={() => { loadOoo(); load(); }} />}
        {view === 'team' && items.length > 0 && (
          <div className="owner-filter" role="group" aria-label={en ? 'Filter by owner' : 'กรองตามผู้รับงาน'}>
            {([['all', en ? 'All team work' : 'งานทีมทั้งหมด', items.length], ['mine', en ? 'Mine' : 'งานของฉัน', count('mine')], ['free', en ? 'Not accepted' : 'ยังไม่มีผู้รับ', count('free')], ['others', en ? 'Taken by others' : 'คนอื่นรับแล้ว', count('others')]] as const).map(([k, label, n]) => (
              <button key={k} type="button" className={owner === k ? 'active' : ''} aria-pressed={owner === k} onClick={() => { setOwner(k); setPicked(new Set()); }}>{label} <span className="muted">({n})</span></button>
            ))}
          </div>
        )}
        {items.length > 0 && (
          <div className="bulk-bar" role="toolbar" aria-label={en ? 'Bulk actions' : 'จัดการหลายรายการ'}>
            <label className="bulk-all"><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(shown.map((i) => i.taskId)))} /> {en ? 'Select all' : 'เลือกทั้งหมด'}</label>
            <span className="muted small">{picked.size > 0 ? (en ? `${picked.size} selected` : `เลือกแล้ว ${picked.size}`) : (en ? 'Tick items to act on several at once' : 'ติ๊กเลือกหลายรายการเพื่อจัดการพร้อมกัน')}</span>
            {picked.size > 0 && (
              <span className="bulk-actions">
                <button onClick={() => bulk('claim')}>{en ? 'Accept' : 'รับงาน'}</button>
                <button onClick={() => bulk('release')}>{en ? 'Return to queue' : 'คืนเข้าคิว'}</button>
                <button onClick={() => bulkAsk('delegate')}>{en ? 'Forward' : 'ส่งต่อ'}</button>
                {isAdmin && <button onClick={() => bulkAsk('reroute')}>{en ? 'Move to team' : 'ย้ายทีม'}</button>}
              </span>
            )}
          </div>
        )}
        {bulkMsg && <p className="muted small pad" role="status">{bulkMsg}</p>}
        {msg && <p className="error">{msg}</p>}
        {shown.length === 0 && <div className="empty-state small"><InboxIcon aria-hidden="true" /><p>{en ? 'No work items' : 'ไม่มีงาน'}</p></div>}
        <ul>
          {shown.map((t) => (
            <li key={t.taskId} className={`${open?.taskId === t.taskId ? 'sel' : ''} ${t.slaState === 'breached' ? 'late' : ''}`} onClick={() => setOpen(t)}>
              <input type="checkbox" className="pick" aria-label={en ? 'Select' : 'เลือก'} checked={picked.has(t.taskId)} onClick={(e) => e.stopPropagation()} onChange={() => togglePick(t.taskId)} />
              <strong>{t.label ?? t.nodeId}</strong> <span className="muted">· {t.team}</span>
              <div className="muted small"><code>{t.workflowKey}</code> · {t.nodeId}</div>
              <div className="muted small">{en ? 'Due' : 'กำหนด'} {fmt(t.dueAt, en)} {t.slaState === 'breached' && <b className="late">{en ? 'SLA breached' : 'เกิน SLA'}</b>}{t.slaState === 'warning' && <b className="warn-text">{en ? 'Due soon' : 'ใกล้ครบกำหนด'}</b>} {t.claimedBy ? (en ? '· accepted' : '· รับงานแล้ว') : (en ? '· not accepted yet' : '· ยังไม่มีผู้รับ')}</div>
              <div className="muted small">{en ? 'Sent' : 'ส่งมาเมื่อ'} {fmt(t.createdAt, en)}{t.claimedAt && <> · {en ? 'accepted' : 'รับเมื่อ'} {fmt(t.claimedAt, en)}</>}</div>
            </li>
          ))}
        </ul>
      </section>
      <section className="detail">
        {open && <button className="back-to-list" onClick={() => setOpen(null)}>{en ? '← Back to list' : '← กลับไปที่รายการ'}</button>}
        {current ? <TaskDetail key={current.taskId} item={current} me={me} onDone={() => { setOpen(null); load(); }} act={act} /> : <div className="empty-state"><InboxIcon aria-hidden="true" /><p>{en ? 'Pick a work item from the list' : 'เลือกงานจากรายการ'}</p></div>}
      </section>
      <style>{screenCss}</style>
    </div>
  );
}

function TaskDetail({ item, me, onDone, act }: { item: Item; me: string; onDone: () => void; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [screen, setScreen] = useState<ScreenProjection | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<Array<{ path: string; message: string }>>([]);
  const [locale] = useLocale();
  const en = locale === 'en';
  const [msg, setMsg] = useState<string | null>(null);
  const formBox = useRef<HTMLDivElement>(null);
  const [draftAt, setDraftAt] = useState<string | null>(null);
  const [teams, setTeams] = useState<Array<{ key: string; name: string }> | undefined>();
  useEffect(() => { api<Array<{ key: string; name: string }>>('GET', '/api/teams').then(setTeams).catch(() => undefined); }, []);
  const load = () => {
    api<ScreenProjection>('GET', `/api/tasks/${item.taskId}/screen`).then((sc) => { setScreen(sc); setDraftAt(sc.draft?.savedAt ?? null); }).catch((e) => setMsg(e.message));
    api<Comment[]>('GET', `/api/tasks/${item.taskId}/comments`).then(setComments).catch(() => undefined);
  };
  useEffect(load, [item.taskId]);
  const files = useMemo<FileApi>(() => ({
    list: () => api('GET', `/api/tasks/${item.taskId}/files`),
    upload: (field, file, replaces) => upload(`/api/tasks/${item.taskId}/files?field=${encodeURIComponent(field)}&name=${encodeURIComponent(file.name)}${replaces ? `&replaces=${encodeURIComponent(replaces)}` : ''}`, file),
    open: async (id) => URL.createObjectURL(await download(`/api/tasks/${item.taskId}/files/${id}`)),
    renderViewer: (file, url, onClose) => (
      <Annotator name={file.name} contentType={file.contentType} url={url} onClose={onClose} api={{
        load: () => api('GET', `/api/tasks/${item.taskId}/files/${file.id}/annotations`),
        save: (layer, baseVersion) => api('PUT', `/api/tasks/${item.taskId}/files/${file.id}/annotations`, { layer, baseVersion }),
      }} />
    ),
  }), [item.taskId]);

  const submit = async (form: HTMLFormElement) => {
    const data = collectForm(form, screen!);
    const local = checkForm(screen!, data, locale);
    if (local.length) { setErrors(local); return; }
    try {
      setErrors([]);
      await api('POST', `/api/tasks/${item.taskId}/complete`, { data });
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else setMsg((e as Error).message);
    }
  };

  // Save what is typed so far; nothing is checked for completeness and the task stays in my box.
  const saveDraft = async () => {
    const form = formBox.current?.querySelector('form');
    if (!form || !screen) return;
    try {
      setMsg(null);
      const r = await api<{ savedAt: string }>('PUT', `/api/tasks/${item.taskId}/draft`, { data: collectForm(form, screen) });
      setDraftAt(r.savedAt);
    } catch (e) {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else setMsg((e as Error).message);
    }
  };
  // Delete: only the creator, while the work item is still in their own box and not forwarded.
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState('');
  const blockText = {
    not_creator: en ? 'Only the person who created this work item can delete it.' : 'ลบได้เฉพาะผู้ที่สร้างงานนี้',
    not_in_box: en ? 'It can be deleted only while it is in your own box. Claim it first.' : 'ลบได้เฉพาะเมื่องานอยู่ในกล่องของคุณ (ต้องรับงานก่อน)',
    forwarded: en ? 'It was already forwarded to the next step, so it can no longer be deleted.' : 'งานถูกส่งต่อไปแล้ว จึงลบไม่ได้อีก',
  };
  const doDelete = async () => {
    try {
      setMsg(null);
      await api('POST', `/api/tasks/${item.taskId}/delete`, { reason });
      onDone();
    } catch (e) { setMsg((e as Error).message); }
  };
  const mine = item.claimedBy === me;
  const [forwarding, setForwarding] = useState(false);
  const canDraft = !!screen && screen.fields.some((f) => f.mode === 'edit') && item.claimedBy === me;

  return (
    <div className="pad">
      <div className="task-head">
        <div className="task-head-main">
          <h3>{item.label ?? item.nodeId}</h3>
          <div className="muted small"><code>{item.workflowKey}</code> · {item.nodeId} · {item.team}</div>
          <dl className="task-times">
            <dt>{en ? 'Sent' : 'ส่งมาเมื่อ'}</dt><dd>{fmt(item.createdAt, en)}</dd>
            <dt>{en ? 'Accepted' : 'รับงานเมื่อ'}</dt>
            <dd>{item.claimedAt ? fmt(item.claimedAt, en) : <span className="muted">{en ? 'not accepted yet' : 'ยังไม่ได้รับงาน'}</span>}</dd>
          </dl>
        </div>
        <FlowThumb item={item} en={en} />
      </div>
      <div className={`ack ${mine ? 'ack-ok' : item.claimedBy ? 'ack-other' : 'ack-wait'}`} role="status">
        {mine && <>✓ {en ? `You accepted this work item on ${fmt(item.claimedAt, en)}` : `คุณรับงานนี้แล้วเมื่อ ${fmt(item.claimedAt, en)}`}</>}
        {!mine && item.claimedBy && <>{en ? `Accepted by ${item.claimedByName ?? '—'} on ${fmt(item.claimedAt, en)}` : `${item.claimedByName ?? '—'} รับงานแล้วเมื่อ ${fmt(item.claimedAt, en)}`}</>}
        {!item.claimedBy && <>{en ? 'Waiting in the team queue. Accept it to start working and let the team know it is taken.' : 'งานรออยู่ในคิวของทีม กด "รับงาน" เพื่อตอบรับว่าได้รับงานแล้วและเริ่มดำเนินการ'}</>}
      </div>
      {forwarding && <AskDialog title={en ? 'Forward this work item' : 'ส่งต่องานนี้'} hint={en ? 'It moves to the colleague you name (same team) and leaves your box.' : 'งานจะย้ายไปที่เพื่อนร่วมทีมที่ระบุ และออกจากกล่องของคุณ'} fields={[{ key: 'username', label: en ? 'Username' : 'ชื่อผู้ใช้ (username)', required: true, placeholder: en ? 'e.g. somchai' : 'เช่น somchai' }]} submitLabel={en ? 'Forward' : 'ส่งต่อ'} onSubmit={(v) => void act(() => api('POST', `/api/tasks/${item.taskId}/delegate`, { username: v.username }))} onClose={() => setForwarding(false)} />}
      <div className="task-actions" role="group" aria-label={en ? 'Work item actions' : 'การจัดการงาน'}>
        <span className="task-actions-title muted small">{en ? 'Actions' : 'จัดการงาน'}</span>
        {!item.claimedBy && <button className="primary" onClick={() => act(() => api('POST', `/api/tasks/${item.taskId}/claim`))}>{en ? 'Accept work item' : 'รับงาน'}</button>}
        {item.claimedBy && <button onClick={() => act(() => api('POST', `/api/tasks/${item.taskId}/release`))}>{en ? 'Return to queue' : 'คืนงานเข้าคิว'}</button>}
        {mine && <button onClick={() => setForwarding(true)}>{en ? 'Forward' : 'ส่งต่อ'}</button>}
      </div>
      <div className="row">
        <button className="danger" disabled={item.deleteBlock !== null} title={item.deleteBlock ? blockText[item.deleteBlock] : undefined} onClick={() => setDeleting(!deleting)}>
          {en ? 'Delete work item' : 'ลบงาน'}
        </button>
        {item.deleteBlock && <span className="muted small">{blockText[item.deleteBlock]}</span>}
      </div>
      {deleting && !item.deleteBlock && (
        <div className="pad">
          <label>
            {en ? 'Reason for deleting (required)' : 'เหตุผลที่ลบงาน (จำเป็นต้องระบุ)'}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} rows={2} />
          </label>
          <div className="row">
            <button className="danger" disabled={!reason.trim()} onClick={doDelete}>{en ? 'Confirm delete' : 'ยืนยันการลบ'}</button>
            <button onClick={() => { setDeleting(false); setReason(''); }}>{en ? 'Cancel' : 'ยกเลิก'}</button>
            <span className="muted small">{en ? 'The history and the reason stay in the audit log.' : 'ประวัติและเหตุผลจะยังเก็บไว้ในบันทึกการตรวจสอบ'}</span>
          </div>
        </div>
      )}
      {msg && <p className="error">{msg}</p>}
      {errors.length > 0 && <ul className="error">{errors.map((e) => <li key={e.path}><code>{e.path}</code>: {e.message}</li>)}</ul>}
      {screen && screen.fields.length === 0 && screen.actions.length === 0 && (
        <p className="error">{locale === 'en' ? 'This screen gives your team no fields or actions. Ask the designer to give your team access.' : 'หน้าจอนี้ไม่ได้ให้สิทธิ์ทีมของคุณ (ไม่มีช่องหรือปุ่มให้ใช้) แจ้งผู้ออกแบบให้เพิ่มสิทธิ์ของทีม'}</p>
      )}
      {screen && (
        <div key={`${item.taskId}:${screen.key}:${screen.version}`} ref={formBox} onSubmit={(e) => { e.preventDefault(); submit(e.target as HTMLFormElement); }} onInput={() => { if (errors.length) setErrors([]); }}>
          <ScreenRenderer projection={screen} registry={registry} files={files} errors={errors} locale={locale} teams={teams} />
        </div>
      )}
      {canDraft && (
        <div className="row">
          <button type="button" onClick={saveDraft}>{en ? 'Save draft' : 'บันทึกฉบับร่าง'}</button>
          <span className="muted small">
            {draftAt
              ? (en ? `Draft saved ${fmt(draftAt, en)}. It is kept in your box until you submit.` : `บันทึกฉบับร่างเมื่อ ${fmt(draftAt, en)} ยังอยู่ในกล่องของคุณจนกว่าจะส่งต่อ`)
              : (en ? 'Saves what you have typed without checking it or forwarding the work.' : 'เก็บสิ่งที่กรอกไว้โดยยังไม่ตรวจความครบถ้วนและยังไม่ส่งต่อ')}
          </span>
        </div>
      )}
      <h4>{en ? 'Comments' : 'ความคิดเห็น'}</h4>
      <ul className="comments">{comments.map((c) => <li key={c.id}><b>{c.author}</b> <span className="muted small">{fmt(c.at, en)}</span><div>{c.body}</div></li>)}</ul>
      <div className="row">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={en ? 'Write a comment' : 'เขียนความคิดเห็น'} />
        <button disabled={!text.trim()} onClick={async () => { await api('POST', `/api/tasks/${item.taskId}/comments`, { body: text }); setText(''); load(); }}>{en ? 'Send' : 'ส่ง'}</button>
      </div>
    </div>
  );
}
