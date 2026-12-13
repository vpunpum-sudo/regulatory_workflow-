/**
 * Redaction before anything is sent to an AI provider (spec: Security, AI Gateway). Pattern-based,
 * so it is a safety net and not a guarantee; the gateway also sends only what the task needs.
 */

export type RedactionKind = 'secret' | 'email' | 'national_id' | 'phone' | 'card' | 'person';

/** Luhn check, so only real card numbers are masked and not any long number. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const RULES: Array<{ kind: RedactionKind; re: RegExp; accept?: (match: string) => boolean }> = [
  { kind: 'secret', re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'secret', re: /\b(?:password|passwd|pwd|api[_-]?key|token)\s*[:=]\s*\S+/gi },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'national_id', re: /\b\d[- ]?\d{4}[- ]?\d{5}[- ]?\d{2}[- ]?\d\b/g },
  { kind: 'card', re: /(?<!\d)\d(?:[- ]?\d){12,18}(?!\d)/g, accept: (m) => luhn(m.replace(/\D/g, '')) },
  // A person's name after a title. Thai titles that are also ordinary words (นาย, คุณ) need a space before the name.
  { kind: 'person', re: /(?:นางสาว|น\.ส\.)\s?[ก-๙]{2,}(?:\s[ก-๙]{2,})?|(?:นาย|นาง|คุณ|ดร\.)\s[ก-๙]{2,}(?:\s[ก-๙]{2,})?|\b(?:Mr|Mrs|Ms|Miss|Dr)\.?\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+)?/g },
  { kind: 'phone', re: /(?<!\d)(?:\+66[- ]?|0)(?:[689]\d[- ]?\d{3}[- ]?\d{4}|2[- ]?\d{3}[- ]?\d{4})(?!\d)/g },
];

export interface Redacted {
  text: string;
  counts: Partial<Record<RedactionKind, number>>;
}

export function redact(text: string): Redacted {
  const counts: Redacted['counts'] = {};
  let out = text;
  for (const { kind, re, accept } of RULES) {
    out = out.replace(re, (m) => {
      if (accept && !accept(m)) return m;
      counts[kind] = (counts[kind] ?? 0) + 1;
      return `[${kind.toUpperCase()}]`;
    });
  }
  return { text: out, counts };
}

/**
 * Redacts every string value inside a JSON document (a workflow or a screen) before it is sent to
 * a model. Keys are kept: they are the structure the answer refers to. The original is not changed.
 */
export function redactJson<T>(value: T): { value: T; counts: Redacted['counts'] } {
  const counts: Redacted['counts'] = {};
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const r = redact(v);
      for (const [k, n] of Object.entries(r.counts)) counts[k as RedactionKind] = (counts[k as RedactionKind] ?? 0) + (n ?? 0);
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value) as T, counts };
}
