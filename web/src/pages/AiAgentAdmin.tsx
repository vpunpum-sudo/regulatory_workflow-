import { useEffect, useState } from 'react';
import { api } from '../api';
import { dateLocale, useLocale, useT } from '../locale';
import '../aiadmin.css';

/**
 * AI agent (platform admin only): provider, model, monthly and per-person token budgets, this
 * month's usage and a connection test. The API key can be entered here: it is sealed with the
 * connector-secret keyring, write-only (never shown again, only its source and last 4 characters),
 * and wins over ANTHROPIC_API_KEY, which stays as the fallback. Switching to the real
 * model asks for an explicit confirmation (ADR-006: the owner approves real-model use, synthetic
 * data only). Every change and test is written to the audit log.
 */

type Provider = 'off' | 'recorded' | 'anthropic';
interface Config { provider: Provider; model: string | null; monthlyTokenBudget: number; userMonthlyTokenBudget: number | null }
interface View {
  config: Config; defaultModel: string; source: 'saved' | 'environment'; defaults: Config; updatedAt: string | null; updatedBy: string | null; apiKeyConfigured: boolean;
  apiKey: { source: 'saved' | 'environment' | 'none'; last4: string | null; canStore: boolean; environmentSet: boolean };
  usage: { used: number; limit: number; calls: number; byUser: Array<{ user: string; tokens: number; calls: number }>; byOutcome: Array<{ outcome: string; calls: number }>; byDay: Array<{ day: string; tokens: number }> };
}
interface Test { ok: boolean; provider: Provider; model: string | null; message: string; latencyMs: number; inputTokens: number; outputTokens: number }

export function AiAgentAdmin() {
  const t = useT();
  const [locale] = useLocale();
  const nf = new Intl.NumberFormat(dateLocale(locale));
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState({ provider: 'off' as Provider, model: '', monthly: '', perUser: '' });
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [test, setTest] = useState<Test | null>(null);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState('');

  const fill = (v: View) => setForm({ provider: v.config.provider, model: v.config.model ?? '', monthly: String(v.config.monthlyTokenBudget), perUser: v.config.userMonthlyTokenBudget === null ? '' : String(v.config.userMonthlyTokenBudget) });
  const load = async () => {
    try { const v = await api<View>('GET', '/api/admin/ai'); setView(v); fill(v); setConfirm(false); } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => void load(), []);
  const run = async (what: string, fn: () => Promise<View | Test | unknown>) => {
    setBusy(true);
    try { const r = await fn(); setSaved(what); setError(null); if (r && typeof r === 'object' && 'config' in r) { setView(r as View); fill(r as View); setConfirm(false); } } catch (e) { setError((e as Error).message); setSaved(null); }
    setBusy(false);
  };

  if (!view) return error ? <p className="error pad" role="alert">{error}</p> : <p className="pad">{t('กำลังโหลด…', 'Loading…')}</p>;

  const going = form.provider === 'anthropic' && view.config.provider !== 'anthropic';
  const noKey = form.provider === 'anthropic' && !view.apiKeyConfigured;
  const pct = view.usage.limit ? Math.min(100, Math.round((view.usage.used / view.usage.limit) * 100)) : 0;
  const body = () => ({
    provider: form.provider, model: form.model.trim() || null, monthlyTokenBudget: Number(form.monthly),
    userMonthlyTokenBudget: form.perUser.trim() === '' ? null : Number(form.perUser), ...(going ? { confirmRealModel: true } : {}),
  });
  const providers: Array<[Provider, string, string]> = [
    ['off', t('ปิด (ค่าเริ่มต้น)', 'Off (default)'), t('ไม่เรียก AI เลย ผู้ออกแบบแก้ Workflow ด้วยตนเองตามปกติ', 'No AI calls at all; designers edit workflows by hand as usual.')],
    ['recorded', t('คำตอบที่บันทึกไว้ (Recorded)', 'Recorded answers'), t('ใช้คำตอบที่อัดไว้ล่วงหน้า สำหรับทดสอบและสาธิต ไม่มีข้อมูลออกนอกเครื่อง', 'Pre-recorded answers for tests and demos; nothing leaves this machine.')],
    ['anthropic', t('โมเดลจริง (Anthropic Claude)', 'Real model (Anthropic Claude)'), t('ส่งข้อความที่ปิดข้อมูลส่วนบุคคลแล้วไปยัง Anthropic ต้องได้รับอนุมัติจากเจ้าของระบบ และใช้กับข้อมูลทดสอบเท่านั้น', 'Sends redacted workflow text to Anthropic. Needs the owner\'s approval; synthetic test data only.')],
  ];

  return (
    <section className="pad ai-admin" aria-labelledby="ai-h">
      <h2 id="ai-h">{t('ตั้งค่า AI Agent', 'AI agent settings')}</h2>
      <p className="muted small">
        {t('AI ช่วยร่างการเปลี่ยนแปลง Workflow เท่านั้น ไม่เคยบันทึกหรือเผยแพร่เอง คนต้องกดใช้และผ่านการอนุมัติตามปกติ · ค่าที่ตั้งที่นี่ใช้ทันที ไม่ต้องรีสตาร์ท และทุกการเปลี่ยนแปลงถูกบันทึกใน Audit Log',
          'The AI only drafts workflow changes; it never saves or publishes on its own, and a person must apply them and pass the normal approval. Changes here take effect at once, with no restart, and every change is written to the audit log.')}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="ok" role="status">{saved}</p>}

      <div className="grid">
        <div className="card">
          <h3>{t('สถานะ', 'Status')}</h3>
          <p>
            <span className={`badge ${view.config.provider === 'off' ? '' : view.config.provider === 'recorded' ? 'in_review' : 'published'}`}>{view.config.provider}</span>{' '}
            <span className="muted small">{view.source === 'saved' ? t(`ตั้งที่หน้านี้โดย ${view.updatedBy ?? '-'}`, `set on this page by ${view.updatedBy ?? '-'}`) : t('ใช้ค่าจาก Environment', 'using the environment defaults')}</span>
          </p>
          <p className="small">{t('โมเดล', 'Model')}: <span className="mono">{view.config.model ?? `${view.defaultModel} (${t('ค่าเริ่มต้น', 'default')})`}</span></p>
          <p className="small">
            {t('API key', 'API key')}: <span className={`badge ${view.apiKeyConfigured ? 'published' : 'warn'}`}>{view.apiKeyConfigured ? t('ตั้งค่าแล้ว', 'configured') : t('ยังไม่ได้ตั้งค่า', 'not configured')}</span>
          </p>
          <p className="muted small">
            {view.apiKey.source === 'saved' && t(`ใช้คีย์ที่บันทึกในหน้านี้ (ลงท้าย …${view.apiKey.last4})`, `Using the key saved on this page (ending …${view.apiKey.last4})`)}
            {view.apiKey.source === 'environment' && t('ใช้คีย์จาก Environment ของ API (ANTHROPIC_API_KEY)', 'Using the key from the API environment (ANTHROPIC_API_KEY)')}
            {view.apiKey.source === 'none' && t('ยังไม่มีคีย์ ใส่คีย์ด้านล่างได้เลย', 'No key yet; enter one below.')}
          </p>
        </div>
        <div className="card">
          <h3>{t('การใช้งานเดือนนี้', 'Usage this month')}</h3>
          <div className={`meter ${pct >= 100 ? 'full' : pct >= 80 ? 'warn' : ''}`} role="img" aria-label={`${pct}%`}><span style={{ width: `${pct}%` }} /></div>
          <p className="small">{nf.format(view.usage.used)} / {nf.format(view.usage.limit)} token ({pct}%) · {nf.format(view.usage.calls)} {t('ครั้ง', 'calls')}</p>
          {view.usage.byDay.length > 0 && (
            <div className="bars" role="img" aria-label={t('token ต่อวัน 30 วันล่าสุด', 'tokens per day, last 30 days')}>
              {view.usage.byDay.map((d) => <span key={d.day} title={`${d.day}: ${nf.format(d.tokens)}`} style={{ height: `${Math.max(4, Math.round((d.tokens / Math.max(...view.usage.byDay.map((x) => x.tokens))) * 100))}%` }} />)}
            </div>
          )}
        </div>
      </div>

      <form className="card" aria-label={t('API key', 'API key')} onSubmit={(e) => { e.preventDefault(); const k = newKey.trim(); setNewKey(''); void run(t('บันทึกคีย์แล้ว (เข้ารหัสในฐานข้อมูล)', 'Key saved (encrypted in the database)'), () => api('PUT', '/api/admin/ai/key', { apiKey: k })); }}>
        <h3>{t('API key (Anthropic)', 'API key (Anthropic)')}</h3>
        <p className="muted small">
          {t('วางคีย์ที่นี่เท่านั้น ไม่ต้องส่งในแชตหรือที่อื่น คีย์จะถูกเข้ารหัสก่อนเก็บ และไม่แสดงกลับอีก (เห็นเพียงที่มาและ 4 ตัวท้าย) · คีย์ที่บันทึกที่นี่ใช้แทนคีย์ใน Environment · ใช้โมเดลจริงต้องได้รับอนุมัติจากเจ้าของระบบ และใช้กับข้อมูลทดสอบเท่านั้น (ADR-006)',
            'Paste the key here only, never in chat or elsewhere. It is encrypted before it is stored and never shown again (only its source and last 4 characters). A key saved here is used instead of the one in the environment. Real-model use needs the owner\'s approval and synthetic test data only (ADR-006).')}
        </p>
        {!view.apiKey.canStore && <p className="error" role="alert">{t('เก็บคีย์ในหน้านี้ไม่ได้เพราะยังไม่ได้ตั้ง INTEGRATION_KEK บน API ให้ตั้ง ANTHROPIC_API_KEY ใน Environment แทน', 'A key cannot be stored here because INTEGRATION_KEK is not set on the API. Set ANTHROPIC_API_KEY in the environment instead.')}</p>}
        <label className="field">{view.apiKey.source === 'saved' ? t('เปลี่ยนคีย์', 'Replace the key') : t('ใส่คีย์', 'Enter the key')}
          <input type="password" autoComplete="new-password" spellCheck={false} autoCapitalize="off" name="anthropic-api-key" placeholder="sk-ant-…" disabled={!view.apiKey.canStore} value={newKey} onChange={(e) => setNewKey(e.target.value)} />
        </label>
        <div className="actions">
          <button className="primary" type="submit" disabled={busy || !view.apiKey.canStore || newKey.trim().length < 20}>{t('บันทึกคีย์', 'Save key')}</button>
          {view.apiKey.source === 'saved' && <button type="button" disabled={busy} onClick={() => { if (window.confirm(view.apiKey.environmentSet ? t('ลบคีย์ที่บันทึกไว้ และกลับไปใช้คีย์จาก Environment?', 'Remove the saved key and go back to the environment key?') : t('ลบคีย์ที่บันทึกไว้? จะไม่มีคีย์เหลือ และโมเดลจริงใช้ไม่ได้', 'Remove the saved key? No key will be left and the real model stops working.'))) void run(t('ลบคีย์แล้ว', 'Key removed'), () => api('DELETE', '/api/admin/ai/key')); }}>{t('ลบคีย์ที่บันทึก', 'Remove saved key')}</button>}
        </div>
      </form>

      <form className="card" aria-label={t('ตั้งค่า AI Agent', 'AI agent settings')} onSubmit={(e) => { e.preventDefault(); void run(t('บันทึกการตั้งค่า AI แล้ว', 'AI settings saved'), () => api('PUT', '/api/admin/ai', body())); }}>
        <fieldset>
          <legend>{t('ผู้ให้บริการ (Provider)', 'Provider')}</legend>
          {providers.map(([v, label, help]) => (
            <label key={v} className="opt">
              <input type="radio" name="provider" value={v} checked={form.provider === v} onChange={() => { setForm({ ...form, provider: v }); setConfirm(false); }} />
              <span><strong>{label}</strong><br /><span className="muted small">{help}</span></span>
            </label>
          ))}
        </fieldset>
        {noKey && <p className="error" role="alert">{t('ยังไม่มี API key จึงเปลี่ยนเป็นโมเดลจริงไม่ได้ ใส่คีย์ด้านบนก่อน', 'There is no API key yet, so the real model cannot be selected. Enter the key above first.')}</p>}
        <label className="field">{t('โมเดล (เว้นว่าง = ค่าเริ่มต้น)', 'Model (empty = default)')}
          <input value={form.model} maxLength={100} placeholder={view.defaultModel} disabled={form.provider !== 'anthropic'} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </label>
        <label className="field">{t('โควตา token ต่อเดือน (ทั้งระบบ)', 'Monthly token budget (whole system)')}
          <input type="number" required min={1} max={1000000000} step={1} value={form.monthly} onChange={(e) => setForm({ ...form, monthly: e.target.value })} />
        </label>
        <label className="field">{t('โควตา token ต่อคนต่อเดือน (เว้นว่าง = ไม่จำกัดรายคน)', 'Monthly token budget per person (empty = no per-person limit)')}
          <input type="number" min={1} max={1000000000} step={1} value={form.perUser} onChange={(e) => setForm({ ...form, perUser: e.target.value })} />
        </label>
        {going && (
          <div className="confirm" role="group" aria-label={t('ยืนยันการใช้โมเดลจริง', 'Confirm real model')}>
            <label>
              <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />{' '}
              {t('ฉันยืนยันว่าเจ้าของระบบอนุมัติให้ใช้โมเดลจริงแล้ว และจะใช้กับข้อมูลทดสอบเท่านั้น (ADR-006)', 'I confirm the owner has approved real-model use, and it will be used with synthetic test data only (ADR-006).')}
            </label>
          </div>
        )}
        <div className="actions">
          <button className="primary" type="submit" disabled={busy || noKey || (going && !confirm)}>{t('บันทึก', 'Save')}</button>
          <button type="button" disabled={busy} onClick={() => fill(view)}>{t('คืนค่าที่แก้', 'Discard edits')}</button>
          {view.source === 'saved' && <button type="button" disabled={busy} onClick={() => { if (window.confirm(t('ลบค่าที่ตั้งไว้และกลับไปใช้ค่าจาก Environment?', 'Remove the saved settings and go back to the environment defaults?'))) void run(t('กลับไปใช้ค่าจาก Environment แล้ว', 'Back to the environment defaults'), () => api('DELETE', '/api/admin/ai')); }}>{t('กลับไปใช้ค่าจาก Environment', 'Reset to environment defaults')}</button>}
        </div>
      </form>

      <div className="card">
        <h3>{t('ทดสอบการเชื่อมต่อ', 'Test connection')}</h3>
        <p className="muted small">{t('ส่งคำขอสั้น ๆ ที่ไม่มีข้อมูล Workflow ไปยัง Provider ที่บันทึกไว้ (ถ้าเป็นโมเดลจริงจะนับ token เล็กน้อย)', 'Sends one tiny request with no workflow data to the saved provider (a real model uses a few tokens).')}</p>
        <button disabled={busy} onClick={() => { setBusy(true); setTest(null); api<Test>('POST', '/api/admin/ai/test').then((r) => { setTest(r); setError(null); void load(); }).catch((e) => setError((e as Error).message)).finally(() => setBusy(false)); }}>{t('ทดสอบการเชื่อมต่อ', 'Test connection')}</button>
        {test && (
          <p className="result" role="status">
            <span className={`badge ${test.ok ? 'published' : 'warn'}`}>{test.ok ? t('สำเร็จ', 'OK') : t('ไม่สำเร็จ', 'Failed')}</span>{' '}
            <span className="small">{test.provider}{test.model ? ` · ${test.model}` : ''}{test.latencyMs ? ` · ${test.latencyMs} ms` : ''} — {test.message}</span>
          </p>
        )}
      </div>

      <div className="card">
        <h3>{t('การใช้ต่อคนเดือนนี้', 'Usage by person this month')}</h3>
        <table className="small" aria-label={t('การใช้ต่อคน', 'Usage by person')}>
          <thead><tr><th>{t('ผู้ใช้', 'User')}</th><th>token</th><th>{t('ครั้ง', 'Calls')}</th></tr></thead>
          <tbody>
            {view.usage.byUser.length === 0 && <tr><td colSpan={3} className="muted">{t('ยังไม่มีการใช้ AI เดือนนี้', 'No AI use this month yet.')}</td></tr>}
            {view.usage.byUser.map((u) => <tr key={u.user}><td>{u.user}</td><td>{nf.format(u.tokens)}</td><td>{nf.format(u.calls)}</td></tr>)}
          </tbody>
        </table>
        {view.usage.byOutcome.length > 0 && <p className="muted small">{view.usage.byOutcome.map((o) => `${o.outcome}: ${o.calls}`).join(' · ')}</p>}
      </div>
    </section>
  );
}
