import { useEffect, useRef } from 'react';
import { userManager } from './auth';
import { sseParser } from './sse';

/** Fired on `window` after any successful write, so every open list can refetch at once. */
export const MUTATED_EVENT = 'api:mutated';

/** Polling while the push connection is down. */
export const POLL_MS = 15_000;
/** Safety net while it is up: the push says "refetch", so this only catches a missed message. */
export const SAFETY_POLL_MS = 60_000;

/** What can change. The server sends the names only; the page refetches through the normal API. */
export type Topic = 'work' | 'reviews' | 'design' | 'teams' | 'access';

type Listener = (topics: readonly string[]) => void;

/**
 * One push connection (GET /api/events, Server-Sent Events over fetch so the bearer token travels in a
 * header) shared by every page. It carries topic names, never data. It reconnects by itself with a
 * growing delay; while it is down, pages fall back to polling.
 */
const hub = (() => {
  const listeners = new Set<Listener>();
  const up = new Set<() => void>();
  let live = false;
  let abort: AbortController | undefined;
  let attempts = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const setLive = (v: boolean) => { if (v !== live) { live = v; if (v) up.forEach((f) => f()); } };

  async function connect() {
    const ctl = new AbortController();
    abort = ctl;
    try {
      // Same as api(): with a token it goes in the header, in Access mode the cookie does the work.
      const user = await userManager.getUser();
      const res = await fetch('/api/events', { headers: { ...(user ? { authorization: `Bearer ${user.access_token}` } : {}), accept: 'text/event-stream' }, signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const parse = sseParser((e) => {
        if (e.event === 'ready') { attempts = 0; setLive(true); }
        else if (e.event === 'change') { try { const d = JSON.parse(e.data); listeners.forEach((l) => l(d.topics ?? [])); } catch { /* ignore */ } }
      });
      const dec = new TextDecoder();
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parse(dec.decode(value, { stream: true }));
      }
    } catch { /* aborted, offline or refused: fall through to the retry */ }
    setLive(false);
    if (listeners.size === 0 || ctl.signal.aborted) return;
    // A stream the server ended on purpose (it rotates them) reconnects almost at once; failures back off.
    const delay = attempts === 0 ? 500 : Math.min(30_000, 1_000 * 2 ** Math.min(attempts, 5));
    attempts += 1;
    retry = setTimeout(() => { retry = undefined; void connect(); }, delay);
  }

  const wake = () => { if (listeners.size && !live && !retry) { attempts = 0; void connect(); } };
  if (typeof window !== 'undefined') window.addEventListener('online', () => { clearTimeout(retry); retry = undefined; wake(); });

  return {
    isLive: () => live,
    subscribe(l: Listener, onUp: () => void) {
      listeners.add(l); up.add(onUp);
      if (listeners.size === 1 && !abort?.signal.aborted && !retry && !live) void connect();
      return () => {
        listeners.delete(l); up.delete(onUp);
        if (listeners.size === 0) { clearTimeout(retry); retry = undefined; abort?.abort(); abort = undefined; live = false; }
      };
    },
  };
})();

/**
 * Keeps a page's data fresh: calls `load` when the server pushes a change in one of `topics`
 * (any topic when omitted; none = polling only), after any successful write from this browser, when
 * the page returns to the foreground, when the push connection comes back, and by polling when the
 * connection is down. The first load stays with the caller's own effect. `load` may change on every
 * render; it should only refresh lists, never reset a form the person is editing.
 */
export function useLive(load: () => unknown, enabled = true, topics?: readonly Topic[]) {
  const ref = useRef(load);
  ref.current = load;
  const want = topics ? topics.join(',') : '*';
  useEffect(() => {
    if (!enabled) return;
    const pushed = want !== '';
    let busy = false;
    let again = false;
    let last = Date.now();
    let queued: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (document.visibilityState !== 'visible') return;
      if (busy) { again = true; return; }
      busy = true;
      try { await ref.current(); } catch { /* the page's own loader reports errors */ } finally { busy = false; last = Date.now(); }
      if (again) { again = false; void run(); }
    };
    // Several changes in a row make one refetch.
    const soon = () => { clearTimeout(queued); queued = setTimeout(() => void run(), 150); };
    const wanted = want === '*' ? null : new Set(want.split(',').filter(Boolean));
    const onPush: Listener = (t) => { if (!wanted || t.some((x) => wanted.has(x))) soon(); };
    const unsub = pushed ? hub.subscribe(onPush, () => void run()) : () => {};
    const timer = setInterval(() => {
      if (pushed && hub.isLive() && Date.now() - last < SAFETY_POLL_MS) return;
      void run();
    }, POLL_MS);
    const onVisible = () => void run();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener(MUTATED_EVENT, soon);
    return () => {
      unsub(); clearInterval(timer); clearTimeout(queued);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener(MUTATED_EVENT, soon);
    };
  }, [enabled, want]);
}
