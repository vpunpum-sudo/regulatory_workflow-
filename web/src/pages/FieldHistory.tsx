import { useEffect, useState } from 'react';
import { api } from '../api';
import { useT } from '../locale';

/** Version history of one Data Dictionary entry (FR-DM-02): newest first, with what each version changed. */

interface Version {
  version: number;
  field: { labelTh: string; labelEn: string | null; dataType: string; format: string | null; classification: string; ownerTeam: string; description: string | null };
  changed: string[];
  changedBy: string;
  changedAt: string;
}

export function FieldHistory({ fieldKey, onClose }: { fieldKey: string; onClose: () => void }) {
  const t = useT();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setVersions(null);
    setError(null);
    api<Version[]>('GET', `/api/data/fields/${encodeURIComponent(fieldKey)}/history`).then(setVersions, (e) => setError(e.message));
  }, [fieldKey]);

  const label = (k: string) => ({
    labelTh: t('ชื่อไทย', 'Thai name'), labelEn: t('ชื่ออังกฤษ', 'English name'), dataType: t('ชนิด', 'Type'), format: t('รูปแบบ', 'Format'),
    classification: t('ความลับ', 'Classification'), ownerTeam: t('ทีมเจ้าของ', 'Owner team'), description: t('คำอธิบาย', 'Description'),
  } as Record<string, string>)[k] ?? k;

  return (
    <section aria-label={t('ประวัติเวอร์ชัน', 'Version history')}>
      <div className="row">
        <h4>{t('ประวัติเวอร์ชันของ', 'Version history of')} <code>{fieldKey}</code></h4>
        <button className="small" onClick={onClose}>{t('ปิด', 'Close')}</button>
      </div>
      {error && <p className="error bar">{error}</p>}
      {!versions && !error && <p className="muted">…</p>}
      {versions && (
        <table>
          <thead><tr><th>{t('เวอร์ชัน', 'Version')}</th><th>{t('เมื่อ', 'When')}</th><th>{t('โดย', 'By')}</th><th>{t('สิ่งที่เปลี่ยน', 'Changed')}</th></tr></thead>
          <tbody>
            {versions.map((v, i) => {
              const prev = versions[i + 1];
              return (
                <tr key={v.version}>
                  <td>v{v.version}</td>
                  <td>{new Date(v.changedAt).toLocaleString()}</td>
                  <td>{v.changedBy}</td>
                  <td>
                    {!prev ? <span className="muted">{t('สร้างรายการ', 'Created')}</span> : !v.changed.length ? <span className="muted">—</span> : v.changed.map((k) => (
                      <div key={k}>{label(k)}: <s className="muted">{String((prev.field as Record<string, unknown>)[k] ?? '—')}</s> → {String((v.field as Record<string, unknown>)[k] ?? '—')}</div>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
