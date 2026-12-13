import { useT } from '../locale';
import type { WorkflowNode } from '../../../src/runtime/types';
import { NODE_TYPES } from '../graph';
import { shapeOf } from '../swimlane';

export const DRAG_TYPE = 'application/x-workflow-node';

function Icon({ type }: { type: WorkflowNode['type'] }) {
  const shape = shapeOf(type);
  const auto = type === 'service' || type === 'timer' || type === 'wait';
  return (
    <svg className={`pal-icon pal-${type}`} viewBox="0 0 36 24" aria-hidden="true">
      {shape === 'oval' && <rect x="2" y="5" width="32" height="14" rx="7" />}
      {shape === 'box' && <rect x="4" y="4" width="28" height="16" rx="1.5" className={auto ? 'auto' : ''} />}
      {shape === 'diamond' && <polygon points="18,2 32,12 18,22 4,12" />}
      {type === 'parallel' && <path d="M18 8v8M14 12h8" className="mark" />}
    </svg>
  );
}

/**
 * Shapes to drag onto the diagram (or click to add). A shape dropped while a step is selected is joined
 * to it, so a flow can be drawn by dropping one shape after another.
 */
export function ShapePalette({ onAdd }: { onAdd: (type: WorkflowNode['type']) => void }) {
  const tr = useT();
  return (
    <div className="wf-palette" aria-label={tr('รูปทรง', 'Shapes')}>
      <div className="wf-palette-title">{tr('รูปทรง', 'Shapes')}</div>
      {NODE_TYPES.map((t) => (
        <button key={t.type} aria-label={`+ ${tr(t.th, t.en)}`} title={tr(`ลากไปวางบนแผนภาพ หรือคลิกเพื่อเพิ่ม: ${t.th}`, `Drag onto the diagram or click to add: ${t.en}`)} draggable
          onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, t.type); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={() => onAdd(t.type)}>
          <Icon type={t.type} />
          <span>{tr(t.th, t.en)}</span>
        </button>
      ))}
      <p className="wf-palette-hint">{tr('เลือกขั้นตอนไว้ก่อน แล้วลากรูปทรงมาวาง ระบบจะต่อเส้นจากขั้นตอนนั้นให้', 'Select a step first, then drag a shape onto the canvas. The system connects it to that step.')}</p>
    </div>
  );
}
