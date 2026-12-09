/**
 * POC-2 preview: renders the Scenario C design screen for team B and team C, then screenshots each
 * at phone, tablet and desktop widths. Synthetic data only. Needs Playwright with Chromium.
 *   npx tsx scripts/poc2-preview.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ComponentRegistry } from '../src/ui/registry.js';
import { ScreenRenderer, screenCss } from '../src/ui/renderer.js';
import { project } from '../src/ui/screen.js';
import { designScreen, sampleRequest } from '../test/ui/fixtures.js';

const outDir = process.argv[2] ?? 'docs/poc/img';
mkdirSync(outDir, { recursive: true });
const registry = new ComponentRegistry();
const data = { a_request: sampleRequest, b_design: { needs_permit: true } };

const page = (role: string) => `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:16px}${screenCss}</style></head>
<body><h3 style="font-family:system-ui">${designScreen.key} v${designScreen.version} · role: ${role}</h3>
${renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(designScreen, role, data), registry }))}</body></html>`;

const widths = { mobile: 390, tablet: 820, desktop: 1280 } as const;
const require = createRequire(import.meta.url);
// Playwright is a tool of the preview only, not a project dependency, so it is typed minimally here.
interface Page { setContent(html: string): Promise<void>; screenshot(o: { path: string; fullPage: boolean }): Promise<unknown>; close(): Promise<void> }
interface Browser { newPage(o: { viewport: { width: number; height: number }; deviceScaleFactor: number }): Promise<Page>; close(): Promise<void> }
const { chromium } = require('playwright') as { chromium: { launch(): Promise<Browser> } };
const browser = await chromium.launch();
try {
  for (const role of ['team_b', 'team_c']) {
    const html = page(role);
    for (const [device, width] of Object.entries(widths)) {
      const p = await browser.newPage({ viewport: { width, height: 700 }, deviceScaleFactor: 1 });
      await p.setContent(html);
      await p.screenshot({ path: join(outDir, `poc2-${role}-${device}.png`), fullPage: true });
      await p.close();
    }
  }
} finally {
  await browser.close();
}
console.log(`wrote previews to ${outDir}`);
