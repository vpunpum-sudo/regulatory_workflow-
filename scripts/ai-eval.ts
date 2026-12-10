/**
 * Golden Set eval (Phase 5, item 6). Gate: at least 90% of cases pass.
 *
 *   npx tsx scripts/ai-eval.ts                 recorded provider, nothing leaves the machine (CI)
 *   npx tsx scripts/ai-eval.ts --provider=anthropic
 *       the real model: billed, sends the synthetic Golden Set to the Anthropic API.
 *       Run only with the owner's approval.  ant auth login   # or set ANTHROPIC_API_KEY
 *   --only=W01,S03   run some cases
 *   --json=path      write the full report
 */
import { writeFileSync } from 'node:fs';
import { GOLDEN_THRESHOLD, runGoldenSet } from '../src/ai/eval.js';
import { GOLDEN_SET } from '../src/ai/golden/cases.js';
import { providerFromEnv } from '../src/ai/providers.js';

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const name = arg('provider') ?? 'recorded';
if (name === 'anthropic' && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_PROFILE) {
  console.error('No credentials: run `ant auth login` or set ANTHROPIC_API_KEY. The live eval was not run.');
  process.exit(2);
}
const only = arg('only')?.split(',');
const report = await runGoldenSet(await providerFromEnv(name), only ? GOLDEN_SET.filter((c) => only.includes(c.id)) : GOLDEN_SET);
for (const r of report.results) {
  console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} [${r.status}${r.attempts > 1 ? `, ${r.attempts} attempts` : ''}]`);
  if (!r.passed && r.problems.length) console.log(`     ${r.problems.slice(0, 3).join(' | ')}`);
}
console.log(`\n${report.passed}/${report.total} passed (${(report.rate * 100).toFixed(1)}%), ${report.repaired} after repair, ${report.tokens} tokens, provider ${report.provider}`);
const out = arg('json');
if (out) writeFileSync(out, JSON.stringify(report, null, 2));
process.exit(report.rate >= GOLDEN_THRESHOLD ? 0 : 1);
