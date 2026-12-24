import { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';

/**
 * Small global toast: any page calls toast('Saved') or toast(message, 'error') to confirm an action
 * without moving the layout. Toasts fade in, dismiss on click or after a few seconds, and are announced
 * to screen readers (status for success, alert for errors).
 */
type Kind = 'ok' | 'error';
interface Item { id: number; text: string; kind: Kind }

let seq = 0;
const listeners = new Set<(i: Item) => void>();

export function toast(text: string, kind: Kind = 'ok'): void {
  const item = { id: ++seq, text, kind };
  listeners.forEach((l) => l(item));
}

export function Toaster({ closeLabel = 'Close' }: { closeLabel?: string }) {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const on = (i: Item) => {
      setItems((cur) => [...cur.slice(-3), i]);
      window.setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== i.id)), i.kind === 'error' ? 8000 : 3500);
    };
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {items.map((i) => (
        <div key={i.id} className={`toast ${i.kind}`} role={i.kind === 'error' ? 'alert' : 'status'}>
          {i.kind === 'error' ? <AlertCircle aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
          <span>{i.text}</span>
          <button type="button" className="toast-x" aria-label={closeLabel} onClick={() => setItems((cur) => cur.filter((x) => x.id !== i.id))}><X aria-hidden="true" /></button>
        </div>
      ))}
    </div>
  );
}
