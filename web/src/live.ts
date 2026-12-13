import { useEffect, useRef } from 'react';

/** Fired on `window` after any successful write, so every open list can refetch at once. */
export const MUTATED_EVENT = 'api:mutated';

/** How often a visible page quietly refetches, so changes made by other people show up too. */
export const POLL_MS = 15_000;

/**
 * Keeps a page's data fresh: calls `load` when the page returns to the foreground, after any
 * successful write from this browser, and every POLL_MS while the tab is visible. The first
 * load stays with the caller's own effect. `load` may change on every render.
 */
export function useLive(load: () => unknown, enabled = true) {
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => {
    if (!enabled) return;
    let busy = false;
    let queued: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try { await ref.current(); } catch { /* the page's own loader reports errors */ } finally { busy = false; }
    };
    // Several writes in a row make one refetch.
    const onMutated = () => { clearTimeout(queued); queued = setTimeout(() => void run(), 150); };
    const timer = setInterval(() => void run(), POLL_MS);
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    window.addEventListener(MUTATED_EVENT, onMutated);
    return () => {
      clearInterval(timer); clearTimeout(queued);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('focus', run);
      window.removeEventListener(MUTATED_EVENT, onMutated);
    };
  }, [enabled]);
}
