/** A length of time people can read: "2 ชม. 15 นาที" / "2 h 15 min". Two units at most; under a minute in seconds. */
export function formatDuration(seconds: number | null | undefined, tr: (th: string, en: string) => string): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return tr(`${s} วินาที`, `${s} s`);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h ? tr(`${d} วัน ${h} ชม.`, `${d} d ${h} h`) : tr(`${d} วัน`, `${d} d`);
  if (h > 0) return m ? tr(`${h} ชม. ${m} นาที`, `${h} h ${m} min`) : tr(`${h} ชม.`, `${h} h`);
  return tr(`${m} นาที`, `${m} min`);
}
