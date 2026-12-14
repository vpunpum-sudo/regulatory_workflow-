import { Fragment, createContext, useContext, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import type { ComponentRegistry } from './registry.js';
import { EMAIL_PATTERN, NATIONAL_ID_PATTERN, PHONE_PATTERN, URL_PATTERN, formatNationalId, isThaiNationalId } from './formats.js';
import { computedValue, getPath, shownOn } from './screen.js';
import { MapDrawControl, MapPointControl } from './map.js';
import { STATIC_COMPONENTS, type Device, type ScreenProjection } from './types.js';

/**
 * Renderer: draws a server projection on a 12-column CSS grid. One markup serves all three
 * devices; container queries (the width of the screen's own box, not the window) pick each cell's
 * placement from CSS custom properties, so the Screen Designer preview shows each device exactly. Components a device
 * does not support show a notice there instead of the control.
 */

export const BREAKPOINTS = { tablet: 768, desktop: 1200 } as const;

export const screenCss = `
.wf-host { container-type: inline-size; }
.wf-screen { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 12px 16px; font-family: system-ui, sans-serif; }
.wf-cell { grid-column: var(--m-col) / span var(--m-span); display: flex; flex-direction: column; gap: 4px; }
@container (min-width: ${BREAKPOINTS.tablet}px) { .wf-cell { grid-column: var(--t-col) / span var(--t-span); } }
@container (min-width: ${BREAKPOINTS.desktop}px) { .wf-cell { grid-column: var(--d-col) / span var(--d-span); } }
.wf-cell[hidden] { display: none; }
.wf-chart { display: flex; flex-direction: column; gap: 6px; }
.wf-bar { display: grid; grid-template-columns: minmax(80px, 30%) 1fr auto; gap: 8px; align-items: center; font-size: 14px; }
.wf-bar-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wf-bar-track { background: rgba(127,127,127,.15); border-radius: 4px; height: 14px; overflow: hidden; }
.wf-bar-fill { display: block; height: 100%; background: #2f6fde; border-radius: 4px; }
.wf-bar-value { font-variant-numeric: tabular-nums; }
.wf-new-version { cursor: pointer; margin-left: 6px; }
.wf-versions { margin: 2px 0 4px; font-size: 14px; }
.wf-table-search { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
.wf-table-search input { flex: 1; max-width: 320px; }
.wf-cell label { font-size: 14px; color: var(--ink-2, #333); }
.wf-cell .req { color: #b00020; }
.wf-cell input, .wf-cell select, .wf-cell textarea { font: inherit; padding: 6px 8px; border: 1px solid #999; border-radius: 4px; }
.wf-cell input[type=checkbox] { align-self: flex-start; }
.wf-cell .ro { padding: 6px 0; color: var(--ink, #111); }
.wf-cell .na { font-size: 13px; color: var(--ink-2, #666); }
.wf-cell .only-t { display: none; }
@container (min-width: ${BREAKPOINTS.tablet}px) { .wf-cell .not-m { display: none; } .wf-cell .only-t { display: block; } }
.wf-actions { grid-column: 1 / -1; display: flex; gap: 8px; }
.wf-files ul { list-style: none; margin: 0 0 6px; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.wf-link { background: none; border: 0; padding: 0 4px; color: #1f5fbf; text-decoration: underline; cursor: pointer; font: inherit; }
.wf-error { color: #b00020; font-size: 13px; }
.wf-viewer { position: fixed; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; z-index: 50; }
.wf-viewer-box { background: #fff; width: min(1100px, 94vw); height: 90vh; display: flex; flex-direction: column; border-radius: 6px; overflow: hidden; }
.wf-viewer-bar { display: flex; gap: 12px; align-items: center; padding: 8px 12px; border-bottom: 1px solid #ddd; }
.wf-viewer-spacer { flex: 1; }
.wf-viewer-pdf { flex: 1; border: 0; width: 100%; }
.wf-viewer-img { flex: 1; min-height: 0; object-fit: contain; width: 100%; background: #f4f4f4; }
.wf-map-wrap { position: relative; }
.wf-map { height: 320px; border: 1px solid #bbb; border-radius: 4px; }
.wf-map-msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(255,255,255,.8); font-size: 14px; }
.wf-map-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 4px 0; }
.wf-map-row input { flex: 1; min-width: 220px; }
.wf-map-row button { font: inherit; padding: 4px 10px; border: 1px solid #999; border-radius: 4px; background: #fff; cursor: pointer; }
.wf-map-row button.wf-on { background: #1f5fbf; color: #fff; border-color: #1f5fbf; }
.wf-features { margin: 6px 0 0; padding-left: 20px; font-size: 14px; }
.wf-measure { color: #1f5fbf; }
.wf-total { font-weight: 600; font-size: 14px; margin-top: 4px; }
.wf-cell.wf-invalid input, .wf-cell.wf-invalid select, .wf-cell.wf-invalid textarea { border-color: #b00020; }
.wf-radio { display: flex; flex-direction: column; gap: 4px; } .wf-radio.wf-inline { flex-direction: row; flex-wrap: wrap; gap: 16px; }
.wf-radio label { font-size: 15px; color: var(--ink, #111); }
.wf-date { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.wf-table table { border-collapse: collapse; width: 100%; font-size: 14px; }
.wf-table th, .wf-table td { border: 1px solid var(--line-strong, #ccc); padding: 4px 6px; text-align: left; }
.wf-table td input { width: 100%; box-sizing: border-box; }
.wf-computed { font-weight: 600; }
.wf-signature canvas { width: 100%; max-width: 600px; border: 1px dashed #999; border-radius: 4px; background: #fff; touch-action: none; display: block; }
.wf-signature-img { max-width: 300px; background: #fff; border: 1px solid #ccc; border-radius: 4px; }
.wf-image { max-width: 100%; object-fit: contain; align-self: flex-start; }
.wf-table td select{ width: 100%; box-sizing: border-box; }
@container (max-width: 767px) { .wf-cards table, .wf-cards tbody, .wf-cards tr, .wf-cards td { display: block; } .wf-cards thead { display: none; } .wf-cards tr { border: 1px solid var(--line-strong, #ccc); border-radius: 6px; margin-bottom: 8px; padding: 4px; } .wf-cards td { border: 0; } .wf-cards td[data-label]::before { content: attr(data-label); display: block; font-size: 13px; color: var(--ink-2, #666); } }
.wf-section { grid-column: 1 / -1; border: 1px solid var(--line-strong, #ccc); border-radius: 6px; padding: 8px 12px; }
.wf-section[hidden] { display: none; }
.wf-section summary, .wf-section-head { cursor: pointer; font-weight: 600; font-size: 16px; margin-bottom: 8px; }
.wf-section-head { cursor: default; }
.wf-nested { margin-top: 4px; }
.wf-cell.wf-static { grid-column: var(--m-col) / span var(--m-span); }
.wf-heading { margin: 8px 0 0; } .wf-heading-large { font-size: 22px; } .wf-heading-medium { font-size: 18px; } .wf-heading-small { font-size: 15px; }
.wf-divider { width: 100%; border: 0; border-top: 1px solid var(--line-strong, #bbb); margin: 8px 0; }
.wf-help { margin: 0; padding: 6px 10px; border-left: 3px solid #2f6fde; background: rgba(47,111,222,.08); font-size: 14px; }
.wf-help-warning { border-left-color: #b26a00; background: rgba(178,106,0,.1); }
.wf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.wf-pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.wf-cell textarea { resize: vertical; min-height: 4em; }
.wf-cell.wf-selected { outline: 2px solid #1f5fbf; outline-offset: 4px; border-radius: 4px; }
`;

type Field = ScreenProjection['fields'][number];

/** Attachments for doc.file fields, supplied by the page that shows a task (none in previews). */
export interface FileMeta { id: string; name: string; contentType: string; size: number; fieldPath: string; version?: number; replacesId?: string | null }
export interface FileApi {
  list(): Promise<FileMeta[]>;
  /** `replaces`: upload a new version of that file (doc.file with config.versions). */
  upload(fieldPath: string, file: File, replaces?: string): Promise<FileMeta>;
  /** Object URL of the file's bytes, for the viewer. */
  open(id: string): Promise<string>;
  /** A richer viewer (e.g. with annotations, AT-35); without it the plain viewer is used. */
  renderViewer?(file: FileMeta, url: string, onClose: () => void): ReactNode;
}
const Files = createContext<FileApi | null>(null);

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function Viewer({ file, url, onClose }: { file: FileMeta; url: string; onClose: () => void }) {
  return (
    <div className="wf-viewer" role="dialog" aria-label={file.name} onClick={onClose}>
      <div className="wf-viewer-box" onClick={(e) => e.stopPropagation()}>
        <div className="wf-viewer-bar"><strong>{file.name}</strong><span className="wf-viewer-spacer" /><a href={url} download={file.name}>ดาวน์โหลด</a><button type="button" onClick={onClose}>ปิด</button></div>
        {file.contentType === 'application/pdf'
          ? <iframe title={file.name} src={url} className="wf-viewer-pdf" />
          : <img alt={file.name} src={url} className="wf-viewer-img" />}
      </div>
    </div>
  );
}

/** doc.file: upload (edit), list and view (read and edit). The value is the list of file ids. */
function FileControl({ f }: { f: Field }) {
  const files = useContext(Files);
  const initial = Array.isArray(f.value) ? (f.value as string[]) : [];
  const [ids, setIds] = useState<string[]>(initial);
  const [meta, setMeta] = useState<Record<string, FileMeta>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ file: FileMeta; url: string } | null>(null);
  useEffect(() => {
    files?.list().then((all) => setMeta(Object.fromEntries(all.map((m) => [m.id, m])))).catch(() => undefined);
  }, [files]);
  useEffect(() => () => { if (viewing) URL.revokeObjectURL(viewing.url); }, [viewing]);
  const accept = Array.isArray(f.config.accept) ? (f.config.accept as string[]).join(',') : 'application/pdf,image/png,image/jpeg';
  const id = `f-${f.path}`;
  if (!files) return f.mode === 'edit' ? <input id={id} type="file" disabled /> : <div className="ro" id={id}>{ids.length ? `${ids.length} ไฟล์` : '—'}</div>;
  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true); setError(null);
    try {
      for (const file of [...list]) {
        const m = await files.upload(f.path, file);
        setMeta((x) => ({ ...x, [m.id]: m }));
        setIds((x) => [...x, m.id]);
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const replace = async (old: string, list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const m = await files.upload(f.path, file, old);
      setMeta((x) => ({ ...x, [m.id]: m }));
      setIds((x) => x.map((y) => (y === old ? m.id : y)));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  // Earlier versions of a file, newest first (the list holds them when the field keeps versions).
  const olderThan = (m: FileMeta) => {
    const out: FileMeta[] = [];
    for (let cur = m.replacesId ? meta[m.replacesId] : undefined; cur && out.length < 50; cur = cur.replacesId ? meta[cur.replacesId] : undefined) out.push(cur);
    return out;
  };
  const versions = f.config.versions === true;
  const view = async (m: FileMeta) => {
    try { setViewing({ file: m, url: await files.open(m.id) }); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="wf-files" id={id} data-path={f.path}>
      {f.mode === 'edit' && <input type="hidden" name={f.path} value={JSON.stringify(ids)} data-kind="file-ids" />}
      <ul>
        {ids.map((x) => {
          const m = meta[x];
          return (
            <li key={x}>
              {m ? <button type="button" className="wf-link" onClick={() => view(m)}>{m.name}</button> : <span className="na">ไฟล์ที่ไม่มีสิทธิ์ดู</span>}
              {m && <span className="na"> · {kb(m.size)}</span>}
              {m && versions && <span className="na"> · ฉบับที่ {m.version ?? 1}</span>}
              {m && versions && f.mode === 'edit' && (
                <label className="wf-link wf-new-version">อัปโหลดฉบับใหม่
                  <input type="file" accept={accept} hidden aria-label={`อัปโหลดฉบับใหม่ของ ${m.name}`} disabled={busy}
                    onChange={(e) => { void replace(x, e.target.files); e.target.value = ''; }} />
                </label>
              )}
              {m && versions && olderThan(m).length > 0 && (
                <details className="wf-versions"><summary>ฉบับก่อนหน้า ({olderThan(m).length})</summary>
                  <ul>{olderThan(m).map((o) => (
                    <li key={o.id}><button type="button" className="wf-link" onClick={() => view(o)}>ฉบับที่ {o.version ?? 1}: {o.name}</button><span className="na"> · {kb(o.size)}</span></li>
                  ))}</ul>
                </details>
              )}
              {f.mode === 'edit' && <button type="button" className="wf-link" aria-label={`เอาออก ${m?.name ?? ''}`} onClick={() => setIds((y) => y.filter((z) => z !== x))}>เอาออก</button>}
            </li>
          );
        })}
        {!ids.length && f.mode === 'read' && <li className="na">ไม่มีไฟล์แนบ</li>}
      </ul>
      {f.mode === 'edit' && <input type="file" multiple accept={accept} aria-label={`แนบไฟล์ ${f.label.th}`} disabled={busy} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />}
      {busy && <span className="na">กำลังอัปโหลด…</span>}
      {error && <span className="wf-error">{error}</span>}
      {viewing && (files.renderViewer
        ? files.renderViewer(viewing.file, viewing.url, () => setViewing(null))
        : <Viewer file={viewing.file} url={viewing.url} onClose={() => setViewing(null)} />)}
    </div>
  );
}

const show = (v: unknown) =>
  v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

export type Locale = 'th' | 'en';
const Ctx = createContext<{ locale: Locale; live: Record<string, unknown> | null; teams?: Array<{ key: string; name: string }> }>({ locale: 'th', live: null });
export const labelOf = (l: { th: string; en?: string }, locale: Locale) => (locale === 'en' && l.en ? l.en : l.th);

const TEXT = {
  th: { required: 'ต้องกรอก', addRow: '+ เพิ่มแถว', remove: 'ลบ', noRows: 'ไม่มีข้อมูล', search: 'ค้นหาในตาราง', noMatch: 'ไม่พบแถวที่ตรงกับคำค้น', shown: (n: number, of: number) => `แสดง ${n} จาก ${of} แถว`, onlyLarge: 'ใช้งานได้บนแท็บเล็ตหรือคอมพิวเตอร์เท่านั้น', number: 'ต้องเป็นตัวเลข', minRows: (n: number) => `ต้องมีอย่างน้อย ${n} แถว`, minLength: (n: number) => `ต้องมีอย่างน้อย ${n} ตัวอักษร`, maxLength: (n: number) => `ไม่เกิน ${n} ตัวอักษร`, pattern: 'รูปแบบไม่ถูกต้อง', rowRequired: 'กรอกช่องที่จำเป็นในทุกแถว', minSelected: (n: number) => `เลือกอย่างน้อย ${n} ข้อ`, maxSelected: (n: number) => `เลือกได้ไม่เกิน ${n} ข้อ`, email: 'อีเมลไม่ถูกต้อง เช่น name@example.com', phone: 'เบอร์โทรไม่ถูกต้อง ใส่ตัวเลข 9-10 หลักขึ้นต้นด้วย 0 หรือ +66', url: 'ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://', nationalId: 'เลขบัตรประชาชนไม่ถูกต้อง (13 หลัก)', min: (n: number) => `ต้องไม่น้อยกว่า ${n}`, max: (n: number) => `ต้องไม่เกิน ${n}` },
  en: { required: 'Required', addRow: '+ Add row', remove: 'Remove', noRows: 'No rows', search: 'Search table', noMatch: 'No rows match the search', shown: (n: number, of: number) => `Showing ${n} of ${of} rows`, onlyLarge: 'Available on tablet or desktop only', number: 'Must be a number', minRows: (n: number) => `At least ${n} rows`, minLength: (n: number) => `At least ${n} characters`, maxLength: (n: number) => `At most ${n} characters`, pattern: 'Invalid format', rowRequired: 'Fill in the required columns in every row', minSelected: (n: number) => `Choose at least ${n}`, maxSelected: (n: number) => `Choose at most ${n}`, email: 'Invalid email, e.g. name@example.com', phone: 'Invalid phone number: 9-10 digits starting with 0, or +66', url: 'The link must start with http:// or https://', nationalId: 'Invalid national ID (13 digits)', min: (n: number) => `Must be at least ${n}`, max: (n: number) => `Must be at most ${n}` },
};

/** Thailand has one offset all year (no daylight saving), so local Thai time is UTC+7. */
const TH_OFFSET_MS = 7 * 3600_000;

/** Date and time in Thai time, with the Buddhist year unless the calendar is gregorian. */
export function formatDateTime(iso: unknown, calendar: unknown = 'buddhist', locale: Locale = 'th'): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(iso as string)) return '—';
  const tag = calendar === 'gregorian' ? (locale === 'th' ? 'th-TH-u-ca-gregory' : 'en-GB') : (locale === 'th' ? 'th-TH-u-ca-buddhist' : 'en-GB-u-ca-buddhist');
  const text = d.toLocaleString(tag, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Bangkok' });
  return locale === 'th' ? `${text} น.` : text;
}

/** Stored value -> what a datetime-local input shows (Thai wall-clock time, minutes). */
export function toThaiLocal(iso: unknown): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + TH_OFFSET_MS).toISOString().slice(0, 16);
}

/** datetime-local input value -> stored value with the Thai offset. */
export function fromThaiLocal(v: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? `${v}:00+07:00` : '';
}

/** Thai date with the Buddhist year (th-TH uses the Buddhist calendar), or the Gregorian date. */
export function formatDate(iso: unknown, calendar: unknown = 'buddhist', locale: Locale = 'th'): string {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '—';
  const d = new Date(`${iso}T00:00:00Z`);
  const tag = calendar === 'gregorian' ? (locale === 'th' ? 'th-TH-u-ca-gregory' : 'en-GB') : (locale === 'th' ? 'th-TH-u-ca-buddhist' : 'en-GB-u-ca-buddhist');
  return d.toLocaleDateString(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

type Option = { value: string; label: string };
type Column = { key: string; label: string; type?: 'text' | 'number' | 'date' | 'select' | 'checkbox'; min?: number; max?: number; required?: boolean; options?: Option[] };

/** Table search: every word must appear in some column of the row (case and spacing ignored). */
export function rowMatches(row: Record<string, unknown>, columns: Array<{ key: string }>, query: string): boolean {
  const words = query.toLocaleLowerCase('th').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = columns.map((c) => (row[c.key] === undefined || row[c.key] === null ? '' : String(row[c.key]))).join(' ').toLocaleLowerCase('th');
  return words.every((w) => text.includes(w));
}

/** One cell of an editable table / repeating group, by column type. */
function CellInput({ c, row, value, onChange, locale }: { c: Column; row: number; value: unknown; onChange: (v: string | boolean) => void; locale: Locale }) {
  const aria = `${c.label} ${locale === 'en' ? 'row' : 'แถว'} ${row + 1}`;
  if (c.type === 'checkbox') return <input aria-label={aria} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (c.type === 'select') return (
    <select aria-label={aria} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {(c.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  return <input aria-label={aria} type={c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text'} min={c.min} max={c.max} value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
}

function TableControl({ f }: { f: Field }) {
  const { locale } = useContext(Ctx);
  const t = TEXT[locale];
  const cols = (f.config.columns as Column[] | undefined) ?? [];
  const max = typeof f.config.maxRows === 'number' ? f.config.maxRows : 500;
  const [rows, setRows] = useState<Array<Record<string, unknown>>>(Array.isArray(f.value) ? (f.value as Array<Record<string, unknown>>) : []);
  const edit = f.mode === 'edit';
  const [query, setQuery] = useState('');
  // Search only narrows what is on screen; the field's value is always every row.
  const visible = rows.map((r, i) => [r, i] as const).filter(([r]) => !f.config.searchable || rowMatches(r, cols, query));
  const set = (i: number, c: Column, raw: string | boolean) => setRows((r) => r.map((row, j) => {
    if (j !== i) return row;
    const next = { ...row };
    if (raw === '') delete next[c.key];
    else next[c.key] = c.type === 'number' ? Number(raw) : raw;
    return next;
  }));
  return (
    <div className={`wf-table${f.config.display === 'cards' ? ' wf-cards' : ''}`} id={`f-${f.path}`} data-path={f.path}>
      {edit && <input type="hidden" name={f.path} data-kind="json" value={JSON.stringify(rows)} />}
      {f.config.searchable === true && (
        <div className="wf-table-search">
          <input type="search" aria-label={`${t.search}: ${labelOf(f.label, locale)}`} placeholder={t.search} value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); /* searching never sends the form */ }} />
          {query.trim() !== '' && <span className="na" role="status">{t.shown(visible.length, rows.length)}</span>}
        </div>
      )}
      <table>
        <thead><tr><th>#</th>{cols.map((c) => <th key={c.key}>{c.label}</th>)}{edit && <th />}</tr></thead>
        <tbody>
          {visible.map(([r, i]) => (
            <tr key={i}>
              <td>{i + 1}</td>
              {cols.map((c) => (
                <td key={c.key} data-label={f.config.display === 'cards' ? c.label : undefined}>
                  {edit
                    ? <CellInput c={c} row={i} value={r[c.key]} onChange={(v) => set(i, c, v)} locale={locale} />
                    : c.type === 'select' ? (c.options?.find((o) => o.value === r[c.key])?.label ?? show(r[c.key]))
                      : c.type === 'checkbox' ? (r[c.key] === true ? '✓' : r[c.key] === false ? '✗' : '—')
                        : c.type === 'date' ? formatDate(r[c.key], 'buddhist', locale)
                          : show(r[c.key])}
                </td>
              ))}
              {edit && <td><button type="button" className="wf-link" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>{t.remove}</button></td>}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={cols.length + 2} className="na">{t.noRows}</td></tr>}
          {rows.length > 0 && !visible.length && <tr><td colSpan={cols.length + 2} className="na">{t.noMatch}</td></tr>}
        </tbody>
      </table>
      {edit && <button type="button" className="wf-link" disabled={rows.length >= max} onClick={() => setRows((x) => [...x, {}])}>{t.addRow}</button>}
    </div>
  );
}

/** Bars of a chart: rows grouped by the category column, values summed, in first-seen order. */
export function chartBars(rows: unknown, category: string, value: string): Array<{ label: string; total: number }> {
  const out = new Map<string, number>();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const v = row[value];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const label = row[category] === undefined || row[category] === null || row[category] === '' ? '—' : String(row[category]);
    out.set(label, (out.get(label) ?? 0) + v);
  }
  return [...out].map(([label, total]) => ({ label, total }));
}

function ChartControl({ f }: { f: Field }) {
  const { locale, live } = useContext(Ctx);
  const source = f.config.source as string;
  // While the table on this screen is edited, the chart follows it.
  const rows = live && getPath(live, source) !== undefined ? getPath(live, source) : f.value;
  const bars = chartBars(rows, f.config.category as string, f.config.value as string);
  const unit = typeof f.config.unit === 'string' && f.config.unit ? ` ${f.config.unit}` : '';
  if (!bars.length) return <div className="ro na" id={`f-${f.path}`} data-path={f.path}>{TEXT[locale].noRows}</div>;
  const max = Math.max(...bars.map((b) => Math.abs(b.total)), 1);
  const fmt = (n: number) => n.toLocaleString(locale === 'th' ? 'th-TH' : 'en-GB', { maximumFractionDigits: 2 });
  return (
    <div className="wf-chart" id={`f-${f.path}`} data-path={f.path} role="img"
      aria-label={`${labelOf(f.label, locale)}: ${bars.map((b) => `${b.label} ${fmt(b.total)}${unit}`).join(', ')}`}>
      {bars.map((b) => (
        <div className="wf-bar" key={b.label}>
          <span className="wf-bar-label">{b.label}</span>
          <span className="wf-bar-track"><span className="wf-bar-fill" style={{ width: `${(Math.abs(b.total) / max) * 100}%` }} /></span>
          <span className="wf-bar-value">{fmt(b.total)}{unit}</span>
        </div>
      ))}
    </div>
  );
}

function ComputedControl({ f }: { f: Field }) {
  const { live } = useContext(Ctx);
  const v = live ? computedValue(f, live) : f.value;
  const unit = typeof f.config.unit === 'string' ? ` ${f.config.unit}` : '';
  const text = typeof v === 'number' ? v.toLocaleString('th-TH', { maximumFractionDigits: typeof f.config.decimals === 'number' ? f.config.decimals : 2 }) : show(v);
  return <output className="ro wf-computed" id={`f-${f.path}`} data-path={f.path}>{text}{v === null || v === undefined || v === '' ? '' : unit}</output>;
}

/** ext.boq_calculator (Scenario E): route length in metres with the estimated cost beside it. */
function BoqControl({ f }: { f: Field }) {
  const { locale } = useContext(Ctx);
  const [v, setV] = useState(typeof f.value === 'number' ? String(f.value) : '');
  const price = typeof f.config.pricePerMetre === 'number' ? f.config.pricePerMetre : 0;
  const n = v === '' ? null : Number(v);
  const cost = n === null || Number.isNaN(n) ? null : n * price;
  const money = (x: number) => x.toLocaleString('th-TH', { maximumFractionDigits: 2 });
  const costText = cost === null ? '—' : locale === 'th' ? `ประมาณ ${money(cost)} บาท (${money(price)} บาท/ม.)` : `about ${money(cost)} THB (${money(price)} THB/m)`;
  if (f.mode === 'read') {
    return <div className="ro wf-boq" id={`f-${f.path}`} data-path={f.path}>{n === null ? '—' : `${money(n)} ${locale === 'th' ? 'ม.' : 'm'} · ${costText}`}</div>;
  }
  return (
    <div className="wf-boq" data-path={f.path}>
      <input id={`f-${f.path}`} name={f.path} type="number" min={0} step="any" value={v} onChange={(e) => setV(e.target.value)} required={f.required} />
      <output className="na" data-testid="boq-cost">{costText}</output>
    </div>
  );
}


/** Heading, divider and help text: shown from the field's label, hold no value. */
function StaticControl({ f, locale }: { f: Field; locale: Locale }) {
  const text = labelOf(f.label, locale);
  if (f.component === 'core.image') {
    const url = typeof f.config.url === 'string' && /^https:\/\//.test(f.config.url) ? f.config.url : '';
    return url ? <><img className="wf-image" id={`f-${f.path}`} src={url} alt={(f.config.alt as string | undefined) ?? text} style={{ maxHeight: (f.config.maxHeight as number | undefined) ?? 320 }} referrerPolicy="no-referrer" loading="lazy" /><span className="wf-sr">{text}</span></> : <div className="na" id={`f-${f.path}`}>{text}</div>;
  }
  if (f.component === 'core.divider') return <><hr className="wf-divider" id={`f-${f.path}`} /><span className="wf-sr">{text}</span></>;
  if (f.component === 'core.help') return <p className={`wf-help wf-help-${f.config.tone === 'warning' ? 'warning' : 'info'}`} id={`f-${f.path}`} role={f.config.tone === 'warning' ? 'note' : undefined}>{text}</p>;
  return <h3 className={`wf-heading wf-heading-${(f.config.size as string | undefined) ?? 'medium'}`} id={`f-${f.path}`}>{text}</h3>;
}

/** Collapsible group of the fields that follow a core.section field. */
function Section({ f, locale, shown, selected, onSelect, children }: { f: Field; locale: Locale; shown: boolean; selected: boolean; onSelect?: (p: string) => void; children: ReactNode }) {
  const collapsible = f.config.collapsible === true;
  const title = <span id={`f-${f.path}`} className="wf-section-title">{labelOf(f.label, locale)}</span>;
  return (
    <div className={`wf-section${selected ? ' wf-selected' : ''}`} data-path={f.path} hidden={!shown}
      onClickCapture={onSelect ? (e) => { e.preventDefault(); onSelect(f.path); } : undefined}>
      {collapsible
        ? <details open={f.config.collapsed !== true}><summary>{title}</summary><div className="wf-screen wf-nested">{children}</div></details>
        : <><div className="wf-section-head">{title}</div><div className="wf-screen wf-nested">{children}</div></>}
    </div>
  );
}

function Control({ f }: { f: Field }): ReactElement {
  const { locale, teams } = useContext(Ctx);
  const id = `f-${f.path}`;
  if (f.component === 'doc.file') return <FileControl f={f} />;
  if (f.component === 'eng.map_point') return <MapPointControl f={f} />;
  if (f.component === 'eng.map_draw') return <MapDrawControl f={f} />;
  if (f.component === 'core.table') return <TableControl f={f} />;
  if (f.component === 'core.computed') return <ComputedControl f={f} />;
  if (f.component === 'core.chart') return <ChartControl f={f} />;
  if (f.component === 'core.signature') return <SignatureControl f={f} />;
  if (f.component === 'ext.boq_calculator') return <BoqControl f={f} />;
  const options = (f.config.options as Option[] | undefined) ?? [];
  if (f.mode === 'read') {
    const teamName = f.component === 'core.team_picker' ? teams?.find((x) => x.key === f.value)?.name : undefined;
    const text = f.component === 'core.team_picker' ? (teamName || show(f.value))
      : f.component === 'core.date' ? formatDate(f.value, f.config.calendar, locale)
      : f.component === 'core.datetime' ? formatDateTime(f.value, f.config.calendar, locale)
      : f.component === 'core.select' || f.component === 'core.radio' ? (options.find((o) => o.value === f.value)?.label ?? show(f.value))
        : f.component === 'core.multiselect' ? (Array.isArray(f.value) && f.value.length ? f.value.map((v) => options.find((o) => o.value === v)?.label ?? String(v)).join(', ') : '—')
        : f.component === 'core.checkbox' ? (f.value === true ? '✓' : f.value === false ? '✗' : '—')
          : f.component === 'core.number' && typeof f.value === 'number' ? `${f.value.toLocaleString('th-TH')}${f.config.unit ? ` ${f.config.unit}` : ''}`
            : f.component === 'core.national_id' ? formatNationalId(f.value)
              : show(f.value);
    return f.component === 'core.textarea' ? <div className="ro wf-pre" id={id} data-path={f.path}>{text}</div> : <div className="ro" id={id} data-path={f.path}>{text}</div>;
  }
  switch (f.component) {
    case 'core.team_picker': {
      return teams
        ? (
          <select id={id} name={f.path} defaultValue={(f.value as string | undefined) ?? ''} required={f.required}>
            <option value="">—</option>
            {teams.map((x) => <option key={x.key} value={x.key}>{x.name || x.key}</option>)}
          </select>
        )
        : <input id={id} name={f.path} type="text" defaultValue={f.value as string | undefined} required={f.required} maxLength={63} placeholder="team_key" />;
    }
    case 'core.number':
      return <input id={id} name={f.path} type="number" defaultValue={f.value as number | undefined} required={f.required}
        min={f.config.min as number | undefined} max={f.config.max as number | undefined} step={(f.config.step as number | undefined) ?? 'any'} />;
    case 'core.date':
      return <DateInput f={f} />;
    case 'core.datetime':
      return <DateTimeInput f={f} />;
    case 'core.checkbox':
      return <input id={id} name={f.path} type="checkbox" defaultChecked={Boolean(f.value)} />;
    case 'core.select':
      return (
        <select id={id} name={f.path} defaultValue={(f.value as string | undefined) ?? ''} required={f.required}>
          <option value="">{options.length || typeof f.config.reference !== 'string' ? '—' : locale === 'en' ? '— No options in Shared data —' : '— ไม่มีตัวเลือกในข้อมูลกลาง —'}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'core.multiselect': {
      const chosen = Array.isArray(f.value) ? (f.value as string[]) : [];
      return (
        <div id={id} role="group" aria-label={labelOf(f.label, locale)} className={`wf-radio${f.config.inline ? ' wf-inline' : ''}`}>
          {options.length === 0 && typeof f.config.reference === 'string' && <span className="na">{locale === 'en' ? 'No options in Shared data' : 'ไม่มีตัวเลือกในข้อมูลกลาง'}</span>}
          {options.map((o) => (
            <label key={o.value}><input type="checkbox" name={f.path} value={o.value} data-kind="multi" defaultChecked={chosen.includes(o.value)} /> {o.label}</label>
          ))}
        </div>
      );
    }
    case 'core.radio':
      return (
        <div id={id} role="radiogroup" aria-label={labelOf(f.label, locale)} className={`wf-radio${f.config.inline ? ' wf-inline' : ''}`}>
          {options.map((o) => (
            <label key={o.value}><input type="radio" name={f.path} value={o.value} defaultChecked={f.value === o.value} required={f.required} /> {o.label}</label>
          ))}
        </div>
      );
    case 'core.textarea':
      return <textarea id={id} name={f.path} rows={(f.config.rows as number | undefined) ?? 4} defaultValue={f.value as string | undefined} required={f.required}
        minLength={f.config.minLength as number | undefined} maxLength={f.config.maxLength as number | undefined} placeholder={f.config.placeholder as string | undefined} />;
    case 'core.email':
      return <input id={id} name={f.path} type="email" inputMode="email" autoComplete="email" defaultValue={f.value as string | undefined} required={f.required} maxLength={254} placeholder={(f.config.placeholder as string | undefined) ?? 'name@example.com'} />;
    case 'core.phone':
      return <input id={id} name={f.path} type="tel" inputMode="tel" autoComplete="tel" defaultValue={f.value as string | undefined} required={f.required} maxLength={13} placeholder={(f.config.placeholder as string | undefined) ?? '0812345678'} />;
    case 'core.url':
      return <input id={id} name={f.path} type="url" inputMode="url" defaultValue={f.value as string | undefined} required={f.required} maxLength={2048} placeholder={(f.config.placeholder as string | undefined) ?? 'https://'} />;
    case 'core.national_id':
      return <input id={id} name={f.path} type="text" inputMode="numeric" autoComplete="off" defaultValue={f.value as string | undefined} required={f.required} maxLength={13} placeholder="1234567890123" />;
    default:
      return f.config.multiline
        ? <textarea id={id} name={f.path} defaultValue={f.value as string | undefined} required={f.required} maxLength={f.config.maxLength as number | undefined} />
        : <input id={id} name={f.path} type="text" defaultValue={f.value as string | undefined} required={f.required} minLength={f.config.minLength as number | undefined} maxLength={f.config.maxLength as number | undefined} placeholder={f.config.placeholder as string | undefined} />;
  }
}

/** Signature pad: drawn with the pointer or a finger, stored as a PNG data URL in a hidden input. */
function SignatureControl({ f }: { f: Field }) {
  const { locale } = useContext(Ctx);
  const [value, setValue] = useState(typeof f.value === 'string' && /^data:image\/png;base64,/.test(f.value) ? f.value : '');
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const height = (f.config.height as number | undefined) ?? 120;
  if (f.mode === 'read') return value ? <img className="ro wf-signature-img" id={`f-${f.path}`} data-path={f.path} src={value} alt={labelOf(f.label, locale)} /> : <div className="ro" id={`f-${f.path}`} data-path={f.path}>—</div>;
  const pos = (e: PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [(e.clientX - r.left) * (e.currentTarget.width / r.width), (e.clientY - r.top) * (e.currentTarget.height / r.height)] as const; };
  const down = (e: PointerEvent<HTMLCanvasElement>) => { drawing.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); const c = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); c.lineWidth = 2; c.lineCap = 'round'; c.strokeStyle = '#111'; c.beginPath(); c.moveTo(x, y); };
  const move = (e: PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; const c = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); c.lineTo(x, y); c.stroke(); };
  const up = (e: PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; drawing.current = false; setValue(e.currentTarget.toDataURL('image/png')); };
  const clear = () => { const c = canvas.current; c?.getContext('2d')?.clearRect(0, 0, c.width, c.height); setValue(''); };
  return (
    <div className="wf-signature" id={`f-${f.path}`} data-path={f.path}>
      <canvas ref={canvas} width={600} height={height * 2} style={{ height }} aria-label={labelOf(f.label, locale)} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
      <input type="hidden" name={f.path} value={value} />
      <button type="button" className="wf-link" onClick={clear}>{locale === 'en' ? 'Clear' : 'ล้าง'}</button>
    </div>
  );
}

function DateInput({ f }: { f: Field }) {
  const { locale } = useContext(Ctx);
  const [v, setV] = useState((f.value as string | undefined) ?? '');
  return (
    <div className="wf-date">
      <input id={`f-${f.path}`} name={f.path} type="date" value={v} onChange={(e) => setV(e.target.value)} required={f.required}
        min={f.config.min as string | undefined} max={f.config.max as string | undefined} />
      {v && <span className="na" data-testid="date-text">{formatDate(v, f.config.calendar, locale)}</span>}
    </div>
  );
}

function DateTimeInput({ f }: { f: Field }) {
  const { locale } = useContext(Ctx);
  const [v, setV] = useState(toThaiLocal(f.value));
  const stored = fromThaiLocal(v);
  return (
    <div className="wf-date">
      <input id={`f-${f.path}`} type="datetime-local" value={v} onChange={(e) => setV(e.target.value)} required={f.required} />
      <input type="hidden" name={f.path} value={stored} />
      {stored && <span className="na" data-testid="datetime-text">{formatDateTime(stored, f.config.calendar, locale)}</span>}
    </div>
  );
}

/** Values on screen: what the server sent, with the user's edits on top (conditions read this). */
function onScreen(projection: ScreenProjection, edits: Record<string, unknown>): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  for (const f of projection.fields) if (f.component !== 'core.computed' && f.component !== 'core.chart' && f.value !== undefined) setPath(d, f.path, f.value);
  for (const f of projection.fields) if (f.mode === 'edit') setPath(d, f.path, getPath(edits, f.path));
  return d;
}

/** Fields whose live condition does not hold for these values: not shown, not sent, not checked. */
function hiddenPaths(projection: ScreenProjection, edits: Record<string, unknown>): Set<string> {
  if (!projection.fields.some((f) => f.visibleWhen !== undefined)) return new Set();
  const d = onScreen(projection, edits);
  return new Set(projection.fields.filter((f) => !shownOn(f, d)).map((f) => f.path));
}

/** Reads the editable fields of a rendered screen into instance-data shape (what the submit sends). */
export function collectForm(form: HTMLFormElement, projection: ScreenProjection): Record<string, unknown> {
  const all = readForm(form, projection);
  const hidden = hiddenPaths(projection, all);
  if (!hidden.size) return all;
  const data: Record<string, unknown> = {};
  for (const f of projection.fields) {
    const v = getPath(all, f.path);
    if (f.mode === 'edit' && !hidden.has(f.path) && v !== undefined) setPath(data, f.path, v);
  }
  return data;
}

function readForm(form: HTMLFormElement, projection: ScreenProjection): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const f of projection.fields.filter((x) => x.mode === 'edit')) {
    if (f.component === 'core.multiselect') {
      const picked = [...form.querySelectorAll<HTMLInputElement>('input[data-kind="multi"]')].filter((i) => i.name === f.path && i.checked).map((i) => i.value);
      setPath(data, f.path, picked);
      continue;
    }
    const el = form.elements.namedItem(f.path) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | RadioNodeList | null;
    if (!el) continue;
    if (el instanceof RadioNodeList || (el instanceof HTMLInputElement && el.type === 'radio')) {
      const v = el instanceof RadioNodeList ? el.value : el.checked ? el.value : '';
      if (v) setPath(data, f.path, v);
    } else if (el instanceof HTMLInputElement && el.type === 'checkbox') setPath(data, f.path, el.checked);
    else if (el instanceof HTMLInputElement && el.type === 'number') { if (el.value !== '') setPath(data, f.path, Number(el.value)); }
    else if (el instanceof HTMLInputElement && (el.dataset.kind === 'file-ids' || el.dataset.kind === 'json')) { if (el.value) setPath(data, f.path, JSON.parse(el.value)); }
    else if (el.value !== '') setPath(data, f.path, el.value);
  }
  return data;
}

/** Checks a client can make before sending (the server checks everything again). */
export function checkForm(projection: ScreenProjection, data: Record<string, unknown>, locale: Locale = 'th'): Array<{ path: string; message: string }> {
  const t = TEXT[locale];
  const errors: Array<{ path: string; message: string }> = [];
  const hidden = hiddenPaths(projection, data);
  for (const f of projection.fields.filter((x) => x.mode === 'edit' && !hidden.has(x.path))) {
    const v = getPath(data, f.path);
    if (f.required && (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))) errors.push({ path: f.path, message: t.required });
    if (f.component === 'core.table' && typeof f.config.minRows === 'number' && (Array.isArray(v) ? v.length : 0) < f.config.minRows) errors.push({ path: f.path, message: t.minRows(f.config.minRows) });
    const c = f.config;
    if (f.component === 'core.table' && Array.isArray(v)) {
      const need = ((c.columns as Column[] | undefined) ?? []).filter((x) => x.required);
      if (need.some((col) => (v as Array<Record<string, unknown>>).some((r) => r[col.key] === undefined || r[col.key] === ''))) errors.push({ path: f.path, message: t.rowRequired });
    }
    if (f.component === 'core.text' && typeof v === 'string' && v !== '') {
      if (typeof c.minLength === 'number' && [...v].length < c.minLength) errors.push({ path: f.path, message: t.minLength(c.minLength) });
      else if (typeof c.maxLength === 'number' && [...v].length > c.maxLength) errors.push({ path: f.path, message: t.maxLength(c.maxLength) });
      else if (typeof c.pattern === 'string' && c.pattern && !safeTest(c.pattern, v)) errors.push({ path: f.path, message: t.pattern });
    }
    if (f.component === 'core.multiselect' && Array.isArray(v)) {
      if (typeof c.minSelected === 'number' && v.length < c.minSelected) errors.push({ path: f.path, message: t.minSelected(c.minSelected) });
      else if (typeof c.maxSelected === 'number' && v.length > c.maxSelected) errors.push({ path: f.path, message: t.maxSelected(c.maxSelected) });
    }
    if (typeof v === 'string' && v !== '') {
      const bad = f.component === 'core.email' ? !new RegExp(EMAIL_PATTERN).test(v) && t.email
        : f.component === 'core.phone' ? !new RegExp(PHONE_PATTERN).test(v) && t.phone
          : f.component === 'core.url' ? !new RegExp(URL_PATTERN).test(v) && t.url
            : f.component === 'core.national_id' ? !(new RegExp(NATIONAL_ID_PATTERN).test(v) && isThaiNationalId(v)) && t.nationalId
              : f.component === 'core.textarea' ? ((typeof c.minLength === 'number' && [...v].length < c.minLength && t.minLength(c.minLength)) || (typeof c.maxLength === 'number' && [...v].length > c.maxLength && t.maxLength(c.maxLength)))
                : false;
      if (bad) errors.push({ path: f.path, message: bad });
    }
    if (f.component === 'core.number' && typeof v === 'number') {
      if (typeof c.min === 'number' && v < c.min) errors.push({ path: f.path, message: t.min(c.min) });
      else if (typeof c.max === 'number' && v > c.max) errors.push({ path: f.path, message: t.max(c.max) });
    }
  }
  return errors;
}

/** JSON Schema patterns are ECMAScript regexes without anchors implied; the server re-checks with Ajv. */
function safeTest(pattern: string, v: string): boolean {
  try { return new RegExp(pattern, 'u').test(v); } catch { return true; }
}

function setPath(data: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  let cur = data;
  for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as Record<string, unknown>;
  cur[parts.at(-1)!] = value;
}

export function ScreenRenderer({ projection, registry, onSelectField, selectedPath, files, errors, locale = 'th', teams }: {
  projection: ScreenProjection;
  registry: ComponentRegistry;
  /** Attachments of the task on screen; without it doc.file fields show a placeholder. */
  files?: FileApi;
  /** Screen Designer: clicking a cell selects its field. */
  onSelectField?: (path: string) => void;
  selectedPath?: string;
  /** Field errors to show under each field (from the client check or the server). */
  errors?: Array<{ path: string; message: string }>;
  locale?: Locale;
  /** Teams a core.team_picker offers; without them the picker is a text box. */
  teams?: Array<{ key: string; name: string }>;
}) {
  const t = TEXT[locale];
  // Values on screen, kept current while the user types, so computed fields update live.
  const base = () => onScreen(projection, {});
  const [live, setLive] = useState<Record<string, unknown> | null>(null);
  // "Clear" buttons remount the fields so every control returns to an empty state.
  const [clearGen, setClearGen] = useState(0);
  // Computed fields and live conditions both follow the values as the user types.
  const hasComputed = projection.fields.some((f) => f.component === 'core.computed' || f.component === 'core.chart' || f.visibleWhen !== undefined);
  const update = (form: HTMLFormElement) => {
    if (!hasComputed) return;
    // After React has committed the change (tables and maps write their hidden inputs on render).
    setTimeout(() => recompute(form), 0);
  };
  const recompute = (form: HTMLFormElement) => {
    setLive(onScreen(projection, readForm(form, projection)));
  };
  const errorFor = (path: string) => errors?.filter((e) => e.path === path || e.path.startsWith(`${path}.`)).map((e) => e.message).join(' · ');
  const cell = (f: Field) => {
        const devices: Device[] = registry.get(f.component)?.compatibility.devices ?? ['desktop', 'tablet', 'mobile'];
        const style = {
          '--d-col': f.layout.desktop.col, '--d-span': f.layout.desktop.span,
          '--t-col': f.layout.tablet.col, '--t-span': f.layout.tablet.span,
          '--m-col': f.layout.mobile.col, '--m-span': f.layout.mobile.span,
        } as CSSProperties;
        const shown = f.visibleWhen === undefined ? true : shownOn(f, live ?? base());
        const mobileUnsupported = !devices.includes('mobile') && f.mode === 'edit';
        const err = errorFor(f.path);
        const isStatic = STATIC_COMPONENTS.has(f.component);
        return (
          <div className={`wf-cell${selectedPath === f.path ? ' wf-selected' : ''}${err ? ' wf-invalid' : ''}${isStatic ? ' wf-static' : ''}`} key={f.path} style={style} data-path={f.path} data-mode={f.mode} hidden={!shown}
            onClickCapture={onSelectField ? (e) => { e.preventDefault(); onSelectField(f.path); } : undefined}>
            {isStatic ? <StaticControl f={f} locale={locale} /> : <>
            <label htmlFor={`f-${f.path}`}>
              {labelOf(f.label, locale)}
              {f.required && <span className="req"> *</span>}
            </label>
            {mobileUnsupported ? (
              <>
                <div className="na not-m">{t.onlyLarge}</div>
                <div className="only-t"><Control f={f} /></div>
              </>
            ) : (
              <Control f={f} />
            )}
            {err && <div className="wf-error" role="alert">{err}</div>}
            </>}
          </div>
        );
  };
  // A collapsible section groups the fields after it, up to the next section.
  const groups: Array<{ section?: Field; fields: Field[] }> = [];
  const fieldsNow = clearGen ? projection.fields.map((f) => (f.mode === 'edit' ? { ...f, value: undefined } : f)) : projection.fields;
  for (const f of fieldsNow) {
    if (f.component === 'core.section') groups.push({ section: f, fields: [] });
    else if (groups.length) groups[groups.length - 1]!.fields.push(f);
    else groups.push({ fields: [f] });
  }
  return (
    <Ctx.Provider value={{ locale, live, teams }}>
    <Files.Provider value={files ?? null}>
    <div className="wf-host">
    <form className="wf-screen" data-screen={projection.key} data-version={projection.version} noValidate
      onInput={(e) => update(e.currentTarget)} onChange={(e) => update(e.currentTarget)}
      ref={(el) => { if (el && hasComputed && live === null) queueMicrotask(() => update(el)); }}>
      <Fragment key={clearGen}>{groups.map((g) => g.section ? (
        <Section key={g.section.path} f={g.section} locale={locale} shown={g.section.visibleWhen === undefined ? true : shownOn(g.section, live ?? base())}
          selected={selectedPath === g.section.path} onSelect={onSelectField}>{g.fields.map(cell)}</Section>
      ) : g.fields.map(cell))}</Fragment>
      <div className="wf-actions">
        {projection.actions.map((a) => a.kind === 'clear'
          ? <button key={a.id} type="button" className="wf-clear" data-action={a.id} onClick={() => { setClearGen((n) => n + 1); setLive(null); }}>{labelOf(a.label, locale)}</button>
          : <button key={a.id} type="submit" name="action" value={a.id}>{labelOf(a.label, locale)}</button>)}
      </div>
    </form>
    </div>
    </Files.Provider>
    </Ctx.Provider>
  );
}
