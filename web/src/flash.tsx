import { useEffect, type CSSProperties } from 'react';
import { toast } from './toast';

/**
 * A page's last message. Errors stay visible in the page. Success shows as a toast, except in the editors'
 * status bar (`bar`), which keeps its persistent "saved" line there because people look at it while they work.
 */
export function Flash({ msg, bar, style }: { msg: { text: string; error?: boolean } | null; bar?: boolean; style?: CSSProperties }) {
  useEffect(() => { if (msg && !msg.error && !bar) toast(msg.text); }, [msg, bar]);
  if (!msg || (!msg.error && !bar)) return null;
  return <p className={`${msg.error ? 'error' : 'ok'}${bar ? ' bar' : ''}`} role={msg.error ? 'alert' : 'status'} style={style}>{msg.text}</p>;
}
