import type { CSSProperties, ReactElement } from 'react';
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
.wf-cell.wf-selected { outline: 2px solid #1f5fbf; outline-offset: 4px; border-radius: 4px; }
`;

type Field = ScreenProjection['fields'][number];

const show = (v: unknown) =>
  v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

function Control({ f }: { f: Field }): ReactElement {
  const id = `f-${f.path}`;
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
    case 'doc.file':
      return <input id={id} name={f.path} type="file" multiple required={f.required} />;
    case 'eng.map_point':
      return <div id={id} data-path={f.path} className="map" role="application" aria-label={f.label.th}>[แผนที่] {show(f.value)}</div>;
    default:
      return f.config.multiline
        ? <textarea id={id} name={f.path} defaultValue={f.value as string | undefined} required={f.required} />
        : <input id={id} name={f.path} type="text" defaultValue={f.value as string | undefined} required={f.required} />;
  }
}

export function ScreenRenderer({ projection, registry, onSelectField, selectedPath }: {
  projection: ScreenProjection;
  registry: ComponentRegistry;
  /** Screen Designer: clicking a cell selects its field. */
  onSelectField?: (path: string) => void;
  selectedPath?: string;
}) {
  return (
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
  );
}
