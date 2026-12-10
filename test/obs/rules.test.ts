/**
 * The alert rules and the sample dashboard only use metrics the system really exposes, and every
 * alert names a runbook section that exists.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiMetrics, businessMetrics } from '../../src/obs/metrics.js';
import { prometheusText } from '../../src/runtime/worker-runner.js';
import { freshDb } from '../helpers.js';

const known = async () => {
  const db = await freshDb();
  try {
    const m = new ApiMetrics();
    m.observe('GET', '/api/me', 200, 0.01);
    const names = new Set<string>();
    const text = m.render() + (await businessMetrics(db)) + prometheusText({ passes: 0, jobsHandled: 0, errors: 0, running: true } as never) +
      '\nworkflow_db_pool_connections{state="total"} 0\n';
    for (const l of text.split('\n')) { const x = /^([a-z_]+)[{ ]/.exec(l); if (x) names.add(x[1]!); }
    return names;
  } finally { await db.end(); }
};
const used = (text: string) => [...new Set([...text.matchAll(/\bworkflow_[a-z_]+\b/g)].map((m) => m[0]))];
const base = (n: string) => n.replace(/_(bucket|sum|count)$/, '');

test('alert rules use only exposed metrics, have a severity and a runbook section that exists', async () => {
  const names = await known();
  const rules = readFileSync('ops/observability/alerts.yml', 'utf8');
  const missing = used(rules).filter((n) => !names.has(n) && !names.has(base(n)));
  assert.deepEqual(missing, []);
  const alerts = [...rules.matchAll(/- alert: (\w+)/g)].map((m) => m[1]);
  assert.ok(alerts.length >= 12, `${alerts.length} alerts`);
  assert.equal([...rules.matchAll(/severity: (critical|warning|info)/g)].length, alerts.length);
  const runbook = readFileSync('docs/phase6/10-runbook.md', 'utf8');
  const headings = new Set([...runbook.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1]!.trim().toLowerCase().replace(/\s+/g, '-')));
  const refs = [...rules.matchAll(/runbook: "docs\/phase6\/10-runbook\.md#([^"]+)"/g)].map((m) => decodeURIComponent(m[1]!));
  assert.equal(refs.length, alerts.length, 'every alert has a runbook link');
  assert.deepEqual(refs.filter((r) => !headings.has(r)), [], 'runbook sections');
});

test('the sample dashboard is valid JSON and only uses exposed metrics', async () => {
  const names = await known();
  const raw = readFileSync('ops/observability/dashboard.json', 'utf8');
  const d = JSON.parse(raw);
  assert.ok(d.panels.length >= 8);
  assert.deepEqual(used(raw).filter((n) => !names.has(n) && !names.has(base(n))), []);
});
