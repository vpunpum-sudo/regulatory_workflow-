/**
 * ASVS V5.3.4: every database query is parameterised. A static check over src/: in any template
 * literal that holds SQL, only known constant fragments may be interpolated; values go in $1, $2…
 * A new interpolation fails this test until it is reviewed and added below with its reason.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Reviewed fragments: each is a constant SQL text or chooses between constant SQL texts.
const REVIEWED = new Set([
  'IN',                                         // ops: a fixed WHERE fragment with $1
  'open',                                       // migration: a fixed list of open statuses
  "f.status === 'resolved' ? 'DESC' : ''",      // ops: sort direction from a fixed choice
  "lock ? 'FOR UPDATE OF d' : ''",              // data: optional row lock
  'ORDER', 'OPEN', 'INCIDENT_SELECT', 'sp', 'SELECT', // fixed SQL fragments defined in the same file
  'USED_BY',                                    // team-admin: fixed sub-query counting what uses a team
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

/** Template literals in a source text, each with its text parts and its ${…} expressions. */
export function templates(src: string): { text: string; exprs: { code: string; line: number }[] }[] {
  const out: { text: string; exprs: { code: string; line: number }[] }[] = [];
  const line = (i: number) => src.slice(0, i).split('\n').length;
  let i = 0;
  const skipString = (q: string) => { i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; } i++; };
  const readTemplate = (): void => {
    i++; // opening backtick
    const t = { text: '', exprs: [] as { code: string; line: number }[] };
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { t.text += src[i + 1]; i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        const at = i; i += 2; const from = i; let depth = 1;
        while (i < src.length && depth > 0) {
          const c = src[i];
          if (c === '`') { readTemplate(); continue; }
          if (c === "'" || c === '"') { skipString(c); continue; }
          if (c === '{') depth++;
          if (c === '}') depth--;
          i++;
        }
        t.exprs.push({ code: src.slice(from, i - 1).trim(), line: line(at) });
        t.text += ' ';
        continue;
      }
      t.text += src[i]; i++;
    }
    i++;
    out.push(t);
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; if (i < 2) break; continue; }
    if (c === "'" || c === '"') { skipString(c); continue; }
    if (c === '`') { readTemplate(); continue; }
    i++;
  }
  return out;
}

const SQL = /\b(SELECT\s|INSERT\s+INTO|UPDATE\s+[\w.]+\s+SET|DELETE\s+FROM|WHERE\s)/i;

test('the scanner finds interpolations in SQL templates', () => {
  const t = templates("const a = 'x`'; q(`SELECT * FROM t WHERE id = ${id} ${lock ? 'FOR UPDATE' : ''}`); // `x`");
  assert.equal(t.length, 1);
  assert.deepEqual(t[0]!.exprs.map((e) => e.code), ['id', "lock ? 'FOR UPDATE' : ''"]);
});

test('SQL is parameterised: only reviewed constant fragments are interpolated', () => {
  const found: string[] = [];
  let count = 0;
  for (const f of files('src')) {
    for (const t of templates(readFileSync(f, 'utf8'))) {
      if (!SQL.test(t.text)) continue;
      count++;
      for (const e of t.exprs) if (!REVIEWED.has(e.code)) found.push(`${f}:${e.line} \${${e.code}}`);
    }
  }
  assert.ok(count > 0, 'no SQL templates found');
  assert.deepEqual(found, [], 'unreviewed interpolation in SQL');
});
