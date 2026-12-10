import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * Annotation over a PDF or an image (AT-35, COMPONENT_SPEC Document). The file is drawn as it is;
 * shapes live in a separate layer saved beside it, in page fractions (0..1) so they fit any size.
 * Every step's latest layer is shown; only the layer of the task the user holds can be edited.
 */
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type Shape =
  | { type: 'rect' | 'highlight'; x: number; y: number; w: number; h: number; color?: string }
  | { type: 'line'; points: number[]; color?: string }
  | { type: 'text'; x: number; y: number; text: string; color?: string };
interface Layer { pages: Array<{ page: number; shapes: Shape[] }> }
export interface LayerView { taskId: string; nodeId: string; version: number; author: string; createdAt: string; layer: Layer; editable: boolean }
export interface AnnotationApi {
  load(): Promise<{ layers: LayerView[]; canAnnotate: boolean }>;
  save(layer: Layer, baseVersion: number): Promise<{ version: number }>;
}
type Tool = 'rect' | 'highlight' | 'line' | 'text';
const TOOLS: Array<[Tool, string]> = [['rect', 'กรอบ'], ['highlight', 'ไฮไลต์'], ['line', 'เส้น'], ['text', 'ข้อความ']];
const MINE = '#d32f2f';
const OTHERS = '#1f5fbf';

function ShapeView({ s, color }: { s: Shape; color: string }) {
  const c = s.color ?? color;
  if (s.type === 'rect') return <rect x={s.x} y={s.y} width={s.w} height={s.h} fill="none" stroke={c} strokeWidth={2} vectorEffect="non-scaling-stroke" />;
  if (s.type === 'highlight') return <rect x={s.x} y={s.y} width={s.w} height={s.h} fill="#ffeb3b" fillOpacity={0.4} />;
  if (s.type === 'line') return <polyline points={s.points.join(' ')} fill="none" stroke={c} strokeWidth={2} vectorEffect="non-scaling-stroke" />;
  return null;
}

function Page({ index, render, shapes, others, tool, editable, onAdd }: {
  index: number; render: (canvas: HTMLCanvasElement, width: number) => Promise<number>; shapes: Shape[]; others: Shape[];
  tool: Tool; editable: boolean; onAdd: (s: Shape) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1.3);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    if (canvas.current && box.current) void render(canvas.current, box.current.clientWidth).then(setRatio);
  }, [render]);
  const at = (e: RPointerEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const down = (e: RPointerEvent) => {
    if (!editable) return;
    const p = at(e);
    if (tool === 'text') { setTextAt(p); setText(''); return; }
    (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
    setDraft(tool === 'line' ? { type: 'line', points: [p.x, p.y] } : { type: tool, x: p.x, y: p.y, w: 0, h: 0 });
  };
  const move = (e: RPointerEvent) => {
    if (!draft) return;
    const p = at(e);
    if (draft.type === 'line') setDraft({ ...draft, points: [...draft.points, p.x, p.y] });
    else if (draft.type === 'rect' || draft.type === 'highlight') setDraft({ ...draft, w: p.x - draft.x, h: p.y - draft.y });
  };
  const up = () => {
    if (!draft) return;
    if (draft.type === 'line') { if (draft.points.length >= 4) onAdd(draft); }
    else if (draft.type === 'rect' || draft.type === 'highlight') {
      const x = Math.min(draft.x, draft.x + draft.w), y = Math.min(draft.y, draft.y + draft.h);
      const w = Math.abs(draft.w), h = Math.abs(draft.h);
      if (w > 0.005 && h > 0.005) onAdd({ type: draft.type, x, y, w, h });
    }
    setDraft(null);
  };
  const texts = [...others.map((s) => [s, OTHERS] as const), ...shapes.map((s) => [s, MINE] as const)].filter(([s]) => s.type === 'text');
  return (
    <div className="ann-page" ref={box} data-page={index}>
      <canvas ref={canvas} />
      <svg className={`ann-svg${editable ? ' editing' : ''}`} viewBox="0 0 1 1" preserveAspectRatio="none" aria-label={`หน้า ${index}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} style={{ aspectRatio: `1 / ${ratio}` }}>
        {others.map((s, i) => <ShapeView key={`o${i}`} s={s} color={OTHERS} />)}
        {shapes.map((s, i) => <ShapeView key={`m${i}`} s={s} color={MINE} />)}
        {draft && <ShapeView s={draft} color={MINE} />}
      </svg>
      {texts.map(([s, c], i) => s.type === 'text' && (
        <span key={i} className="ann-text" style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%`, color: s.color ?? c }}>{s.text}</span>
      ))}
      {textAt && (
        <div className="ann-text-input" style={{ left: `${textAt.x * 100}%`, top: `${textAt.y * 100}%` }}>
          <input aria-label="ข้อความหมายเหตุ" autoFocus value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { onAdd({ type: 'text', ...textAt, text: text.trim() }); setTextAt(null); } if (e.key === 'Escape') setTextAt(null); }} />
          <button type="button" disabled={!text.trim()} onClick={() => { onAdd({ type: 'text', ...textAt, text: text.trim() }); setTextAt(null); }}>เพิ่ม</button>
        </div>
      )}
    </div>
  );
}

export function Annotator({ name, contentType, url, api, onClose }: { name: string; contentType: string; url: string; api: AnnotationApi; onClose: () => void }) {
  const [pages, setPages] = useState<Array<(canvas: HTMLCanvasElement, width: number) => Promise<number>>>([]);
  const [layers, setLayers] = useState<LayerView[]>([]);
  const [can, setCan] = useState(false);
  const [mine, setMine] = useState<Layer>({ pages: [] });
  const [base, setBase] = useState(0);
  const [tool, setTool] = useState<Tool>('rect');
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (contentType === 'application/pdf') {
        // pdfjs-dist >= 6.2.108 (GHSA-hq66-cqwq-w95j); XFA forms are not rendered. The page has no scripting layer.
        const doc = await pdfjs.getDocument({ url, enableXfa: false }).promise;
        const list = Array.from({ length: doc.numPages }, (_, i) => async (canvas: HTMLCanvasElement, width: number) => {
          const page = await doc.getPage(i + 1);
          const v1 = page.getViewport({ scale: 1 });
          const scale = (width / v1.width) * (window.devicePixelRatio || 1);
          const vp = page.getViewport({ scale });
          canvas.width = vp.width; canvas.height = vp.height;
          await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
          return v1.height / v1.width;
        });
        if (!cancelled) setPages(list);
      } else {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!cancelled) setPages([async (canvas, width) => {
          canvas.width = width * (window.devicePixelRatio || 1);
          canvas.height = canvas.width * (img.naturalHeight / img.naturalWidth);
          canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
          return img.naturalHeight / img.naturalWidth;
        }]);
      }
    })().catch((e) => setMsg({ text: `เปิดไฟล์ไม่ได้: ${(e as Error).message}`, error: true }));
    return () => { cancelled = true; };
  }, [url, contentType]);

  const reload = async () => {
    const r = await api.load();
    setLayers(r.layers); setCan(r.canAnnotate);
    const own = r.layers.find((l) => l.editable);
    setMine(own?.layer ?? { pages: [] }); setBase(own?.version ?? 0); setDirty(false);
  };
  useEffect(() => { reload().catch((e) => setMsg({ text: (e as Error).message, error: true })); }, []);

  const shapesOf = (layer: Layer, page: number) => layer.pages.find((p) => p.page === page)?.shapes ?? [];
  const add = (page: number) => (s: Shape) => {
    setMine((m) => {
      const pages = m.pages.some((p) => p.page === page) ? m.pages.map((p) => (p.page === page ? { ...p, shapes: [...p.shapes, s] } : p)) : [...m.pages, { page, shapes: [s] }];
      return { pages };
    });
    setDirty(true);
  };
  const undo = () => {
    setMine((m) => {
      const last = [...m.pages].reverse().find((p) => p.shapes.length);
      return last ? { pages: m.pages.map((p) => (p === last ? { ...p, shapes: p.shapes.slice(0, -1) } : p)) } : m;
    });
    setDirty(true);
  };
  const save = async () => {
    try {
      const r = await api.save({ pages: mine.pages.filter((p) => p.shapes.length) }, base);
      setMsg({ text: `บันทึกหมายเหตุแล้ว (ฉบับที่ ${r.version}) ไฟล์ต้นฉบับไม่ถูกแก้` });
      await reload();
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); }
  };
  const others = layers.filter((l) => !l.editable);

  return (
    <div className="wf-viewer" role="dialog" aria-label={name}>
      <div className="wf-viewer-box ann-box">
        <div className="wf-viewer-bar ann-bar">
          <strong>{name}</strong>
          {can && <span className="segmented" role="group" aria-label="เครื่องมือ">
            {TOOLS.map(([t, label]) => <button type="button" key={t} className={tool === t ? 'active' : ''} aria-pressed={tool === t} onClick={() => setTool(t)}>{label}</button>)}
          </span>}
          {can && <button type="button" onClick={undo}>ย้อน</button>}
          {can && <button type="button" className="primary" disabled={!dirty} onClick={save}>บันทึกหมายเหตุ</button>}
          <span className="wf-viewer-spacer" />
          <a href={url} download={name}>ดาวน์โหลดต้นฉบับ</a>
          <button type="button" onClick={onClose}>ปิด</button>
        </div>
        {msg && <p className={msg.error ? 'error ann-msg' : 'ok ann-msg'}>{msg.text}</p>}
        {others.length > 0 && <p className="small muted ann-msg">หมายเหตุจากขั้นตอนอื่น: {others.map((l) => `${l.nodeId} โดย ${l.author} (ฉบับที่ ${l.version})`).join(' · ')}</p>}
        <div className="ann-pages">
          {pages.map((render, i) => (
            <Page key={i} index={i + 1} render={render} tool={tool} editable={can}
              shapes={shapesOf(mine, i + 1)} others={others.flatMap((l) => shapesOf(l.layer, i + 1))} onAdd={add(i + 1)} />
          ))}
        </div>
      </div>
    </div>
  );
}
