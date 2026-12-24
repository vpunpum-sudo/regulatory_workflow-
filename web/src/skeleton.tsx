/** Placeholder shown while a page loads: calmer than a bare "Loading…" line and keeps the layout steady. */
export function Skeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div className="skeleton-wrap pad" role="status" aria-label={label}>
      <div className="skeleton sk-title" />
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton sk-row" style={{ width: `${92 - i * 9}%` }} />)}
    </div>
  );
}
