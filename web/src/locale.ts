import { useEffect, useState } from 'react';
import type { Locale } from '../../src/ui/renderer';

// Language of screen labels (th default, en where the designer gave one). Kept per browser.
const KEY = 'wf-locale';
const listeners = new Set<(l: Locale) => void>();

export function useLocale(): [Locale, (l: Locale) => void] {
  const [locale, set] = useState<Locale>(() => (localStorage.getItem(KEY) === 'en' ? 'en' : 'th'));
  useEffect(() => {
    listeners.add(set);
    return () => void listeners.delete(set);
  }, []);
  const change = (l: Locale) => {
    localStorage.setItem(KEY, l);
    for (const fn of listeners) fn(l);
  };
  return [locale, change];
}

/** t(thai, english): the text for the language chosen with the ไทย/EN toggle. Thai stays the default. */
export function useT(): (th: string, en: string) => string {
  const [locale] = useLocale();
  return (th, en) => (locale === 'en' ? en : th);
}

export function dateLocale(locale: Locale): string {
  return locale === 'en' ? 'en-GB' : 'th-TH';
}
