/**
 * Migrations are forward-only and applied in file-name order, so a careless new file can run in the wrong order or be missed.
 * 024 and 025 were each used twice before this check existed; they are already applied everywhere and cannot be renamed
 * (the name is the key in schema_migrations), so they are listed here. Any new duplicate number fails.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../../db/migrations/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const KNOWN_DUPLICATES = new Set(['024', '025']);

test('migration files are named NNN_name.sql with no new duplicate numbers and no gaps', () => {
  const seen = new Map<string, string[]>();
  for (const f of files) {
    assert.match(f, /^\d{3}_[a-z0-9_]+\.sql$/, `bad migration name: ${f}`);
    const n = f.slice(0, 3);
    seen.set(n, [...(seen.get(n) ?? []), f]);
  }
  for (const [n, list] of seen) if (list.length > 1) assert.ok(KNOWN_DUPLICATES.has(n), `duplicate migration number ${n}: ${list.join(', ')}`);
  const nums = [...seen.keys()].map(Number);
  for (let i = 1; i <= Math.max(...nums); i++) assert.ok(nums.includes(i), `missing migration number ${i}`);
});

test('no migration drops a table or schema, or deletes rows without a WHERE, unless marked "-- destructive: reviewed"', () => {
  // Existing destructive statements are reviewed once; a new one has to be marked on purpose.
  for (const f of files) {
    const sql = readFileSync(new URL(f, dir), 'utf8');
    if (sql.includes('-- destructive: reviewed')) continue;
    const bare = sql.replace(/--.*$/gm, '');
    const hit = /\bDROP\s+(TABLE|SCHEMA)\b(?!\s+IF\s+EXISTS\s+\S*(tmp|temp))|(?<!BEFORE\s)\bTRUNCATE\b|\bDELETE\s+FROM\s+[\w."]+\s*(;|$)/im.exec(bare);
    assert.ok(!hit || KNOWN_REVIEWED.has(f), `${f}: ${hit?.[0]} needs "-- destructive: reviewed" after a backup is planned`);
  }
});
const KNOWN_REVIEWED = new Set<string>([]);
