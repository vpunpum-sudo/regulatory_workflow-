import { useEffect, useRef, useState } from 'react';
import type { ScreenProjection } from './types.js';
import { closeRing, fmtArea, fmtLength, fmtPoint, measure, parseLatLon, totals, type Feature, type FeatureCollection, type GeometryType, type Position } from './geo.js';

/**
 * Map components (MapLibre GL, BSD-3; loaded only in the browser):
 * - eng.map_point: one location, by clicking the map or typing "lat, lon".
 * - eng.map_draw: points, lines and polygons; shows geodesic length and area (Turf).
 * Editable fields write their GeoJSON into a hidden input (data-kind="json") read on submit.
 * Basemap: config.basemap "osm" (OpenStreetMap raster tiles, Dev/Test) or "none" (plain background).
 * The organization's tile service for Production is an open decision (DEVELOPMENT_PLAN, cost item).
 */

type Field = ScreenProjection['fields'][number];
const BANGKOK: Position = [100.5018, 13.7563];
const TYPE_TH: Record<GeometryType, string> = { point: 'จุด', line: 'เส้น', polygon: 'รูปปิด' };

function styleFor(basemap: unknown): any {
  if (basemap === 'none') return { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f5' } }] };
  return {
    version: 8,
    sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } },
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f5' } }, { id: 'osm', type: 'raster', source: 'osm' }],
  };
}

const asCollection = (v: unknown): FeatureCollection =>
  v && typeof v === 'object' && (v as FeatureCollection).type === 'FeatureCollection' && Array.isArray((v as FeatureCollection).features)
    ? (v as FeatureCollection) : { type: 'FeatureCollection', features: [] };
const asPoint = (v: unknown): Position | null => {
  const c = (v as { type?: string; coordinates?: unknown } | null)?.coordinates;
  return (v as { type?: string } | null)?.type === 'Point' && Array.isArray(c) && c.length === 2 ? (c as Position) : null;
};

function bounds(fc: FeatureCollection): [Position, Position] | null {
  const pts: Position[] = fc.features.flatMap((f) => (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates[0]!));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

/** Draws `fc` (+ an unfinished sketch) on a MapLibre map; `onClick` gets [lon, lat]. */
function useMap(container: React.RefObject<HTMLDivElement | null>, basemap: unknown, fc: FeatureCollection, sketch: Position[], onClick?: (p: Position) => void, onDblClick?: () => void) {
  const map = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const handlers = useRef({ onClick, onDblClick });
  handlers.current = { onClick, onDblClick };
  useEffect(() => {
    let alive = true;
    void import('maplibre-gl').then((mod) => {
      if (!alive || !container.current) return;
      const maplibre = (mod as any).default ?? mod;
      const workerUrl = (globalThis as { __maplibreWorkerUrl?: string }).__maplibreWorkerUrl;
      if (workerUrl && maplibre.getWorkerUrl?.() !== workerUrl) maplibre.setWorkerUrl(workerUrl);
      const b = bounds(fc);
      const m = new maplibre.Map({ container: container.current, style: styleFor(basemap), center: BANGKOK, zoom: 11, attributionControl: { compact: true }, doubleClickZoom: !handlers.current.onDblClick });
      m.addControl(new maplibre.NavigationControl({ showCompass: false }), 'top-right');
      m.on('error', (e: any) => { if (String(e?.error?.message ?? '').includes('style')) setError(true); });
      m.on('load', () => {
        m.addSource('drawn', { type: 'geojson', data: fc });
        m.addSource('sketch', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m.addLayer({ id: 'fill', type: 'fill', source: 'drawn', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#1f5fbf', 'fill-opacity': 0.2 } });
        m.addLayer({ id: 'line', type: 'line', source: 'drawn', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#1f5fbf', 'line-width': 3 } });
        m.addLayer({ id: 'pt', type: 'circle', source: 'drawn', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 7, 'circle-color': '#d9480f', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
        m.addLayer({ id: 'sk-line', type: 'line', source: 'sketch', paint: { 'line-color': '#d9480f', 'line-width': 2, 'line-dasharray': [2, 1] } });
        m.addLayer({ id: 'sk-pt', type: 'circle', source: 'sketch', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#d9480f' } });
        if (b) m.fitBounds(b, { padding: 60, maxZoom: 16, duration: 0 });
        setReady(true);
      });
      m.on('click', (e: any) => handlers.current.onClick?.([Number(e.lngLat.lng.toFixed(7)), Number(e.lngLat.lat.toFixed(7))]));
      m.on('dblclick', (e: any) => { if (handlers.current.onDblClick) { e.preventDefault(); handlers.current.onDblClick(); } });
      map.current = m;
    }).catch(() => setError(true));
    return () => { alive = false; map.current?.remove(); map.current = null; };
    // The map is created once; data changes go through setData below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!ready || !map.current) return;
    map.current.getSource('drawn')?.setData(fc);
    const sk: Feature[] = sketch.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: null }));
    if (sketch.length > 1) sk.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: sketch }, properties: null });
    map.current.getSource('sketch')?.setData({ type: 'FeatureCollection', features: sk });
  }, [ready, fc, sketch]);
  return { ready, error };
}

function MapBox({ boxRef, ready, error, label }: { boxRef: React.RefObject<HTMLDivElement | null>; ready: boolean; error: boolean; label: string }) {
  return (
    <div className="wf-map-wrap">
      <div ref={boxRef} className="wf-map" role="application" aria-label={label} data-ready={ready ? 'true' : 'false'} />
      {error && <div className="wf-map-msg">ไม่สามารถโหลดแผนที่ได้ (ยังกรอกพิกัดเป็นตัวเลขได้)</div>}
    </div>
  );
}

export function MapPointControl({ f }: { f: Field }) {
  const edit = f.mode === 'edit';
  const [pt, setPt] = useState<Position | null>(asPoint(f.value));
  const [text, setText] = useState(pt ? fmtPoint(pt) : '');
  const [bad, setBad] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const fc: FeatureCollection = { type: 'FeatureCollection', features: pt ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: pt }, properties: null }] : [] };
  const set = (p: Position) => { setPt(p); setText(fmtPoint(p)); setBad(false); };
  const { ready, error } = useMap(box, f.config.basemap, fc, [], edit ? set : undefined);
  return (
    <div className="wf-mapfield" id={`f-${f.path}`} data-path={f.path}>
      {edit && <input type="hidden" name={f.path} data-kind="json" value={pt ? JSON.stringify({ type: 'Point', coordinates: pt }) : ''} />}
      <MapBox boxRef={box} ready={ready} error={error} label={f.label.th} />
      {edit ? (
        <div className="wf-map-row">
          <input aria-label={`พิกัด ${f.label.th} (ละติจูด, ลองจิจูด)`} placeholder="ละติจูด, ลองจิจูด เช่น 13.7563, 100.5018" value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => { if (!text.trim()) { setPt(null); return; } const p = parseLatLon(text); if (p) set(p); else setBad(true); }} />
          <span className="na">คลิกบนแผนที่ หรือพิมพ์พิกัด</span>
          {bad && <span className="wf-error">พิกัดไม่ถูกต้อง</span>}
        </div>
      ) : <div className="ro">{pt ? fmtPoint(pt) : '—'}</div>}
    </div>
  );
}

export function MapDrawControl({ f }: { f: Field }) {
  const edit = f.mode === 'edit';
  const allowed = (Array.isArray(f.config.geometryTypes) && f.config.geometryTypes.length ? f.config.geometryTypes : ['point', 'line', 'polygon']) as GeometryType[];
  const max = typeof f.config.maxFeatures === 'number' ? f.config.maxFeatures : 50;
  const [fc, setFc] = useState<FeatureCollection>(asCollection(f.value));
  // A read-only drawing shows what the server sends, also when that arrives or changes after the first render.
  useEffect(() => { if (!edit) setFc(asCollection(f.value)); }, [edit, f.value]);
  const [mode, setMode] = useState<GeometryType | null>(null);
  const [sketch, setSketch] = useState<Position[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const full = fc.features.length >= max;
  const add = (feature: Feature) => setFc((x) => ({ ...x, features: [...x.features, feature] }));
  const finish = () => {
    if (mode === 'line' && sketch.length >= 2) add({ type: 'Feature', geometry: { type: 'LineString', coordinates: sketch }, properties: null });
    if (mode === 'polygon' && sketch.length >= 3) add({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [closeRing(sketch)] }, properties: null });
    setSketch([]);
  };
  const click = (p: Position) => {
    if (!mode || full) return;
    if (mode === 'point') add({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: null });
    else setSketch((s) => (s.length && s.at(-1)![0] === p[0] && s.at(-1)![1] === p[1] ? s : [...s, p]));
  };
  const { ready, error } = useMap(box, f.config.basemap, fc, sketch, edit ? click : undefined, edit ? finish : undefined);
  const sum = totals(fc);
  const canFinish = (mode === 'line' && sketch.length >= 2) || (mode === 'polygon' && sketch.length >= 3);
  return (
    <div className="wf-mapfield" id={`f-${f.path}`} data-path={f.path}>
      {edit && <input type="hidden" name={f.path} data-kind="json" value={fc.features.length ? JSON.stringify(fc) : ''} />}
      {edit && (
        <div className="wf-map-row" role="toolbar" aria-label={`เครื่องมือวาด ${f.label.th}`}>
          {allowed.map((t) => (
            <button type="button" key={t} aria-pressed={mode === t} className={mode === t ? 'wf-on' : ''} disabled={full} onClick={() => { setSketch([]); setMode(mode === t ? null : t); }}>วาด{TYPE_TH[t]}</button>
          ))}
          {(mode === 'line' || mode === 'polygon') && (
            <>
              <button type="button" disabled={!canFinish} onClick={finish}>จบ{TYPE_TH[mode]}</button>
              <button type="button" disabled={!sketch.length} onClick={() => setSketch([])}>ยกเลิก</button>
              <span className="na">{sketch.length ? `${sketch.length} จุด` : 'คลิกบนแผนที่เพื่อวางจุด ดับเบิลคลิกเพื่อจบ'}</span>
            </>
          )}
          {full && <span className="na">ครบ {max} รูปแล้ว</span>}
        </div>
      )}
      <MapBox boxRef={box} ready={ready} error={error} label={f.label.th} />
      <ol className="wf-features">
        {fc.features.map((ft, i) => {
          const m = measure(ft);
          return (
            <li key={i} data-kind={m.kind}>
              {TYPE_TH[m.kind]} {i + 1}
              {m.kind === 'point' && ft.geometry.type === 'Point' && <span className="na"> · {fmtPoint(ft.geometry.coordinates)}</span>}
              {m.lengthM !== undefined && m.kind === 'line' && <span className="wf-measure"> · ยาว {fmtLength(m.lengthM)}</span>}
              {m.areaM2 !== undefined && <span className="wf-measure"> · พื้นที่ {fmtArea(m.areaM2)} · เส้นรอบรูป {fmtLength(m.perimeterM!)}</span>}
              {edit && <button type="button" className="wf-link" onClick={() => setFc((x) => ({ ...x, features: x.features.filter((_, j) => j !== i) }))}>ลบ</button>}
            </li>
          );
        })}
        {!fc.features.length && <li className="na">ยังไม่มีรูปบนแผนที่</li>}
      </ol>
      {(sum.lengthM > 0 || sum.areaM2 > 0) && (
        <div className="wf-total">รวม{sum.lengthM > 0 ? ` · ความยาว ${fmtLength(sum.lengthM)}` : ''}{sum.areaM2 > 0 ? ` · พื้นที่ ${fmtArea(sum.areaM2)}` : ''}</div>
      )}
    </div>
  );
}
