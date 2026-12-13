import { randomInt } from 'node:crypto';

/**
 * Keys for new workflows and screens (a-z, 0-9, _, starting with a letter, at most 63 characters;
 * the same rule as the database check). The user does not have to type one: it is made from the
 * name. A name with no Latin letters or digits (for example Thai only) gets a short random key.
 */
export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const random = (n: number): string => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Lower-case ASCII slug of a name: accents are dropped, anything else becomes "_". Empty if nothing is left. */
export function slugOf(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * Keys to try, best first: the plain slug, then _2 to _9 when it is taken, then random suffixes.
 * A screen key starts with "scr_" so it is told apart from a workflow in lists.
 */
export function keyCandidates(kind: 'workflow' | 'screen', name: string): string[] {
  const prefix = kind === 'screen' ? 'scr_' : 'wf_';
  const slug = slugOf(name).slice(0, 40).replace(/_+$/, '');
  if (!slug) return Array.from({ length: 6 }, () => `${prefix}${random(6)}`);
  const base = kind === 'screen' ? `${prefix}${slug}` : /^[a-z]/.test(slug) ? slug : `${prefix}${slug}`;
  return [base, ...Array.from({ length: 8 }, (_, i) => `${base}_${i + 2}`), ...Array.from({ length: 3 }, () => `${base}_${random(4)}`)];
}
