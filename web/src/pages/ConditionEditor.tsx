import { useT } from '../locale';
import { useMemo, useState } from 'react';
import { OPS, buildCondition, complete, conditionText, parseCondition, type FieldInfo, type Op, type Row, type Simple } from '../conditions';

const VIA: Record<string, [string, string]> = { start: ['ข้อมูลตอนเริ่ม', 'Start data'], screen: ['หน้าจอ', 'Screen'], mapping: ['Mapping', 'Mapping'], output: ['ผลของขั้นตอน', 'Step output'] };
/** Types a branch can compare; whole objects, lists and map shapes are left to JSON Logic. */
const COMPARABLE = new Set(['string', 'number', 'integer', 'boolean', 'date', 'datetime']);

/**
 * The condition on a path out of a choice, as rows of field, comparison and value. Stored as JSON
 * Logic; a condition the form cannot show opens in the JSON box, and the JSON box stays available.
 */
export function ConditionEditor({ value, fields, disabled, onChange, showTitle = true }: {
  /** false where the caller has its own heading (the "take this path when" wording is for branches). */
  showTitle?: boolean;
  value: unknown; fields: Array<FieldInfo & { from?: string; via?: string }>; disabled: boolean; onChange: (v: unknown) => void;
}) {
  const tr = useT();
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
        <label className="field"><span>{tr('เงื่อนไข (JSON Logic) เช่น', 'Condition (JSON Logic), e.g.')} {'{"==":[{"var":"c_approve.decision"},"approved"]}'}</span>
          <textarea disabled={disabled} rows={4} value={json} onChange={(e) => setJson(e.target.value)}
            onBlur={() => {
              if (!json.trim()) { setErr(null); onChange(undefined); return; }
              try { onChange(JSON.parse(json)); setErr(null); } catch { setErr(tr('JSON ไม่ถูกต้อง', 'Invalid JSON')); }
            }} />
        </label>
        {err && <p className="error">{err}</p>}
        {back
          ? <button className="link-plain small" onClick={() => { setSimple(back); setMode('form'); }}>{tr('ใช้ฟอร์มเลือกเงื่อนไข', 'Use the condition form')}</button>
          : <p className="muted small">{tr('เงื่อนไขนี้ซับซ้อนเกินกว่าจะแสดงเป็นฟอร์ม แก้เป็น JSON Logic ได้ที่นี่', 'This condition is too complex for the form. Edit it as JSON Logic here.')}</p>}
      </div>
    );
  }

  return (
    <div className="cond" aria-label={tr('เงื่อนไขของเส้นทาง', 'Path condition')}>
      {showTitle && <p className="field-title">{tr('ไปทางนี้เมื่อ', 'Take this path when')}</p>}
      {simple.rows.length > 1 && (
        <select aria-label={tr('รวมเงื่อนไขแบบ', 'Combine conditions as')} disabled={disabled} value={simple.join} onChange={(e) => commit({ ...simple, join: e.target.value as 'and' | 'or' })}>
          <option value="and">{tr('ต้องเป็นจริงทุกข้อ (และ)', 'All must be true (and)')}</option>
          <option value="or">{tr('ข้อใดข้อหนึ่งเป็นจริง (หรือ)', 'Any one is true (or)')}</option>
        </select>
      )}
      {simple.rows.map((r, i) => {
        const f = byPath.get(r.path);
        const ops = OPS.filter((o) => !o.types || !f || o.types.includes(f.type));
        const needs = OPS.find((o) => o.op === r.op)!.needsValue;
        return (
          <div className="cond-row" key={i}>
            <select aria-label={tr(`ข้อมูลที่ใช้ตัดสิน ${i + 1}`, `Data to decide on ${i + 1}`)} disabled={disabled} value={r.path} onChange={(e) => pickField(i, e.target.value)}>
              <option value="">{tr('— เลือกข้อมูล —', '— Select data —')}</option>
              {r.path && !f && <option value={r.path}>{r.path} {tr('(ไม่พบในขั้นตอนก่อนหน้า)', '(not found in earlier steps)')}</option>}
              {groups.map((g) => (
                <optgroup key={g} label={g ? tr(`จาก ${g}`, `From ${g}`) : tr('อื่น ๆ', 'Other')}>
                  {choices.filter((c) => (c.from ?? '') === g).map((c) => (
                    <option key={c.path} value={c.path}>{c.label ? `${c.label} (${c.path})` : c.path}{c.via && c.via !== 'screen' ? ` · ${VIA[c.via] ? tr(...VIA[c.via]!) : c.via}` : ''}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select aria-label={tr(`การเปรียบเทียบ ${i + 1}`, `Comparison ${i + 1}`)} disabled={disabled} value={r.op} onChange={(e) => setRow(i, { op: e.target.value as Op, ...(OPS.find((o) => o.op === e.target.value)!.needsValue ? {} : { value: '' }) })}>
              {ops.map((o) => <option key={o.op} value={o.op}>{tr(o.th, o.en)}</option>)}
            </select>
            {needs && <ValueInput row={r} field={f} disabled={disabled} index={i} onChange={(v) => setRow(i, { value: v })} />}
            <button className="link-plain small" disabled={disabled} aria-label={`ลบเงื่อนไข ${i + 1}`} onClick={() => commit({ ...simple, rows: simple.rows.filter((_, j) => j !== i) })}>{tr('ลบ', 'Delete')}</button>
          </div>
        );
      })}
      {!simple.rows.length && <p className="muted small">{tr('ยังไม่มีเงื่อนไข', 'No conditions yet')}</p>}
      <div className="row">
        <button disabled={disabled} onClick={() => setSimple({ ...simple, rows: [...simple.rows, { path: '', op: '==', value: '' }] })}>{tr('+ เพิ่มเงื่อนไข', '+ Add condition')}</button>
        <button className="link-plain small" onClick={() => setMode('json')}>{tr('แก้เป็น JSON Logic (ขั้นสูง)', 'Edit as JSON Logic (advanced)')}</button>
      </div>
      {simple.rows.length > 0 && !complete(simple) && <p className="warn-text small">{tr('เลือกข้อมูลและค่าให้ครบ เงื่อนไขจึงจะถูกใช้', 'Choose both the data and the value for the condition to apply')}</p>}
      {complete(simple) && <p className="muted small">{tr('สรุป: ถ้า', 'Summary: if')} {conditionText(buildCondition(simple, byPath), byPath, tr)}</p>}
      {!choices.length && <p className="muted small">{tr('ยังไม่มีข้อมูลให้เลือก ผูกหน้าจอที่ได้รับอนุมัติกับขั้นตอนก่อนหน้า แล้วบันทึก จึงจะเลือกข้อมูลจากหน้าจอได้', 'No data to choose from yet. Bind an approved screen to an earlier step and save to pick data from that screen.')}</p>}
    </div>
  );
}

function ValueInput({ row, field, disabled, index, onChange }: {
  row: Row; field?: FieldInfo; disabled: boolean; index: number; onChange: (v: Row['value']) => void;
}) {
  const tr = useT();
  const label = tr(`ค่าที่เทียบ ${index + 1}`, `Value to compare ${index + 1}`);
  if (field?.options?.length) {
    const cur = row.value === '' ? '' : JSON.stringify(row.value);
    const known = field.options.some((o) => JSON.stringify(o.value) === cur);
    return (
      <select aria-label={label} disabled={disabled} value={cur} onChange={(e) => onChange(e.target.value ? JSON.parse(e.target.value) : '')}>
        <option value="">{tr('— เลือกค่า —', '— Select a value —')}</option>
        {cur && !known && <option value={cur}>{String(row.value)}</option>}
        {field.options.map((o) => <option key={JSON.stringify(o.value)} value={JSON.stringify(o.value)}>{o.label === String(o.value) ? o.label : `${o.label} (${String(o.value)})`}</option>)}
      </select>
    );
  }
  if (field?.type === 'boolean') {
    return (
      <select aria-label={label} disabled={disabled} value={row.value === '' ? '' : String(row.value)} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
        <option value="">{tr('— เลือก —', '— Select —')}</option>
        <option value="true">{tr('ใช่', 'Yes')}</option>
        <option value="false">{tr('ไม่ใช่', 'No')}</option>
      </select>
    );
  }
  const numeric = field?.type === 'number' || field?.type === 'integer';
  return (
    <input aria-label={label} disabled={disabled} type={numeric ? 'number' : field?.type === 'date' ? 'date' : 'text'} value={row.value === '' ? '' : String(row.value)}
      onChange={(e) => onChange(e.target.value)} placeholder={tr('ค่า', 'Value')} />
  );
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return { invalid: true }; }
}
