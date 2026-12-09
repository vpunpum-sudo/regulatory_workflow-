import { useEffect, useState } from 'react';
import { api } from '../api';

interface CR { id: string; title: string; source: string; requested_by: string; kind: string; key: string; version: number; version_id: string; created_at: string }

export function Reviews() {
  const [rows, setRows] = useState<CR[]>([]);
  const [diff, setDiff] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const load = () => api<CR[]>('GET', '/api/change-requests').then(async (crs) => {
    setRows(crs);
    const d: Record<string, string[]> = {};
    for (const c of crs) d[c.id] = (await api('GET', `/api/change-requests/${c.id}/diff`)).lines;
    setDiff(d);
  }).catch((e) => setMsg({ text: e.message, error: true }));
  useEffect(() => void load(), []);

  const review = async (c: CR, decision: 'approve' | 'reject') => {
    const comment = window.prompt(decision === 'approve' ? 'ความเห็น (ถ้ามี)' : 'เหตุผลที่ไม่อนุมัติ') ?? undefined;
    if (decision === 'reject' && !comment) return;
    try {
      const r = await api('POST', `/api/change-requests/${c.id}/review`, { decision, comment });
      setMsg({ text: decision === 'approve' ? `เผยแพร่แล้ว${r.releaseId ? ' (สร้าง Release ใหม่)' : ''}` : 'ส่งกลับแล้ว' });
      load();
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };

  return (
    <section className="pad">
      <h2>คำขอเปลี่ยนแปลงที่รออนุมัติ</h2>
      {msg && <p className={msg.error ? 'error' : 'ok'}>{msg.text}</p>}
      {rows.length === 0 && <p className="muted">ไม่มีคำขอที่รออยู่</p>}
      {rows.map((c) => (
        <article key={c.id} className="card">
          <h3>{c.title}</h3>
          <p className="muted">{c.kind} <code>{c.key}</code> v{c.version} · ขอโดย {c.requested_by}{c.source === 'ai' ? ' · เสนอโดย AI' : ''}</p>
          <ul className="diff">{(diff[c.id] ?? []).map((l) => <li key={l} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'chg'}>{l}</li>)}</ul>
          <div className="row">
            <a href={`#/builder/${c.version_id}`}>ดูแบบเต็ม</a>
            <span className="spacer" />
            <button onClick={() => review(c, 'reject')}>ไม่อนุมัติ</button>
            <button className="primary" onClick={() => review(c, 'approve')}>อนุมัติและเผยแพร่</button>
          </div>
        </article>
      ))}
    </section>
  );
}
