import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactElement } from 'react';
import type { ComponentRegistry } from './registry.js';
import type { Device, ScreenProjection } from './types.js';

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
.wf-cell label { font-size: 14px; color: #333; }
.wf-cell .req { color: #b00020; }
.wf-cell input, .wf-cell select, .wf-cell textarea { font: inherit; padding: 6px 8px; border: 1px solid #999; border-radius: 4px; }
.wf-cell input[type=checkbox] { align-self: flex-start; }
.wf-cell .ro { padding: 6px 0; color: #111; }
.wf-cell .na { font-size: 13px; color: #666; }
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
.wf-cell.wf-selected { outline: 2px solid #1f5fbf; outline-offset: 4px; border-radius: 4px; }
`;

type Field = ScreenProjection['fields'][number];

/** Attachments for doc.file fields, supplied by the page that shows a task (none in previews). */
export interface FileMeta { id: string; name: string; contentType: string; size: number; fieldPath: string }
export interface FileApi {
  list(): Promise<FileMeta[]>;
  upload(fieldPath: string, file: File): Promise<FileMeta>;
  /** Object URL of the file's bytes, for the viewer. */
  open(id: string): Promise<string>;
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
              {f.mode === 'edit' && <button type="button" className="wf-link" aria-label={`เอาออก ${m?.name ?? ''}`} onClick={() => setIds((y) => y.filter((z) => z !== x))}>เอาออก</button>}
            </li>
          );
        })}
        {!ids.length && f.mode === 'read' && <li className="na">ไม่มีไฟล์แนบ</li>}
      </ul>
      {f.mode === 'edit' && <input type="file" multiple accept={accept} aria-label={`แนบไฟล์ ${f.label.th}`} disabled={busy} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />}
      {busy && <span className="na">กำลังอัปโหลด…</span>}
      {error && <span className="wf-error">{error}</span>}
      {viewing && <Viewer file={viewing.file} url={viewing.url} onClose={() => setViewing(null)} />}
    </div>
  );
}

const show = (v: unknown) =>
  v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

function Control({ f }: { f: Field }): ReactElement {
  const id = `f-${f.path}`;
  if (f.component === 'doc.file') return <FileControl f={f} />;
  if (f.mode === 'read') return <div className="ro" id={id} data-path={f.path}>{show(f.value)}</div>;
  switch (f.component) {
    case 'core.number':
      return <input id={id} name={f.path} type="number" defaultValue={f.value as number | undefined} required={f.required} />;
    case 'core.date':
      return <input id={id} name={f.path} type="date" defaultValue={f.value as string | undefined} required={f.required} />;
    case 'core.checkbox':
      return <input id={id} name={f.path} type="checkbox" defaultChecked={Boolean(f.value)} />;
    case 'core.select': {
      const options = (f.config.options as Array<{ value: string; label: string }>) ?? [];
      return (
        <select id={id} name={f.path} defaultValue={f.value as string | undefined} required={f.required}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'eng.map_point':
      return <div id={id} data-path={f.path} className="map" role="application" aria-label={f.label.th}>[แผนที่] {show(f.value)}</div>;
    default:
      return f.config.multiline
        ? <textarea id={id} name={f.path} defaultValue={f.value as string | undefined} required={f.required} />
        : <input id={id} name={f.path} type="text" defaultValue={f.value as string | undefined} required={f.required} />;
  }
}

export function ScreenRenderer({ projection, registry, onSelectField, selectedPath, files }: {
  projection: ScreenProjection;
  registry: ComponentRegistry;
  /** Attachments of the task on screen; without it doc.file fields show a placeholder. */
  files?: FileApi;
  /** Screen Designer: clicking a cell selects its field. */
  onSelectField?: (path: string) => void;
  selectedPath?: string;
}) {
  return (
    <Files.Provider value={files ?? null}>
    <div className="wf-host">
    <form className="wf-screen" data-screen={projection.key} data-version={projection.version}>
      {projection.fields.map((f) => {
        const devices: Device[] = registry.get(f.component)?.devices ?? ['desktop', 'tablet', 'mobile'];
        const style = {
          '--d-col': f.layout.desktop.col, '--d-span': f.layout.desktop.span,
          '--t-col': f.layout.tablet.col, '--t-span': f.layout.tablet.span,
          '--m-col': f.layout.mobile.col, '--m-span': f.layout.mobile.span,
        } as CSSProperties;
        const mobileUnsupported = !devices.includes('mobile') && f.mode === 'edit';
        return (
          <div className={`wf-cell${selectedPath === f.path ? ' wf-selected' : ''}`} key={f.path} style={style} data-path={f.path} data-mode={f.mode}
            onClickCapture={onSelectField ? (e) => { e.preventDefault(); onSelectField(f.path); } : undefined}>
            <label htmlFor={`f-${f.path}`}>
              {f.label.th}
              {f.required && <span className="req"> *</span>}
            </label>
            {mobileUnsupported ? (
              <>
                <div className="na not-m">ใช้งานได้บนแท็บเล็ตหรือคอมพิวเตอร์เท่านั้น</div>
                <div className="only-t"><Control f={f} /></div>
              </>
            ) : (
              <Control f={f} />
            )}
          </div>
        );
      })}
      <div className="wf-actions">
        {projection.actions.map((a) => <button key={a.id} type="submit" name="action" value={a.id}>{a.label.th}</button>)}
      </div>
    </form>
    </div>
    </Files.Provider>
  );
}
