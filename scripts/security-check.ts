/**
 * Phase 6 item 2: supply-chain and secret checks (ASVS V14.2, V2.10/V6.4). Runs in CI (job test).
 *   1. npm audit of production dependencies: no high or critical advisory
 *   2. licences of every production package: on the allow-list (permissive licences only)
 *   3. no secret in tracked files: private keys, cloud and API tokens, a real KEK
 * Exit code 1 on any finding.   npx tsx scripts/security-check.ts [--no-audit]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const findings: string[] = [];
const say = (s: string) => console.log(s);

// ---------------------------------------------------------------- 1. npm audit
if (!process.argv.includes('--no-audit')) {
  let raw: string;
  try {
    raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    raw = (err as { stdout?: string }).stdout ?? '';
  }
  const report = JSON.parse(raw || '{}') as { metadata?: { vulnerabilities?: Record<string, number> }; vulnerabilities?: Record<string, { severity: string; via: unknown[] }> };
  const v = report.metadata?.vulnerabilities;
  if (!v) findings.push('npm audit: no report (network?)');
  else {
    say(`npm audit (production): ${JSON.stringify(v)}`);
    for (const [name, info] of Object.entries(report.vulnerabilities ?? {})) {
      if (info.severity === 'high' || info.severity === 'critical') findings.push(`npm audit: ${name} ${info.severity}`);
    }
  }
}

// ---------------------------------------------------------------- 2. licences
const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'MIT-0', 'CC-BY-4.0']);
const okLicence = (l: string) => l.replace(/[()]/g, '').split(/\s+OR\s+/).some((x) => x.split(/\s+AND\s+/).every((y) => ALLOWED.has(y.trim())));
const tree = JSON.parse(execFileSync('npm', ['ls', '--omit=dev', '--all', '--json', '--long'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })) as Dep;
interface Dep { name?: string; version?: string; path?: string; license?: string; dependencies?: Record<string, Dep> }
const seen = new Map<string, string>();
(function walk(d: Dep) {
  for (const [name, c] of Object.entries(d.dependencies ?? {})) {
    if (!c.version) continue; // optional or peer dependency that is not installed
    const id = `${name}@${c.version}`;
    if (seen.has(id)) continue;
    let lic = c.license;
    if (!lic && c.path && existsSync(join(c.path, 'package.json'))) {
      const pj = JSON.parse(readFileSync(join(c.path, 'package.json'), 'utf8')) as { license?: string | { type: string } };
      lic = typeof pj.license === 'string' ? pj.license : pj.license?.type;
    }
    seen.set(id, lic ?? 'UNKNOWN');
    walk(c);
  }
})(tree);
const bad = [...seen].filter(([, l]) => !okLicence(l));
say(`licences: ${seen.size} production packages, ${bad.length} not on the allow-list`);
for (const [id, l] of bad) findings.push(`licence: ${id} is ${l}`);

// ---------------------------------------------------------------- 3. secrets in tracked files
const PATTERNS: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{30,}/],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ['Cloudflare API token', /\bCLOUDFLARE_API_TOKEN\s*=\s*[A-Za-z0-9_-]{30,}/],
  ['KEK with a value', /\bINTEGRATION_KEK\s*=\s*[A-Za-z0-9+/]{40,}={0,2}/],
];
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
  .filter((f) => !/\.(png|jpe?g|webp|pdf|ico|woff2?|lock)$/.test(f) && f !== 'package-lock.json' && f !== 'scripts/security-check.ts');
let scanned = 0;
for (const f of files) {
  if (!existsSync(f)) continue;
  const text = readFileSync(f, 'utf8');
  scanned++;
  for (const [what, re] of PATTERNS) if (re.test(text)) findings.push(`secret: ${what} in ${f}`);
}
say(`secrets: ${scanned} tracked files scanned`);

if (findings.length) {
  for (const f of findings) console.error(`✗ ${f}`);
  process.exit(1);
}
say('security-check: passed');
