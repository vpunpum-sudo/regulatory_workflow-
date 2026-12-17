import { useT } from '../locale';
import { PALETTE, type StepKind } from '../graph';
import { KindGlyph } from '../kind-glyph';
import { shapeOf } from '../swimlane';

export const DRAG_TYPE = 'application/x-workflow-node';

/** The picture of a shape: its outline in the colour of its kind, with the kind's glyph inside boxes. */
function Icon({ kind, type }: { kind: StepKind; type: Parameters<typeof shapeOf>[0] }) {
  const shape = shapeOf(type);
  return (
    <span className={`pal-icon-wrap pal-${kind}`} aria-hidden="true">
      <svg className="pal-icon" viewBox="0 0 36 24">
        {shape === 'oval' && <rect x="2" y="5" width="32" height="14" rx="7" />}
        {shape === 'box' && <rect x="4" y="4" width="28" height="16" rx="1.5" />}
        {shape === 'diamond' && <polygon points="18,2 32,12 18,22 4,12" />}
        {kind === 'parallel' && <path d="M18 8v8M14 12h8" className="mark" />}
      </svg>
      {shape === 'box' && <KindGlyph kind={kind} size={12} className="pal-glyph" />}
    </span>
  );
}

/**
 * Shapes to drag onto the diagram (or click to add). A shape dropped while a step is selected is joined
 * to it, so a flow can be drawn by dropping one shape after another.
 */
export function ShapePalette({ onAdd }: { onAdd: (key: StepKind) => void }) {
  const tr = useT();
  return (
    <div className="wf-palette" aria-label={tr('รูปทรง', 'Shapes')}>
      <div className="wf-palette-title">{tr('รูปทรง', 'Shapes')}</div>
      {PALETTE.map((t) => (
        <button key={t.key} aria-label={`+ ${tr(t.th, t.en)}`} title={tr(`ลากไปวางบนแผนภาพ หรือคลิกเพื่อเพิ่ม: ${t.th}`, `Drag onto the diagram or click to add: ${t.en}`)} draggable
          onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, t.key); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={() => onAdd(t.key)}>
          <Icon kind={t.key} type={t.type} />
          <span>{tr(t.th, t.en)}</span>
        </button>
      ))}
      <p className="wf-palette-hint">{tr('เลือกขั้นตอนไว้ก่อน แล้วลากรูปทรงมาวาง ระบบจะต่อเส้นจากขั้นตอนนั้นให้', 'Select a step first, then drag a shape onto the canvas. The system connects it to that step.')}</p>
    </div>
  );
}
