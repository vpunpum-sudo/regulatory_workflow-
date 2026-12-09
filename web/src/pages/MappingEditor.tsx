import { useEffect, useState } from 'react';
import type { MappingRule } from '../../../src/data/mapping';

/**
 * Mapping Editor (Phase 4, FR-DM-03/04): rules that write values into instance data after a
 * step, or build a service step's input. A simple rule is "take this source, convert it like
 * this"; anything else is written as a JSON Logic expression. The server checks types when the
 * workflow is validated.
 */

export interface Source { path: string; type: string; from: string; via: string }
export interface DictEntry { key: string; labelTh: string; dataType: string; classification: string }

const CONVERT: Array<[string, string]> = [
  ['', 'ใช้ค่าตามเดิม'], ['to_number', 'แปลงเป็นตัวเลข'], ['to_integer', 'แปลงเป็นจำนวนเต็ม'], ['to_string', 'แปลงเป็นข้อความ'],
  ['to_date', 'แปลงเป็นวันที่'], ['to_boolean', 'แปลงเป็นใช่/ไม่ใช่'], ['trim', 'ตัดช่องว่างหัวท้าย'], ['upper', 'ตัวพิมพ์ใหญ่'], ['lower', 'ตัวพิมพ์เล็ก'],
];
const VIA_TH: Record<string, string> = { start: 'ข้อมูลตอนเริ่ม', screen: 'หน้าจอ', mapping: 'Mapping', output: 'ผลของขั้นตอน' };

/** `{var: p}` or `{fn: [{var: p}]}` as [path, fn]; null for anything else. */
function simple(expr: unknown): [string, string] | null {
  if (!expr || typeof expr !== 'object' || Array.isArray(expr)) return null;
  const [op, arg] = Object.entries(expr)[0] ?? [];
  if (op === 'var' && typeof arg === 'string') return [arg, ''];
  const inner = Array.isArray(arg) && arg.length === 1 ? arg[0] : arg;
  if (op && CONVERT.some(([f]) => f === op) && inner && typeof inner === 'object' && typeof (inner as { var?: unknown }).var === 'string') {
    return [(inner as { var: string }).var, op];
  }
  return null;
}
const build = (path: string, fn: string) => (fn ? { [fn]: [{ var: path }] } : { var: path });

export function MappingRules({ title, rules, onChange, sources, dictionary, disabled, input }: {
  title: string;
  rules: MappingRule[];
  onChange: (rules: MappingRule[] | undefined) => void;
  sources: Source[];
  dictionary: DictEntry[];
  disabled: boolean;
  /** Input rules build a handler's input: free target names, no conflict rule. */
  input?: boolean;
}) {
  const set = (i: number, patch: Partial<MappingRule>) => {
    const next = rules.map((r, j) => {
      if (j !== i) return r;
      const out = { ...r, ...patch } as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) if (v === undefined || v === false || v === '') delete out[k];
      return out as unknown as MappingRule;
    });
    onChange(next);
  };
  const remove = (i: number) => {
    const next = rules.filter((_, j) => j !== i);
    onChange(next.length ? next : undefined);
  };
  return (
    <div className="mapping">
      <h5>{title}</h5>
      {rules.length === 0 && <p className="muted">ยังไม่มีกฎ</p>}
      {rules.map((r, i) => (
        <Rule key={i} n={i + 1} rule={r} sources={sources} dictionary={dictionary} disabled={disabled} input={input}
          onPatch={(p) => set(i, p)} onRemove={() => remove(i)} />
      ))}
      {!disabled && (
        <button type="button" onClick={() => onChange([...rules, { target: '', expr: { var: sources[0]?.path ?? '' } }])}>+ เพิ่มกฎ</button>
      )}
      {!input && (
        <datalist id="dictionary-keys">
          {dictionary.map((d) => <option key={d.key} value={d.key}>{d.labelTh} ({d.dataType})</option>)}
        </datalist>
      )}
    </div>
  );
}

function Rule({ n, rule, sources, dictionary, disabled, input, onPatch, onRemove }: {
  n: number; rule: MappingRule; sources: Source[]; dictionary: DictEntry[]; disabled: boolean; input?: boolean;
  onPatch: (p: Partial<MappingRule>) => void; onRemove: () => void;
}) {
  const s = simple(rule.expr);
  const [advanced, setAdvanced] = useState(!s);
  const [draft, setDraft] = useState(JSON.stringify(rule.expr));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setDraft(JSON.stringify(rule.expr)), [rule.expr]);
  const dict = dictionary.find((d) => d.key === rule.target);
  const label = `กฎ ${n}`;
  return (
    <fieldset className="rule" aria-label={label}>
      <legend>{label}</legend>
      <label className="field"><span>{input ? 'ชื่อค่าที่ส่งให้ Handler' : 'เขียนลงข้อมูล (target)'}</span>
        <input disabled={disabled} value={rule.target} list={input ? undefined : 'dictionary-keys'} placeholder={input ? 'phone' : 'customer.phone'}
          onChange={(e) => onPatch({ target: e.target.value.trim() })} />
      </label>
      {dict && (
        <p className="muted small">
          {dict.labelTh} · {dict.dataType}
          {(dict.classification === 'personal' || dict.classification === 'confidential') && <span className="badge warn"> ข้อมูล{dict.classification === 'personal' ? 'ส่วนบุคคล' : 'ลับ'}</span>}
        </p>
      )}
      {!advanced && s ? (
        <>
          <label className="field"><span>มาจาก</span>
            <select disabled={disabled} value={s[0]} onChange={(e) => onPatch({ expr: build(e.target.value, s[1]) })}>
              {!sources.some((x) => x.path === s[0]) && <option value={s[0]}>{s[0] || '— เลือก —'}</option>}
              {sources.map((x) => <option key={x.path} value={x.path}>{x.path} ({x.type}, {VIA_TH[x.via] ?? x.via})</option>)}
            </select>
          </label>
          <label className="field"><span>แปลงค่า</span>
            <select disabled={disabled} value={s[1]} onChange={(e) => onPatch({ expr: build(s[0], e.target.value) })}>
              {CONVERT.map(([f, th]) => <option key={f} value={f}>{th}</option>)}
            </select>
          </label>
        </>
      ) : (
        <label className="field"><span>Expression (JSON Logic)</span>
          <textarea rows={3} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)}
            onBlur={() => { try { onPatch({ expr: JSON.parse(draft) }); setErr(null); } catch { setErr('JSON ไม่ถูกต้อง'); } }} />
        </label>
      )}
      {err && <p className="error">{err}</p>}
      <label className="check"><input type="checkbox" disabled={disabled || (advanced && !simple(rule.expr))} checked={advanced}
        onChange={(e) => setAdvanced(e.target.checked)} /> เขียน Expression เอง</label>
      <label className="check"><input type="checkbox" disabled={disabled} checked={!!rule.required} onChange={(e) => onPatch({ required: e.target.checked })} /> ต้องมีค่า</label>
      {!input && (
        <label className="field"><span>ถ้ามีค่าอยู่แล้วและไม่ตรงกัน</span>
          <select disabled={disabled} value={rule.onConflict ?? 'overwrite'} onChange={(e) => onPatch({ onConflict: e.target.value === 'overwrite' ? undefined : e.target.value as MappingRule['onConflict'] })}>
            <option value="overwrite">เขียนทับ</option>
            <option value="keep">เก็บค่าเดิม</option>
            <option value="fail">หยุดและแจ้งข้อผิดพลาด</option>
          </select>
        </label>
      )}
      {!disabled && <button type="button" className="link" onClick={onRemove}>ลบกฎ</button>}
    </fieldset>
  );
}

/** Paths kept as search columns for the workflow's instances (FR-DM-11). */
export function ProjectionPicker({ projection, sources, disabled, onChange }: {
  projection: string[]; sources: Source[]; disabled: boolean; onChange: (p: string[]) => void;
}) {
  const candidates = sources.filter((s) => s.via === 'mapping' || s.via === 'screen');
  const all = [...new Set([...candidates.map((s) => s.path), ...projection])];
  return (
    <div className="mapping">
      <h5>ฟิลด์สำหรับค้นหาและรายงาน</h5>
      {all.length === 0 && <p className="muted">บันทึก Workflow ที่มีหน้าจอหรือ Mapping ก่อน แล้วเลือกฟิลด์ได้ที่นี่</p>}
      {all.map((p) => (
        <label key={p} className="check">
          <input type="checkbox" disabled={disabled} checked={projection.includes(p)}
            onChange={(e) => onChange(e.target.checked ? [...projection, p] : projection.filter((x) => x !== p))} /> {p}
        </label>
      ))}
    </div>
  );
}
