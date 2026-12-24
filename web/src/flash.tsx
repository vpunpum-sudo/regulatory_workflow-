import { useEffect, type CSSProperties } from 'react';
import { toast } from './toast';

/** A page's last message: success shows as a toast, an error stays visible in the page (with the page's own class). */
export function Flash({ msg, bar, style }: { msg: { text: string; error?: boolean } | null; bar?: boolean; style?: CSSProperties }) {
  useEffect(() => { if (msg && !msg.error) toast(msg.text); }, [msg]);
  return msg?.error ? <p className={bar ? 'error bar' : 'error'} role="alert" style={style}>{msg.text}</p> : null;
}
