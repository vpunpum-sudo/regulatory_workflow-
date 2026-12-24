import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useLocale } from './locale';

/**
 * Styled replacement for window.confirm: `if (await confirmDialog('Delete this?')) …`. Rendered once by the Shell.
 * Escape or a click outside cancels; Enter confirms; focus goes to the safe button first and returns afterwards.
 */
interface Req { text: string; resolve: (ok: boolean) => void }
let open: ((r: Req) => void) | null = null;

export function confirmDialog(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!open) { resolve(window.confirm(text)); return; }
    open({ text, resolve });
  });
}

export function ConfirmHost() {
  const [req, setReq] = useState<Req | null>(null);
  const [locale] = useLocale();
  const en = locale === 'en';
  const cancelRef = useRef<HTMLButtonElement>(null);
  const before = useRef<Element | null>(null);
  useEffect(() => {
    open = (r) => { before.current = document.activeElement; setReq(r); };
    return () => { open = null; };
  }, []);
  useEffect(() => { if (req) cancelRef.current?.focus(); }, [req]);
  if (!req) return null;
  const done = (ok: boolean) => {
    req.resolve(ok);
    setReq(null);
    (before.current as HTMLElement | null)?.focus?.();
  };
  return (
    <div className="dialog-backdrop" onClick={() => done(false)} onKeyDown={(e) => { if (e.key === 'Escape') done(false); }}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-describedby="dialog-text" onClick={(e) => e.stopPropagation()}>
        <span className="dialog-icon" aria-hidden="true"><AlertTriangle /></span>
        <p id="dialog-text">{req.text}</p>
        <div className="dialog-actions">
          <button type="button" ref={cancelRef} onClick={() => done(false)}>{en ? 'Cancel' : 'ยกเลิก'}</button>
          <button type="button" className="primary" onClick={() => done(true)}>{en ? 'Confirm' : 'ยืนยัน'}</button>
        </div>
      </div>
    </div>
  );
}
