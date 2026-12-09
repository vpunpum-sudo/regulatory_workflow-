/**
 * Redaction before anything is sent to an AI provider (spec: Security, AI Gateway). Pattern-based,
 * so it is a safety net and not a guarantee; the gateway also sends only what the task needs.
 */

export type RedactionKind = 'secret' | 'email' | 'national_id' | 'phone';

const RULES: Array<{ kind: RedactionKind; re: RegExp }> = [
  { kind: 'secret', re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'secret', re: /\b(?:password|passwd|pwd|api[_-]?key|token)\s*[:=]\s*\S+/gi },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'national_id', re: /\b\d[- ]?\d{4}[- ]?\d{5}[- ]?\d{2}[- ]?\d\b/g },
  { kind: 'phone', re: /(?<!\d)(?:\+66[- ]?|0)(?:[689]\d[- ]?\d{3}[- ]?\d{4}|2[- ]?\d{3}[- ]?\d{4})(?!\d)/g },
];

export interface Redacted {
  text: string;
  counts: Partial<Record<RedactionKind, number>>;
}

export function redact(text: string): Redacted {
  const counts: Redacted['counts'] = {};
  let out = text;
  for (const { kind, re } of RULES) {
    out = out.replace(re, () => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return `[${kind.toUpperCase()}]`;
    });
  }
  return { text: out, counts };
}
