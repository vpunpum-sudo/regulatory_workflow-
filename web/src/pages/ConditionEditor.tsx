import { useMemo, useState } from 'react';
import { OPS, buildCondition, complete, conditionText, parseCondition, type FieldInfo, type Op, type Row, type Simple } from '../conditions';

const VIA_TH: Record<string, string> = { start: 'ข้อมูลตอนเริ่ม', screen: 'หน้าจอ', mapping: 'Mapping', output: 'ผลของขั้นตอน' };
/** Types a branch can compare; whole objects, lists and map shapes are left to JSON Logic. */
const COMPARABLE = new Set(['string', 'number', 'integer', 'boolean', 'date', 'datetime']);

/**
 * The condition on a path out of a choice, as rows of field, comparison and value. Stored as JSON
 * Logic; a condition the form cannot show opens in the JSON box, and the JSON box stays available.
 */
export function ConditionEditor({ value, fields, disabled, onChange }: {
  value: unknown; fields: Array<FieldInfo & { from?: string; via?: string }>; disabled: boolean; onChange: (v: unknown) => void;
}) {
  const parsed = useMemo(() => parseCondition(value), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<'form' | 'json'>(parsed ? 'form' : 'json');
  const [simple, setSimple] = useState<Simple>(parsed ?? { join: 'and', rows: [] });
  const [json, setJson] = useState(value !== undefined ? JSON.stringify(value) : '');
  const [err, setErr] = useState<string | null>(null);
  const byPath = useMemo(() => new Map(fields.map((f) => [f.path, f])), [fields]);
  const choices = fields.filter((f) => COMPARABLE.has(f.type));
  const groups = [...new Set(choices.map((f) => f.from ?? ''))];

  const commit = (next: Simple) => {
    setSimple(next);
    if (!next.rows.length) { onChange(undefined); setJson(''); return; }
    if (complete(next)) {
      const c = buildCondition(next, byPath);
      onChange(c);
      setJson(JSON.stringify(c));
    }
  };
  const setRow = (i: number, patch: Partial<Row>) => commit({ ...simple, rows: simple.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const pickField = (i: number, path: string) => {
    const t = byPath.get(path)?.type;
    const op = simple.rows[i]!.op;
    const allowed = OPS.find((o) => o.op === op)?.types;
    setRow(i, { path, value: '', ...(allowed && t && !allowed.includes(t) ? { op: '==' as Op } : {}) });
  };

  if (mode === 'json') {
    const back = parseCondition(json.trim() ? safeParse(json) : undefined);
    return (
      <div className="cond">
        <label className="field"><span>เงื่อนไข (JSON Logic) เช่น {'{"==":[{"var":"c_approve.decision"},"approved"]}'}</span>
          <textarea disabled={disabled} rows={4} value={json} onChange={(e) => setJson(e.target.value)}
            onBlur={() => {
              if (!json.trim()) { setErr(null); onChange(undefined); return; }
              try { onChange(JSON.parse(json)); setErr(null); } catch { setErr('JSON ไม่ถูกต้อง'); }
            }} />
        </label>
        {err && <p className="error">{err}</p>}
        {back
          ? <button className="link-plain small" onClick={() => { setSimple(back); setMode('form'); }}>ใช้ฟอร์มเลือกเงื่อนไข</button>
          : <p className="muted small">เงื่อนไขนี้ซับซ้อนเกินกว่าจะแสดงเป็นฟอร์ม แก้เป็น JSON Logic ได้ที่นี่</p>}
      </div>
    );
  }

  return (
    <div className="cond" aria-label="เงื่อนไขของเส้นทาง">
      <p className="field-title">ไปทางนี้เมื่อ</p>
      {simple.rows.length > 1 && (
        <select aria-label="รวมเงื่อนไขแบบ" disabled={disabled} value={simple.join} onChange={(e) => commit({ ...simple, join: e.target.value as 'and' | 'or' })}>
          <option value="and">ต้องเป็นจริงทุกข้อ (และ)</option>
          <option value="or">ข้อใดข้อหนึ่งเป็นจริง (หรือ)</option>
        </select>
      )}
      {simple.rows.map((r, i) => {
        const f = byPath.get(r.path);
        const ops = OPS.filter((o) => !o.types || !f || o.types.includes(f.type));
        const needs = OPS.find((o) => o.op === r.op)!.needsValue;
        return (
          <div className="cond-row" key={i}>
            <select aria-label={`ข้อมูลที่ใช้ตัดสิน ${i + 1}`} disabled={disabled} value={r.path} onChange={(e) => pickField(i, e.target.value)}>
              <option value="">— เลือกข้อมูล —</option>
              {r.path && !f && <option value={r.path}>{r.path} (ไม่พบในขั้นตอนก่อนหน้า)</option>}
              {groups.map((g) => (
                <optgroup key={g} label={g ? `จาก ${g}` : 'อื่น ๆ'}>
                  {choices.filter((c) => (c.from ?? '') === g).map((c) => (
                    <option key={c.path} value={c.path}>{c.label ? `${c.label} (${c.path})` : c.path}{c.via && c.via !== 'screen' ? ` · ${VIA_TH[c.via] ?? c.via}` : ''}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select aria-label={`การเปรียบเทียบ ${i + 1}`} disabled={disabled} value={r.op} onChange={(e) => setRow(i, { op: e.target.value as Op, ...(OPS.find((o) => o.op === e.target.value)!.needsValue ? {} : { value: '' }) })}>
              {ops.map((o) => <option key={o.op} value={o.op}>{o.th}</option>)}
            </select>
            {needs && <ValueInput row={r} field={f} disabled={disabled} index={i} onChange={(v) => setRow(i, { value: v })} />}
            <button className="link-plain small" disabled={disabled} aria-label={`ลบเงื่อนไข ${i + 1}`} onClick={() => commit({ ...simple, rows: simple.rows.filter((_, j) => j !== i) })}>ลบ</button>
          </div>
        );
      })}
      {!simple.rows.length && <p className="muted small">ยังไม่มีเงื่อนไข</p>}
      <div className="row">
        <button disabled={disabled} onClick={() => setSimple({ ...simple, rows: [...simple.rows, { path: '', op: '==', value: '' }] })}>+ เพิ่มเงื่อนไข</button>
        <button className="link-plain small" onClick={() => setMode('json')}>แก้เป็น JSON Logic (ขั้นสูง)</button>
      </div>
      {simple.rows.length > 0 && !complete(simple) && <p className="warn-text small">เลือกข้อมูลและค่าให้ครบ เงื่อนไขจึงจะถูกใช้</p>}
      {complete(simple) && <p className="muted small">สรุป: ถ้า {conditionText(buildCondition(simple, byPath), byPath)}</p>}
      {!choices.length && <p className="muted small">ยังไม่มีข้อมูลให้เลือก ผูกหน้าจอที่ได้รับอนุมัติกับขั้นตอนก่อนหน้า แล้วบันทึก จึงจะเลือกข้อมูลจากหน้าจอได้</p>}
    </div>
  );
}

function ValueInput({ row, field, disabled, index, onChange }: {
  row: Row; field?: FieldInfo; disabled: boolean; index: number; onChange: (v: Row['value']) => void;
}) {
  const label = `ค่าที่เทียบ ${index + 1}`;
  if (field?.options?.length) {
    const cur = row.value === '' ? '' : JSON.stringify(row.value);
    const known = field.options.some((o) => JSON.stringify(o.value) === cur);
    return (
      <select aria-label={label} disabled={disabled} value={cur} onChange={(e) => onChange(e.target.value ? JSON.parse(e.target.value) : '')}>
        <option value="">— เลือกค่า —</option>
        {cur && !known && <option value={cur}>{String(row.value)}</option>}
        {field.options.map((o) => <option key={JSON.stringify(o.value)} value={JSON.stringify(o.value)}>{o.label === String(o.value) ? o.label : `${o.label} (${String(o.value)})`}</option>)}
      </select>
    );
  }
  if (field?.type === 'boolean') {
    return (
      <select aria-label={label} disabled={disabled} value={row.value === '' ? '' : String(row.value)} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
        <option value="">— เลือก —</option>
        <option value="true">ใช่</option>
        <option value="false">ไม่ใช่</option>
      </select>
    );
  }
  const numeric = field?.type === 'number' || field?.type === 'integer';
  return (
    <input aria-label={label} disabled={disabled} type={numeric ? 'number' : field?.type === 'date' ? 'date' : 'text'} value={row.value === '' ? '' : String(row.value)}
      onChange={(e) => onChange(e.target.value)} placeholder="ค่า" />
  );
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return { invalid: true }; }
}
